#!/usr/bin/env python3
"""PostToolUse hook: quick checks after Claude edits a file.

- scripts/update_data.py or its fixtures: run the script offline on scripts/fixtures.
  Its built-in schema asserts catch a broken data.json contract (SPEC.md 6.1).
- app.js: syntax check with `node --check`, if Node is installed.
Exit code 2 sends the failure back to Claude so it fixes it right away.
"""
import json, os, shutil, subprocess, sys, tempfile

try:
    event = json.load(sys.stdin)
except ValueError:
    sys.exit(0)

path = (event.get("tool_input") or {}).get("file_path") or ""
if not path:
    sys.exit(0)

root = os.environ.get("CLAUDE_PROJECT_DIR") or event.get("cwd") or os.getcwd()
rel = os.path.relpath(os.path.realpath(os.path.join(root, path)), os.path.realpath(root)).replace(os.sep, "/")


def fail(title, proc):
    print(f"{title} failed after editing {rel}:\n{proc.stdout}{proc.stderr}".strip(), file=sys.stderr)
    sys.exit(2)


if rel == "scripts/update_data.py" or rel.startswith("scripts/fixtures/"):
    with tempfile.TemporaryDirectory() as tmp:
        script = os.path.join(root, "scripts", "update_data.py")
        cmd = [sys.executable, script,
               "--resort-file", os.path.join(root, "scripts", "fixtures", "resort.json"),
               "--snotel-dir", os.path.join(root, "scripts", "fixtures", "snotel"),
               "--no-forecast", "--out", os.path.join(tmp, "data.json")]
        with open(script, encoding="utf-8") as f:
            if '"--history"' in f.read():  # newer script: don't touch the real history.json
                cmd += ["--history", ""]
        proc = subprocess.run(cmd, cwd=tmp, capture_output=True, text=True, timeout=60)
        if proc.returncode != 0:
            fail("Offline fixture run of update_data.py", proc)

elif rel == "app.js":
    node = shutil.which("node")
    if node:
        proc = subprocess.run([node, "--check", os.path.join(root, "app.js")],
                              capture_output=True, text=True, timeout=30)
        if proc.returncode != 0:
            fail("node --check app.js", proc)

sys.exit(0)
