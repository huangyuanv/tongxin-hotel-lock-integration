"""Pipe-only companion for the public synthetic 101 browser tests. Never served by Frappe."""
from __future__ import annotations
import sys
from datetime import datetime, timedelta
from pathlib import Path
import json
import os
import sqlite3

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "flow/tests"))
from fixture import Runtime, Site, RES, ROOM
from trials import Trial, plan, DRILL, SAVE, BOARD, DRAWER, DETAIL, FLOW
from service import stored
from bundle import plans

# Each restart uses a separate synthetic stay. No request to the browser can select a path.
REOPEN = {
    "saved":     ("save_lost", "idle", [("inspect", "ready")]),
    "unreached": ("save_no_reply", "unconfirmed", [("reopen", "unresolved")]),
    "expired":   ("match", "idle", [("inspect", "blocked")]),
    "accepted":  ("accepted", "idle", [("inspect", "pending"), ("lookup", "pending")]),
    "unknown":   ("timeout", "idle", [("inspect", "pending"), ("lookup", "pending")]),
    "found":     ("timeout_then_written", "idle",
                  [("inspect", "pending"), ("lookup", "written"), ("readback", "sample_match")]),
    "written":   ("submit_lost", "idle", [("inspect", "written"), ("readback", "sample_match")]),
    "matched":   ("readback_lost", "idle", [("inspect", "sample_match")]),
    "login":     ("accepted", "idle", [("inspect", "uncertain")]),
    "storage":   ("accepted", "only_hold", []),
}


def recovery(entry, name):
    scenario, view, after = REOPEN[name]
    p = plan(entry, scenario)
    before = p["steps"]
    if name in ("saved", "unreached"):
        before = []
    elif name == "expired":
        before = before[:4]
    else:
        before = before[:next(i for i, (a, _) in enumerate(before)
                              if a == ("readback" if name == "matched" else "submit")) + 1]
    return {**p, "label": entry + "-restart-" + name, "restart": name,
            "steps": before + [["restart", view]] + [list(pair) for pair in after]}


def groups():
    esc = {"escape_busy", "escape_match", "escape_lost", "escape_pending",
           "save_lost", "save_no_reply", "return_match", "save_close", "return_pending"}
    return {"prior": plans(True), "flow": plans(False),
            "baseline": [p for p in plans(False) if p["label"].split("-", 1)[1] in esc],
            "restart": [recovery(entry, name) for name in REOPEN for entry in ("detail", "room")]}


def current(site):
    item, cards = stored(site)
    return [item.get(k) for k in ("op", "request", "occurrence")] + [cards]


def checkpoint(t, path):
    # Persist the fake PMS snapshot separately. The actual test ledger is never copied,
    # rebuilt or seeded again. Only opaque synthetic values occur in this scratch file.
    s = t.site
    assert t.saved == 1 and not s.lab.calls
    data = {"pms": s.snapshot(), "refs": current(s), "profile": s.case, "before": t.before,
            "label": t.plan["label"], "counts": s.counts(), "posts": t.saved}
    with (path / "synthetic.json").open("x", encoding="utf8") as f:
        json.dump(data, f, default=lambda obj: obj.isoformat())
        f.flush()
        os.fsync(f.fileno())


def restore(rt, p, path):
    data = json.loads((path / "synthetic.json").read_bytes())
    assert data["label"] == p["label"]
    state = data["pms"]
    state["time"] = datetime.fromisoformat(state["time"]) + timedelta(minutes=15)
    if state["stay"]["checked_in_at"]:
        state["stay"]["checked_in_at"] = datetime.fromisoformat(state["stay"]["checked_in_at"])
    # Do not call Trial.__init__: that would provision a new drill.
    s = Site(rt, path, data["profile"], provision=False)
    s.restore(state)
    assert current(s) == data["refs"] and s.counts() == data["counts"]
    s.res.key_count = 1
    if p["restart"] == "login":
        s.f.session.sid = "SYN-CHANGED"
    if p["restart"] == "storage":
        # Model a different empty private volume. Keep the original DB untouched.
        s.f.get_site_path = lambda parent, leaf: str(path / "empty-volume" / leaf)
    t = Trial.__new__(Trial)
    t.plan, t.case, t.site = p, p["case"], s
    t.saved, t.trace, t.before, t.result = data["posts"], [], data["before"], None
    return t


def recovery_checks(t, path):
    name, s = t.plan["restart"], t.site
    data = json.loads((path / "synthetic.json").read_bytes())
    if name == "storage":
        assert not (path / "empty-volume").exists()
        s.f.get_site_path = lambda parent, leaf: str(path / leaf)
    assert current(s) == data["refs"]
    full = name not in {"saved", "unreached", "expired"}
    looked = name in {"accepted", "unknown", "found"}
    read = name in {"found", "written", "matched"}
    c = s.counts()
    assert s.res.saves == int(name != "unreached") and t.saved == 1
    assert c.get("claim", 0) == c.get("submit", 0) == int(full)
    assert c.get("lookup", 0) == int(looked)
    assert c.get("readback", 0) == c.get("readback_match", 0) == int(read)
    assert data["refs"][-1] == int(read)
    if name == "login":
        assert t.trace[-1]["reply"].get("status") == 403
    if name in ("login", "storage", "matched", "expired", "saved", "unreached"):
        assert c == data["counts"]
    assert not any(e["method"] == SAVE or e["body"].get("action") in
                   {"preview", "reserve", "read", "submit"} for e in t.trace)
    return {"posts": t.saved, "saves": s.res.saves, "synthetic": c, "last": s.audit()[-1][1]}


def summary(t, path):
    assert not t.site.lab.calls
    if t.plan.get("escapeStopped"):
        # In the uncorrected full reservation screen, the outer sheet has also
        # gone away. Count only what reached the ledger before the unexpected exit.
        s = t.site
        c = s.counts()
        assert s.res.saves == t.saved == 1 and c["arrival"] == 1 and not c.get("lookup")
        complete = t.plan["label"] == "detail-escape_match"
        submitted = complete or t.plan["label"] == "detail-escape_pending"
        assert c.get("claim", 0) == c.get("submit", 0) == int(submitted)
        assert c.get("readback", 0) == c.get("readback_match", 0) == int(complete)
        r = {"posts": t.saved, "saves": s.res.saves, "synthetic": c, "last": s.audit()[-1][1]}
    else:
        r = recovery_checks(t, path) if t.plan.get("restart") else t.verify()
    c = r["synthetic"]
    return {"arrivalPosts": r["posts"], "documentSaves": r["saves"], "claim": c.get("claim", 0),
            "simulatedSubmit": c.get("submit", 0), "lookup": c.get("lookup", 0),
            "readback": c.get("readback", 0), "matched": c.get("readback_match", 0),
            "lastAuditPhase": r["last"], "physical": 0}


def worker(build, scratch, variant, label, mode):
    assert __debug__ and mode in ("begin", "resume")
    p, = [row for row in groups()[variant] if row["label"] == label]
    prior = variant == "prior"
    rt = Runtime(build / ("prior" if prior else "flow"), prior)
    folder = scratch / variant / label
    assert folder.resolve().is_relative_to(scratch)
    if mode == "resume":
        assert variant == "restart"
        t = restore(rt, p, folder)
    else:
        assert not folder.exists()
        t = Trial(rt, folder, p)
    print(json.dumps({"hello": label, "mode": mode}), flush=True)
    for line in sys.stdin:
        assert len(line) < 13000
        req = json.loads(line)
        cmd = req["cmd"]
        if cmd == "call":
            method, params = req["method"], req["params"]
            assert method in {SAVE, DRILL, BOARD, DRAWER, DETAIL, FLOW} and type(params) is dict
            reply = t.request(method, params)
        elif cmd == "row":
            reply = {"name": RES, "guest_name": "SYNTHETIC", "room": ROOM,
                     "status": t.site.res.status, "check_in_date": t.site.res.check_in_date,
                     "check_out_date": t.site.res.check_out_date, "nights": 1,
                     "source": "Desk", "booking_type": "Individual", "adults": 1}
        elif cmd == "checkpoint":
            assert mode == "begin" and variant == "restart"
            checkpoint(t, folder)
            reply = {"persisted": True}
        elif cmd == "finish":
            assert (variant == "restart") == (mode == "resume")
            if variant == "baseline" and label.startswith("detail-escape_"):
                t.plan["escapeStopped"] = True
            reply = summary(t, folder)
        else:
            raise ValueError("Unexpected synthetic command")
        print(json.dumps(reply, ensure_ascii=True, separators=(",", ":")), flush=True)
        if cmd in ("checkpoint", "finish"):
            return
    raise RuntimeError("Browser stopped before final verification")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    worker(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), *sys.argv[3:])
