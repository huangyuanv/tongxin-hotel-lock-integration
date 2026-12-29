"""Generate a fresh, offline-only comparison outside a Kamra tree. Never runs the app."""
from __future__ import annotations
import argparse, hashlib, json, os, shutil, subprocess as sp, sys
from pathlib import Path

BASE = Path(__file__).resolve().parent
PROBE = BASE/'probe'
sys.path.insert(0,str(PROBE))
import lab
import fixtures
import aligned
import rooms
import check_settings
import preflight
import test_simulation

def guard(ok, message):
    if not ok:
        raise ValueError(message)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def write(p, value):
    with p.open('x',encoding='utf8',newline='') as f:
        json.dump(value,f,ensure_ascii=False,indent=2)
        f.write('\n')

def copy_inputs(source, target):
    for name, (sha, size) in lab.PIN['files'].items():
        local=(source/name).resolve()
        guard(local.is_relative_to(source), 'Invalid source path')
        raw=local.read_bytes()
        if len(raw)!=size:
            raw=raw.replace(b'\r\n',b'\n')
        guard(len(raw)==size and hashlib.sha1(b'blob %d\0'%size+raw).hexdigest()==sha,
              'Version or customization differs: '+name+'. Stop; use the matching public baseline.')
        dest=target/name
        dest.parent.mkdir(parents=True,exist_ok=True)
        with dest.open('xb') as f:f.write(raw)

def apply(root,reverse=False):
    command=['git','-c','core.autocrlf=false','apply','--whitespace=error']
    if reverse: command.append('--reverse')
    # Do not let an enclosing checkout change git apply's path prefix.
    env={k:v for k,v in os.environ.items() if k not in ('GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE')}
    env['GIT_CEILING_DIRECTORIES']=str(root.parent)
    for args in (['--check'],[]):
        sp.run([*command,*args,str(BASE/'offline.patch')],cwd=root,env=env,check=True,timeout=45)

def equal(a,b,files):
    for f in files:guard((a/f).read_bytes()==(b/f).read_bytes(),'File mismatch: '+f)

def generate(source,out,modules=None,node='node',css=None):
    if not __debug__:raise RuntimeError('Enable Python assertions')
    meta=json.loads((BASE/'manifest.json').read_text('utf8'))
    changes=meta['changedFiles']
    guard(meta['upstream']==lab.PIN['sha'],'Pin mismatch')
    guard(changes==json.loads((BASE/'changes.json').read_text('utf8')),'File list mismatch')
    guard(digest((BASE/'offline.patch').read_bytes())==meta['patchSha256'],'Patch mismatch')
    guard(set(changes).issubset(lab.PIN['files']),'Unverified input')
    guard(not out.is_relative_to(source),'Choose an output folder outside the source tree')
    guard(not out.exists(),'Choose an unused output directory')
    guard(preflight.inspect(source)['compatible'], 'Reference differs. Review preflight.py output before using a patch.')
    out.mkdir(parents=True)
    before=out/'original'
    after=out/'guard'
    copy_inputs(source,before)
    shutil.copytree(before,after)
    apply(after)
    for py in (after/'kamra').rglob('*.py'):
        compile(py.read_bytes(),py.name,'exec')
    for name,h in changes.items():
        guard(digest((after/name).read_bytes())==h,'Unexpected patched file: '+name)
    equal(before,after,set(lab.PIN['files'])-set(changes))
    reverse=out/'rollback'
    shutil.copytree(after,reverse)
    apply(reverse,True)
    equal(before,reverse,lab.PIN['files'])
    # Read only the pinned function definitions. No imports from the target application.
    for key in ('old','same','new','room-old','room-new','settings-old','settings-new'):
        (out/key).mkdir()
    fixtures.write(before,out/'old')
    shutil.copyfile(out/'old/fixtures.json',out/'same/fixtures.json')
    aligned.write(before,after,BASE/'changes.json',out/'new')
    original=json.loads((out/'old/backend.json').read_text('utf8'))
    protected=json.loads((out/'new/backend.json').read_text('utf8'))
    assert len(original)==len(protected['cases'])==13 and len(protected['controls'])==12
    assert all(v['saves']==1 and v['callbacks']==0 for v in protected['cases'].values())
    assert original['re-register']['afterExplicitAction']==original['backfill-confirm']['afterExplicitAction']==1
    assert (out/'same/fixtures.json').read_bytes()==(out/'old/fixtures.json').read_bytes()
    stats={'version':lab.PIN['sha'],'patch':meta['patchSha256'],'changed':len(changes),
           'rollbackFiles':len(lab.PIN['files']),'serverRows':len(original),
           'controls':protected['controls'],'roomCallbacks':{},'settings':{},
           'physicalIO':0,'scope':'synthetic functions only; user interface requires separate replay'}
    for suffix, root, variant in [('old',before,None),('new',after,changes)]:
        data=list(rooms.generate(root,BASE/'changes.json' if variant else None))
        assert len(data)==5
        stats['roomCallbacks'][suffix]={r['name']:r['callbacks'] for r in data}
        write(out/('room-'+suffix)/'fixtures.json',dict(version=lab.PIN['sha'],board=True,cases=data))
        model=check_settings.run(root,variant)
        stats['settings'][suffix]={k:model[k] for k in ('options','writes','save','selectedAfter','readError')}
        write(out/('settings-'+suffix)/'fixtures.json',dict(version=lab.PIN['sha'],settings=True,cases=[],result=model))
    # Match the simulator's immutable stay anchor to the actual room/detail fixtures.
    fake=json.loads((BASE/'sample.json').read_text('utf8'))
    stay=fake['stay']
    assert fake['fixture']=='synthetic-101-only'
    for key in ('room-old','room-new'):
        sample=json.loads((out/key/'fixtures.json').read_text('utf8'))['cases']
        for item in sample:
            r=item['reopened']
            b=item['post']['room']['room']
            assert (r['property'],r['name'],r['status'])==(stay['property'],stay['reservation'],stay['status'])
            assert (b['name'],b['room_number'],b['occupancy_status'])==(stay['roomRef'],stay['roomNumber'],stay['occupancy'])
            assert r['check_in_date']==stay['validFrom'][:10] and r['check_out_date']==stay['validTo'][:10]
    model=test_simulation.verify(out/'simulation')
    stats.update(simulatedCases=model['cases'],classificationChecks=model['classificationChecks'],
                 additionalOperations=model['additionalOperations'],checkedRoomRows=2*len(sample))
    write(out/'server-report.json',stats)
    print('PASS. Pinned inputs, patch and reverse, settings, stays and room board. No service or hardware I/O.')
    if not modules:return
    guard(modules.name=='node_modules' and modules.is_dir(),'Supply an existing locked frontend node_modules directory.')
    env=dict(os.environ,KAMRA_ESBUILD=str(modules/'esbuild'),KAMRA_NODE_MODULES=str(modules))
    for key in ('old','same','new','room-old','room-new','settings-old','settings-new'):
        folder=out/key
        new=key=='same' or key.endswith('new')
        if css:shutil.copyfile(css,folder/'app.css')
        else:(folder/'app.css').write_text('body{font:15px/1.55 system-ui;color:#173347}button{padding:6px}svg{width:18px;height:18px}',encoding='utf8')
        sp.run([node,str(PROBE/'build.cjs'),str(after if new else before),str(folder),'guarded' if new else 'baseline'],
               env=env,check=True,cwd=BASE,timeout=90,stdout=sp.DEVNULL)
        print('Open '+key+'/index.html in a local test browser to run the UI checks.')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('source',type=Path,help='fresh public v2.8.16 tree')
    p.add_argument('output',type=Path,help='new local scratch folder')
    p.add_argument('--modules',type=Path,help='existing node_modules for the pinned frontend')
    p.add_argument('--node',default='node')
    p.add_argument('--css',type=Path,help='optional locally built Kamra CSS for layout reproduction')
    a=p.parse_args()
    generate(a.source.resolve(),a.output.resolve(),a.modules.resolve() if a.modules else None,a.node,
             a.css.resolve() if a.css else None)
