"""Build replay fixtures from the same request handler that handles the live, no-network browser suite."""
from __future__ import annotations
import json
from pathlib import Path
import sys
from datetime import timedelta
from fixture import Runtime, Site, RES, ROOM, PROP, Refused

DRILL="kamra.tongxin_review.act"
SAVE="kamra.api.check_in"
DETAIL="kamra.api.reservation_detail"
BOARD="kamra.rooms.rooms_board"
DRAWER="kamra.rooms.room_detail"
FLOW="kamra.checkin.checkin_flow"
ACTIONS={"inspect","preview","reserve","read","submit","lookup","readback"}
STATES={"inspect":"ready","preview":"preview","reserve":"reserved","read":"read","submit":"written",
        "lookup":"written","readback":"sample_match"}
SCENES=[
    "match","denied","offline","no_scope","empty_scope","not_sent","accepted","timeout",
    "timeout_then_written","wrong_room","wrong_card","wrong_start","wrong_end","wrong_op","wrong_request",
    "wrong_write","readback_timeout","missing_evidence","unrelated_result","no_login","no_reservation",
    "changed_binding","no_card","save_lost","save_no_reply","submit_lost","submit_network_first",
    "readback_lost","late_response","role_changed","session_changed","reservation_changed","time_expired",
    "same_name_reentry","disabled","manual","cross_entry","bad_payload","submit_csrf",
    "no_proof","expired","long_lookup","readback_delayed","service_unavailable","submit_stale",
    "no_ack_reopen","save_close","return_pending","return_read","return_match","reopen_expired",
    "escape_pending","escape_lost","escape_match","escape_busy",
]
FAKES=set(SCENES[:23]) | {"no_proof","expired"}


def plan(entry, case, prior=False):
    assert entry in ("detail","room") and case in SCENES
    if case.startswith("escape_"):
        linked={"escape_pending":"return_pending","escape_lost":"save_close",
                "escape_match":"return_match","escape_busy":"return_read"}
        p=plan(entry,linked[case],prior)
        p.update(label=entry+"-"+case, escape=case!="escape_busy", busy_escape=case=="escape_busy")
        return p
    p={"label":entry+"-"+case,"entry":entry,"case":case,"prior":prior,"steps":[]}
    steps=p["steps"]
    def add(action,expect):
        steps.append([action,expect])
    if prior or case in ("manual","disabled","save_no_reply"):
        return p
    if case=="no_ack_reopen":
        add("close","unconfirmed")
        add("reopen","unresolved")
        return p
    if case=="save_close":add("close","idle")
    if case=="save_lost":add("other","idle")
    add("inspect","ready")
    if case in ("denied","offline","no_login","expired","no_proof"):
        add("preview","blocked")
        return p
    add("preview","preview")
    if case=="no_reservation":
        add("reserve","blocked")
        return p
    add("reserve","reserved")
    if case=="no_card":
        add("read","blocked")
        return p
    add("read","read")
    if case=="reopen_expired":
        add("other","idle")
        add("inspect","blocked")
        return p
    if case=="return_read":
        add("close","idle")
        add("inspect","read")
    if case=="cross_entry":
        add("other","idle")
        add("inspect","read")
    if case in {"no_scope","empty_scope","changed_binding","missing_evidence","unrelated_result",
                "time_expired","not_sent"}:
        add("submit","not_sent" if case=="not_sent" else "blocked")
        return p
    if case in ("session_changed","role_changed","reservation_changed","same_name_reentry"):
        add("submit","uncertain")
        add("other","only_hold" if case=="role_changed" else "idle")
        if case=="same_name_reentry":
            add("inspect","closed")
        return p
    if case=="return_pending":
        add("submit","pending")
        add("close","idle")
        add("inspect","pending")
        add("lookup","pending")
        return p
    if case in ("accepted","timeout","timeout_then_written","long_lookup"):
        add("submit","pending")
        add("other","idle")
        add("inspect","pending")
        add("lookup","written" if case in {"timeout_then_written","long_lookup"} else "pending")
        if case not in {"timeout_then_written","long_lookup"}:
            return p
    elif case in ("submit_network_first","submit_csrf"):
        add("submit","uncertain")
        add("other","idle")
        add("inspect","uncertain")
        return p
    elif case in ("submit_lost","bad_payload","late_response","service_unavailable","submit_stale"):
        add("submit","unmounted" if case=="late_response" else "uncertain")
        add("other","idle")
        add("inspect","written")
    else:
        add("submit","written")
    if case=="readback_lost":
        add("readback","uncertain")
        add("other","idle")
        add("inspect","sample_match")
    else:
        add("readback", "blocked" if case.startswith("wrong_") or case=="readback_timeout" else "sample_match")
    if case=="return_match":
        add("close","idle")
        add("inspect","sample_match")
    if case in ("match","timeout_then_written"):
        add("other","idle")
        add("inspect","sample_match")
    return p


def open_calls(entry):
    return [(DETAIL,{"reservation":RES})] if entry=="detail" else [(BOARD,{"property":PROP}),(DRAWER,{"room":ROOM})]


class Trial:
    def __init__(self, rt, path, plan):
        self.plan=plan
        self.case=case=plan["case"]
        profile=case if case in FAKES else ("timeout_then_written" if case=="long_lookup" else "match")
        if case=="return_pending":profile="timeout"
        self.site=Site(rt, path, profile, enabled=case not in ("disabled","manual"),
                       adapter="manual" if case=="manual" else "tongxin")
        # Model a saved registration from an older front desk, including the manual control.
        self.site.res.key_count=1
        self.trace=[]
        self.saved=0
        self.result=None
        self.before=None

    def request(self,method,body):
        case,s=self.case,self.site
        action=body.get("action") if method==DRILL else None
        assert method in {DRILL,SAVE,BOARD,DRAWER,DETAIL,FLOW}
        if method==DRILL:assert action in ACTIONS
        record={"method":method,"body":body}
        self.trace.append(record)
        if action=="submit":
            if case=="time_expired":s.lab.time+=timedelta(seconds=120)
            if case=="session_changed":s.f.session.sid="SYN-NEW-LOGIN"
            if case=="role_changed":s.permissions.remove("guided_check_in")
            if case=="reservation_changed":s.res.check_out_date="2026-12-31"
            if case=="same_name_reentry":
                s.reverse()
                s.current_room.housekeeping_status="Ready"
                s.check_in() # authorized synthetic control, separate from browser requests
        if case=="reopen_expired" and action=="inspect" and self.before is not None:
            s.lab.time+=timedelta(seconds=120)
        if (action=="lookup" and case=="long_lookup") or (action=="readback" and case=="readback_delayed"):
            s.lab.time+=timedelta(minutes=15)
        if method==SAVE:self.saved+=1
        if (action=="submit" and case in {"submit_network_first","submit_csrf"}) or (method==SAVE and case in {"save_no_reply","no_ack_reopen"}):
            reply={"status":400,"csrf":True} if case=="submit_csrf" else {"lost":True}
        else:
            try:
                old_step=self.before.get("step_ref") if self.before else None
                out=s.dispatch(method,body)
                if action:
                    assert out["simulation"] is True and out["reservation"]==RES
                    if self.before and self.before.get("operation"):
                        assert out.get("operation")==self.before["operation"]
                    self.before=out
                reply={"message":out}
                if method==SAVE and case in {"save_lost","save_close"} and self.saved==1:
                    reply={"lost":True}
                if action=="submit":
                    if case=="submit_lost":reply={"lost":True}
                    elif case=="submit_stale":reply={"message":{**out,"step_ref":old_step}}
                    elif case=="service_unavailable":reply={"status":503}
                    elif case=="bad_payload":reply={"message":{**out,"reservation":"SYN-OTHER"}}
                    elif case=="late_response":reply["late"]=True
                if action=="readback" and case=="readback_lost":reply={"lost":True}
            except (Refused,ValueError):
                reply={"status":403}
        record["reply"]=reply
        if action:
            counts=s.counts()
            record["events"]=[counts.get(k,0) for k in ("submit","lookup","readback")]
        return reply

    def build(self):
        p=self.plan
        entry=p["entry"]
        def open_entry():
            for m,params in open_calls(entry):self.request(m,params)
        open_entry()
        self.request(FLOW,{"reservation":RES})
        self.request(SAVE,{"reservation":RES})
        if self.case in ("save_lost","save_no_reply","no_ack_reopen","save_close"):
            if p["prior"]:self.request(SAVE,{"reservation":RES})
            self.request(FLOW,{"reservation":RES})
        for act,want in p["steps"]:
            if act=="close":
                open_entry()
                continue
            if act=="reopen":
                self.request(FLOW,{"reservation":RES})
                continue
            if act=="other":
                entry="room" if entry=="detail" else "detail"
                open_entry()
                continue
            body={"reservation":RES,"action":act}
            if act!="inspect":
                body.update(operation=self.before["operation"],step_ref=self.before["step_ref"],
                            confirmed=act in ("reserve","submit"))
            reply=self.request(DRILL,body)
            if want not in ("uncertain","unmounted"):
                assert reply.get("message",{}).get("state")==want,(p["label"],act,want,reply)
        return {**p,"trace":self.trace}

    def verify(self):
        counts=self.site.counts()
        case=self.case
        prior=self.plan["prior"]
        sent=counts.get("submit",0)
        assert sent<=1 and counts.get("claim",0)<=1
        assert len(self.site.lab.calls)==0
        assert self.saved==1+int(prior and case in ("save_lost","save_no_reply")),self.plan
        assert self.site.res.saves==(0 if case in {"save_no_reply","no_ack_reopen"} else 1+2*int(case=="same_name_reentry"))  # one reversal save plus the new arrival
        expected=set(("save_lost","match","timeout_then_written","accepted","timeout","not_sent","wrong_room","wrong_card",
                      "wrong_start","wrong_end","wrong_op","wrong_request","wrong_write","readback_timeout",
                      "missing_evidence","unrelated_result","submit_lost","readback_lost","bad_payload",
                      "cross_entry","late_response","long_lookup","readback_delayed","service_unavailable","submit_stale",
                      "save_close","return_pending","return_read","return_match"))
        assert sent==int(case in expected and not prior),(case,counts)
        assert counts.get("lookup",0)==int(case in ("timeout_then_written","accepted","timeout","long_lookup","return_pending") and not prior)
        assert counts.get("readback_match",0)==int(case in ("match","timeout_then_written","submit_lost",
                "readback_lost","bad_payload","cross_entry","late_response","save_lost","long_lookup",
                "readback_delayed","service_unavailable","submit_stale","save_close","return_read","return_match") and not prior)
        steps=[(e["method"],e["body"].get("action")) for e in self.trace]
        assert len([x for m,x in steps if x=="submit"])<=1
        return {"name":self.plan["label"],"posts":self.saved,"saves":self.site.res.saves,"calls":steps,
                "synthetic":counts,"last":self.site.audit()[-1][1] if self.site.audit() else "off",
                "physical":0}
