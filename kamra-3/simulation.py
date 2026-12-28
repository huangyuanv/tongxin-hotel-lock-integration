"""Synthetic first-card state machine. Never import this in Kamra or connect it to a device.

Only simulation data is used. The fixture describes the trusted responses we would need,
not values a browser or a registration form is allowed to supply.
"""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path

_SAMPLE = json.loads(Path(__file__).with_name("sample.json").read_text("utf-8"))
_STAY = _SAMPLE["stay"]
_AUTH = _SAMPLE["proof"]
SCOPE = ("site", "property", "reservation")
BINDINGS = ("operation", "staffSessionRef", "vendorSessionRef", "issuerBindingRef", "lockBindingRef")
BASE = (*BINDINGS, "authorized", "online", "manualConfirmation", "automaticActionsOff")
RESERVED = (*BASE, "reservationRef")
READ = (*RESERVED, "explicitReadRef", "cardRef")
READY = (*READ, "scopeReadRef", "wholeCardAllowed", "clientRequestRef")


def exact(actual, expected, fields):
    return isinstance(actual, dict) and all(
        field in actual and type(actual[field]) is type(expected[field]) and actual[field] == expected[field]
        for field in fields
    )


def current(proof, fields, at):
    if not exact(proof, _AUTH, fields):
        return False
    try:
        observed = datetime.fromisoformat(proof["observedAt"])
        expires = datetime.fromisoformat(proof["expiresAt"])
        now = datetime.fromisoformat(at)
        return (all(v.utcoffset() == timedelta(hours=8) for v in (observed, now, expires))
                and observed <= now < expires <= datetime.fromisoformat(_AUTH["expiresAt"])
                and datetime.fromisoformat(_STAY["validFrom"]) <= now < datetime.fromisoformat(_STAY["validTo"]))
    except (TypeError, KeyError, ValueError):
        return False


def additional_review(previous, candidate, *, authoritative=False):
    """Evidence classification only. No allocation, issue, replacement or card command."""
    expected = _SAMPLE["readback"]
    if authoritative is not True or not exact(previous, expected, expected):
        return "unverified"
    if not isinstance(candidate, dict):
        return "unverified"
    if candidate.get("operation") == previous["operation"]:
        return "replay" if exact(candidate, previous, expected) else "conflict"
    if candidate.get("purpose") == "register":
        return "registration_only"
    # A second active card needs a distinct, approved add operation and proof the first
    # remains valid. This project never starts that separate operation.
    if (candidate.get("purpose") != "additional"
            or candidate.get("originalOperation") != previous["operation"]
            or candidate.get("oldCardStillActive") is not True
            or candidate.get("agreement") != "SYN-SEPARATE-APPROVAL"
            or not exact(candidate, _STAY, (*SCOPE,"roomNumber","validFrom","validTo"))):
        return "unverified"
    for key in ("operation","clientRequestRef","writeEvidenceRef","cardRef"):
        new=candidate.get(key)
        if not isinstance(new,str) or not new.startswith("SYN-") or new==previous[key]:
            return "unverified"
    read=candidate.get("matchedReadback")
    return "separately_proven" if exact(read,candidate,expected) else "unverified"


class FirstCard:
    """A database per synthetic experiment, with one approved first-card slot per stay."""

    def __init__(self, database):
        self.db = sqlite3.connect(database, timeout=15, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS first_issue (
                site TEXT NOT NULL, hotel TEXT NOT NULL, stay TEXT NOT NULL,
                op TEXT NOT NULL UNIQUE, snapshot TEXT NOT NULL, state TEXT NOT NULL,
                request_ref TEXT UNIQUE, write_ref TEXT,
                PRIMARY KEY(site, hotel, stay)
            );
            CREATE TABLE IF NOT EXISTS events(
                seq INTEGER PRIMARY KEY, op TEXT NOT NULL, action TEXT NOT NULL, state TEXT NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS single_dispatch
                ON events(op) WHERE action='claim';
        """)

    def close(self):
        self.db.close()

    @contextmanager
    def _transaction(self):
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise

    def _record(self, op, action, state):
        self.db.execute("INSERT INTO events(op,action,state) VALUES(?,?,?)", (op,action,state))

    def _state(self, op, state, action):
        self.db.execute("UPDATE first_issue SET state=? WHERE op=?", (state,op))
        self._record(op,action,state)
        return state

    def _get(self, op):
        return self.db.execute("SELECT * FROM first_issue WHERE op=?", (op,)).fetchone()

    def observe(self, stay, action, *, request_hint="", count=1):
        """The UI hint is not an identity. Only a confirmed authoritative stay can create a slot."""
        if action not in ("first","reopen","register","additional","replacement"):
            return "invalid", None
        if not exact(stay, _STAY, SCOPE):
            return "unresolved_scope", None
        with self._transaction():
            row = self.db.execute("SELECT * FROM first_issue WHERE site=? AND hotel=? AND stay=?",
                                  tuple(stay[k] for k in SCOPE)).fetchone()
            if action in ("additional","replacement") or type(count) is not int or count != 1:
                if row:
                    self._record(row["op"], "separate_approval_required", row["state"])
                return "separate_approval_required", None
            if not exact(stay, _STAY, _STAY):
                if row:
                    self._state(row["op"], "conflict", "stay_changed")
                return "stay_mismatch", None
            if row:
                # A new registration, timeout or browser request ID must not allocate a second slot.
                if action != "reopen":
                    self._record(row["op"], "registration_only" if action=="register" else "replay", row["state"])
                return row["state"], row["op"]
            if action != "first":
                return "no_operation", None
            # This fixed ID belongs to the single test vector. A live authority must allocate
            # a durable reference, with the reservation anchor and command persisted atomically.
            op = _AUTH["operation"]
            self.db.execute("INSERT INTO first_issue(site,hotel,stay,op,snapshot,state) VALUES(?,?,?,?,?,?)",
                            (*(stay[k] for k in SCOPE),op,json.dumps(_STAY,sort_keys=True),"prepared"))
            self._record(op, "first", "prepared")
            return "prepared", op

    def step(self, op, action, stay, proof, at):
        order = {"reserve":("prepared","reserved",RESERVED), "read":("reserved","read",READ),
                 "claim":("read","in_flight",READY)}
        if action not in order:
            return False
        need, target, fields = order[action]
        with self._transaction():
            row = self._get(op)
            if not row:
                return False
            if row["state"] != need:
                self._record(op,"repeat_blocked",row["state"])
                return False
            if not exact(stay, json.loads(row["snapshot"]), _STAY) or not current(proof,fields,at):
                self._state(op,"conflict","invalid_evidence")
                return False
            if action == "claim":
                if proof["explicitReadRef"] != proof["scopeReadRef"]:
                    self._state(op,"conflict","scope_mismatch")
                    return False
                self.db.execute("UPDATE first_issue SET request_ref=? WHERE op=?",
                                (proof["clientRequestRef"],op))
            self._state(op,target,action)
        # The claim commits before the simulated host sees the command. Never reclaim by age.
        return True

    def result(self, op, receipt, *, authoritative=False):
        """Model a controlled receipt or lookup. Timeout, non-final acceptance and missing proof hold."""
        with self._transaction():
            row = self._get(op)
            if not row or row["state"] not in ("in_flight","pending","written"):
                return "blocked"
            state = row["state"]
            if not isinstance(receipt,dict) or authoritative is not True:
                return self._state(op,"written" if state=="written" else "pending","inconclusive")
            if receipt.get("operation")!=op or receipt.get("clientRequestRef")!=row["request_ref"]:
                return self._state(op,"conflict","unrelated_receipt")
            outcome=receipt.get("outcome")
            if outcome=="not_sent":
                return self._state(op,"conflict" if state=="written" else "not_sent","checked_not_sent")
            if outcome!="written":
                return self._state(op,"written" if state=="written" else "pending","not_final")
            if not exact(receipt,_SAMPLE["results"]["written"],("writeEvidenceRef","cardRef")):
                return self._state(op,"conflict","write_unproven")
            self.db.execute("UPDATE first_issue SET write_ref=? WHERE op=?", (receipt["writeEvidenceRef"],op))
            return self._state(op,"written","write_proven")

    def readback(self, op, stay, proof, evidence, at, *, authoritative=False):
        with self._transaction():
            row = self._get(op)
            if not row or row["state"]!="written":
                return "blocked"
            if (authoritative is not True or not current(proof,READY,at) or not exact(stay,json.loads(row["snapshot"]),_STAY)
                    or not exact(evidence,_SAMPLE["readback"],_SAMPLE["readback"])
                    or row["write_ref"]!=evidence["writeEvidenceRef"] or row["request_ref"]!=evidence["clientRequestRef"]):
                return self._state(op,"conflict","readback_unproven")
            return self._state(op,"verified","readback_match")

    def counts(self):
        return dict(self.db.execute("SELECT action, count(*) FROM events GROUP BY action").fetchall())

    def trace(self):
        return [tuple(r) for r in self.db.execute("SELECT action,state FROM events ORDER BY seq")]
