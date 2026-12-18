# Steamboat Snow Report: Spec

Status: plan agreed in chat on 2026-12-17. API details checked against official docs on 2026-12-18. Items marked **VERIFY** should be confirmed with a real request during the build.

## 1. Goal

One page that answers "how much snow, where on the mountain, and what's coming" for Steamboat. It splits conditions by elevation, because town, base, mid-mountain and summit get very different snow. Every number says whether it was measured or modeled, where it came from and when.

## 2. Architecture

```
Browser (live, every page load)              Hermes (scheduled, once each morning ~6:15 a.m. MT)
- Open-Meteo forecast, per zone               - Resort snow report (mid-mountain + summit stake, lifts, trails)
- NWS alerts, forecast text, snowfall grid    - SNOTEL: Tower, Dry Lake, Rabbit Ears
- NWS latest observation (town)               - Webcam stake frame read (cross-check only)
            |                                 - Short written summary
            v                                              |
      index.html + app.js  <---- fetch('data.json') -------+  (Hermes commits data.json to the repo)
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
| Buffalo Pass | Tower SNOTEL | 40.5374, -106.6768 | 10,610 (3234) | SNOTEL 825 | Open-Meteo |
| Rabbit Ears Pass | Rabbit Ears SNOTEL | 40.3678, -106.7404 | 9,390 (2862) | SNOTEL 709 | Open-Meteo |

Extra cross-check, not its own card: **Dry Lake SNOTEL 457**, 8,240 ft, 40.534, -106.7813. It sits between the base and mid-mountain elevations, near the Buffalo Pass road.

Stake coordinates come from OpenSnow's station list for Steamboat. SNOTEL ids and elevations come from the NRCS report generator headers ("SNOTEL 825: Tower, CO, 10610 ft", "Dry Lake (457) 8240 ft", "Rabbit Ears (709) 9390 ft"). SNOTEL sites aren't on the ski runs, so always show the station name and elevation next to their numbers.

## 4. Page layout (mobile first, top to bottom)

1. **Header.** "Steamboat Snow Report", the last-updated time, and an NWS alert banner when there are active alerts (red for warnings, amber for advisories and watches). Tapping the banner opens the alert text.
2. **Morning summary.** Two or three lines from Hermes ("Resort report, updated 6:12 a.m."). Hidden if `data.json` is missing or stale.
3. **Zone cards.** One card per zone, stacked on mobile and in a grid on desktop. Each card shows:
   - Measured: 24 h / 48 h / base depth (resort or SNOTEL), each with a `MEASURED` tag, its source and its time.
   - Modeled: current temp, wind and gusts, last-24 h snowfall, next-24 h and next-72 h snowfall, each with a `MODELED` tag.
   - A flag icon when Hermes marked a cross-check disagreement.
4. **Elevation snow gap.** A small bar chart of modeled next-72 h snowfall for each zone, town to summit. It shows how much more snow falls up high.
5. **7-day forecast.** A daily strip for the summit and base, each day with high and low temp, snowfall and weather icon. Below it, the NWS written forecast for the town point (first 4 periods).
6. **Storm and wind panel.** Peak gusts at the summit over the next 48 h (possible lift holds above ~40 mph), freezing level, and NWS gridpoint snowfall against Open-Meteo for the next 48 h at the town point.
7. **Resort status.** Lifts open/total, trails open/total and the resort's own comment, from `data.json`. Links to the resort's snow report and webcam pages.
8. **Webcam stake check.** For each of the resort's two snow stake cams: Hermes's reading, the time window it covers, confidence and status (accepted / flagged / skipped). A link to the resort's cam page, not an embedded image.
9. **Footer.** "Weather data by Open-Meteo.com" (link, CC BY 4.0), "Forecasts and alerts: National Weather Service", "Snowpack: USDA NRCS SNOTEL", "Resort data: Steamboat Ski Resort snow report". Note: modeled numbers are estimates.

## 5. Live sources (browser)

### 5.1 Open-Meteo forecast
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
  forecast_days=7
  current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,snowfall,cloud_cover
  hourly=temperature_2m,snowfall,snow_depth,freezing_level_height,wind_gusts_10m,weather_code
  daily=weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,precipitation_sum,wind_gusts_10m_max
  ```
- Units to watch: `snowfall` and `snowfall_sum` follow `precipitation_unit` (inches here). Tested 2026-12-18: with `precipitation_unit=inch`, `snow_depth` and `freezing_level_height` also come back in **feet** (meters otherwise). Read `hourly_units` and convert either way.
- Last-24 h modeled snowfall = sum of hourly `snowfall` over the past 24 hourly steps up to now. Next-24/72 h = sum forward.
- `models` defaults to best match. Optional later: compare against an NBM or HRRR run via `models=` (**VERIFY** the exact model ids on the docs page).

### 5.2 National Weather Service (api.weather.gov)
- Free and open for any use. NWS asks API clients to send an identifying User-Agent. Browsers can't override it, so the page relies on the browser's own header. Tested 2026-12-18: NWS returns `Access-Control-Allow-Origin: *`. Requests take `Accept: application/geo+json`.
- Steps, run once per page load for the town point (and optionally the summit point):
  1. `GET https://api.weather.gov/points/40.4850,-106.8317` returns `properties.forecast`, `forecastHourly`, `forecastGridData`, `observationStations`. Don't hard-code the grid URLs, because NWS says they can change. Cache the `/points` result in `localStorage` for 24 h.
  2. `GET {forecast}` gives the written 12-hour periods. Show the first 4.
  3. `GET {forecastGridData}` gives `properties.snowfallAmount.values[]`, each with `validTime` (ISO 8601 start/duration like `2026-12-18T12:00:00+00:00/PT6H`) and `value` in **mm**. Parse the durations and sum the next 48 h, then convert to inches. The field is sometimes missing (known issue), so hide the comparison if it is.
  4. Town observations: use KSBS (the first station in NWS's list is a roadside sensor). Summit: STORM (Storm Peak Laboratory, 10,531 ft). For each, `GET https://api.weather.gov/stations/{id}/observations?limit=8` and take the newest non-null value of each field (max 3 h old) for the town's measured temperature, wind and conditions. Values come in metric with `unitCode`, so convert them.
  5. `GET https://api.weather.gov/alerts/active?point=40.4850,-106.8317` for alerts. Also query the summit point and merge the results by alert `id`, since mountain zones can have their own warnings.
- On HTTP 429 or 5xx, retry once after 5 s, then show "NWS unavailable".

## 6. Daily data (Hermes into data.json)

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
- Any value Hermes can't get is `null`, never a guess. A whole section can be `null`.
- `confidence` is one of `high | medium | low`. `status` is one of `accepted | flagged | skipped`. `source` is `resort` or, only when a resort cam is down, `opensnow`.
- `webcam_stakes` replaced the single `webcam_stake` object on 2026-12-18, before any data.json was published, so it stays schema_version 1.
- `storm_alert` is true when the forecast shows 6+ inches in 48 h at the summit (Hermes also pings Ethan when it's true).
- The site treats `generated_at` older than 36 h as stale.
- Bump `schema_version` when the format changes, and update `app.js` and the Hermes prompt in the same change.

### 6.2 SNOTEL pull (for Hermes)
The NRCS report generator serves CSV with no key. Daily values for the last 8 days, one station per request:
```
https://wcc.sc.egov.usda.gov/reportGenerator/view_csv/customSingleStationReport/daily/825:CO:SNTL|id=""|name/-7,0/WTEQ::value,SNWD::value,PREC::value,TOBS::value
```
Swap in `457:CO:SNTL` (Dry Lake) and `709:CO:SNTL` (Rabbit Ears). Lines starting with `#` are header comments. The column header is `Date,Snow Water Equivalent (in),Snow Depth (in),Precipitation Accumulation (in),Air Temperature Observed (degF)`. Take the latest row, and compute the 24 h change from the row before. (Hourly variant: replace `daily` with `hourly` and `-7,0` with `-47,0`.) The NRCS AWDB REST API at `wcc.sc.egov.usda.gov/awdbRestApi/` is an alternative.

## 7. Hermes task prompt

Two scheduled runs, America/Denver, Nov through Apr:
- **4:50 a.m. cam read.** The mid-mountain stake is cleared at 5:00 a.m., so a frame taken after that shows almost nothing. This run only reads both stake cams (step 3) and saves the result to `cam-reading.json` in Hermes's own workspace, never in the repo.
- **6:15 a.m. main run.** Everything else. It picks up `cam-reading.json` from the 4:50 run.

Both cams are listed on the resort's [Live Cams page](https://www.steamboat.com/the-mountain/live-cams):

| Cam | Where | Elev | Cleared | What a 4:50 a.m. frame shows |
|---|---|---|---|---|
| Mid Mountain Snow Cam | Thunderhead Lodge | 9,080 ft | 5:00 a.m. daily | Full 24 h, the same window as the resort's official number |
| Champagne Powder® Snow Cam | Top of Sunshine Peak | 10,384 ft | 4:00 p.m. daily | Overnight snow since 4 p.m. (the resort calls it unofficial) |

The page has no direct image URLs (the feeds load by script), so Hermes needs a browser and takes a screenshot of the cam player. Fallback: if a resort cam won't load, use OpenSnow's "Snow Stake Mid-Mtn" Powder Vision cam for mid-mountain and set `source` to `opensnow`.

The prompt:

```
You maintain data.json for the Steamboat Snow Report site in the GitHub repo <OWNER>/<REPO> (branch main).
Each morning, build a fresh data.json that follows schema_version 1 exactly (see SPEC.md section 6.1 in the repo), then commit it with the message "data: daily update YYYY-MM-DD".

1. RESORT REPORT. Open the Steamboat mountain report page (https://www.steamboat.com/the-mountain/mountain-report; if it moved, find the official snow report on steamboat.com). Record, for mid-mountain and summit separately: new snow 24 h, 48 h, base depth, season total; plus lifts open/total, trails open/total, the report time, and a comment of at most 280 characters. Copy numbers exactly as published. If a value is not shown, use null. Do not estimate.

2. SNOTEL. Download the daily CSV for 825:CO:SNTL (Tower, zone buffalo_pass), 709:CO:SNTL (Rabbit Ears, zone rabbit_ears) and 457:CO:SNTL (Dry Lake, zone cross_check) using the URL pattern in SPEC.md section 6.2. Use the latest row; compute 24 h changes from the previous row. Use null for blank cells.

3. WEBCAM STAKES (cross-check only; done by the 4:50 a.m. run, then read from cam-reading.json). Open https://www.steamboat.com/the-mountain/live-cams in a browser. For each of the two snow stake cams, "Mid Mountain Snow Cam" (Thunderhead, 9,080 ft, cleared 5:00 a.m.) and "Champagne Powder Snow Cam" (Sunshine Peak, 10,384 ft, cleared 4:00 p.m.), take ONE still frame of the live view. Read the new snow on the stake in inches and rate your confidence high/medium/low. Fill webcam_stakes with cam, cam_name, elevation_ft, source "resort", cleared_daily_at, window ("24 hr to 5:00 a.m. clearing (official stake)" or "Overnight, since 4:00 p.m. clearing (unofficial)"), frame_time, reading_in, confidence, status and note. Set status "skipped" with a note if it is too dark, the lens is fogged or covered, the stake is buried or plastered, or you cannot read the markings. If a resort cam will not load, you may use OpenSnow's Snow Stake Mid-Mtn cam for mid-mountain with source "opensnow"; otherwise mark it skipped. Never invent a reading. Do not store, commit or republish the image.

4. CROSS-CHECK. Compare the resort mid-mountain and summit 24 h numbers against each other, the cam readings, and SNOTEL depth changes. Add a flag to cross_check.flags (zone "mid_mountain" or "summit") when:
   - the mid-mountain cam and the resort mid-mountain 24 h differ by more than 3 in (set that cam's status "flagged"),
   - the summit cam's overnight reading is more than 3 in above the resort summit 24 h (overnight can't exceed 24 h; set status "flagged"),
   - resort summit 24 h is 10+ in but no SNOTEL station shows a depth gain of 2+ in,
   - resort shows 0 but two or more SNOTEL stations gained 4+ in.
   Flags inform readers. Never change or overwrite the resort's published numbers.

5. SUMMARY. Using the resort numbers and the Open-Meteo forecast for the summit (lat 40.4487, lon -106.7469, elevation 3144, precipitation_unit=inch, timezone America/Denver, daily snowfall_sum), write 2–3 plain sentences: what fell, where, and what is coming in the next 72 hours. Say "about" for forecast numbers. Set storm_alert true if the summit forecast shows 6+ inches within 48 hours.

6. NOTIFY. If storm_alert is true, or if more than one source failed, message Ethan on <Telegram/Discord> with a one-line summary.

7. WRITE. Validate the JSON (it must parse, every key present, unknowns as null, times with -07:00 offset). Commit only data.json. Never commit secrets, tokens or images. If the whole run fails, leave the previous data.json in place and notify Ethan.
```

Notes:
- Hermes needs a GitHub token with write access to this repo only (a fine-grained token). It lives in Hermes's own config, never in the repo.
- Alternative to Hermes later: a Claude Code cloud scheduled task or a GitHub Actions cron can run the same prompt or script.

## 8. Build order

1. Scaffold the files and zone config. Commit `data.sample.json` that matches section 6.1.
2. Open-Meteo zone cards and the 7-day strip.
3. NWS alerts banner, written forecast, town observation, gridpoint snowfall comparison.
4. `data.json` loading: summary, resort anchors, SNOTEL, webcam, flags, with stale and missing handling.
5. Elevation gap chart, storm and wind panel.
6. Footer credits, mobile polish, deploy to GitHub Pages.
7. Set up the Hermes task against the live repo.

## 9. Open questions (checked 2026-12-18, see README notes)
- Resort report URL is still https://www.steamboat.com/the-mountain/mountain-report. Its daily numbers load with JavaScript, so Hermes needs a real browser there.
- The resort runs two snow stake cams of its own on https://www.steamboat.com/the-mountain/live-cams: Mid Mountain Snow Cam (official, cleared 5:00 a.m.) and Champagne Powder Snow Cam (summit, unofficial, cleared 4:00 p.m.). OpenSnow's Powder Vision mid-mountain cam is the fallback.
- NWS CORS works from the browser.

Still open:
- Confirm with a browser that the resort report shows separate mid-mountain and summit 24 h numbers every day (the plain page text only shows season totals).
- Whether the stake cams are lit well enough to read at 4:50 a.m. (sunrise is about 7:20 a.m. in December). If they aren't, the cam reads will mostly be "skipped" until later in the season. Reading the summit cam again at 3:50 p.m. would add a daylight 24 h check.
- Terms: the cam page has no cam-specific terms, only Alterra's general site terms. Reading a frame to get a number is low risk. Don't embed or rehost frames without the resort's permission.
- Decide whether the summit zone should use the summit stake elevation (10,315 ft) or the Storm Peak weather station (10,504 ft). The spec uses the stake, so that measured and modeled numbers describe the same spot.
