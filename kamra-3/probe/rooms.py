"""In-memory dependency doubles for the pinned rooms board and single room functions."""
from __future__ import annotations
from pathlib import Path
from types import SimpleNamespace as NS
from datetime import date
import json, ast, sys, copy
from lab import Lab,review,checked,PIN
class Row(dict):
    __getattr__=dict.__getitem__

def room_reader(root,digests,lab):
    funcs={'_surname','_user_names','_room_or_404','rooms_board','room_detail'}
    source=checked(root,'kamra/rooms.py',digests)
    functions=[f for f in ast.parse(source).body if isinstance(f,ast.FunctionDef) and f.name in funcs]
    assert {f.name for f in functions}==funcs
    for f in functions:f.decorator_list=[]
    def scoped(h):
        assert h=='SYN-P'
    def room():
        return Row(name='SYN-ROOM',room_number='101',property='SYN-P',room_type='SYN-TYPE',
                   floor='1',housekeeping_status='Ready',notes=None,
                   occupancy_status='Occupied' if lab.res.status=='Checked In' else 'Vacant')
    def values(table,name,fields,as_dict):
        assert as_dict
        if table=='Room':
            assert name=='SYN-ROOM'
            return room()
        assert table=='Room Type' and name=='SYN-TYPE'
        return Row(name='SYN-TYPE',room_type_name='Test')
    def records(table,filters,fields,**kw):
        if 'property' in filters:scoped(filters['property'])
        if table=='Room':return [room()]
        if table=='Room Type':return [Row(name='SYN-TYPE',room_type_name='Test')]
        if table in ('Room Block','Housekeeping Task','Room Type Media'):return []
        assert table=='Reservation' and filters['room'] in ('SYN-ROOM',('is','set'))
        assert filters['status'] in ('Confirmed','Checked In')
        if lab.res.status != filters['status']:return []
        if 'check_in_date' in filters:
            today=date(2026,12,28)
            assert filters['check_in_date'] in (today,('>=',today))
        return [Row({k:lab.res.get(k) for k in fields})]
    roles=dict(desk=True,money=False,supervise=False,block=False)
    ns=dict(lab.ns)
    ns['__builtins__']=dict(ns['__builtins__'],sorted=sorted)
    ns.update(_permissions=lambda:roles.copy(),assert_property_access=scoped,
              frappe=NS(db=NS(get_value=values),get_all=records),nowdate=lambda:'2026-12-28',
              getdate=lambda x:x if isinstance(x,date) else date.fromisoformat(x),
              requires_inspection=lambda p:False, floors_for=lambda p:[])
    exec(compile(ast.Module(body=functions,type_ignores=[]),'kamra/rooms.py','exec'),ns)
    def read(desk=True):
        roles['desk']=desk
        before=lab.snapshot()
        board=ns['rooms_board']('SYN-P')
        detail=ns['room_detail']('SYN-ROOM')
        assert before==lab.snapshot()
        assert board['rooms'][0]['room_number']==detail['room']['room_number']=='101'
        if lab.res.status=='Confirmed':
            assert not detail['stay'] and detail['next_arrival']['name']=='SYN-R'
            assert board['rooms'][0]['arrival']['reservation']=='SYN-R'
        else:
            assert detail['stay']['name']=='SYN-R' and not detail['next_arrival']
            assert board['rooms'][0]['stay']['reservation']=='SYN-R'
            if not desk: assert 'tongxin_pending' not in detail['stay']
        return {'board':board,'room':detail}
    return read

def generate(root,manifest=None):
    digests=json.loads(manifest.read_text('utf8')) if manifest else None
    reviewed=review(root,digests)
    for name,kind,count in [('plain','denied',0),('negative','denied',1),('timeout','timeout',1),
                            ('lost-reply','accepted',1),('manual','manual',1)]:
        lab=Lab(reviewed,kind)
        if count and (not digests or kind=='manual'):lab.invoke('issue_keys')
        elif count:
            lab.res.key_count=1
            lab.records['keys']={'state':'done','by':'SYN-DESK'}
        rooms=room_reader(root,digests,lab)
        pre=rooms()
        flow=lab.read('checkin_flow')
        result=lab.invoke('check_in')
        assert len(lab.calls)==int(not digests and kind!='manual' and count)
        post=rooms()
        assert bool(post['room']['stay'].get('tongxin_pending'))==bool(digests and kind!='manual')
        assert rooms(False)['room']['can']['desk']==False
        assert rooms()==post
        detail=lab.read('reservation_detail')
        reflow=lab.read('checkin_flow')
        assert detail['name']==post['room']['stay']['name']==flow['reservation']['name']
        assert detail['status']==reflow['reservation']['status']=='Checked In'
        assert detail['room_number']==flow['room']['room_number']=='101' and lab.res.saves==1
        assert detail['check_in_date']==post['room']['stay']['check_in_date']
        assert detail['check_out_date']==post['room']['stay']['check_out_date']
        yield dict(name=name,kind=kind,count=count,pre=pre,flow=flow,result=result,post=post,
                   reflow=reflow,reopened=detail,callbacks=len(lab.calls),realIO=0,saves=1)
if __name__=='__main__':
    out,root=map(Path,sys.argv[1:3])
    items=list(generate(root,Path(sys.argv[3]) if len(sys.argv)>3 else None))
    with (out/'fixtures.json').open('x',encoding='utf8',newline='') as f:
        json.dump(dict(version=PIN['sha'],board=True,cases=items),f,separators=(',',':'))
    print('Verified room data and read-only reentry in',len(items),'scenarios')
