"""Service invariants for the integrated drill. No live site, vendor, credentials or hardware."""
from __future__ import annotations
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading
from unittest.mock import patch
from fixture import Runtime, Site, Refused, RES, ROOM, PERSON, PROP

ORDER = ["preview", "reserve", "read", "submit", "readback"]


def advance(s, to="read"):
    s.check_in()
    view = s.act()
    assert view["state"] == "ready" and view["operation"] == ""
    for action in ORDER:
        if view["state"] == to:
            break
        view = s.act(action, view, action in ("reserve", "submit"))
    assert view["state"] == to
    return view


def must_stop(fn):
    try:
        fn()
    except Refused:
        return
    raise AssertionError("Expected explicit refusal")


def stored(s):
    desk = s.app._desk(s.config)
    with desk._db() as db:
        return desk._slot(db), db.execute("SELECT count(*) FROM synthetic_card").fetchone()[0]


def reconnect(rt, path, case="match"):
    # Stand in for reopening the same committed PMS snapshot. The drill DB is not reconstructed.
    s = Site(rt, path, case, provision=False)
    state = s.snapshot()
    state["stay"].update(status="Checked In", checked_in_at=state["time"])
    state["room"]["occupancy_status"] = "Occupied"
    state["saves"] = 1
    s.restore(state)
    return s


def child(src, folder, stage):
    # Only a freshly created, deliberately invoked synthetic child can stop here.
    assert stage in ("claim", "evidence")
    assert (folder / "synthetic-child-only").read_text("ascii") == stage
    s = reconnect(Runtime(src), folder)
    ref = s.act()
    assert ref["state"] == "read"
    snapshot, visits = s.app._snapshot, []
    def boundary(*args):
        visits.append(len(visits))
        if len(visits) == (2 if stage == "claim" else 3):
            slot, cards = stored(s)
            assert slot["phase"] == "in_flight" and slot["request"]
            assert cards == int(stage == "evidence")
            os._exit(81 if stage == "claim" else 82)
        return snapshot(*args)
    with patch.object(s.app, "_snapshot", boundary):
        s.act("submit", ref, True)
    raise AssertionError("Child failed to stop at the selected durable boundary")


def crash(rt, path, stage):
    s = Site(rt, path)
    old = advance(s)
    (path / "synthetic-child-only").write_text(stage, encoding="ascii")
    p = subprocess.run([sys.executable, "-B", "-X", "utf8", str(Path(__file__).resolve()),
                        "--child", str(rt.root), str(path), stage], timeout=40)
    assert p.returncode == (81 if stage == "claim" else 82), p.returncode
    fresh = reconnect(rt, path)
    current = fresh.act()
    item, count = stored(fresh)
    assert current["state"] == "in_flight" and current["operation"] == old["operation"]
    assert count == int(stage == "evidence")
    must_stop(lambda: fresh.act("submit", old, True))
    must_stop(lambda: fresh.act("submit", current, True))
    fresh.lab.time += timedelta(minutes=10)
    outcome = fresh.act("lookup", current)
    assert outcome["state"] == ("pending" if stage == "claim" else "written")
    if stage == "evidence":
        outcome = fresh.act("readback", outcome)
        assert outcome["state"] == "sample_match"
    final = reconnect(rt, path)
    final.lab.time = fresh.lab.time
    assert final.act() == outcome
    must_stop(lambda: final.act("submit", old, True))
    last, final_count = stored(final)
    assert (last["op"], last["request"], final_count) == (item["op"], item["request"], count)
    calls = final.counts()
    assert calls["lookup"] == calls["claim"] == 1 and calls.get("submit", 0) == count
    return {"exitAfter":stage, "claims":1, "submits":count, "lookups":1, "last":outcome["state"]}


def race(rt, path, action, n=8):
    s = Site(rt, path)
    phase = {"preview":"ready", "reserve":"preview", "read":"reserved", "submit":"read", "readback":"written"}
    view = advance(s, phase[action])
    barrier = threading.Barrier(n)
    # Independent SQLite connections, same authorized user and stale browser snapshot.
    def call(_):
        barrier.wait(timeout=12)
        try:
            return s.act(action, view, action in ("reserve", "submit"))["state"]
        except Refused:
            return "refused"
    with ThreadPoolExecutor(max_workers=n) as pool:
        responses = list(pool.map(call, range(n)))
    assert responses.count("refused") == n - 1
    expected = {"preview":"preview", "reserve":"reserved", "read":"read", "submit":"written",
                "readback":"sample_match"}[action]
    assert responses.count(expected) == 1
    assert s.counts()[action] == 1 and s.counts().get("submit", 0) <= 1
    assert s.act()["state"] == expected
    return {"action":action, "requests":n, "accepted":1, "refused":n-1}


def change(s, key):
    if key == "no_site":s.f.conf.clear()
    elif key == "other_site":s.f.local.site = "other.invalid"
    elif key == "property_scope":s.hotels.clear()
    elif key == "manual":s.lab.selected = "manual"
    elif key == "guest":s.f.session.user = "Guest"
    elif key == "admin":s.f.session.user = "Administrator"
    elif key == "other_staff":s.f.session.user = "SYN-OTHER"
    elif key == "agent":s.roles.append("Kamra Agent")
    elif key == "automated":s.f.flags.kamra_agent_call = True
    elif key == "replay":s.f.flags.kamra_gate_bypass = True
    elif key == "disabled_staff":s.employee_active = 0
    elif key == "no_sid":s.f.session.sid = ""
    elif key == "rotated_sid":s.f.session.sid = "NEW-SYNTHETIC-SESSION"
    elif key == "wrong_case":s.config["case"] = "timeout"
    elif key == "wrong_mode":s.config["mode"] = "off"
    elif key == "other_reservation":s.config["reservation"] = "SYN-OTHER"
    elif key == "stay_property":s.res.property = "SYN-OTHER"
    elif key == "stay_room":s.res.room = "SYN-OTHER"
    elif key == "stay_state":s.res.status = "Confirmed"
    elif key == "day_use":s.res.is_day_use = 1
    elif key == "new_start":s.res.checked_in_at -= timedelta(seconds=1)
    elif key == "no_start":s.res.checked_in_at = None
    elif key == "new_end":s.res.check_out_date = "2026-12-31"
    elif key == "new_date":s.res.check_in_date = "2026-12-27"
    elif key == "other_unit":s.current_room.room_number = "102"
    elif key == "other_property":s.current_room.property = "SYN-OTHER"
    elif key == "vacant":s.current_room.occupancy_status = "Vacant"
    elif key == "other_occupant":s.occupants = ["SYN-OTHER"]
    elif key == "two_occupants":s.occupants.append("SYN-OTHER")
    elif key == "empty_unit":s.occupants = []
    elif key == "hotel_zone":s.hotel_zone = "UTC"
    elif key == "system_zone":s.zone = "UTC"
    elif key == "missing_zone":s.raw_zone = ""
    elif key == "end_missing":s.raw_checkout = None
    elif key == "end_fallback":s.raw_checkout = "12:00:00"
    elif key == "end_precision":s.raw_checkout = "11:00:59"
    elif key == "end_invalid":s.checkout = "11"
    elif key == "past_end":s.lab.time = datetime(2026, 12, 29, 11)
    elif key == "future_start":s.lab.time -= timedelta(seconds=1)
    elif key in ("check_in_out", "guided_check_in"):s.permissions.remove(key)
    else:raise AssertionError(key)


CHANGES = ("no_site other_site property_scope manual guest admin other_staff agent automated replay "
           "disabled_staff no_sid rotated_sid wrong_case wrong_mode other_reservation stay_property stay_room "
           "stay_state day_use new_start no_start new_end new_date other_unit other_property vacant other_occupant "
           "two_occupants empty_unit hotel_zone system_zone missing_zone end_missing end_fallback end_precision "
           "end_invalid past_end future_start check_in_out guided_check_in").split()


def run(src, dest):
    assert __debug__
    rt = Runtime(src)
    dest.mkdir(parents=True)
    report = {"contexts":[], "binding":[], "scope":[], "rejected":[], "crash":[], "races":[], "lifecycle":[]}
    def fresh(name, *args, **kw):
        path = dest/name
        assert not path.exists()
        return Site(rt, path, *args, **kw)

    for key in CHANGES:
        s = fresh("context-"+key)
        view = advance(s)
        change(s, key)
        must_stop(lambda: s.act("submit", view, True))
        assert not s.counts().get("claim") and not s.counts().get("submit")
        report["contexts"].append(key)
    # Change only one observed signal at a time, without relying on a UI button.
    for action, phase in (("reserve","preview"), ("read","reserved"), ("submit","read"),
                           ("dispatch","read"), ("receipt","read"), ("readback","written"), ("lookup","pending")):
        for key in ("login","issuer","lock","online","permitted","automatic_actions_off"):
            s = fresh(action+"-"+key, "accepted" if phase == "pending" else "match")
            view = advance(s, phase)
            before = s.core.SampleHost.binding
            def altered(host, ctx, step):
                observed = before(host, ctx, step)
                if step == action:
                    observed[key] = None if type(observed[key]) is bool else "SYN-OTHER"
                return observed
            with patch.object(s.core.SampleHost, "binding", altered):
                method = "submit" if action in ("dispatch","receipt") else action
                def perform():
                    return s.act(method, view, method in ("reserve","submit"))
                if action in ("lookup","receipt","readback"):
                    must_stop(perform)
                    assert s.act()["state"] == ("in_flight" if action == "receipt" else phase)
                else:
                    assert perform()["state"] == "blocked"
                counts = s.counts()
                assert counts.get("submit",0) == int(action in ("lookup","receipt","readback"))
                assert counts.get("claim",0) == int(action in ("dispatch","lookup","receipt","readback"))
                assert not counts.get("readback") and not counts.get("lookup")
                report["binding"].append({"step":action,"changed":key,"submits":counts.get("submit",0)})
    for late in (False, True):
        for key in ("operation","card_ref","read_ref","whole_card_allowed"):
            s = fresh("scope-"+str(late)+"-"+key)
            view = advance(s)
            normal = s.core.SampleHost.scope
            calls = []
            def change_scope(host, op, read):
                result = normal(host, op, read)
                calls.append(op)
                if len(calls)==1+int(late):
                    result[key] = 1 if key=="whole_card_allowed" else "SYN-OTHER"
                return result
            with patch.object(s.core.SampleHost, "scope", change_scope):
                assert s.act("submit", view, True)["state"] == "blocked"
            assert len(calls) == 1+int(late)
            assert s.counts().get("claim",0) == int(late) and "submit" not in s.counts()
            report["scope"].append({"afterClaim":late, "changed":key})

    s = fresh("rejections")
    view = advance(s, "ready")
    def refuse(key, fn):
        before = s.audit()
        must_stop(fn)
        assert before == s.audit()
        report["rejected"].append(key)
    refuse("wrong-reservation", lambda:s.app.act("SYN-OTHER","inspect"))
    refuse("inspect-must-be-empty", lambda:s.app.act(RES,"inspect",step_ref=view["step_ref"]))
    refuse("no-reference", lambda:s.act("preview"))
    refuse("no-automatic", lambda:s.act("issue"))
    refuse("no-extra", lambda:s.act("additional"))
    refuse("no-replacement", lambda:s.act("replace"))
    refuse("no-revoke", lambda:s.act("revoke"))
    refuse("wrong-stage", lambda:s.act("submit",view,True))
    for action in ORDER:
        old = view
        checked = action in ("reserve","submit")
        refuse("wrong-consent-"+action,lambda:s.act(action,view,not checked))
        refuse("nonboolean-"+action,lambda:s.act(action,view,1 if checked else 0))
        refuse("forged-step-"+action,lambda:s.act(action,{**view,"step_ref":"0"*32},checked))
        refuse("forged-op-"+action,lambda:s.act(action,{**view,"operation":"SYN-DIFFERENT"},checked))
        view = s.act(action,view,checked)
        assert s.act() == view
        refuse("replay-"+action,lambda:s.act(action,old,checked))
        refuse("repeat-"+action,lambda:s.act(action,view,checked))
        refuse("reregister-"+action,lambda:s.lab.invoke("issue_keys",2))
    assert s.counts()["claim"] == s.counts()["submit"] == s.counts()["readback_match"] == 1
    assert not s.lab.calls
    assert "session" not in view and "card" not in view and "request" not in view
    assert set(view)=={"operation","state","step_ref","start","end","room","reservation","simulation"}
    assert view["start"]=="2026-12-28T15:00:00+08:00" and view["end"]=="2026-12-29T11:00:00+08:00"

    s = fresh("rollback")
    s.rollback = True
    must_stop(s.check_in)
    assert s.res.status=="Confirmed" and s.res.saves==0 and s.audit()==[("armed","armed")]
    must_stop(s.act)
    s.rollback = False
    ready = advance(s,"ready")
    assert ready["state"]=="ready" and s.counts()["arrival"]==1
    report["lifecycle"].append("rollback-then-authorized-arrival")

    s = fresh("missing-ledger", provision=False)
    s.check_in()
    assert not s.app.available(RES)
    must_stop(s.act)
    assert not list(s.path.glob("*.sqlite3"))
    report["lifecycle"].append("request-cannot-provision")
    s = fresh("disabled",enabled=False)
    s.check_in()
    assert not s.app.available(RES)
    must_stop(s.act)
    assert not s.audit()
    report["lifecycle"].append("disabled-by-default")
    s = fresh("owned")
    for label, fn in (("staff-provision",s.app.provision), ("repeat-provision",s.provision)):
        try:
            fn()
        except s.core.Stopped:
            report["lifecycle"].append(label)
        else:
            raise AssertionError(label)
    assert s.audit()==[("armed","armed")]
    for phase in ("ready","preview","reserved","read","pending","written","sample_match"):
        profile = "accepted" if phase=="pending" else "match"
        s = fresh("reverse-"+phase, profile)
        view = advance(s,phase)
        # The clock does not move. Name, room and derived validity are exactly the same.
        initial_start = s.res.checked_in_at
        s.reverse()
        must_stop(s.act)
        s.current_room.housekeeping_status="Ready"
        s.check_in()
        assert s.res.checked_in_at == initial_start
        final = s.act()
        assert final["state"]=="closed" and final["operation"]==view["operation"]
        must_stop(lambda:s.act("preview",final))
        must_stop(lambda:s.act("submit",view,True))
        assert s.counts()["arrival"]==1 and s.counts().get("submit",0)<=1 and not s.lab.calls
        report["lifecycle"].append("reverse-"+phase)
    for event in ("on_trash", "edited_dates", "same_stay"):
        s = fresh(event)
        v = advance(s)
        if event=="on_trash":
            s.app.observe(s.res,"on_trash")
        else:
            s.previous = s._record()
            from types import SimpleNamespace
            s.previous = SimpleNamespace(**s.previous)
            s.previous.get = lambda key:getattr(s.previous,key,None)
            if event=="edited_dates":s.res.check_out_date="2026-12-30"
            else:s.res.key_count=2
            s.app.observe(s.res,"on_update")
        s.f.db.after_commit.commit()
        if event=="edited_dates":s.res.check_out_date="2026-12-29"
        if event=="same_stay":
            assert s.act()==v and not s.counts().get("stay_changed")
        else:
            assert s.act()["state"]=="closed"
            must_stop(lambda:s.act("submit",v,True))
        assert not s.counts().get("submit")
        report["lifecycle"].append(event)
    for mode in ("accepted","timeout","timeout_then_written","match","not_sent"):
        s = fresh("reconnect-"+mode,mode)
        old = advance(s)
        outcome = s.act("submit",old,True)
        again = reconnect(rt,s.path,mode)
        assert again.act()==outcome
        must_stop(lambda:again.act("submit",old,True))
        if mode in ("accepted","timeout","timeout_then_written"):
            result=again.act("lookup",outcome)
            assert result["state"]==("written" if mode=="timeout_then_written" else "pending")
            must_stop(lambda:again.act("lookup",outcome))
        assert again.counts()["claim"]==again.counts()["submit"]==1
        report["lifecycle"].append("reconnect-"+mode)
    for where in ("dispatch","receipt"):
        s = fresh("revoke-"+where)
        v = advance(s)
        saved, calls = s.app._snapshot, []
        def revoke(*args):
            calls.append(1)
            if len(calls)==(2 if where=="dispatch" else 3):
                s.employee_active=0
            return saved(*args)
        with patch.object(s.app,"_snapshot",revoke):
            must_stop(lambda:s.act("submit",v,True))
        assert s.counts()["claim"]==1 and s.counts().get("submit",0)==int(where=="receipt")
        s.employee_active=1
        current=s.act()
        assert current["state"]=="in_flight"
        must_stop(lambda:s.act("submit",v,True))
        assert s.act("lookup",current)["state"]==("pending" if where=="dispatch" else "written")
        report["lifecycle"].append("revoke-"+where)
    for expired in ("preview","reserved","read"):
        s = fresh("inspect-expired-"+expired)
        view = advance(s, expired)
        before = s.audit()
        s.lab.time += timedelta(seconds=120)
        assert s.act()["state"]=="blocked" and before==s.audit()
        action = s.core.ACTIONS[expired]
        assert s.act(action,view,action in ("reserve","submit"))["state"]=="blocked"
        assert not s.counts().get("claim")
        report["lifecycle"].append("expired-"+expired)
    for key, value in (("status","Checked In"), ("room","SYN-DIFFERENT"), ("property","SYN-OTHER")):
        s = fresh("stale-arrival-"+key)
        previous_get = s.f.db.get_value
        def updated(table, name, fields, **kw):
            result = previous_get(table, name, fields, **kw)
            if table=="Reservation" and fields==["status","property","room"]:
                assert kw["for_update"] is True
                setattr(result,key,value)
            return result
        s.f.db.get_value=updated
        must_stop(s.check_in)
        assert not s.res.saves and not s.lab.calls and s.counts()=={"armed":1}
        report["lifecycle"].append("stale-locked-"+key)
    for action in ORDER:
        report["races"].append(race(rt,dest/("race-"+action),action))
    for stage in ("claim","evidence"):
        report["crash"].append(crash(rt,dest/("crash-"+stage),stage))
    return report


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable assertions")
    if len(sys.argv)==5 and sys.argv[1]=="--child":
        child(Path(sys.argv[2]),Path(sys.argv[3]),sys.argv[4])
    elif len(sys.argv)==3:
        report=run(Path(sys.argv[1]),Path(sys.argv[2]))
        print("PASS", {k:len(v) for k,v in report.items()}, report["crash"])
    else:
        raise SystemExit("Usage: service.py FLOW_SOURCE NEW_OUTPUT")
