"""Execute the added evaluation and its upstream registration neighbor under local mocked Bench dependencies, using original definitions."""
import sys,ast,json
from abc import ABC,abstractmethod
from dataclasses import dataclass,field
from types import ModuleType, SimpleNamespace as NS
from pathlib import Path
from unittest.mock import patch
from fixture import Site, Runtime, checked

class FrappeDict(dict):
    __getattr__=dict.get


def registry(tree):
    # Check that the full upstream sequence stays intact. Do not call execute().
    execute, = [node for node in tree.body
                if isinstance(node, ast.FunctionDef) and node.name == "execute"]
    tests, = [node.elts for node in ast.walk(execute) if isinstance(node, (ast.List, ast.Tuple))
              and any(getattr(e, "id", "") == "t_cloud_plan_module_lock" for e in node.elts)]
    return [node.id for node in tests]


def run(source, folder, original):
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
    for k in ['door_lock','settings','checkin','sop','ledger','api']:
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
        # Only run version-pinned pure plan checks against a local configuration.
        f.conf = {}
        f.local = NS(conf=f.conf)
        f.whitelist = lambda: lambda fn: fn
        api = define("api", ks.api, {"_plan_module_names", "plan_modules", "plan_lock"})
        for key in ("ALL_MODULES", "OPT_IN_MODULES", "CLOUD_ACCOUNT_URL"):
            value, = [n.value for n in api.body if isinstance(n, ast.Assign)
                      and getattr(n.targets[0], "id", None) == key]
            setattr(ks.api, key, ast.literal_eval(value))

        tree = define("scripts/eval_harness", h, {"check", "t_tongxin_review", "t_cloud_plan_module_lock"})
        before = registry(ast.parse(checked(original, "kamra/scripts/eval_harness.py")))
        after = registry(tree)
        assert before.count("t_cloud_plan_module_lock") == 1 and "t_tongxin_review" not in before
        assert after.count("t_tongxin_review") == 1
        assert [k for k in after if k != "t_tongxin_review"] == before
        h.t_tongxin_review()
        h.t_cloud_plan_module_lock()
        assert len(checkpoints) == 2 and len(h.RESULTS) == 2 and all(r[1] is True for r in h.RESULTS)
        assert not f.conf and not site.audit() and not site.lab.calls
        return {"checks": 2, "mockedHost": True, "deviceRequests": 0,
                "upstreamRegistrations": len(before), "patchedRegistrations": len(after)}
