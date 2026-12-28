"""Isolate the public settings validator from the hook registry. All storage is in memory."""
from __future__ import annotations
import ast,builtins,hashlib,json,sys
from pathlib import Path
from types import SimpleNamespace as T
from dataclasses import dataclass, replace
from abc import ABC, abstractmethod
from dataclasses import field
@dataclass(frozen=True)
class Select:
    key:str
    label:str
    type:str
    default:str
    store:str="kv"
    hint:str=""
    options:tuple=()
    options_source:str=""
    min:float|None=None
    max:float|None=None
    unit:str=""
from lab import checked

class Denied(Exception):
    pass
class Base:
    pass
class Manual(Base):
    key='manual'
class Stub(Base):
    key='tongxin'
    def issue_key(self,request):
        raise AssertionError('The settings check must not call this')

def body(src,names,ns):
    tree=ast.parse(src)
    fns=[x for x in tree.body if isinstance(x,ast.FunctionDef) and x.name in names]
    assert set(names)=={x.name for x in fns}
    for fn in fns: fn.decorator_list=[]
    exec(compile(ast.Module(body=fns,type_ignores=[]),'settings-functions','exec'),ns)
    return tree

def run(root,digests=None):
    s=checked(root,'kamra/settings.py',digests)
    doors=checked(root,'kamra/door_lock.py',digests)
    hooks=ast.parse(checked(root,'kamra/hooks.py',digests))
    registry,=[ast.literal_eval(n.value) for n in hooks.body if isinstance(n,ast.Assign)
               and isinstance(n.targets[0],ast.Name) and n.targets[0].id=='kamra_door_lock_adapters']
    assert registry['manual']=='kamra.door_lock.ManualAdapter'
    if digests:
        assert registry.get('tongxin')=='kamra.door_lock.TongxinReviewAdapter'
    else:
        assert 'tongxin' not in registry
    path_to_hook=registry.get('tongxin','fixture.adapter')
    active=True
    authorized=True
    replace_hook=False
    values={}
    writes=[]
    logs=[]
    key='door_lock_adapter'
    hotel='SYN-P'
    def expect(p):
        if p!=hotel: raise Denied('Scope')
    def fail(msg,*a,**kw):raise Denied(msg)
    def write(p,k,v):
        expect(p)
        assert k==key
        writes.append(v)
        values[k]=v
    def load(path):
        assert path==path_to_hook
        if not digests:return Stub
        if replace_hook:return type('Substitute',(ns['TongxinReviewAdapter'],),{})
        return ns['TongxinReviewAdapter']
    def event(action,*args,**kw):
        assert action=='settings_changed'
        logs.append(action)
    mods={'dataclasses':T(replace=replace),'kamra.savings':T(log_action=event), 'kamra.settings':T(), 'kamra.door_lock':T()}
    rules={k:getattr(builtins,k) for k in ('dict','str','int','float','bool','list','tuple','set','getattr','isinstance','issubclass','type','Exception')}
    rules['__import__']=lambda name,*a,**kw:mods[name]
    f=T(throw=fail,get_attr=load,PermissionError=Denied,db=T(exists=lambda t,p:t=='Property' and p==hotel),
        get_roles=lambda:['Hotel Admin'] if authorized else ['No access'],
        get_hooks=lambda n:{'tongxin':[path_to_hook]} if active and n=='kamra_door_lock_adapters' else {},
        log_error=lambda **kw:fail('bad adapter'))
    ns=dict(__builtins__=rules,frappe=f,_=lambda s:s,ADMIN=('System Manager',),json=json,
            P='property',clear_cache=expect,assert_property_access=expect,write_kv=write,
            _kv_values=lambda p:values,PROPERTY_DEFAULTS={},_BUILTIN={'manual':Manual},
            ManualAdapter=Manual,DoorLockAdapter=Base,DEFAULT_ADAPTER='manual')
    if digests:
        selected_types={'KeyRequest','KeyResult','DoorLockAdapter','ManualAdapter','TongxinReviewAdapter'}
        types=[x for x in ast.parse(doors).body if isinstance(x,ast.ClassDef) and x.name in selected_types]
        assert {x.name for x in types}==selected_types
        cls_ns={'__name__':__name__,'ABC':ABC,'abstractmethod':abstractmethod,'dataclass':dataclass,'field':field}
        exec(compile(ast.Module(body=types,type_ignores=[]),'reviewed-types','exec'),cls_ns)
        ns.update({k:cls_ns[k] for k in selected_types})
        ns['_BUILTIN']={'manual':ns['ManualAdapter']}
        mods['kamra.door_lock'].TongxinReviewAdapter=ns['TongxinReviewAdapter']
    body(doors,{'registered_adapters','get_adapter'},ns)
    mods['kamra.door_lock'].registered_adapters=ns['registered_adapters']
    names={'_spec_json','_validate','_default','_coerce','get_setting','save_settings','can_edit','_roles'}
    if digests:names.add('_door_lock_spec')
    tree=body(s,names,ns)
    mods['kamra.settings'].get_setting=ns['get_setting']
    calls=[c for c in ast.walk(tree) if isinstance(c,ast.Call) and isinstance(c.func,ast.Name)
           and c.func.id=='S' and c.args and isinstance(c.args[0],ast.Constant) and c.args[0].value==key]
    assert len(calls)==1
    c=calls[0]
    attr={kw.arg:ast.literal_eval(kw.value) for kw in c.keywords}
    args=list(map(ast.literal_eval,c.args))
    spec=Select(*args,**attr)
    owners=[c for c in ast.walk(tree) if isinstance(c,ast.Call) and isinstance(c.func,ast.Name)
            and c.func.id=='Module' and calls[0] in ast.walk(c)]
    assert len(owners)==1
    m=owners[0]
    mod=T(id=ast.literal_eval(m.args[0]),title=ast.literal_eval(m.args[1]),
          editors=ast.literal_eval(next(k.value for k in m.keywords if k.arg=='editors')))
    assert mod.id=='front-desk' and 'Hotel Admin' in mod.editors
    ns.update(BY_ID={mod.id:mod}, SETTINGS={key:(mod,spec)},_values=lambda p,m:{key:ns['get_setting'](p,key)})
    def options():return ns['_spec_json'](spec,hotel)['options']
    def save(v,p=hotel):
        try:
            return 'ok' if ns['save_settings'](p,mod.id,{key:v})['ok'] else 'failed'
        except Denied as e:return str(e)
    def selected():return ns['get_adapter'](hotel).key
    registered=ns['registered_adapters']()
    assert registered['tongxin']==(ns['TongxinReviewAdapter'] if digests else Stub) and selected()=='manual'
    result=dict(registered=sorted(registered),options=options(),selectedBefore=selected(),
                spec=ns['_spec_json'](spec,hotel),page=mod.id,editors=list(mod.editors))
    before=len(writes)
    rejected=save('tongxin')
    result.update(save=rejected,writes=len(writes)-before,selectedAfter=selected())
    if not digests:
        assert result['options']==['manual'] and 'pick one of manual' in rejected and not writes and not logs
        # Existing non-default setting supplied only as an independent read fixture, never written.
        values[key]='tongxin'
        assert selected()=='tongxin'
        result['existingValueSelects']=selected()
        active=False
        assert selected()=='manual'
        result['whenHookUnavailable']=selected()
    else:
        assert 'offline review only' in result['spec']['hint']
        assert result['options']==['manual','tongxin'] and rejected=='ok'
        assert writes==['tongxin'] and logs==['settings_changed'] and selected()=='tongxin'
        review=ns['get_adapter'](hotel)
        req=ns['KeyRequest'](property=hotel,reservation='SYN-R',room='SYN-ROOM',room_number='101',
                            valid_from='2026-12-28 15:00:00',valid_to='2026-12-29 11:00:00')
        assert not review.health(hotel)['ok'] and not review.supports_revoke
        for response in (review.issue_key(req),review.revoke_keys(hotel,'SYN-R','SYN-ROOM')):
            assert response.ok is False and not response.manual and not response.key_ids
        assert 'SYN-' not in review.issue_key(req).message
        result.update(reviewOnly=True,writesToDevice=0)
        active=False
        assert selected()=='tongxin' and options()==['manual']
        assert 'pick one of manual' in save('tongxin') and len(writes)==1
        result['whenHookUnavailable']=selected()
        active=True
        replace_hook=True
        assert ns['registered_adapters']()['tongxin'] is not ns['TongxinReviewAdapter']
        assert options()==['manual'] and 'pick one of manual' in save('tongxin') and len(writes)==1
        assert selected()=='tongxin' and not ns['get_adapter'](hotel).issue_key(req).ok
        result['replacedHookDenied']=True
        replace_hook=False
        assert options()==['manual','tongxin']
    active=True
    authorized=False
    before=len(writes)
    assert 'role' in save('tongxin') and len(writes)==before
    authorized=True
    assert save('tongxin','Not scoped')=='Scope' and len(writes)==before
    assert 'pick one' in save('other') and len(writes)==before
    assert save('manual')=='ok' and selected()=='manual'
    result.update(roleScopeOtherRejected=True,manualControl=True,deviceCalls=0)
    # A settings outage is not the same as a property using the default.
    def storage_unavailable(p):
        raise RuntimeError('synthetic settings unavailable')
    ns['_kv_values']=storage_unavailable
    if digests:
        try:selected()
        except Denied as error:assert 'configuration' in str(error)
        else:raise AssertionError('storage failure masked as manual')
        result['readError']='held'
    else:
        assert selected()=='manual'
        result['readError']='manual'
    return result
if __name__=='__main__':
    digests=json.loads(Path(sys.argv[2]).read_text('utf8')) if len(sys.argv)>2 else None
    result=run(Path(sys.argv[1]),digests)
    print(json.dumps(result,indent=2))
