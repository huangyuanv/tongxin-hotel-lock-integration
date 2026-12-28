"""Capture replay data from the pinned Kamra function bodies in a synthetic lab."""
import json
import sys
from pathlib import Path
from datetime import timedelta
from lab import Lab, review, PIN

def cases(reviewed, adapter=None):
    spec = [
        ('no-count', 'denied', 0),
        ('rejected', 'denied', 1),
        ('no-message', 'empty', 1),
        ('timeout', 'timeout', 1),
        ('unknown', 'unknown', 1),
        ('accepted', 'accepted', 1),
        ('two-keys', 'denied', 2),
        ('manual', 'manual', 1),
        ('lost-reply', 'accepted', 1),
        ('backfill-open', 'unknown', 1),
        ('backfill-confirm', 'denied', 1),
        ('re-register', 'denied', 1),
        ('register-after', 'denied', 0),
    ]
    for name, kind, count in spec:
        backfill = name.startswith('backfill')
        lab = Lab(reviewed, kind, backfill=backfill, adapter=adapter if kind!='manual' else None)
        if count:
            registered = lab.invoke('issue_keys',count)
            assert registered['keys']['count'] == count
            assert registered['key_result'] is None or kind=='manual'
        assert not lab.calls and not lab.res.saves
        before = lab.read('reservation_detail')
        flow = lab.read('checkin_flow')
        assert before['status']=='Confirmed' and before['actions']['can_check_in']
        assert bool(flow['pending_backfill']) is backfill
        result = lab.invoke('check_in')
        assert result['ok'] and lab.res.saves==1
        initial = int(bool(count) and kind!='manual')
        assert len(lab.calls)==initial
        if not initial:
            assert 'keys' not in result
        elif adapter is None:
            assert result['keys']['ok'] == (kind=='accepted')
            assert bool(lab.errors) == (kind=='timeout')
        else:
            assert not result['keys']['ok'] and not lab.errors
        reopened = lab.read('reservation_detail')
        assert reopened['status']=='Checked In' and not reopened['actions']['can_check_in']
        assert bool(reopened['checkin_backfill']) is backfill
        reflow = lab.read('checkin_flow')
        assert len(lab.calls)==initial
        extra = None
        lab.time += timedelta(minutes=5)
        if name in ('re-register','register-after'):
            second = lab.invoke('issue_keys',1)
            extra = second['key_result']
            assert not extra['ok']
            assert next(i for i in second['steps'] if i['step_key']=='keys')['state']=='done'
        if name=='backfill-confirm':
            assert kind=='denied'  # Never re-submit a possibly successful or unknown attempt.
            extra = lab.invoke('check_in')
            assert extra['ok'] and not extra['keys']['ok']
        assert len(lab.calls)==initial + int(extra is not None)
        assert lab.res.saves==1+int(name=='backfill-confirm')
        if len(lab.calls)>1:
            assert lab.calls[0]['start'] != lab.calls[1]['start']
        yield dict(name=name,kind=kind,count=count,before=before,flow=flow,result=result,
                   reopened=reopened,reflow=reflow,extra=extra,
                   metrics=dict(preRegistration=0,onCheckIn=initial,detailOnly=0,flowOnly=0,
                                afterExplicitAction=len(lab.calls)-initial,callWindows=lab.calls,
                                saves=lab.res.saves,exceptions=len(lab.errors),realIO=0))

def write(root,out,adapter=None):
    all_cases = list(cases(review(root),adapter))
    fixture = {'version':PIN['sha'],'cases':all_cases}
    with (out/'fixtures.json').open('x',encoding='utf8',newline='') as target:
        json.dump(fixture,target,ensure_ascii=False,separators=(',',':'))
    with (out/'backend.json').open('x',encoding='utf8',newline='') as target:
        json.dump({r['name']:dict(**r['metrics'],keys=r['result'].get('keys')) for r in all_cases},
                  target,ensure_ascii=False,indent=2)
    print('Verified',len(all_cases),'isolated server scenarios')

if __name__=='__main__':
    write(Path(sys.argv[1]),Path(sys.argv[2]))
