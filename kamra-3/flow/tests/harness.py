"""Execute only the added single evaluation under local mocked Bench dependencies, using original definitions."""
import sys,ast,json
from abc import ABC,abstractmethod
from dataclasses import dataclass,field
from types import ModuleType, SimpleNamespace as NS
from pathlib import Path
from unittest.mock import patch
from fixture import Site, Runtime, checked

class FrappeDict(dict):
    __getattr__=dict.get


def run(source, folder):
    runtime = Runtime(source)
    site = Site(runtime, folder, enabled=False, provision=False)
    man = runtime.changes
    ks=ModuleType('kamra')
    f=ModuleType('frappe')
    checkpoints=[]
    f.db=NS(savepoint=lambda ref:checkpoints.append(ref),rollback=lambda **kw:checkpoints.append('failed'))
    f.generate_hash=lambda length:'SYNTH000'
    f._dict=FrappeDict
    f._=lambda s:s
    f.throw=lambda msg:(_ for _ in ()).throw(RuntimeError(msg))
    modules={'kamra':ks,'frappe':f}
    for k in ['door_lock','settings','checkin','sop','ledger']:
        m=ModuleType('kamra.'+k)
        modules['kamra.'+k]=m
        setattr(ks,k,m)
    ks.tongxin_review=site.app
    modules["kamra.tongxin_review"]=site.app
    ks.ledger.cent_tol=lambda v,d:v
    with patch.dict(sys.modules,modules):
        def define(path,k,target):
            tree=ast.parse(checked(source,'kamra/'+path+'.py',man))
            selected=[n for n in tree.body if isinstance(n,(ast.ClassDef,ast.FunctionDef)) and n.name in target]
            assert {n.name for n in selected}==target
            ns=vars(k)
            ns.update(_=f._,frappe=f,dataclass=dataclass,field=field,ABC=ABC,
                      abstractmethod=abstractmethod,cint=lambda x:int(x or 0),PROPERTY_DEFAULTS={})
            exec(compile(ast.Module(body=selected,type_ignores=[]),path,'exec'),ns)
            return tree
        define('door_lock',ks.door_lock,{'KeyRequest','KeyResult','DoorLockAdapter','ManualAdapter','TongxinReviewAdapter','get_adapter','registered_adapters'})
        settings=define('settings',ks.settings,{'S','_validate','_default','_door_lock_spec','_spec_json','get_setting'})
        expr,=[n for n in ast.walk(settings) if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=='S' and n.args and getattr(n.args[0],'value',None)=='door_lock_adapter']
        spec=ks.settings.S(*[ast.literal_eval(a) for a in expr.args],**{arg.arg:ast.literal_eval(arg.value) for arg in expr.keywords})
        ks.settings.SETTINGS={'door_lock_adapter':(None,spec)}
        define('checkin',ks.checkin,{'uses_tongxin','_keys','_tongxin_hold','after_check_in'})
        define('sop',ks.sop,{'evaluate_checkin_step'})
        h=ModuleType('kamra.scripts.eval_harness')
        h.RESULTS=[]
        define('scripts/eval_harness',h,{'check','t_tongxin_review'})
        h.t_tongxin_review()
        assert len(checkpoints)==1 and len(h.RESULTS)==1 and h.RESULTS[-1][1] is True
        assert not site.audit() and not site.lab.calls
        return {"checks":1,"mockedHost":True,"deviceRequests":0}
