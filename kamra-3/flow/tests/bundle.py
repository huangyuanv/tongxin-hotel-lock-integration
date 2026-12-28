"""Create static review pages without network, browser storage or an application server."""
from pathlib import Path
import json
import shutil
import subprocess
from trials import Runtime, Trial, SCENES, plan

HERE = Path(__file__).resolve().parent

STANDALONE_CSS = """/* Standalone test skin, used only when the application stylesheet is not supplied. */
*{box-sizing:border-box}
body{margin:0;background:#f4f6f5;color:#172723;font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif}
button,input,select,textarea{font:inherit;max-width:100%;border-radius:7px;border:1px solid #d1dad6;background:white;color:inherit;padding:7px 10px}
button{cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px}
button:disabled{opacity:.55;cursor:default}
h1,h2,h3,p{margin:0 0 .55em}
h1{font-size:22px} h2{font-size:18px} h3{font-size:16px}
svg{vertical-align:middle;width:18px;height:18px;flex-shrink:0}
a{color:#155646}
.flex{display:flex;flex-wrap:wrap;gap:8px}
.flex-col{flex-direction:column;flex-wrap:nowrap}
.flex-1{flex:1;min-width:0}
.items-center{align-items:center}
.items-start{align-items:flex-start}
.justify-between{justify-content:space-between}
.ms-auto{margin-inline-start:auto}
.min-w-0{min-width:0}
.overflow-x-auto{overflow-x:auto}
.overflow-y-auto{overflow-y:auto}
.rounded-xl,.rounded-lg{border-radius:12px}
.border{border:1px solid #dbe2df}
.bg-white{background:white}
.bg-zinc-50{background:#f2f5f4}
.p-4,.p-5,.p-6{padding:16px}
.px-3,.px-4{padding-inline:12px}
.py-2,.py-3{padding-block:9px}
.mt-3,.my-3{margin-top:12px}
.mb-4,.my-3{margin-bottom:12px}
.text-xs{font-size:12px}
.font-semibold{font-weight:600}
.break-all{overflow-wrap:anywhere;word-break:break-all}
.block{display:block}
[role=dialog]{position:fixed;inset:0;z-index:100;display:flex;justify-content:flex-end;background:#17272360}
[role=dialog]>div:first-child{position:absolute;inset:0}
[role=dialog]>div:last-child{position:relative;width:min(820px,100%);min-width:0;max-height:100%;display:flex;flex-direction:column;flex-wrap:nowrap;background:white;gap:0;box-shadow:0 5px 15px #112d2720}
[role=dialog]>div:last-child>div{flex:0 0 auto;padding:14px 20px;border-bottom:1px solid #e6e9e7}
[role=dialog]>div:last-child>div.overflow-y-auto{flex:1 1 auto;overflow-y:auto;min-height:0;overflow-wrap:anywhere}
[role=dialog] [role=status],[role=alert]{background:#fffaea;border-radius:9px;color:#80500c;padding:10px}
[data-tx-drill] button,[data-demo-next]:is(button){background:#086c57;color:white;font-weight:600;min-height:40px;padding:8px 14px}
[data-tx-drill] label{display:flex;flex-wrap:nowrap;align-items:center;cursor:pointer}
[data-tx-drill] label input{width:20px;height:20px;flex-shrink:0;accent-color:#086c57}
[data-tx-drill] p{margin-top:6px;margin-bottom:6px}
@media(max-width:520px){[role=dialog]>div:last-child>div{padding:12px 14px}}
"""

PRELUDE = """'use strict'
{
  const data = new Map()
  const mem = {
    getItem:k=>data.get(k)??null, setItem:(k,v)=>data.set(k,String(v)),
    removeItem:k=>data.delete(k), clear:()=>data.clear(), key:i=>Array.from(data.keys())[i]??null,
    get length(){return data.size}
  }
  Object.defineProperty(window,'localStorage',{value:mem})
  if (window.localStorage!==mem) throw Error('Need isolated local storage')
  Object.defineProperty(window,'BroadcastChannel',{value:undefined})
}
window.__fixtures = """


def plans(prior=False):
    cases=["match","save_lost","save_no_reply"] if prior else SCENES
    return [plan(entry,case,prior) for case in cases for entry in ("detail","room")]


def bundle(src, dest, node, modules, css, prior=False, lang="en"):
    dest.mkdir(parents=True)
    subprocess.run([str(node),str(HERE/"build.cjs"),str(src),str(dest),str(modules),
                    "prior" if prior else "flow",lang], check=True,timeout=90)
    if css:
        shutil.copyfile(css,dest/"app.css")
    else:
        (dest/"app.css").write_text(STANDALONE_CSS,encoding="utf8",newline="")


def fixture(dest, assets, rows, *, live=False, focus=""):
    dest.mkdir(parents=True)
    for name in ["app.css","app.js","index.html"]:
        shutil.copyfile(assets/name,dest/name)
    doc={"live":live,"focus":focus,"rows":rows}
    (dest/"fixture.js").write_text(PRELUDE+json.dumps(doc,ensure_ascii=True,separators=(",",":"))+
                               "\n",encoding="utf8",newline="")


def transcripts(src, dest, prior=False):
    runtime=Runtime(src,prior)
    for p in plans(prior):
        trial=Trial(runtime,dest/p["label"],p)
        row=trial.build()
        yield row,trial.verify()


def pages(src, dest, rows, node, modules, css, prior=False, lang="en", batch=8):
    assets=dest/"assets"
    bundle(src,assets,node,modules,css,prior,lang)
    for i in range(0,len(rows),batch):
        sub=rows[i:i+batch]
        fixture(dest/f"set-{1+i//batch:02d}",assets,sub)


def demonstration(src, dest, assets):
    """Dynamic navigation over recorded synthetic responses. No device or service in this page."""
    rt = Runtime(src)
    rows = {}
    from trials import RES, ROOM, PROP, DRILL, SAVE, DETAIL, BOARD, DRAWER, FLOW
    for case in ("match","timeout_then_written","accepted","wrong_end","no_scope","save_lost"):
        p = plan("detail",case)
        trial = Trial(rt,dest/"records"/case,p)
        s = trial.site
        def openings():
            return {
                DETAIL:s.dispatch(DETAIL,{"reservation":RES}),
                BOARD:s.dispatch(BOARD,{"property":PROP}),
                DRAWER:s.dispatch(DRAWER,{"room":ROOM}),
                FLOW:s.dispatch(FLOW,{"reservation":RES}),
            }
        first = openings()
        row = trial.build()
        trial.verify()
        final = openings()
        assert final[DETAIL]["status"] == "Checked In"
        steps = [event for event in row["trace"] if event["method"]==DRILL]
        save, = [event["reply"] for event in row["trace"] if event["method"]==SAVE]
        rows[case]={"before":first,"after":final,"save":save,"steps":steps}
    dest.mkdir(exist_ok=True,parents=True)
    for filename in ["app.css","app.js","index.html"]:
        shutil.copyfile(assets/filename,dest/filename)
    data = {"demo":True,"fixtures":rows}
    (dest/"fixture.js").write_text(PRELUDE+json.dumps(data,ensure_ascii=True,separators=(",",":"))+
                                  "\n",encoding="utf8",newline="")
