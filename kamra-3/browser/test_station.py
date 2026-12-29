"""Test the optional snapshot reader against *only* in-memory Kamra records and test SQLite."""
from datetime import timedelta
import json
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import patch

from worker import Runtime, Site, RES, ROOM
from service import advance, must_stop
from station import snapshot


def capture(site, last=None, user="Administrator"):
    def raw():
        return {p.name: p.read_bytes() for p in site.path.glob("*.sqlite3*")}

    before = raw()
    pms = site.snapshot()

    def read(doctype, name, fields, **kwargs):
        assert kwargs == {"as_dict": True}
        assert (doctype, name) in {("Reservation", RES), ("Room", ROOM)}
        source = site.res if name == RES else site.current_room
        return SimpleNamespace(**{key: getattr(source, key) for key in fields})

    with patch.object(site.f.session, "user", user), patch.object(site.f.db, "get_value", read):
        result, key = snapshot(site.f, site.app, last)
    assert before == raw() and pms == site.snapshot()
    assert not any(s in json.dumps(result) for s in ("SYN-", "synthetic.local", "sqlite", "operation", "actor"))
    return result, key


def run(root, out):
    if not __debug__ or out.exists() or out.is_relative_to(root) or out.is_relative_to(Path(__file__).resolve().parents[1]):
        raise ValueError("Use an unused scratch directory outside the inputs and enable assertions")
    rt = Runtime(root / "flow")
    out.mkdir(parents=True)
    tested = []

    def check(label, site, code, **kwargs):
        result, mark = capture(site, **kwargs)
        assert result["check"] == code, (label, result)
        tested.append(label)
        return result, mark

    stop = "STOP_CHECK_TEST_SITE_AND_LEDGER"
    ok = "SNAPSHOT_ONLY"
    initial = Site(rt, out / "basic")
    check("unprivileged", initial, stop, user="SYN-DESK")
    check("notProvisioned", Site(rt, out / "absent", provision=False), "MISSING_LEDGER")
    check("notIsolated", Site(rt, out / "disabled", enabled=False), stop)
    check("armedOnly", initial, "NO_ARRIVAL_YET")
    initial.check_in()
    ready, mark = check("committed", initial, ok)
    assert mark and ready["phase"] == "ready" and ready["events"]["arrival"] == 1
    initial.reverse()
    check("reversed", initial, "STAY_CHANGED", last=mark)
    initial.current_room.housekeeping_status = "Ready"
    initial.check_in()
    check("reentered", initial, "STAY_CHANGED", last=mark)

    # No callback delivery after a successful synthetic commit. PMS state must not be
    # treated as an active ledger, even if a private file is present.
    failed = Site(rt, out / "missed")
    with patch.object(failed.f.db.after_commit, "commit", failed.f.db.after_commit.clear):
        failed.check_in()
    assert failed.res.saves == 1 and failed.res.status == "Checked In"
    check("missingCallback", failed, "NO_COMMITTED_ARRIVAL_IN_LEDGER")
    must_stop(failed.act)
    assert failed.counts() == {"armed": 1}

    for case in ("accepted", "timeout", "timeout_then_written", "match"):
        s = Site(rt, out / case, case)
        state = advance(s)
        pending = s.act("submit", state, True)
        a, token = check(case, s, ok)
        assert token and a["phase"] == pending["state"] and a["events"]["submit"] == 1
        restored = Site(rt, s.path, case, provision=False)
        restored.restore(s.snapshot())
        restored.lab.time += timedelta(minutes=15)
        b, after = check(case+"Reopen", restored, ok, last=token)
        assert b["sameSnapshot"] and after == token
        if pending["state"] == "pending":
            restored.act("lookup", pending)
        else:
            restored.act("readback", pending)
        c, changed = check(case+"Advance", restored, "STATE_CHANGED", last=token)
        assert changed != token and not c["sameSnapshot"] and c["events"]["submit"] == 1
    s = Site(rt, out / "other")
    advance(s)
    check("badComparison", s, stop, last="bad")
    s.current_room.room_number = "102"
    check("otherRoom", s, stop)
    s.current_room.room_number = "101"
    s.res.check_out_date = "2027-01-01"
    check("otherEnd", s, stop)

    bad = Site(rt, out / "corrupt", provision=False)
    bad.app._desk(bad.config).path.write_bytes(b"synthetic invalid file")
    check("unreadable", bad, stop)
    print("PASS", len(tested), "read-only snapshot controls; committed PMS + missed hook stayed blocked.")
    (out / "checks.json").write_text(json.dumps(tested, indent=2)+"\n", encoding="utf8")


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
