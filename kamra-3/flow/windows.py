"""Optional offline browser -> Python -> SQLite test. Windows x64 only. No port or site."""
from __future__ import annotations
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import sys
import threading

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE/"tests"))
from bundle import bundle, fixture, plans
from trials import Runtime, Trial


def prepare(target,sdk,compiler):
    target.mkdir()
    for name in ("Microsoft.Web.WebView2.Core.dll","WebView2Loader.dll"):
        if not (sdk/name).is_file():
            raise FileNotFoundError(name)
        shutil.copyfile(sdk/name,target/name)
    cmd=[compiler,"/nologo","/target:exe","/platform:x64","/out:LocalReview.exe",
         "/reference:System.Windows.Forms.dll","/reference:System.Drawing.dll",
         "/reference:Microsoft.Web.WebView2.Core.dll",HERE/"tests/LocalReview.cs"]
    sp.run(cmd,check=True,cwd=target,timeout=60,creationflags=sp.CREATE_NO_WINDOW)


def page(runtime, target, group, rows, assets):
    fixture(target/"pages"/group,assets,rows,live=True)
    allowed={row["label"]:row for row in rows}
    observations={}
    proc=sp.Popen([target/"LocalReview.exe",group],stdin=sp.PIPE,stdout=sp.PIPE,cwd=target,
                  creationflags=sp.CREATE_NO_WINDOW)
    watchdog=threading.Timer(70,lambda:proc.kill() if proc.poll() is None else None)
    watchdog.start()
    result=None
    try:
        for line in proc.stdout:
            if line.startswith(b"RESULT "):
                result=json.loads(line[7:])
                continue
            assert line.startswith(b"REQUEST ") and len(line)<17000
            req=json.loads(line[8:])
            label=req["label"]
            assert label in allowed and type(req["id"]) is int
            if label not in observations:
                observations[label]=Trial(runtime,target/"db"/group/label,allowed[label])
            answer=observations[label].request(req["method"],req["body"])
            reply=json.dumps({"id":req["id"],"reply":answer},ensure_ascii=True,separators=(",",":"))
            assert len(reply)<16000
            proc.stdin.write(reply.encode("ascii")+b"\n")
            proc.stdin.flush()
        assert proc.wait(timeout=10)==0,"WebView2 host failed"
    finally:
        watchdog.cancel()
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        proc.stdin.close()
        proc.stdout.close()
    assert result and result["result"]=="PASS", (group,(result or {}).get("phase"))
    assert [r["name"] for r in result["cases"]] == list(allowed) == list(observations)
    assert all(r["steps"]==allowed[r["name"]]["steps"] for r in result["cases"])
    server=[t.verify() for t in observations.values()]
    assert [r["calls"] for r in result["cases"]]==json.loads(json.dumps([r["calls"] for r in server]))
    return result["cases"],server


def run(root, target, sdk, compiler, modules, node, css):
    if not __debug__ or sys.platform!="win32":
        raise RuntimeError("Use Windows with Python assertions enabled")
    if (target.exists() or target.is_relative_to(root) or target.is_relative_to(HERE.parent)
            or str(target).startswith("\\\\")):
        raise ValueError("Choose a fresh local directory outside the verification and source folders")
    expected=json.loads((HERE/"checks/expected.json").read_text("utf8"))
    assert json.loads((root/"report.json").read_text("utf8"))==expected
    prepare(target,sdk,compiler)
    for prior,variant,source in ((True,"prior","first"),(False,"flow","combined")):
        runtime=Runtime(root/source,prior)
        assets=target/("assets-"+variant)
        bundle(runtime.root,assets,node,modules,css,prior)
        inputs=plans(prior)
        ui,service=[],[]
        for n in range(0,len(inputs),8):
            group=variant+"-%02d"%(1+n//8)
            views,records=page(runtime,target,group,inputs[n:n+8],assets)
            ui.extend(views)
            service.extend(records)
            print("PASS",group,len(views),flush=True)
        actual=json.loads(json.dumps(service))
        assert actual==json.loads((root/(variant+"-expected.json")).read_text("utf8"))
        assert len(actual)==expected["scenarios"][variant]["caseCount"]
        output={"checks":ui,"service":actual}
        (target/(variant+"-observed.json")).write_text(json.dumps(output,indent=2)+"\n",encoding="utf8",newline="")
        print("Observed requests match the independently generated trace",variant,len(actual),flush=True)


if __name__=="__main__":
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument("verified",type=Path,help="fresh verify.py output")
    cli.add_argument("output",type=Path)
    cli.add_argument("--sdk",required=True,type=Path,help="trusted local folder containing the two SDK DLLs")
    cli.add_argument("--modules",required=True,type=Path)
    cli.add_argument("--node",default="node")
    cli.add_argument("--css",type=Path)
    cli.add_argument("--compiler",type=Path,default=Path(os.environ.get("WINDIR","C:/Windows"))/
                     "Microsoft.NET/Framework64/v4.0.30319/csc.exe")
    args=cli.parse_args()
    run(args.verified.resolve(),args.output.resolve(),args.sdk.resolve(),args.compiler.resolve(),
        args.modules.resolve(),args.node,args.css.resolve() if args.css else None)
