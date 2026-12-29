"""Run real Kamra builds in headless Chromium. All URLs are synthetic and intercepted."""
from __future__ import annotations
import argparse
import json
import os
from pathlib import Path
from hashlib import sha256
import subprocess
import sys

from prepare import HERE, LOCK, validate_modules, fingerprint, guard, write, previous
from worker import groups


def run(root, out, browser, node, lang, quick, jobs):
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    guard(not out.exists() and not any(out.is_relative_to(p) for p in (root, HERE.parent))
          and not str(out).startswith("\\\\"), "Use a new local result directory")
    metadata = json.loads((root / "build.json").read_bytes())
    guard(sha256((root / "package-lock.json").read_bytes()).hexdigest() == LOCK == metadata["lockSha256"],
          "Lock differs from pinned Kamra")
    guard(validate_modules(root) == metadata["modules"], "Module versions differ")
    for name in ("prior", "flow", "nested"):
        guard(fingerprint(root / name / "kamra/public/frontend") == metadata["builds"][name],
              "Assets changed since preparation: " + name)
    if browser:
        guard(browser.is_file(), "Provide the executable of an installed Chromium browser")
    base = json.loads((previous.HERE / "checks/observed.json").read_bytes())["groups"]
    batches = groups()
    for variant in ("prior", "flow"):
        for row in batches[variant]:
            row["expected"], = [r for r in base[variant] if r["case"] == row["label"].split("-", 1)[1]]
    if quick:
        selections = {"match", "save_lost", "save_no_reply", "no_ack_reopen",
                      "accepted", "timeout_then_written", "submit_lost", "wrong_end", "no_scope"}
        batches["flow"] = [r for r in batches["flow"] if r["label"].split("-", 1)[1] in selections]
    out.mkdir(parents=True)
    # Before two workers resolve sibling paths, create the shared parent once.
    # On Windows a competing mkdir during a non-strict resolve can leave a
    # device-prefixed path, which is not a usable SQLite file URI.
    for group in batches:
        (out / group).mkdir()
    write(out / "plan.json", batches)
    args = [node, str(HERE / "driver.cjs"), sys.executable, str(root), str(out),
            str(browser) if browser else "", lang, str(jobs)]
    # No browser download, debugging port or user profile. Keep any optional Playwright
    # debug environment from changing the browser or writing detailed protocol logs.
    env = {k: v for k, v in os.environ.items() if k not in {"DEBUG", "PWDEBUG"}}
    subprocess.run(args, check=True, cwd=out, env=env, timeout=3600)
    result = json.loads((out / "browser.json").read_bytes())
    counts = {}
    for group, rows in batches.items():
        seen = result["cases"][group]
        guard([r["label"] for r in seen] == [r["label"] for r in rows], "Incomplete run")
        guard(all(r["physical"] == 0 and r["simulatedSubmit"] <= 1 for r in seen), "Unexpected activity")
        counts[group] = len(seen)
    summary = {"status": "PASS", "scope": "built SPA, intercepted requests, synthetic PMS, SQLite",
               "version": previous.PIN["sha"], "language": lang, "engine": result["engine"],
               "quick": quick, "counts": counts, "physical": 0, "build": metadata}
    write(out / "summary.json", summary)
    print("PASS", counts, result["engine"], lang, "Synthetic only. No Frappe site or device.")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("build", type=Path)
    cli.add_argument("results", type=Path)
    cli.add_argument("--browser", type=Path, help="installed Chromium, Chrome or Edge executable")
    cli.add_argument("--node", default="node")
    cli.add_argument("--lang", choices=("zh-CN", "en"), default="zh-CN")
    cli.add_argument("--jobs", default=1, type=int, choices=(1, 2), help="isolated contexts per batch")
    cli.add_argument("--quick", action="store_true", help="prior 6 + selected flow 18 + baseline 18 + restart 20")
    args = cli.parse_args()
    run(args.build.resolve(), args.results.resolve(), args.browser.resolve() if args.browser else None,
        args.node, args.lang, args.quick, args.jobs)
