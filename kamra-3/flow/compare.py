"""Local, read-only comparison of known source inputs and two built HTML/JS/CSS copies."""
from pathlib import Path
import argparse
import hashlib
import json
import re

HERE=Path(__file__).resolve().parent
PIN=json.loads((HERE/"checks/inputs.json").read_text("utf8"))
RESULT=json.loads((HERE/"checks/result.json").read_text("utf8"))


def read(root,name):
    try:
        path=(root/name).resolve()
        if not path.is_relative_to(root) or not path.is_file() or path.stat().st_size>16*1024*1024:
            return None
        return path.read_bytes()
    except (RuntimeError,OSError):
        return None


def source(root):
    """Check only the 34 named sources and 3 new modules. Do not output file contents."""
    root=root.resolve()
    paths=set(PIN["files"])|set(RESULT)
    missing,changed,normalized=[],[],[]
    for name in sorted(paths):
        raw=read(root,name)
        if raw is None:
            missing.append(name)
            continue
        def matches(data):
            if name in RESULT:
                return hashlib.sha256(data).hexdigest()==RESULT[name]
            blob=hashlib.sha1(b"blob %d\0"%len(data)+data).hexdigest()
            return [blob,len(data)]==PIN["files"][name]
        if not matches(raw):
            if matches(raw.replace(b"\r\n",b"\n")):
                normalized.append(name)
            else:
                changed.append(name)
    return {"checked":len(paths), "match":not(missing or changed), "missingOrUnreadable":missing,
            "different":changed,"onlyLineEndings":normalized}


def inspect_build(root):
    """No site data, HTML execution or connection to the host."""
    root=root.resolve()
    index=read(root,"index.html")
    if not index:
        return None
    files={"index.html":hashlib.sha256(index).hexdigest()}
    labels=set()
    permitted=re.compile(r"assets/[A-Za-z0-9_.-]+\.(?:css|js)")
    for path in sorted((root/"assets").glob("*")):
        name=path.relative_to(root).as_posix()
        if path.suffix not in (".css",".js"):
            continue
        if not permitted.fullmatch(name):
            return None
        data=read(root,name)
        if data is None:
            return None
        files[name]=hashlib.sha256(data).hexdigest()
        if name.endswith(".js"):
            for key in ("kamra.tongxin_review.act", "data-tx-drill", "kamra.tx.drill:arrival:"):
                if key.encode("ascii") in data:
                    labels.add(key)
    entry=re.findall(rb'(?:src|href)="/assets/kamra/frontend/(assets/[^"]+\.(?:css|js))"',index)
    linked=[s.decode("ascii","replace") for s in entry]
    if not any(x.endswith(".js") for x in linked) or not any(x.endswith(".css") for x in linked):
        return None
    if any(x not in files for x in linked):
        return None
    return files,len(labels)==3,linked


def assets(reference,copy):
    a,b=inspect_build(reference),inspect_build(copy)
    if not a or not b:
        return {"match":False,"reason":"Expected index.html with linked local assets and readable flat assets/*.js and *.css"}
    r,r_tags,r_links=a
    c,c_tags,c_links=b
    common=set(r)&set(c)
    differences=sum(r[k]!=c[k] for k in common)
    return {"match":r==c and r_tags and c_tags,"filesInReference":len(r),"filesInCopy":len(c),
            "expectedMarkersInReference":r_tags,"expectedMarkersInCopy":c_tags,
            "sameEntryReferences":r_links==c_links,"missing":len(set(r)-common),
            "unexpected":len(set(c)-common),"different":differences}


if __name__=="__main__":
    cli=argparse.ArgumentParser(description=__doc__)
    group=cli.add_mutually_exclusive_group(required=True)
    group.add_argument("--source",type=Path,help="after both patches, on a clean isolated copy")
    group.add_argument("--assets",nargs=2,type=Path,metavar=("BUILD","COPY"),
                       help="separate kamra/public/frontend directories from the same build")
    args=cli.parse_args()
    result=source(args.source) if args.source else assets(*args.assets)
    print(json.dumps(result,indent=2))
    raise SystemExit(0 if result["match"] else 2)
