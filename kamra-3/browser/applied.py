"""Verify the three-layer, disposable source before a site build. Does not run Kamra."""
from pathlib import Path
from hashlib import sha1, sha256
import argparse
import json
from prepare import EXPECTED, SHEET, SHEET_SUM, previous


def applied(root):
    changed = {**previous.CHANGES, SHEET: SHEET_SUM}
    expected = set(EXPECTED) | set(changed)
    missing, different, normalized, extra = [], [], [], []
    for name in sorted(expected):
        p = root / name
        try:
            if p.is_symlink() or not p.resolve().is_relative_to(root) or not p.is_file():
                missing.append(name)
                continue
            if p.stat().st_size > 16 * 1024 * 1024:
                different.append(name)
                continue
            data = p.read_bytes()
        except (OSError, RuntimeError):
            missing.append(name)
            continue

        def equal(b):
            if name in changed:
                return sha256(b).hexdigest() == changed[name]
            return [sha1(b"blob %d\0" % len(b) + b).hexdigest(), len(b)] == EXPECTED[name]

        if equal(data):
            continue
        if p.suffix not in (".mp3", ".png", ".woff2") and equal(data.replace(b"\r\n", b"\n")):
            normalized.append(name)
        else:
            different.append(name)

    for sub in ("frontend/src", "frontend/public"):
        folder = root / sub
        if not folder.resolve().is_relative_to(root):
            extra.append(sub)
            continue
        for path in folder.rglob("*"):
            name = path.relative_to(root).as_posix()
            if path.is_symlink() or path.is_file() and name not in expected:
                extra.append(name)

    return {"match": not (missing or different or extra), "checked": len(expected),
            "missingOrUnreadable": missing, "different": different, "extraFrontend": sorted(extra),
            "onlyLineEndings": normalized}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("patched", type=Path)
    result = applied(cli.parse_args().patched.resolve())
    print(json.dumps(result, indent=2))
    raise SystemExit(0 if result["match"] else 2)
