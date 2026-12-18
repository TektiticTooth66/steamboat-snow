---
name: preview
description: Serve the site locally and take phone, desktop and dark-mode screenshots with sample data, then check each one for layout problems.
disable-model-invocation: true
argument-hint: "[page query, e.g. ?sample=1 (default) or a section to look at]"
---

Preview the Steamboat Snow Report the way people will see it. $ARGUMENTS

## 1. Serve the site
- Start a static server from the repo root in the background: `python3 -m http.server 8765` (on Windows `py -m http.server 8765` or `python -m http.server 8765`). Use another port if 8765 is taken.
- Never open `index.html` through `file://`: `fetch('data.json')` fails there.
- Default URL: `http://localhost:8765/?sample=1`, which loads `data.sample.json` and shows the sample banner. If the arguments name another query, such as none (live data only), use that.

## 2. Screenshots (Playwright MCP from the playwright plugin)
Take a full-page screenshot for each of these. Wait until the live Open-Meteo and NWS blocks have finished loading, or show "unavailable", before you take it.
1. **Phone**: resize to 390 x 844, then screenshot as `preview-phone.png`.
2. **Desktop**: resize to 1440 x 900, then screenshot as `preview-desktop.png`.
3. **Dark**: at phone size, run `localStorage.setItem('theme','dark')` in the page, reload, then screenshot as `preview-dark.png`. Then set it back with `localStorage.removeItem('theme')`. If the page has no theme switch (no `#theme-btn`), skip this one and say so.

If the Playwright tools aren't available, say so and fall back to headless Chrome: `chrome --headless --screenshot=preview-phone.png --window-size=390,844 <url>`.

## 3. Check each screenshot
Look at every image yourself and report, in short bullets:
- Anything cut off, overlapping, or scrolling sideways at 390 px.
- Any number without its measured or modeled label, source or time.
- Blocks that say "unavailable" or stale, and whether that's expected (sample data vs. a live API failure).
- Text that's hard to read in dark mode.
Also report any errors in the browser console.

## 4. Clean up
Stop only the server you started. Show the screenshots to the user and give their paths. Save copies the user wants to keep under `.claude/previews/`, which git ignores.
