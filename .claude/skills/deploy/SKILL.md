---
name: deploy
description: Check, commit and push site changes to main, then confirm the GitHub Pages deploy and the daily data job are still green.
disable-model-invocation: true
argument-hint: "[short description of the change]"
---

Ship the current changes to the live site (GitHub Pages serves `main` of TektiticTooth66/steamboat-snow). Change description: $ARGUMENTS

## 1. Get in sync first
The daily Actions job commits `data.json` and `history.json` to `main` every morning (and on storm days every two hours), so this clone is often behind.
- `git status` and `git fetch origin`.
- If there are local changes, `git stash`, `git pull --rebase origin main`, `git stash pop`. Otherwise `git pull --rebase origin main`.
- If there's a conflict in `data.json` or `history.json`, take the remote copy (`git checkout --theirs`). Never resolve those by hand. For any other conflict, stop and ask.

## 2. Check before committing
- Run the offline data check: `python3 scripts/update_data.py --resort-file scripts/fixtures/resort.json --snotel-dir scripts/fixtures/snotel --no-forecast --out <temp dir>/data.json`, adding `--history ""` if the script has that option (on Windows use `py` or `python`). It must exit 0.
- If Node is installed: `node --check app.js`.
- If the change touches the shape of `data.json`, make sure `scripts/update_data.py`, `app.js`, `data.sample.json` and SPEC.md section 6.1 all changed together.
- Run the **rules-auditor** subagent on the diff. Fix anything it marks "Must fix" before going on.
- Never stage `data.json`, `history.json` or anything under `.claude/previews/`. Never commit keys or tokens.

## 3. Commit and push
- Stage the changed files by name (not `git add -A`), then show the user a one-line summary per file.
- Commit with a short message in the imperative, from the description above, for example "Add storm total to summit tile".
- `git push origin main`. If it's rejected because the bot pushed in the meantime, pull with rebase again and push once more.

## 4. Confirm it's live
- With `gh` available: `gh run list --limit 3` and check that the "pages build and deployment" run for the new commit finishes green (about a minute). If "Update snow data" failed recently, mention it.
- Without `gh`: wait about a minute, then fetch https://tektitictooth66.github.io/steamboat-snow/ and check that it returns 200 and serves the changed file (for example, a new string from `app.js`).
- Reply with the commit link, `https://github.com/TektiticTooth66/steamboat-snow/commit/<sha>`, and whether the deploy is green.
