# Steamboat Snow Report

Static site: snowfall and weather for Steamboat Springs and Steamboat Ski Resort, by elevation zone. Plan and rules: `SPEC.md`, `CLAUDE.md`.

## Run locally
```
python3 -m http.server 8000
```
- http://localhost:8000/ shows live Open-Meteo and NWS data. The daily blocks say "No daily report yet" until `data.json` exists.
- http://localhost:8000/?sample=1 loads `data.sample.json` instead, with a banner saying it's sample data.

## Files
- `index.html`, `styles.css`, `app.js` – the page. Zones and stations live in `CONFIG` at the top of `app.js`.
- `data.sample.json` – example of the daily file (schema v1, SPEC.md §6.1).
- `data.json`, `history.json` – written each morning by the GitHub Actions job. Not committed by hand.
- `fonts/` – Barlow and Barlow Condensed (SIL Open Font License), self-hosted. `og.png`, `icon.svg`, `apple-touch-icon.png` – share preview and icons.
- `scripts/update_data.py` – the job's script (Python, standard library only). `scripts/fixtures/` holds test inputs.
- `.github/workflows/update-data.yml` – the schedule (daily, plus a manual "Run workflow" button).

## Deploy (GitHub Pages)
1. Create a repo and push these files to `main`.
2. Repo Settings → Pages → Source: "Deploy from a branch", branch `main`, folder `/`.
3. The site appears at `https://<user>.github.io/<repo>/` within a minute or two.

## Notes from testing (2026-12-18)
- Open-Meteo: with `precipitation_unit=inch`, `snow_depth` and `freezing_level_height` come back in **feet**, not meters. `app.js` reads `hourly_units` and converts either way.
- NWS sends `Access-Control-Allow-Origin: *`, so browser requests work. The page doesn't set a custom User-Agent (browsers can't, and NWS says the browser default is fine).
- The first station in NWS's list for the town gridpoint is a roadside sensor, so the page uses KSBS (Steamboat airport) for town and STORM (Storm Peak Laboratory, 10,531 ft) as a measured summit weather station. Single reports often have nulls, so it takes the newest non-null value from the last few reports, max 3 hours old.
- steamboat.com's mountain report renders its numbers with JavaScript. A plain page fetch shows only season totals ("41 in at mid-mountain & 56.5 in at the summit"), but the page loads them from the JSON feed `mtnpowder.com/feed?resortId=6`, which the daily job reads directly (no browser).
- The resort has two snow stake cams of its own on its Live Cams page: Mid Mountain Snow Cam (Thunderhead, 9,080 ft, official stake, cleared 5:00 a.m.) and Champagne Powder Snow Cam (Sunshine Peak, 10,384 ft, unofficial, cleared 4:00 p.m.). Automatic reading of them is not built yet. The page links to the cams instead of embedding frames. OpenSnow's Powder Vision stake cam is only a fallback.

## Daily data job
Turn on: repo Settings > Actions > General > "Allow all actions" and under Workflow permissions choose "Read and write permissions". Then Actions tab > "Update snow data" > Run workflow to try it. No secrets or tokens to add. Details: SPEC.md section 7.
