"""Build two Kamra baselines and the nested dialog fix from locked, public inputs inside a new directory."""
from __future__ import annotations

import argparse
from hashlib import sha1, sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
FLOW = HERE.parent / "flow"
sys.path.insert(0, str(FLOW))
import verify as previous
from review import guard, write, apply

FRONT = json.loads((HERE / "frontend.json").read_bytes())
SOURCE = previous.PIN["files"]
EXPECTED = {**SOURCE, **FRONT}
LOCK = "d5e1b465259455b356215d740231286477f394f3c365d53481b7286a739f74a9"


def check(root, output=None):
    guard(root.is_dir(), "Need a clean public source copy, not a running site")
    guard(len(FRONT) == 361 and all(FRONT[k] == SOURCE[k] for k in FRONT.keys() & SOURCE.keys()),
          "Inconsistent frontend manifest")
    original = previous.check(root)
    issues = {k: [] for k in ("missing", "different", "unreadable", "additional")}
    normalized = []
    for name, (git_id, size) in sorted(EXPECTED.items()):
        path = root / name
        try:
            if not path.resolve().is_relative_to(root) or path.is_symlink():
                issues["unreadable"].append(name)
                continue
            if not path.is_file():
                issues["missing"].append(name)
                continue
            if path.stat().st_size > size * 2:
                issues["different"].append(name)
                continue
            data = path.read_bytes()
        except (OSError, RuntimeError):
            issues["unreadable"].append(name)
            continue
        normalize = len(data) != size and path.suffix not in (".woff2", ".png", ".mp3")
        if normalize:
            data = data.replace(b"\r\n", b"\n")
        if (len(data) != size or sha1(b"blob %d\0" % size + data).hexdigest() != git_id
                or (name == "frontend/package-lock.json" and sha256(data).hexdigest() != LOCK)):
            issues["different"].append(name)
            continue
        if normalize:
            normalized.append(name)
        if output:
            dest = output / name
            guard(dest.resolve().is_relative_to(output), "Invalid build path")
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open("xb") as stream:
                stream.write(data)
    # Reject extra source or public files, including local customization. Ignore unrelated
    # files, node_modules, caches, build output and .env. Never copy them.
    for sub in ("frontend/src", "frontend/public"):
        base = root / sub
        if not base.resolve().is_relative_to(root):
            issues["unreadable"].append(sub)
            continue
        for path in base.rglob("*"):
            rel = path.relative_to(root).as_posix()
            if path.is_symlink() or (path.is_file() and rel not in FRONT):
                issues["additional"].append(rel)
    return {"compatible": original["compatible"] and not any(issues.values()),
            "upstream": original["version"], "previousCheck": original["checked"],
            "newFileCollisions": original["paths"]["conflict"], "frontend": len(FRONT),
            "uniqueFiles": len(EXPECTED), "normalized": normalized,
            "issues": issues, "expectedLockSha256": LOCK}


SHEET = "frontend/src/components/ui/sheet.tsx"
PATCH = HERE / "nested.patch"
PATCH_SUM = "e03df62ce4b38ef6cc7601d1d73d46ee3c464deeee2624bf0a2299043196824d"
SHEET_SUM = "552fb29b512eb1137774c39be252de7136027a38c73f0dfac3bd7ac7991e0d5c"


def overlay(folder, reverse=False):
    guard(sha256(PATCH.read_bytes()).hexdigest() == PATCH_SUM, "Unexpected patch")
    cmd = ["git", "-c", "core.autocrlf=false", "apply", "--whitespace=error"]
    if reverse:
        cmd.append("--reverse")
    env = {k: v for k, v in os.environ.items() if k not in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")}
    env["GIT_CEILING_DIRECTORIES"] = str(folder.parent)
    for flags in (["--check"], []):
        subprocess.run([*cmd, *flags, str(PATCH)], cwd=folder, env=env, timeout=45, check=True)


def confirm_source(a, b, changed):
    paths = previous.paths(a)
    guard(previous.paths(b) == paths, "File set changed")
    diff = {p for p in paths if (a / p).read_bytes() != (b / p).read_bytes()}
    guard(diff == changed, "Unexpected diff after apply or rollback")


def add_third(first, both, target):
    nested = target / "nested"
    clean = target / "restored"
    shutil.copytree(both, nested)
    overlay(nested)
    confirm_source(both, nested, {SHEET})
    guard(sha256((nested / SHEET).read_bytes()).hexdigest() == SHEET_SUM, "Sheet patch mismatch")
    shutil.copytree(nested, clean)
    overlay(clean, reverse=True)
    confirm_source(both, clean, set())
    previous.apply(clean, reverse=True)
    confirm_source(first, clean, set())
    apply(clean, reverse=True)
    guard(previous.paths(clean) == set(EXPECTED), "Original file set not restored")
    guard(check(clean)["compatible"], "Original file mismatch after rollback")
    return nested


def npm_command(node, npm_cli):
    if npm_cli:
        return [node, str(npm_cli.resolve(strict=True))]
    tool = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    guard(tool, "Need npm or --npm-cli with the installed npm-cli.js")
    return [tool]


def validate_modules(root):
    packages = json.loads((root / "package-lock.json").read_bytes())["packages"]
    installed = {}
    for name, item in packages.items():
        if not name:
            continue
        pkg = root / name / "package.json"
        if item.get("optional") and not pkg.exists():
            continue
        guard(pkg.is_file() and pkg.resolve().is_relative_to(root), "Missing " + name)
        actual = json.loads(pkg.read_bytes())
        guard(actual["version"] == item["version"], "Version mismatch: " + name)
        installed[name] = item["version"]
    keys = ["react", "react-dom", "scheduler", "lucide-react", "typescript", "vite", "esbuild",
            "playwright", "playwright-core", "@vitejs/plugin-react", "@tailwindcss/vite"]
    return {"count": len(installed), "versions": {k: installed["node_modules/" + k] for k in keys}}


def fingerprint(directory):
    files = [directory / "index.html"]
    files += sorted(p for p in (directory / "assets").iterdir() if p.suffix in {".js", ".css"})
    guard(len(files) > 2 and any(p.suffix == ".css" for p in files), "Incomplete frontend build")
    rows = []
    for file in files:
        guard(file.resolve().is_relative_to(directory), "Asset outside build")
        rows.append([file.relative_to(directory).as_posix(), sha256(file.read_bytes()).hexdigest()])
    return {"files": len(rows), "digest": sha256(json.dumps(rows).encode()).hexdigest()}


def build(root, out, node, npm_cli, fetch):
    if not __debug__:
        raise RuntimeError("Do not use Python -O")
    guard(not out.exists() and not any(out.is_relative_to(p) for p in (root, HERE.parent))
          and not str(out).startswith("\\\\"), "Provide a new local directory outside both inputs")
    out.mkdir(parents=True)
    first, both = out / "prior", out / "flow"
    info = check(root, first)
    guard(info["compatible"], "Inputs changed since preflight")
    write(out / "inputs.json", info)
    apply(first)
    shutil.copytree(first, both)
    previous.apply(both)
    for tree, pins in ((first, json.loads((HERE.parent / "changes.json").read_bytes())),
                       (both, previous.CHANGES)):
        for path, digest in pins.items():
            guard(sha256((tree / path).read_bytes()).hexdigest() == digest, "Patched input " + path)
    nested = add_third(first, both, out)
    print("Restored all three layers:", len(EXPECTED), "inputs", flush=True)
    for name in ("package.json", "package-lock.json"):
        shutil.copyfile(first / "frontend" / name, out / name)
    env = dict(os.environ, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD="1")
    node = shutil.which(node)
    guard(node, "Need Node.js")
    env["PATH"] = str(Path(node).parent) + os.pathsep + os.environ["PATH"]
    npm = npm_command(node, npm_cli)

    def run(cmd, folder=out, limit=360):
        return subprocess.run(cmd, cwd=folder, env=env, timeout=limit, check=True,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT).stdout

    node_version = run([node, "--version"]).decode().strip()
    npm_version = run([*npm, "--version"]).decode().strip()
    command = [*npm, "ci", "--include=dev", "--include=optional", "--ignore-scripts",
               "--no-audit", "--no-fund"]
    if not fetch:
        command.append("--offline")
    print("Installing pinned dependencies", node_version, "npm", npm_version,
          "(registry allowed)" if fetch else "(offline)", flush=True)
    subprocess.run(command, check=True, cwd=out, env=env, timeout=900)
    guard(sha256((out / "package-lock.json").read_bytes()).hexdigest() == LOCK, "Lock changed")
    modules = out / "node_modules"
    result = {"node": node_version, "npm": npm_version, "lockSha256": LOCK,
              "modules": validate_modules(out), "builds": {}}
    for tree in (first, both, nested):
        print("Building", tree.name, flush=True)
        for key, tool, args in (("tsc", "typescript/bin/tsc", ["-b"]),
                                ("vite", "vite/bin/vite.js", ["build"])):
            log = out / (tree.name + "-" + key + ".log")
            with log.open("xb") as stream:
                status = subprocess.run([node, str(modules / tool), *args], cwd=tree / "frontend",
                                        env=env, timeout=600, stdout=stream, stderr=subprocess.STDOUT)
            guard(status.returncode == 0, "See local " + log.name)
        result["builds"][tree.name] = fingerprint(tree / "kamra/public/frontend")
    write(out / "build.json", result)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path, nargs="?")
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument("--fetch", action="store_true", help="permit npm ci to fetch locked packages")
    parser.add_argument("--node", default="node")
    parser.add_argument("--npm-cli", type=Path, help="installed npm-cli.js entry point")
    a = parser.parse_args()
    status = check(a.source.resolve())
    print(json.dumps(status, indent=2), flush=True)
    if not status["compatible"]:
        raise SystemExit(2)
    if not a.check_only:
        if not a.output:
            parser.error("Choose --check-only or a new output directory")
        build(a.source.resolve(), a.output.resolve(), a.node, a.npm_cli, a.fetch)
