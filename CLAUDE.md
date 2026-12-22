# Steamboat Snow Report

A static website that tracks snowfall and weather for Steamboat Springs, Colorado, and Steamboat Ski Resort, broken out by elevation zone. Full plan: `SPEC.md`. Read it before building anything.

## What this is
- Plain static site: `index.html`, `styles.css`, `app.js`, plus `data.json` written daily by a GitHub Actions job.
- No build step, no framework, no backend. Hosted on GitHub Pages (or Cloudflare Pages).
- Mobile first. Most people will check it on a phone in a lift line.

## Rules
1. **No API keys or secrets in this repo, ever.** Every live source used in the browser (Open-Meteo, NWS) is keyless. If something seems to need a key, stop and ask.
2. **Every number is labeled `measured` or `modeled`**, with its source and time. Never blend them into one unlabeled figure.
   - Measured: resort mid-mountain and summit stake readings, SNOTEL, NWS observations.
   - Modeled: Open-Meteo, NWS gridpoint forecasts.
3. **Resort mid-mountain and summit readings are the anchors** for those zones. Open-Meteo sits beside them as the forecast. SNOTEL and the webcam stake read are cross-checks, labeled by station name and elevation, never passed off as resort numbers.
4. **Credit Open-Meteo in the footer** (CC BY 4.0, link to open-meteo.com). Also credit NWS and NRCS SNOTEL. Link to the resort's own snow report and webcams; don't embed or rehost resort webcam images unless their terms allow it.
5. **Live in the browser:** Open-Meteo, NWS, and the resort report from the resort's public feed (`mtnpowder.com`, widened 2026-12-22 from lifts only to snow, lifts, runs and stations; rechecked every 2 minutes at most, falls back to `data.json`). **Pulled daily into `data.json` by the GitHub Actions job (`scripts/update_data.py`):** SNOTEL, resort report, templated summary. Stake cam reading is not automated. The browser never calls SNOTEL or scrapes the resort's web pages.
6. **Degrade gracefully.** If `data.json` is missing, stale (older than 36 h) or a section is `null`, hide or grey out that block and say why. If a live API fails, show "unavailable" for that block; the rest of the page still works.
7. **Units:** imperial on the page (°F, inches, mph, feet). Times in America/Denver.
8. Non-commercial site. No ads or affiliate links (Open-Meteo free tier terms).

## Zones (see SPEC.md for coordinates)
Town ~6,700 ft · Base ~6,900 ft · Mid-mountain ~9,000 ft · Summit ~10,500 ft · Rabbit Ears Pass (Buffalo Pass zone removed 2026-12-18)

## Working style
- Keep `app.js` readable: one fetch function per source, one render function per page section.
- Zone definitions live in one config object at the top of `app.js`, so elevations and coordinates are easy to adjust.
- Test by opening `index.html` through a local server (`python3 -m http.server`), not `file://`, so `fetch('data.json')` works.
- `data.json` format is a contract with `scripts/update_data.py`. Change it only together with that script and SPEC.md section 6.1.
