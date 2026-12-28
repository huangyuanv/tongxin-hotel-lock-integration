"""Pinned Kamra functions with an in-memory Frappe boundary. No network or device API."""
from __future__ import annotations
import ast
from collections.abc import Set
import copy
from datetime import datetime, timedelta
from functools import wraps, lru_cache
import hashlib
import inspect
import json
from pathlib import Path
import sqlite3
import sys
from types import MethodType, ModuleType, SimpleNamespace as NS
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
BASE = HERE.parent
sys.path.insert(0, str(BASE / "probe"))
from lab import Lab, review, checked, PIN
from rooms import room_reader

RES = "SYN-R"
PERSON = "SYN-DESK"
ROOM = "SYN-ROOM"
PROP = "SYN-P"
SCOPE = "synthetic.local"
CHECKS = json.loads((HERE / "checks/inputs.json").read_text("utf8"))
assert CHECKS["sha"] == PIN["sha"]


class Refused(Exception):
    pass


def read_pinned(root, name, changes):
    file = root / name
    raw = file.read_bytes()
    if name in changes:
        assert hashlib.sha256(raw).hexdigest() == changes[name], name
    else:
        assert CHECKS["files"][name] == [hashlib.sha1(b"blob %d\0" % len(raw) + raw).hexdigest(), len(raw)], name
    return raw.decode("utf8")


def definitions(tree, names, namespace, kind="isolated"):
    body = [r for r in tree.body if isinstance(r, (ast.ClassDef, ast.FunctionDef)) and r.name in names]
    assert set(names)=={r.name for r in body}
    for r in body:
        r.decorator_list=[]
    exec(compile(ast.Module(body=body,type_ignores=[]),kind,"exec"),namespace)


class Callbacks(list):
    def add(self, fn):
        self.append(fn)

    def commit(self):
        while self:
            self.pop(0)()


class Runtime:
    def __init__(self, root, prior=False):
        self.root = Path(root).resolve()
        self.prior = prior
        source = BASE / "changes.json" if prior else HERE / "checks/result.json"
        self.changes = json.loads(source.read_text("utf8"))
        self.reviewed = review(self.root, self.changes)
        auth = self.source("kamra/authz.py")
        self.auth = ast.parse(auth)
        document = ast.parse(self.source("kamra/kamra/doctype/reservation/reservation.py"))
        self.document, = [d for d in document.body if isinstance(d, ast.ClassDef) and d.name == "Reservation"]
        self.api = ast.parse(self.source("kamra/api.py"))
        self.hooks = self.source("kamra/hooks.py")
        if not prior:
            assert self.hooks.count('"kamra.tongxin_review.observe"') == 2
            self.core = self.source("kamra/tongxin_drill.py")
            self.gateway = self.source("kamra/tongxin_review.py")

    def source(self, name):
        return read_pinned(self.root,name,self.changes)


class Site:
    """Single synthetic stay. SQLite is real. Frappe storage, people and clock are fixtures."""

    def __init__(self, runtime, folder, case="match", *, enabled=True, adapter="tongxin", provision=True):
        self.runtime = runtime
        self.path = Path(folder).resolve()
        self.path.mkdir(parents=True,exist_ok=True)
        self.case = case
        self.permissions = {"check_in_out","guided_check_in"}
        self.roles = ["Front Desk"]
        self.hotels = {PROP}
        self.employee_active = 1
        self.occupants = [RES]
        self.zone = "Asia/Shanghai"
        self.hotel_zone = self.zone
        self.checkout = "11:00"
        self.raw_zone = "Asia/Shanghai"
        self.raw_checkout = timedelta(hours=11)
        self.log = []
        self.registered = True
        self.rollback = False
        self.current_room = NS(name=ROOM, property=PROP, room_number="101", occupancy_status="Vacant",
                               housekeeping_status="Ready")
        self.lab = lab = Lab(runtime.reviewed, "denied" if adapter != "manual" else "manual")
        lab.selected = lab.adapter.key = adapter
        lab.adapter.supports_revoke = False
        self.res = r = lab.res
        r.checked_in_at = None
        r.actual_check_in = None
        r.checked_in_by = None
        r.is_day_use = 0
        r.flags = {}
        self.previous = self.saved = self._record()
        self.config = {"mode":"isolated-synthetic-101","site":SCOPE,"staff":PERSON,
                       "property":PROP,"room":ROOM,"reservation":RES,"case":case}
        self.f = f = lab.ns["frappe"]
        f.conf = {"kamra_tongxin_drill":self.config} if enabled else {}
        f.session.sid = "SYNTHETIC-SESSION-ONLY"
        f.local=NS(site=SCOPE)
        f._=lambda text:text
        f.PermissionError=Refused
        f.get_roles=lambda:list(self.roles)
        f.has_permission=lambda doc,kind,ignore_share_permissions=False:(
            doc=="Reservation" and kind in self.permissions and ignore_share_permissions is True)
        f.get_site_path=lambda parent, leaf:str(self.path / leaf) if parent=="private" else None
        f.whitelist=self._whitelist
        def throw(message,*args,**kwargs):
            raise Refused(str(message))
        f.throw=throw
        f.get_all=self._get_all
        f.db.after_commit=Callbacks()
        f.db.get_single_value=lambda table,key:"Asia/Shanghai" if self.zone=="Asia/Shanghai" else self.zone
        f.db.exists=lambda table,filters:False
        self._old_get=f.db.get_value
        self._old_set=f.db.set_value
        f.db.get_value=self._get
        f.db.set_value=self._set
        self._import=lab.ns["__builtins__"]["__import__"]
        self._import("kamra.ledger").transfer_advances_to_guest=lambda ref:None
        self.modules={"kamra":ModuleType("kamra"),"frappe":f,
                      "frappe.utils":NS(now_datetime=lambda:lab.time),
                      "kamra.authz":ModuleType("kamra.authz"),
                      "kamra.settings":NS(get_setting=self._settings),
                      "kamra.folio":NS(open_folio=lambda doc:None),
                      "kamra.deposit":NS(held_on=lambda key:False)}
        auth=vars(self.modules["kamra.authz"])
        auth.update(frappe=f,wraps=wraps,inspect=inspect,json=json,Set=Set,
                    restricted_properties=lambda:self.hotels, IT_ADMIN={"System Manager"},
                    perm_roles=lambda *a:{"Front Desk"},require_cashier_pin=lambda *a:None)
        auth["SCOPED_ARGS"],=[ast.literal_eval(n.value) for n in runtime.auth.body
                             if isinstance(n,ast.Assign) and getattr(n.targets[0],"id",None)=="SCOPED_ARGS"]
        assert auth["SCOPED_ARGS"]["reservation"][0]=="Reservation"
        definitions(runtime.auth,{"is_agent_identity","assert_property_access","require_perm","_values",
                                  "_enforce_property_scope","PermRoles"},auth)
        if not runtime.prior:
            core=ModuleType("kamra.tongxin_drill")
            self.modules[core.__name__]=core
            self.core=core
            self.app=ModuleType("kamra.tongxin_review")
            self.modules[self.app.__name__]=self.app
            with patch.dict(sys.modules,self.modules):
                exec(compile(runtime.core,"kamra/tongxin_drill.py","exec"),vars(core))
                exec(compile(runtime.gateway,"kamra/tongxin_review.py","exec"),vars(self.app))
            assert getattr(self.app.act,"methods",None)==["POST"]
            assert self.app.act._kamra_perm==("Reservation","guided_check_in")
            assert self.app.act.__wrapped__._kamra_perm==("Reservation","check_in_out")
            assert not hasattr(self.app.provision,"methods")
        lab.ns["__builtins__"].update(any=any,all=all,next=next,
                                     __import__=lambda k,*a,**kw:self.modules[k] if k in self.modules else self._import(k))
        lab.ns["getdate"]=lambda value:str(value)[:10]
        definitions(runtime.document,{"on_update","_occupied_rooms","handle_check_in"},lab.ns)
        definitions(runtime.api,{"_reverse_check_in_blocker","reverse_check_in","_revoke_stay_keys"},lab.ns)
        r.get_doc_before_save=lambda:self.previous
        r.db_set=self._set_doc
        r.save=self._save
        r.log_action=lambda code,**kwargs:None
        for key in ("_occupied_rooms","handle_check_in","on_update"):
            setattr(r,key,MethodType(lab.ns[key],r))
        self._room=room_reader(runtime.root,self._digests(runtime),lab)
        if provision and enabled and not runtime.prior:
            self.provision()

    @staticmethod
    def _digests(runtime):
        return runtime.changes

    @staticmethod
    def _whitelist(methods):
        def mark(fn):
            fn.methods=methods
            return fn
        return mark

    def _get_all(self, table, **kw):
        if table=="Folio":
            return []
        assert table=="Reservation" and kw["filters"]=={"room":ROOM,"status":"Checked In"}
        assert kw["pluck"]=="name" and kw["limit"]==2
        return self.occupants[:]

    def _record(self):
        return {k:self.res.get(k) for k in ("property","name","room","status","checked_in_at",
                                           "check_in_date","check_out_date","is_day_use")}

    def _get(self, table, name, fields, **kw):
        if table=="Property" and fields==["timezone","checkout_time"]:
            assert name==PROP and kw.get("as_dict") is True
            return NS(timezone=self.raw_zone,checkout_time=self.raw_checkout)
        if table=="User":
            assert fields=="enabled"
            return self.employee_active
        if table=="Reservation" and fields=="property":
            return self.res.property if name==RES else "SYN-DIFFERENT"
        if isinstance(fields,list) and table in {"Room","Reservation"}:
            assert kw.get("as_dict") and kw.get("for_update")
            d=self.res if table=="Reservation" else self.current_room
            return NS(**{k:getattr(d,k) for k in fields}) if d.name==name else None
        if table=="Room" and fields=="housekeeping_status":
            return self.current_room.housekeeping_status
        return self._old_get(table,name,fields,**kw)

    def _set(self, table, name, field, *args, **kw):
        if table=="Room":
            assert name==ROOM
            vars(self.current_room).update(field if isinstance(field,dict) else {field:args[0]})
            return
        self._old_set(table,name,field,*args,**kw)

    def _settings(self, hotel, key, *args):
        assert hotel==PROP
        return {"timezone":self.hotel_zone,"checkout_time":self.checkout,"door_lock_adapter":self.lab.selected}[key]

    def _set_doc(self, changes, update_modified=False):
        assert not update_modified and set(changes)=={"checked_in_at","actual_check_in","checked_in_by"}
        vars(self.res).update(changes)
        self.saved=self._record()

    def _save(self, **kw):
        self.previous=NS(**self.saved)
        self.previous.get=lambda k:getattr(self.previous,k,None)
        self.res.on_update()
        if not self.runtime.prior:
            self.app.observe(self.res,"on_update")
        self.res.saves+=1
        self.saved=self._record()

    def provision(self):
        self.f.session.user="Administrator"
        try:
            assert self.app.provision()=={"simulation":True,"armed":True}
        finally:
            self.f.session.user=PERSON

    def audit(self):
        paths=list(self.path.glob("*.sqlite3"))
        if not paths:
            return []
        assert len(paths)==1
        db=sqlite3.connect(paths[0].as_uri()+"?mode=ro",uri=True)
        try:
            return [tuple(x) for x in db.execute("SELECT event,phase FROM audit ORDER BY n")]
        finally:
            db.close()

    def counts(self):
        from collections import Counter
        return dict(Counter(k for k,_ in self.audit()))

    def dispatch(self,method,params):
        assert isinstance(params,dict)
        self.log.append((method,params.get("action")))
        if method=="kamra.tongxin_review.act" and not self.runtime.prior:
            assert not (set(params)-{"action","reservation","step_ref","operation","confirmed"})
            return self.app.act(**params)
        if method=="kamra.rooms.rooms_board":
            assert params=={"property":PROP}
            return self._room()["board"]
        if method=="kamra.rooms.room_detail":
            assert params=={"room":ROOM}
            return self._room()["room"]
        assert params=={"reservation":RES},params
        if method in ("kamra.api.reservation_detail","kamra.checkin.checkin_flow"):
            return self.lab.read(method.split(".")[-1])
        if method=="kamra.api.check_in":
            before=self.snapshot()
            out=self.lab.invoke("check_in")
            if self.rollback:
                self.f.db.after_commit.clear()
                self.restore(before)
                raise Refused("Synthetic rollback")
            self.f.db.after_commit.commit()
            return out
        raise AssertionError(method)

    def snapshot(self):
        return {"stay":self._record(),"room":vars(self.current_room).copy(),"saves":self.res.saves,
                "records":copy.deepcopy(self.lab.records),"time":self.lab.time}

    def restore(self, state):
        self.saved=state["stay"].copy()
        vars(self.res).update(self.saved)
        self.res.saves=state["saves"]
        self.lab.records=copy.deepcopy(state["records"])
        vars(self.current_room).update(state["room"])
        self.lab.time=state["time"]

    def check_in(self):
        return self.dispatch("kamra.api.check_in",{"reservation":RES})

    def reverse(self):
        out=self.lab.invoke("reverse_check_in","Synthetic same-day reversal")
        self.f.db.after_commit.commit()
        assert out["status"]=="Confirmed" and self.res.checked_in_at is None
        assert self.current_room.occupancy_status=="Vacant"
        return out

    def act(self, action="inspect", view=None, confirmed=False):
        data={"reservation":RES,"action":action}
        if view is not None:
            data.update(operation=view["operation"],step_ref=view["step_ref"],confirmed=confirmed)
        return self.dispatch("kamra.tongxin_review.act",data)
