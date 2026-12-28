"""Local same-version stop conditions. No persistent production state or device I/O."""
import copy,json,sys
from pathlib import Path
from lab import Lab,review,PIN
from fixtures import cases

def denied(lab,method,part):
    before = lab.snapshot(),copy.deepcopy(vars(lab.res))
    try:
        lab.invoke(method)
    except ValueError as e:
        assert part in str(e),str(e)
    else: raise AssertionError('Unexpectedly allowed '+method)
    assert (lab.snapshot(),vars(lab.res))==before,method

def fixtures(upstream, guarded):
    original=list(cases(upstream))
    for src in original:
        name=src['name']
        is_manual=src['kind']=='manual'
        lab=Lab(guarded,src['kind'],backfill=name.startswith('backfill'))
        if is_manual:
            reg=lab.invoke('issue_keys')
            assert reg['key_result']['ok'] is True and reg['key_result']['manual'] is True
        else:
            # Start with a saved stay *as inherited* from the original version.
            # No fake success is added to a patched API response.
            denied(lab,'issue_keys','not verified')
            if src['count']:
                lab.res.key_count=src['count']
                lab.records['keys']=copy.deepcopy(src['flow']['records']['keys'])
        before=lab.read('reservation_detail')
        flow=lab.read('checkin_flow')
        assert not before['tongxin_pending']
        key=next(v for v in flow['steps'] if v['step_key']=='keys')
        assert flow['keys']['count']==src['count']
        assert key['state']==('done' if is_manual else 'todo')
        if not is_manual:
            assert key['facts_ok']==0 and 'issued.' not in key['tip']
        result=lab.invoke('check_in')
        assert result['ok'] and lab.res.saves==1
        reopened=lab.read('reservation_detail')
        reflow=lab.read('checkin_flow')
        assert reopened['status']=='Checked In' and reflow['reservation']['status']=='Checked In'
        assert reopened['tongxin_pending']==(not is_manual)
        if is_manual:
            assert 'keys' not in result
        else:
            assert result['keys']['ok'] is False and not result['keys']['manual']
            assert not any(word in result['keys']['message'] for word in ['encoder','key(s) issued'])
            denied(lab,'check_in','Do not repeat')
            denied(lab,'issue_keys','not verified')
        assert lab.res.saves==1 and not lab.errors and not lab.calls
        yield dict(name=name,kind=src['kind'],count=src['count'],before=before,flow=flow,
                   result=result,reopened=reopened,reflow=reflow,extra=None,
                   metrics=dict(saves=lab.res.saves,callbacks=0,realIO=0,
                                preAndPostRegistrationHeld=not is_manual,repeatHeld=not is_manual))

def controls(upstream,guarded):
    log=[]
    for kind in ('manual','denied','accepted','timeout','unknown'):
        snapshots=[]
        for engine in (upstream,guarded):
            lab=Lab(engine,kind)
            lab.selected=lab.adapter.key='manual' if kind=='manual' else 'other'
            saved=lab.invoke('issue_keys')
            stayed=lab.invoke('check_in')
            after=lab.invoke('issue_keys')
            detail=lab.read('reservation_detail')
            assert not detail.pop('tongxin_pending',False)
            snapshots.append((saved,stayed,after,detail,lab.snapshot(),lab.calls))
        assert snapshots[0]==snapshots[1],kind
        log.append('unchanged-'+kind)
    lab=Lab(guarded,'unknown')
    # Even if the vendor hook fails to load, its configured key must not fall through to manual.
    lab.adapter.key='manual'
    assert lab.read('checkin_flow')['keys']['manual'] is False
    denied(lab,'issue_keys','not verified')
    assert lab.invoke('check_in')['keys']['manual'] is False and not lab.calls
    log.append('missing-hook')
    lab=Lab(guarded,'denied')
    for state in ('Checked In','Cancelled','Checked Out','Held','Waitlist'):
        lab.res.status=state
        denied(lab,'check_in','Do not repeat')
        log.append('closed-'+state)
    lab=Lab(guarded,'unknown')
    lab.res.key_count=1
    lab.res.key_cards='SYNTHETIC-LEGACY-ONLY'
    report=lab.read('checkin_flow')
    assert 'SYNTHETIC-LEGACY-ONLY' not in json.dumps(report)
    log.append('no-legacy-card-field')
    return log

def write(root,variant,hash_file,out):
    up=review(root)
    guarded=review(variant,json.loads(hash_file.read_text('utf8')))
    items=list(fixtures(up,guarded))
    checked=controls(up,guarded)
    with (out/'fixtures.json').open('x',encoding='utf8',newline='') as f:
        json.dump(dict(version=PIN['sha'],aligned=True,cases=items),f,ensure_ascii=False,separators=(',',':'))
    with (out/'backend.json').open('x',encoding='utf8',newline='') as f:
        json.dump(dict(controls=checked,cases={r['name']:r['metrics'] for r in items}),f,indent=2)
    print('Verified',len(items),'same-version fixture rows and',len(checked),'additional controls')
if __name__=='__main__':
    write(*(Path(p) for p in sys.argv[1:]))
