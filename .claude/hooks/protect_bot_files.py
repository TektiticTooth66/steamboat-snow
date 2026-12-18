#!/usr/bin/env python3
"""PreToolUse hook: stop Claude from hand-editing data.json and history.json.

The GitHub Actions job (scripts/update_data.py) writes both files every morning.
Hand edits only cause merge conflicts with its commits. Exit code 2 blocks the call.
"""
import json, os, sys

PROTECTED = {"data.json", "history.json"}

try:
    event = json.load(sys.stdin)
except ValueError:
    sys.exit(0)

path = (event.get("tool_input") or {}).get("file_path") or ""
if not path:
    sys.exit(0)

root = os.environ.get("CLAUDE_PROJECT_DIR") or event.get("cwd") or os.getcwd()
full = os.path.normcase(os.path.realpath(os.path.join(root, path)))
for name in PROTECTED:
    if full == os.path.normcase(os.path.realpath(os.path.join(root, name))):
        print(f"{name} is written by the daily GitHub Actions job (scripts/update_data.py). "
              "Don't edit it by hand: change the script, or use data.sample.json (?sample=1) to test the page.",
              file=sys.stderr)
        sys.exit(2)
sys.exit(0)
