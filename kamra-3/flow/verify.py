"""Verify both patches in fresh copies of the 34 public inputs. Never load a Frappe site."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
BASE = HERE.parent
sys.path.insert(0,str(BASE))
import review
from review import digest, guard, write
sys.path.insert(0,str(HERE / "tests"))
import bundle
import harness
import service

PIN = json.loads((HERE/"checks/inputs.json").read_text("utf8"))
META = json.loads((HERE/"checks/manifest.json").read_text("utf8"))
CHANGES = json.loads((HERE/"checks/result.json").read_text("utf8"))


def paths(root):
    return {p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()}


def check(root, target=None):
    guard(root.is_dir(),"Specify a fresh public Kamra 2.8.16 source tree")
    guard(PIN["sha"] == META["source"] == review.lab.PIN["sha"],"Wrong base")
    guard(all(PIN["files"].get(k)==v for k,v in review.lab.PIN["files"].items()),"Base paths differ")
    guard(digest((BASE/"offline.patch").read_bytes()) == META["parentPatchSha256"],"First patch differs")
    guard(digest((HERE/"flow.patch").read_bytes()) == META["patchSha256"],"Increment differs")
    result={k:[] for k in ("different","absent","conflict","unreadable","line_endings","matched")}
    for name,(expected,size) in PIN["files"].items():
        try:
            source=(root/name).resolve()
            if not source.is_relative_to(root):
                result["unreadable"].append(name)
                continue
            if not source.is_file():
                result["absent"].append(name)
                continue
            if source.stat().st_size > size*2:
                result["different"].append(name)
                continue
            raw=source.read_bytes()
            data=raw if len(raw)==size else raw.replace(b"\r\n",b"\n")
            sha=hashlib.sha1(b"blob %d\0"%len(data)+data).hexdigest()
            if [sha,len(data)] != [expected,size]:
                result["different"].append(name)
                continue
            result["matched" if raw==data else "line_endings"].append(name)
        except (OSError,RuntimeError):
            result["unreadable"].append(name)
            continue
        if target:
            dest=target/name
            guard(dest.resolve().is_relative_to(target),"Invalid target path")
            dest.parent.mkdir(parents=True,exist_ok=True)
            with dest.open("xb") as f:
                f.write(data)
    for name in META["new"]:
        candidate=root/name
        if candidate.exists() or candidate.is_symlink():
            result["conflict"].append(name)
    ok=not any(result[k] for k in ("different","absent","conflict","unreadable"))
    return {"compatible":ok, "version":PIN["sha"], "checked":len(PIN["files"]), "paths":result}


def apply(root, reverse=False):
    cmd=["git","-c","core.autocrlf=false","apply","--whitespace=error"]
    if reverse:
        cmd.append("--reverse")
    env={k:v for k,v in os.environ.items() if k not in ("GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE")}
    env["GIT_CEILING_DIRECTORIES"]=str(root.parent)
    for flags in (["--check"],[]):
        subprocess.run([*cmd,*flags,str(HERE/"flow.patch")], cwd=root, env=env, check=True,timeout=45)


def build_copies(root, out):
    original,guarded,flow = out/"reference",out/"first",out/"combined"
    original.mkdir()
    guard(check(root,original)["compatible"],"Source changed since preflight")
    guard(paths(original)==set(PIN["files"]),"Unexpected input")
    shutil.copytree(original,guarded)
    review.apply(guarded)
    review.equal(guarded,out/"first-pass"/"guard",review.lab.PIN["files"])
    review.equal(original,guarded,set(PIN["files"])-set(review.lab.PIN["files"]))
    shutil.copytree(guarded,flow)
    apply(flow)
    guard(paths(flow)==set(PIN["files"])|set(META["new"]),"Unexpected output")
    changed={name for name in paths(flow) if not (guarded/name).is_file() or
             (flow/name).read_bytes()!=(guarded/name).read_bytes()}
    guard(changed==set(META["incrementalPaths"]),"Unexpected incremental changes")
    for name,h in CHANGES.items():
        guard(digest((flow/name).read_bytes())==h,"Output mismatch: "+name)
    review.equal(original,flow,set(PIN["files"])-set(CHANGES))
    for py in (flow/"kamra").rglob("*.py"):
        compile(py.read_bytes(),py.name,"exec")
    rollback=out/"rollback"
    shutil.copytree(flow,rollback)
    apply(rollback,True)
    guard(paths(rollback)==paths(guarded),"Rollback file set differs")
    review.equal(guarded,rollback,paths(guarded))
    review.apply(rollback,True)
    guard(paths(rollback)==paths(original),"Original file set differs")
    review.equal(original,rollback,paths(original))
    return guarded,flow


def execute(root, out, modules=None, node="node", css=None):
    if not __debug__:
        raise RuntimeError("Enable assertions")
    report=check(root)
    if not report["compatible"]:
        print(json.dumps(report,indent=2))
        raise SystemExit(2)
    guard(not out.exists() and not out.is_relative_to(root) and not out.is_relative_to(BASE),
          "Choose a new scratch path outside the source and review directories")
    if modules:
        guard(modules.name=="node_modules" and modules.is_dir(),"Need existing locked frontend node_modules")
    if css:
        guard(css.suffix==".css" and css.is_file(),"Use the local stylesheet from the same build")
    out.mkdir(parents=True)
    write(out/"preflight.json",report)
    review.generate(root,out/"first-pass")
    first,combined=build_copies(root,out)
    print("Two-stage rollback PASS. Original and first guard restored in separate checks.",flush=True)
    case=harness.run(combined,out/"test-hook",out/"reference")
    checks=service.run(combined,out/"service")
    write(out/"service.json",checks)
    print("Service checks PASS.", {k:len(v) for k,v in checks.items()},flush=True)
    result={"version":PIN["sha"],"inputs":len(PIN["files"]),"incremental":len(META["incrementalPaths"]),
            "combined":len(CHANGES),"rollback":len(PIN["files"]),"mockedHarness":case,
            "checks":{k:len(v) for k,v in checks.items()},"crash":checks["crash"],
            "races":checks["races"],"scenarios":{},"hardware":"no physical interface",
            "runtime":"synthetic PMS storage and identities, real local SQLite"}
    for key,source,prior in (("prior",first,True),("flow",combined,False)):
        records=list(bundle.transcripts(source,out/"traces"/key,prior))
        rows=[pair[0] for pair in records]
        evidence=[pair[1] for pair in records]
        write(out/(key+"-expected.json"),evidence)
        result["scenarios"][key]={"caseCount":len(evidence),
            "perCaseSubmitMax":max(x["synthetic"].get("submit",0) for x in evidence),
            "hostSubmissions":sum(x["synthetic"].get("submit",0) for x in evidence),
            "arrivalsRequested":sum(x["posts"] for x in evidence),
            "syntheticReadbacksMatched":sum(x["synthetic"].get("readback_match",0) for x in evidence)}
        if modules:
            bundle.pages(source,out/"pages"/key,rows,node,modules,css,prior)
    write(out/"report.json",result)
    expected=json.loads((HERE/"checks/expected.json").read_text("utf8"))
    guard(result==expected,"Unexpected totals. Review the first mismatch in report.json")
    print("Synthetic server traces PASS. This step does not execute browser JavaScript.",flush=True)
    if modules:
        subprocess.run([str(node),str(HERE/"tests/transport.cjs"),str(first),str(combined),str(modules),
                        str(out/"transport.json")],check=True,timeout=90)
        demo=out/"demo-assets"
        bundle.bundle(combined,demo,node,modules,css,False,"zh-CN")
        bundle.demonstration(combined,out/"demo",demo)
        print("Local demo: demo/index.html. Run pages/{prior,flow}/set-*/index.html separately for browser checks.")


if __name__=="__main__":
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("source",type=Path)
    ap.add_argument("output",type=Path,nargs="?")
    ap.add_argument("--check-only",action="store_true")
    ap.add_argument("--modules",type=Path)
    ap.add_argument("--node",default="node")
    ap.add_argument("--css",type=Path)
    a=ap.parse_args()
    if a.check_only:
        report=check(a.source.resolve())
        print(json.dumps(report,indent=2))
        raise SystemExit(0 if report["compatible"] else 2)
    if not a.output:
        ap.error("Specify an unused output path or --check-only")
    execute(a.source.resolve(),a.output.resolve(),a.modules.resolve() if a.modules else None,
            a.node,a.css.resolve() if a.css else None)
