"""Read only the pinned public source paths; never load a Frappe site or expose its contents."""
import hashlib
import json
from pathlib import Path
import sys


def inspect(root):
    root = Path(root).resolve()
    if not root.is_dir():
        raise ValueError("Specify an isolated Kamra source root")
    pins = json.loads((Path(__file__).resolve().parent/"probe/pins.json").read_text("utf8"))
    statuses = {"match": [], "line_endings": [], "different": [], "missing": [], "unreadable": []}
    for name, (expected, size) in pins["files"].items():
        try:
            source = (root / name).resolve()
            if not source.is_relative_to(root):
                statuses["unreadable"].append(name)
                continue
            if not source.is_file():
                statuses["missing"].append(name)
                continue
            if source.stat().st_size > size*2:
                statuses["different"].append(name)
                continue
            b = source.read_bytes()
            data = b if len(b)==size else b.replace(b"\r\n", b"\n")
            actual = hashlib.sha1(b"blob %d\0"%len(data) + data).hexdigest()
            status = ("line_endings" if data!=b else "match") if actual==expected else "different"
            statuses[status].append(name)
        except (OSError,RuntimeError):
            statuses["unreadable"].append(name)
    return {"reference":pins["sha"], "checked":len(pins["files"]),
            "compatible":not any(statuses[k] for k in ("different","missing","unreadable")),
            "paths":statuses}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Expected a Kamra source root.")
    report = inspect(sys.argv[1])
    print(json.dumps(report, indent=2))
    raise SystemExit(0 if report["compatible"] else 2)
