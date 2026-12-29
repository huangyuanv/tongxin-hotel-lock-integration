"""Optional read-only snapshot for BC's disposable, single-stay synthetic site.

No whitelisted functions, application registration, provisioning, writes or hardware.
Call only in a separately approved local test console, never from the web process.
"""
from collections import Counter
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3

PHASES = {"armed", "ready", "preview", "reserved", "read", "in_flight", "pending",
          "written", "not_sent", "blocked", "closed", "sample_match"}
COUNTS = ("arrival", "claim", "submit", "lookup", "readback", "readback_match", "stay_changed")


def require(condition):
    if not condition:
        raise ValueError("Test conditions not met")


def digest(data):
    return sha256(json.dumps(data, separators=(",", ":"), sort_keys=True,
                             ensure_ascii=True).encode("ascii")).hexdigest()


def _snapshot(f, gateway):
    require(f.session.user == "Administrator" and gateway.frappe is f)
    cfg = gateway._config()
    require(cfg and cfg.get("mode") == "isolated-synthetic-101" and cfg["site"] == f.local.site)
    # No action method, no document save, no transaction controls, no FOR UPDATE.
    get = f.db.get_value
    stay = get("Reservation", cfg["reservation"],
               ["property", "room", "status", "checked_in_at", "check_in_date", "check_out_date", "is_day_use"],
               as_dict=True)
    unit = get("Room", cfg["room"], ["property", "room_number", "occupancy_status"], as_dict=True)
    require(stay and unit and stay.property == unit.property == cfg["property"]
            and stay.room == cfg["room"] and str(unit.room_number) == "101" and not stay.is_day_use)
    require(stay.status in {"Confirmed", "Checked In"} and unit.occupancy_status in {"Vacant", "Occupied"})
    require(gateway.get_setting(cfg["property"], "door_lock_adapter", "manual") == "tongxin")
    require(gateway.get_setting(cfg["property"], "timezone") == "Asia/Shanghai")
    require(f.db.get_single_value("System Settings", "time_zone") == "Asia/Shanghai")
    path = Path(gateway._desk(cfg).path)
    if not path.is_file():
        return {"check": "MISSING_LEDGER"}, None
    require(not path.is_symlink())
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2,
                                 isolation_level=None)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        (raw,), = db.execute("SELECT data FROM slot WHERE id=1").fetchall()
        item = json.loads(raw)
        events = db.execute("SELECT event, phase, op FROM audit ORDER BY n").fetchall()
        cards = db.execute("SELECT op, request FROM synthetic_card").fetchall()
    require(item["scope"] == gateway._scope(cfg) and item["case"] == cfg["case"])
    require(item["phase"] in PHASES and events and events[-1][1] == item["phase"])
    c = Counter(row[0] for row in events)
    report = {"check": "SNAPSHOT_ONLY", "stay": stay.status, "roomState": unit.occupancy_status,
              "phase": item["phase"], "events": {k: c[k] for k in COUNTS}, "sampleRows": len(cards)}
    if stay.status == "Checked In" and (not c["arrival"] or item["phase"] == "armed"):
        return {**report, "check": "NO_COMMITTED_ARRIVAL_IN_LEDGER"}, None
    if item["phase"] == "closed" or c["stay_changed"]:
        return {**report, "check": "STAY_CHANGED"}, None
    require((stay.status == "Checked In") == (unit.occupancy_status == "Occupied"))
    require(c["arrival"] == int(stay.status == "Checked In"))
    require(c["armed"] == 1 and 0 <= len(cards) <= c["submit"] <= c["claim"] <= 1)
    require(bool(item.get("request")) == bool(c["claim"]))
    require(all(op in ("", item["op"]) for _, _, op in events))
    if cards:
        require(cards == [(item["op"], item["request"])])
    if item["phase"] in {"written", "sample_match"}:
        require(cards and item.get("evidence"))
    if item["phase"] == "armed":
        require(not stay.checked_in_at and not item.get("op"))
        return {**report, "check": "NO_ARRIVAL_YET"}, None
    require(item.get("occurrence") and stay.checked_in_at and item["visit"]["room"] == "101")
    require(item["visit"]["start"] == gateway._local(stay.checked_in_at).isoformat())
    require(str(stay.check_in_date) == item["visit"]["start"][:10])
    require(str(stay.check_out_date) == item["visit"]["end"][:10])
    # Only a local comparison token. No session, employee, card or raw reference is returned.
    # The frozen token changes on step rotation or another audit event, not just on a new op.
    ref = digest([item["scope"], item["case"], item["occurrence"], item["op"], item.get("request"),
                  item["visit"], item["step_ref"], item["phase"], events, cards])
    return report, ref


def snapshot(frappe, gateway, before=None):
    """Return (safe counts, local token). Keep the token in the isolated console only."""
    try:
        report, ref = _snapshot(frappe, gateway)
        if before is not None:
            require(isinstance(before, str) and re.fullmatch("[a-f0-9]{64}", before))
            report["sameSnapshot"] = ref is not None and before == ref
            if ref and not report["sameSnapshot"]:
                report["check"] = "STATE_CHANGED"
        return report, ref
    except Exception:
        # Keep filesystem paths, names, SQL errors and configuration out of shared reports.
        return {"check": "STOP_CHECK_TEST_SITE_AND_LEDGER"}, None
