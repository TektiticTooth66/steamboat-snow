# Steamboat Snow Report: Spec

Status: plan agreed in chat on 2026-12-17. API details checked against official docs on 2026-12-18. Items marked **VERIFY** should be confirmed with a real request during the build.

## 1. Goal

One page that answers "how much snow, where on the mountain, and what's coming" for Steamboat. It splits conditions by elevation, because town, base, mid-mountain and summit get very different snow. Every number says whether it was measured or modeled, where it came from and when.

## 2. Architecture

```
Browser (live, every page load)              GitHub Actions job (daily, ~5:45 a.m. MT)
- Open-Meteo forecast, per zone               - Resort report feed (mid-mountain + summit, lifts, trails)
- NWS alerts, forecast text, snowfall grid    - SNOTEL: Tower, Dry Lake, Rabbit Ears
- NWS latest observation (town)               - Stake cam reading: not automated (`webcam_stakes` is `[]`)
- Resort report feed (every 2 min, live)      - Templated summary (no AI)
            |                                              |
            v                                              |
      index.html + app.js  <---- fetch('data.json') -------+  (the job commits data.json to the repo)
```

Files: `index.html`, `styles.css`, `app.js`, `data.json`, `data.sample.json` (for local testing), `README.md`.
Hosting: GitHub Pages from the repo's main branch. No build step.

## 3. Elevation zones

Coordinates are starting points. Adjust in the config object at the top of `app.js`. Open-Meteo's `elevation` is in **meters**.

| Zone | Where | Lat, Lon | Elev ft (m) | Measured anchor | Modeled |
|---|---|---|---|---|---|
| Town | Downtown Steamboat Springs | 40.4850, -106.8317 | 6,700 (2042) | NWS latest observation | Open-Meteo, NWS grid |
| Base | Gondola Square | 40.4573, -106.8045 | 6,900 (2103) | none | Open-Meteo |
| Mid-mountain | Resort mid-mountain snow stake | 40.4531, -106.7713 | 9,029 (2752) | Resort report (stake) | Open-Meteo |
| Summit | Resort summit snow stake (Storm Peak area) | 40.4487, -106.7469 | 10,315 (3144) | Resort report (stake) | Open-Meteo |
| Rabbit Ears Pass | Rabbit Ears SNOTEL | 40.3678, -106.7404 | 9,390 (2862) | SNOTEL 709 | Open-Meteo |

Extra stations, not their own rows: **Tower SNOTEL 825** (10,610 ft, Buffalo Pass road; Buffalo Pass zone removed from the page 2026-12-18 at Ethan's request, still used for the season chart and % of normal) and **Dry Lake SNOTEL 457**, 8,240 ft, 40.534, -106.7813. It sits between the base and mid-mountain elevations, near the Buffalo Pass road.

Stake coordinates come from OpenSnow's station list for Steamboat. SNOTEL ids and elevations come from the NRCS report generator headers ("SNOTEL 825: Tower, CO, 10610 ft", "Dry Lake (457) 8240 ft", "Rabbit Ears (709) 9390 ft"). SNOTEL sites aren't on the ski runs, so always show the station name and elevation next to their numbers.

## 4. Page layout (mobile first, top to bottom)

Look: trail-map signage. Alpine navy header with a ridge line, white panels with a navy rule under condensed uppercase headings (Barlow Condensed, self-hosted in `fonts/`), run-difficulty signs, red-and-white snow stakes. A solid green dot marks a measured number, a hollow grey ring a forecast-model number.

1. **Header** with the last-updated time, then NWS alert banners (red warning, amber advisory) and a blue powder alert when the summit forecast shows 6+ in within 48 h.
1b. **One-liner** in the header: "Go early / Worth going / Decent day / Groomer day" from the powder meter, then up to four clauses: new snow and surface, cold (feels-like ≤0°F) or warmth (≥40°F), summit gusts 40+ mph in the next 10 h (wind holds), more snow in 24 h or the next snow day, and busy crowds.
2. **Powder meter**: our own 0–10 score (also +1 for leftovers when 48 h minus 24 h is 6"+, +1 instead of the next-24 h points when 2"+ is forecast during the rest of today's lift hours, ±1 measured snow quality; 1 point per inch of measured summit new snow up to 7, +1/+2 for 2+/5+ in forecast in 24 h, −1/−2 for summit gusts 28+/40+ mph in the next 12 h, ±1 for cold ≤20°F / warm ≥32°F when there is new snow), with every point listed.
2b. **Right now** tiles: new snow 24 h (summit, mid below), base depth, lifts open, runs open (+ acres, groomed), summit weather (resort station, else NWS Storm Peak Lab, else model), surface conditions.
3. **Snowpack**: an illustrated Mount Werner profile with the snow blanket drawn from the resort's base depths (packed layer) and 24 h new snow (bright top layer), snow stakes with callouts at mid-mountain and summit, falling snow when it is snowing at the summit. Depth is exaggerated and says so. Beside it: season total, storm total, last 7 days, last 48 h, snowpack % of normal (Tower SNOTEL).
4. **Morning report**: resort notice, the generated one-line summary, and an excerpt of the resort's own 5 a.m. report with a link.
5. **Lifts and runs**: every lift with status and today's hours (closed lifts folded away), runs open by difficulty sign, groomed runs list.
6. **Conditions by elevation**: one row per zone, highest first: now, last 24 h, snow depth (measured where there is a station), next 24 h and 72 h (model, with a bar).
6a. **Snow outlook, our blend**: "Next 72 hr at the summit: X to Y inches, most likely about Z", a confidence word (models agree / some spread / models disagree), a range bar (middle 80% of runs) with a dot per model's middle run and a little skier at the most likely amount, and chance chips for 1/3/6/12"+. See 5.3.
6b. **Next 48 hours at the summit**: hourly Open-Meteo snowfall bars with lift hours (about 8:30–3:30) and night shaded, and totals for lift hours vs off-hours. Behind the bars: the blend's running total as a shaded likely range (10th–90th percentile) with a dashed average line and a skier at its end.
6c. **Storm tracker**: when the resort's storm total is above 0 and snow fell in 48 h or more is coming: storm total, last 24/48 h, and modeled snow until the next 12-hour dry spell. Otherwise the next day with 1"+ forecast. Below it, "forecast vs what fell": history.json `fc_next24_in` (Open-Meteo summit next 24 h, saved each run) against the next morning's resort summit 24 h.
6c2. **Measured snow quality** (in the storm tracker): for each SNOTEL station, add up depth and water gains on the days in the last 5 when both rose; with 3"+ of depth, ratio = depth / water. Mean of stations: 15:1+ "Champagne", 10–15 average, under 10 dense. The powder meter adds +1 at 15:1+ or −1 under 9:1 when there is 2"+ new.
6d. **Crowd hint** (top of Lifts and runs): an estimate, labeled as one. +2 weekend, +2 holiday period (Dec 19–Jan 4, MLK and Presidents' weekends, Thanksgiving weekend, Mar 7–29), +2 for 6"+ new (+1 for 3"+), +1 if under half the lifts are open, −1 at summit ≤ −5°F. Quiet 0, Moderate 1–2, Busy 3–4, Very busy 5+.
7. **10-day forecast** for summit and mid-mountain with icons and, per day, a vertical range bar from the blend (middle 80%, median tick, skier), the likely range and the chance of 1"+ (falls back to the single-model bar when the blend fails). Tapping a day opens a detail panel: high/low and coldest feels-like, snow (lift hours vs before 9 a.m.), peak gust and time, strongest wind, freezing level range, cloud and precipitation hours, sunrise/sunset, water, an hourly snow + temperature chart, a 3-hourly table, and the NWS text for that day (town point).
8. **This season** (stations drawn as layered, gradient-filled ridges with monotone-cubic curves; daily SNOTEL depth softened with a 1-2-1 average to remove sensor jitter, latest point unchanged, and the chart says so) (also a "snow by day" calendar: resort summit 24 h where history.json has it, Tower SNOTEL daily depth gain before that, dashed): SNOTEL snow depth since Oct 1 for three stations plus the resort's summit base by day, and snow water vs the 1991–2020 median.
9. **Wind and storm**: peak summit gust (lift holds), freezing level, Open-Meteo vs NWS town snow.
10. **Snow cams**: both resort YouTube streams, muted autoplay.
11. **NWS forecast text** (folded), **Other reports** links (resort, CAIC, COtrip, OpenSnow, NWS, SNOTEL), footer credits.

Friendly look (2026-12-18): rounded panels with a soft shadow, a round icon badge on each heading, a chairlift in the header, a little skier (filled figure: red jacket, helmet and goggles, bent knees, poles, two skis with tips, snow spray; tilted to the slope and facing downhill on rising lines) on the snowpack graphic, the season chart, the outlook bar, the 48-hour running total and the 10-day range bars.

Theme: a header switch cycles Auto (follows the device's light/dark setting), Light and Dark, saved in localStorage.

Share preview: `og.png` (1200×630), `icon.svg`, `apple-touch-icon.png`.

### Round 9 redesigns (2026-12-18)
- **Header scene**: an original illustrated skyline (Sunshine Peak, Storm Peak, Mount Werner labels; gondola line; white caps whose length follows the summit base depth) drawn by `heroScene()`. Sky follows the time of day in Denver from Open-Meteo sunrise/sunset: dawn, day, dusk (alpenglow) or night (stars, moon). Weather in the sky from the summit's current weather code: sun, clouds, or falling snow.
- **Trail-sign tiles**: the right-now tiles look like metal trail signs (navy header strip, bolts).
- **Storm layers** (Snowpack panel): each storm's new snow this season stacked like a snow pit, oldest at the bottom, with today's measured depth as a dashed line. Storm = run of days with 1"+ new (resort summit 24 h, or Tower depth gain before the resort log), one dry day allowed inside, 3"+ total.
- **Conditions by elevation**: on screens 700 px and wider, an SVG side view of the mountain with a card pinned at each zone's elevation; a button switches to the table (which has sources). Phones show the table.
- **Wind on the mountain**: a pennant on the summit stake (length and droop from summit gust, pointing downwind) and animated wind streaks when gusts are 15+ mph. The Wind tile lists exposed upper lifts (our list: Storm Peak, Sunshine, Morningside, Pony Express, Four Points, Gondola, filtered to lifts in the resort feed) when 48 h gusts reach 32+ mph.
- **Last season**: `history.json.last_season` (Tower SNWD and WTEQ, last season's Oct 1 to 30 days past today's date, one extra NRCS request per run) drawn as a dashed ghost ridge, plus "X more/less than this date last season". NRCS publishes no depth median, so "normal" stays on the water bars.
- **Page snowfall**: a canvas behind the panels while it's snowing at the summit; a one-time burst of flakes when the powder meter is 7+. Off with prefers-reduced-motion. `?fx=snow` / `?fx=powder` force them for testing.
- **Phones**: the 10-day strip scrolls sideways with snap; tapping a day opens a bottom sheet (drag down, tap outside, Esc or Close).
- **Refresh**: header Refresh button, pull down at the top on a phone, and automatically when the tab comes back after 30+ minutes. The header line reads "Checked HH:MM MT · daily data from …" and turns amber if the daily data is over 30 hours old, missing, or a forecast failed.

### Round 10: mountain graphic (2026-12-18)
- **Terrain**: `MTN_PROFILE` is Open-Meteo elevation data (Copernicus 90 m DEM) sampled along town → gondola base → mid-mountain stake → summit stake → Storm Peak ridge → Mount Werner → south slope, 1-2-1 smoothed, with the flat valley compressed horizontally. The 90 m data rounds off peaks (Mount Werner reads about 10,420 ft, not 10,568).
- **Lifts**: Gondola, Thunderhead, Storm Peak, Sunshine and Morningside drawn as schematic cables along the profile (positions approximate), green when open or scheduled, amber on hold, dashed grey when closed; a ⚑ when summit gusts are 40+ mph on an exposed open lift. A "Lifts drawn" key sits under the picture.
- **Tap**: tapping the slope shows that elevation's snow depth and new snow (interpolated between the stakes), temperature and next 24/72 h snow (interpolated between base, mid and summit). Tapping a stake highlights its close-up.
- **Sky**: same time-of-day phases as the header (dawn, day, dusk, night) with sun, moon, stars or clouds.
- **Snow texture**: the fresh layer is fluffy at 15:1 or more measured snow-to-water, dense under 10:1, plain otherwise (only when 1"+ is new).
- **Grooming and bumps**: corduroy on the lower mountain and Sunshine in proportion to groomed ÷ open runs; moguls on the Storm Peak steeps when black or double-black runs are open. Decorative, not run-accurate.
- **Time slider**: drag or play through the season. Days in history.json's resort log use the resort's numbers; earlier days scale Tower SNOTEL depth by today's resort-to-Tower ratio and say "(est.)".
- **Stake close-ups**: a new-snow stake for summit and mid-mountain with inch marks (red and white every 3") and the 24 h reading.
- **Skiers**: 1 on quiet days, 2 moderate, 4 busy, 6 very busy, from the crowd estimate.

### Countdown and season card (2026-12-18)
- **Countdown** (header pill): the first day from today whose blend gives a 20%+ chance of 6"+ at the summit ("3 days · Next 6"+ day: Monday, 40% chance"). Otherwise the first day with a 40%+ chance of 1"+ or a median of 1"+; otherwise "Dry". Hidden if the blend failed.
- **Season card** (This season panel): a 1200×630 PNG drawn on a canvas in the browser: season snowfall and summit base (resort), biggest day, days with 6"+, storms of 3"+ (resort stake, Tower SNOTEL before the log), and Tower snowpack vs normal, over the real mountain profile with the skier. Share uses the phone's share sheet (Web Share with a file) where supported, else it downloads.

## 5. Live sources (browser)

### 5.1 Open-Meteo forecast
- Fallback (2026-12-27): the browser keeps each zone's last reply; under an hour old it is reused unless the visitor asks for a refresh, and under 6 hours old it covers a failed request. Otherwise the zone uses the NWS grid forecast (about 7 days, no freezing level), labeled as NWS.
- Endpoint: `https://api.open-meteo.com/v1/forecast`. Keyless, browser-friendly, non-commercial, CC BY 4.0, under 10,000 calls a day.
- One request per zone (or one multi-location request with comma-separated `latitude`, `longitude` and `elevation` lists, **VERIFY** response shape).
- `elevation=<meters>` sets the height used for statistical downscaling. This is what gives each zone its own numbers. (`elevation=nan` would disable it. Don't use that.)
- Parameters:
  ```
  latitude, longitude, elevation
  timezone=America/Denver
  temperature_unit=fahrenheit
  wind_speed_unit=mph
  precipitation_unit=inch
  past_days=3
  forecast_days=10
  hourly=temperature_2m,apparent_temperature,precipitation,snow_depth,freezing_level_height,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code,cloud_cover
  ```
- Keep to ten hourly variables (more count as extra calls). Current and daily values are worked out from the hours (`atThisHour`, `dailyFromHourly`).
- Units to watch: `snowfall` and `snowfall_sum` follow `precipitation_unit` (inches here). Tested 2026-12-18: with `precipitation_unit=inch`, `snow_depth` and `freezing_level_height` also come back in **feet** (meters otherwise). Read `hourly_units` and convert either way.
- Last-24 h modeled snowfall = sum of hourly `snowfall` over the past 24 hourly steps up to now. Next-24/72 h = sum forward.
- `models` defaults to best match. Optional later: compare against an NBM or HRRR run via `models=` (**VERIFY** the exact model ids on the docs page).

### 5.3 Ensemble blend ("our blend", added 2026-12-18)
- Endpoint: `https://ensemble-api.open-meteo.com/v1/ensemble` (keyless, CORS `*`, same terms as 5.1). One request at mid-mountain, saved like 5.1 (since 2026-12-27; the summit's temperatures are shifted by the 6.5°C per km that Open-Meteo itself uses): `hourly=precipitation,temperature_2m`, `cell_selection=nearest`, both at the mid-mountain lat/lon (the summit point sits on a cell edge and the Canadian model there reads the dry cell east of the divide), `models=ecmwf_ifs025,gfs025,icon_seamless,gem_global`, `forecast_days=10`, mid-mountain elevation, same units/timezone as 5.1. Snow (changed 2026-12-24) = water × ratio, 8:1 at 32°F rising to 18:1 at 7°F and colder, zero at 34°F and up; summit × 1.25 (`snowFactor`). Open-Meteo's own `snowfall` is a flat 7:1 and is not used. The headline is the average of all runs, and `applyBlend` puts it into every hourly/daily/next-N-hours snow amount for that zone. `scripts/update_data.py` uses the same formula (`snow_from_water`); change both together. The 1.25 rests on about two weeks of stake readings: re-check it against `history.json`.
- That is 143 runs: ECMWF 51, GFS 31, ICON 40, GEM 21. Response keys use different suffixes from the request names: `precipitation_member01_ecmwf_ifs025_ensemble`, `..._ncep_gefs025`, `..._icon_seamless_eps`, `..._gem_global_ensemble` (the control run has no `_memberNN`). Map them in `ENS_KEYS`. Models end at different ranges (ICON after about 7.5 days), so each day uses only the runs that cover all of its hours, reweighted.
- Weighting: each model counts equally (each run weighs 1 / models / runs in that model), so ECMWF's 51 runs don't drown out GEM's 21.
- Outputs: next 72 h total p10/average/p90 and P(≥1, 3, 6, 12"); each model's average; cumulative next-48 h p10/average/p90 by hour; per local day p10/average/p90 and P(≥1").
- Confidence (spread = p90 − p10 of the 72 h total): "Models agree: quiet" when p90 < 0.5"; "Models agree" ≤ 2"; "Some disagreement" ≤ 6"; else "Models disagree a lot".
- If the request fails the page falls back to the single best-match forecast and hides the blend parts. Cost: about 14 rate-limit units per call, far below the free limits.

### 5.2 National Weather Service (api.weather.gov)
- Free and open for any use. NWS asks API clients to send an identifying User-Agent. Browsers can't override it, so the page relies on the browser's own header. Tested 2026-12-18: NWS returns `Access-Control-Allow-Origin: *`. Requests take `Accept: application/geo+json`.
- Steps, run once per page load for the town point (and optionally the summit point):
  1. `GET https://api.weather.gov/points/40.4850,-106.8317` returns `properties.forecast`, `forecastHourly`, `forecastGridData`, `observationStations`. Don't hard-code the grid URLs, because NWS says they can change. Cache the `/points` result in `localStorage` for 24 h.
  2. `GET {forecast}` gives the written 12-hour periods. Show the first 4.
  3. `GET {forecastGridData}` gives `properties.snowfallAmount.values[]`, each with `validTime` (ISO 8601 start/duration like `2026-12-18T12:00:00+00:00/PT6H`) and `value` in **mm**. Parse the durations and sum the next 48 h, then convert to inches. The field is sometimes missing (known issue), so hide the comparison if it is.
  4. Town observations: use KSBS (the first station in NWS's list is a roadside sensor). Summit: STORM (Storm Peak Laboratory, 10,531 ft). For each, `GET https://api.weather.gov/stations/{id}/observations?limit=8` and take the newest non-null value of each field (max 3 h old) for the town's measured temperature, wind and conditions. Values come in metric with `unitCode`, so convert them.
  5. `GET https://api.weather.gov/alerts/active?point=40.4850,-106.8317` for alerts. Also query the summit point and merge the results by alert `id`, since mountain zones can have their own warnings.
- On HTTP 429 or 5xx, retry once after 5 s, then show "NWS unavailable".

## 6. Daily data (GitHub Actions into data.json)

### 6.1 `data.json` format (contract)

```json
{
  "schema_version": 1,
  "generated_at": "2026-12-18T06:14:00-07:00",
  "summary": {
    "text": "8 inches at the summit overnight, 5 at mid-mountain. Light snow tapers by noon; another system Saturday night.",
    "storm_alert": false
  },
  "resort": {
    "source_url": "https://www.steamboat.com/the-mountain/mountain-report",
    "reported_at": "2026-12-18T05:30:00-07:00",
    "mid_mountain": { "elevation_ft": 9029, "new_24h_in": 5, "new_48h_in": 7, "base_depth_in": 38, "season_total_in": 82 },
    "summit":       { "elevation_ft": 10315, "new_24h_in": 8, "new_48h_in": 11, "base_depth_in": 51, "season_total_in": 104 },
    "lifts_open": 16, "lifts_total": 23,
    "trails_open": 120, "trails_total": 182,
    "comment": "Short text from the resort report, max 280 chars, or null"
  },
  "snotel": [
    {
      "id": "825:CO:SNTL", "name": "Tower", "zone": "buffalo_pass", "elevation_ft": 10610,
      "observed_date": "2026-12-18",
      "snow_depth_in": 41, "snow_depth_change_24h_in": 6,
      "swe_in": 9.4, "swe_change_24h_in": 0.6,
      "air_temp_f": 14.2
    }
  ],
  "webcam_stakes": [
    {
      "cam": "mid_mountain", "cam_name": "Mid Mountain Snow Cam (Thunderhead)", "elevation_ft": 9080,
      "source": "resort", "cleared_daily_at": "05:00",
      "window": "24 hr to 5:00 a.m. clearing (official stake)",
      "frame_time": "2026-12-18T04:50:00-07:00",
      "reading_in": 5, "confidence": "high", "status": "accepted",
      "note": "Agrees with resort mid-mountain 5 in."
    },
    {
      "cam": "summit", "cam_name": "Champagne Powder Snow Cam (Sunshine Peak)", "elevation_ft": 10384,
      "source": "resort", "cleared_daily_at": "16:00",
      "window": "Overnight, since 4:00 p.m. clearing (unofficial)",
      "frame_time": "2026-12-18T04:50:00-07:00",
      "reading_in": 7, "confidence": "medium", "status": "accepted",
      "note": "Consistent with resort summit 8 in over 24 h."
    }
  ],
  "cross_check": {
    "flags": [
      { "zone": "summit", "message": "Resort summit 8 in vs Tower SNOTEL +2 in depth change; check later today." }
    ]
  }
}
```

Rules:
- All times are ISO 8601 with the America/Denver offset. Depths and new snow are in inches, temperatures in °F.
- Any value the job can't get is `null`, never a guess. A whole section can be `null`.
- `confidence` is one of `high | medium | low`. `status` is one of `accepted | flagged | skipped`. `source` is `resort` or, only when a resort cam is down, `opensnow`.
- `webcam_stakes` replaced the single `webcam_stake` object on 2026-12-18, before any data.json was published, so it stays schema_version 1.
- `storm_alert` is true when the forecast shows 6+ inches in 48 h at the summit.
- The site treats `generated_at` older than 36 h as stale.
- Bump `schema_version` when the format changes, and update `app.js` and `scripts/update_data.py` in the same change.


#### Resort extras (optional, added 2026-12-18, still schema_version 1)
`resort` may also carry these keys; the page shows each one only when present:
- `operating_status`, `conditions` (surface, e.g. "Packed Powder / Machine Made"), `storm_total_in`, `open_terrain_acres`, `total_terrain_acres`, `groomed_trails`, `night_trails_open`
- `mid_mountain` / `summit` also get `new_72h_in` and `new_7d_in`
- `notice`: the resort's alert line, plain text, max 280 chars
- `report_text`: the resort's morning report minus greeting, max 700 chars, shown as a quote with a link to the full report
- `weather`: `{base|mid_mountain|summit: {observed_at, temp_f, wind_chill_f, wind_mph, gust_mph, wind_dir, skies, high_f, low_f}}` from the resort's own stations (measured)
- `lifts`: `[{name, status: open|scheduled|hold|closed, type, hours, status_since}]` ("scheduled" = runs today, before opening). `status_since` (added 2026-12-19): ISO time of the job check that first saw the current status today, or null if unchanged since the first check of the day. The feed's own UpdateDate is not used (it is the last edit, often days old).
- `lifts_checked_at` (added 2026-12-19): ISO time of the latest lift check. During lift hours the workflow runs `update_data.py --lifts-only` every 15 minutes (8:05 a.m. to 3:50 p.m. MST), which refreshes only `lifts`, `lifts_open/total`, `trails_*`, `groomed_runs` and `weather`; snow numbers, SNOTEL, summary and history.json stay as the daily run wrote them. The page shows lift changes today and, only when summit or mid-mountain gusts reach 35 mph in lift hours, an hourly wind-hold risk strip from Open-Meteo (modeled).
- **Live resort report in the browser** (2026-12-21 lifts, 2026-12-22 everything): the page reads `https://mtnpowder.com/feed?resortId=6` itself (`parseResortFeed` in `app.js`, mirroring `parse_resort`) on load, on Refresh and every 2 minutes while visible, and overlays it on `data.json`'s `resort`. Each request carries a unique `t=`: without it, cached copies sometimes lack the header that lets a browser read them. All sources reload every 15 minutes while visible and on return after 2 minutes. SNOTEL, history and the summary still come from the daily job. If the feed fails, the page shows `data.json`, with lifts marked "Not live right now".
- `trails_by_level`: `{green|blue|blue_black|black|double_black|park: {open, total}}`
- `groomed_runs`: names of open runs groomed today
- `groomed_by_level` (added 2026-12-19): the same runs split by difficulty, `{green|blue|blue_black|black|double_black|park|other: [names]}`. The feed has no lift or area for a run, so the page groups groomers by difficulty only.
- Any section may carry `"stale": true` (kept from the last good run); `source_status` lists `ok|stale|failed` per source.

### 6.3 `history.json` (season history, written by the same job)
```json
{"schema_version":1,"season_start":"2026-10-01","updated_at":"...",
 "snotel":{"825:CO:SNTL":{"name":"Tower","zone":"buffalo_pass","elevation_ft":10610,
   "dates":["2026-10-01",...],"depth_in":[...],"swe_in":[...],"swe_median_in":[...]}},
 "resort":[{"date":"2026-12-17","mid_base_in":22,"summit_base_in":39,"mid_24h_in":3,"summit_24h_in":2,"season_total_in":54,"storm_total_in":31,"fc_next24_in":0.0}]}
```
SNOTEL series are refetched in full every run from Oct 1 (report generator, `WTEQ::value,WTEQ::median_1991,SNWD::value`), so they backfill themselves. The resort has no history feed, so `resort` gains one row per day from the first run on. The page draws the season chart and "% of normal" from this file and hides them if it is missing.

### 6.2 SNOTEL pull
The NRCS report generator serves CSV with no key. Daily values for the last 8 days, one station per request:
```
https://wcc.sc.egov.usda.gov/reportGenerator/view_csv/customSingleStationReport/daily/825:CO:SNTL|id=""|name/-7,0/WTEQ::value,SNWD::value,PREC::value,TOBS::value
```
Swap in `457:CO:SNTL` (Dry Lake) and `709:CO:SNTL` (Rabbit Ears). Lines starting with `#` are header comments. The column header is `Date,Snow Water Equivalent (in),Snow Depth (in),Precipitation Accumulation (in),Air Temperature Observed (degF)`. Take the latest row, and compute the 24 h change from the row before. (Hourly variant: replace `daily` with `hourly` and `-7,0` with `-47,0`.) The NRCS AWDB REST API at `wcc.sc.egov.usda.gov/awdbRestApi/` is an alternative.

## 7. Daily job (GitHub Actions, free, no AI)

`.github/workflows/update-data.yml` also runs at 16, 18, 20 and 22 UTC with `--only-if-stormy` (does nothing unless the last summit 24 h was 2"+, 2"+ is forecast in 24 h, or storm_alert). It runs `scripts/update_data.py` (Python standard library only, no secrets) every day at 12:45 UTC (5:45 a.m. MST, 6:45 a.m. MDT) with a 13:45 UTC backup run that is skipped if data.json was committed in the last 3 hours. It can also be started by hand (Actions tab, "Run workflow"). The commit uses the workflow's own `GITHUB_TOKEN` (`contents: write`) and touches only `data.json` and `history.json`.

Sources:
- **Resort report:** the JSON feed `https://mtnpowder.com/feed?resortId=6` (Steamboat), the same feed the mountain report page loads. Fields used: `SnowReport.MidMountainArea` / `SummitArea` (`Last24HoursIn`, `Last48HoursIn`, `BaseIn`), `SnowReport.LastUpdate`, `SeasonTotalIn`, `TotalOpenLifts`, `TotalLifts`, `TotalOpenTrails`, `TotalTrails` (all inside `SnowReport`). No browser is needed. Season total is one resort-wide number, shown on both zones. Missing values stay `null`. `comment` is always `null` (the feed's report text is long HTML).
- **SNOTEL:** the CSV in section 6.2 for Tower, Rabbit Ears and Dry Lake.
- **Summary:** a template from the resort numbers plus the Open-Meteo summit forecast. `storm_alert` is true at 6+ in within 48 h.
- **Cross-check flags:** the two SNOTEL-versus-resort rules only (resort 10+ in with no SNOTEL gain of 2+ in, or resort 0 with two stations up 4+ in).
- **Stake cams:** `webcam_stakes` is always `[]`. The page's "Snow cams" section only links the two resort cams. If readings are added later, fill the array as in 6.1 and the page shows them automatically.

Failure handling:
- Each source is independent. If one fails, its previous section is kept with `"stale": true` (the page says it is old) and the run still succeeds.
- `source_status` in data.json records `ok`, `stale` or `failed` per source.
- If every source fails, the script exits with an error, writes nothing, and the workflow run shows red (GitHub emails the repo owner on failed scheduled runs by default). The site greys out data older than 36 h.
- Output is validated (required keys, timestamp format, no NaN) before it is written.
- Scheduled workflows are paused by GitHub after 60 days without repo activity. The daily data commit counts as activity, so this should not happen while the job works.

Test locally: `python3 scripts/update_data.py --out /tmp/data.json --resort-file scripts/fixtures/resort.json --snotel-dir scripts/fixtures/snotel --no-forecast`

Later option: read the stake cams (needs a vision model or a browser plus image reading, so a paid or local model).

## 8. Build order

1. Scaffold the files and zone config. Commit `data.sample.json` that matches section 6.1.
2. Open-Meteo zone cards and the 10-day strip.
3. NWS alerts banner, written forecast, town observation, gridpoint snowfall comparison.
4. `data.json` loading: summary, resort anchors, SNOTEL, webcam, flags, with stale and missing handling.
5. Elevation gap chart, storm and wind panel.
6. Footer credits, mobile polish, deploy to GitHub Pages.
7. Daily GitHub Actions job (done).

## 9. Open questions (checked 2026-12-18, see README notes)
- Resort report URL is still https://www.steamboat.com/the-mountain/mountain-report. Its daily numbers load with JavaScript from the mtnpowder.com JSON feed (section 7), which the daily job reads directly.
- The resort runs two snow stake cams of its own on https://www.steamboat.com/the-mountain/live-cams: Mid Mountain Snow Cam (official, cleared 5:00 a.m.) and Champagne Powder Snow Cam (summit, unofficial, cleared 4:00 p.m.). OpenSnow's Powder Vision mid-mountain cam is the fallback.
- NWS CORS works from the browser.

Still open:
- Confirm with a browser that the resort report shows separate mid-mountain and summit 24 h numbers every day (the plain page text only shows season totals).
- Whether the stake cams are lit well enough to read at 4:50 a.m. (sunrise is about 7:20 a.m. in December). If they aren't, the cam reads will mostly be "skipped" until later in the season. Reading the summit cam again at 3:50 p.m. would add a daylight 24 h check.
- Terms: the cam page has no cam-specific terms, only Alterra's general site terms. Reading a frame to get a number is low risk. Don't embed or rehost frames without the resort's permission.
- Decide whether the summit zone should use the summit stake elevation (10,315 ft) or the Storm Peak weather station (10,504 ft). The spec uses the stake, so that measured and modeled numbers describe the same spot.
