#!/usr/bin/env python3
"""Build data.json for the Steamboat Snow Report (schema_version 1, see SPEC.md 6.1).

Runs in GitHub Actions. Standard library only, no keys, no AI.
Sources: NRCS SNOTEL CSV, the resort's own report feed (mtnpowder.com, the same
feed steamboat.com's mountain report page loads), Open-Meteo (for the summary).

If a source fails, its section keeps the previous data.json value and is marked
"stale": true. If every source fails, data.json is left untouched.
Usage: update_data.py [--out data.json] [--resort-file F] [--snotel-dir D] [--no-forecast]
"""
import argparse, csv, html, io, json, re, sys, urllib.request
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

TZ = ZoneInfo("America/Denver")
UA = "steamboat-snow-report/1.0 (GitHub Actions; https://github.com/TektiticTooth66/steamboat-snow)"
RESORT_URL = "https://mtnpowder.com/feed?resortId=6"
RESORT_PAGE = "https://www.steamboat.com/the-mountain/mountain-report"
SNOTEL = [  # id, name, zone, elevation_ft
    ("825:CO:SNTL", "Tower", "buffalo_pass", 10610),
    ("709:CO:SNTL", "Rabbit Ears", "rabbit_ears", 9390),
    ("457:CO:SNTL", "Dry Lake", "cross_check", 8240),
]
SNOTEL_URL = ("https://wcc.sc.egov.usda.gov/reportGenerator/view_csv/customSingleStationReport/daily/"
              "{id}|id=\"\"|name/-7,0/WTEQ::value,SNWD::value,PREC::value,TOBS::value")
# Summit snow forecast: the same blend and formula as app.js (fetchEnsemble, snowFromWater), so the summary matches the page.
# Water comes from the mid-mountain grid cell, temperature is set to the summit's elevation.
ENS_URL = ("https://ensemble-api.open-meteo.com/v1/ensemble?latitude=40.4531&longitude=-106.7713&elevation=3144"
           "&cell_selection=nearest&hourly=precipitation,temperature_2m&models=ecmwf_ifs025,gfs025,icon_seamless,gem_global"
           "&forecast_days=5&precipitation_unit=inch&temperature_unit=fahrenheit&timezone=America%2FDenver")
SUMMIT_SNOW_FACTOR = 1.25


def fetch(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def num(v):
    """Number or None. Accepts '12', '12.5', 12, '' and junk."""
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(str(v).strip())
    except ValueError:
        return None
    return int(f) if f == int(f) else round(f, 1)


def iso(ts):
    """'2026-12-17T05:55:32-0700' -> ISO 8601 with colon offset, Denver time."""
    if not ts:
        return None
    s = re.sub(r"([+-]\d\d)(\d\d)$", r"\1:\2", str(ts))
    try:
        return datetime.fromisoformat(s).astimezone(TZ).isoformat(timespec="seconds")
    except ValueError:
        return None


# ---------------------------------------------------------------- resort

def text(v):
    """HTML or plain feed text -> clean plain text, None for '--' and blanks."""
    if v is None:
        return None
    s = html.unescape(re.sub(r"<[^>]+>", " ", str(v)))
    s = re.sub(r"\s+", " ", s.replace("\xa0", " ")).strip()
    return None if s in ("", "--") else s


def clip(s, n):
    """Cut at the last sentence end before n characters."""
    if not s or len(s) <= n:
        return s
    cut = s[:n]
    end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
    return cut[: end + 1] if end > n // 3 else cut.rsplit(" ", 1)[0] + "…"


def report_body(s):
    """Drop the dateline and greeting sentences from the resort's morning report."""
    if not s:
        return s
    s = re.sub(r"^[A-Z][a-z]+ \d{1,2}, \d{4}\s*-\s*", "", s)
    parts = re.split(r"(?<=[.!?])\s+", s)
    skip = re.compile(r"good morning|this is \w+ with|remember the easiest|ikon pass app", re.I)
    return " ".join(p for p in parts if not skip.search(p)) or None


def resort_weather(cc):
    out = {}
    for key, name in (("Base", "base"), ("MidMountain", "mid_mountain"), ("Summit", "summit")):
        c = cc.get(key) or {}
        if not c:
            continue
        out[name] = {
            "observed_at": iso(c.get("FeedSavedTime")),
            "temp_f": num(c.get("TemperatureF")), "wind_chill_f": num(c.get("WindChillF")),
            "wind_mph": num(c.get("WindStrengthMph")), "gust_mph": num(c.get("WindGustsMph")),
            "wind_dir": text(c.get("WindDirection")), "skies": text(c.get("Skies")),
            "high_f": num(c.get("TemperatureHighF")), "low_f": num(c.get("TemperatureLowF")),
        }
    return out or None


LEVELS = {"GreenCircle": "green", "BlueSquare": "blue", "BlueBlackSquare": "blue_black",
          "BlackDiamond": "black", "DoubleBlackDiamond": "double_black"}


def lift_status(l):
    st = (l.get("StatusEnglish") or l.get("Status") or "").lower().replace("_", " ")
    if "hold" in st:
        return "hold"
    if st == "open":
        return "open"
    if l.get("StatusId") == 3:  # hold marker; overnight the feed can pair it with the text "Scheduled"
        return "hold"
    if l.get("StatusId") == 0:  # green dot on the resort's page: runs today (says "scheduled" before opening)
        return "scheduled"
    return "closed"


def lifts_trails(areas):
    lifts, levels, groomed, groomed_lv = [], {}, [], {}
    day = datetime.now(TZ).strftime("%A")
    for a in areas:
        name = (a.get("Name") or "").lower()
        if any(w in name for w in ("snowshoe", "activities", "boundary", "uphill", "food")):
            continue
        for l in a.get("Lifts") or []:
            h = (l.get("Hours") or {}).get(day) or {}
            lifts.append({"name": (l.get("Name") or "").strip(), "status": lift_status(l),
                          "type": text(l.get("LiftType")),
                          "hours": f"{h['Open']}–{h['Close']}" if isinstance(h, dict) and h.get("Open") else None})
        for t in a.get("Trails") or []:
            lvl = "park" if "park" in name else LEVELS.get(t.get("TrailIcon"), "other")
            st = (t.get("StatusEnglish") or "").lower()
            is_open = "open" in st
            c = levels.setdefault(lvl, {"open": 0, "total": 0})
            c["total"] += 1
            c["open"] += is_open
            if is_open and t.get("Grooming") == "Yes":
                groomed.append((t.get("Name") or "").strip())
                groomed_lv.setdefault(lvl, []).append(groomed[-1])
    return {"lifts": lifts or None, "trails_by_level": levels or None, "groomed_runs": sorted(groomed) or None,
            "groomed_by_level": {k: sorted(v) for k, v in groomed_lv.items()} or None}

def parse_resort(feed):
    snow = feed.get("SnowReport") or {}

    def top(key):  # totals live inside SnowReport in the real feed; fall back to the top level
        return snow.get(key) if snow.get(key) is not None else feed.get(key)

    def zone(area, elev):
        a = snow.get(area) or {}
        return {
            "elevation_ft": elev,
            "new_24h_in": num(a.get("Last24HoursIn")),
            "new_48h_in": num(a.get("Last48HoursIn")),
            "new_72h_in": num(a.get("Last72HoursIn")),
            "new_7d_in": num(a.get("Last7DaysIn")),
            "base_depth_in": num(a.get("BaseIn")),
            "season_total_in": num(top("SeasonTotalIn")),
        }

    out = {
        "source_url": RESORT_PAGE,
        "reported_at": iso(snow.get("LastUpdate") or feed.get("LastUpdate")),
        "mid_mountain": zone("MidMountainArea", 9029),
        "summit": zone("SummitArea", 10315),
        "lifts_open": num(top("TotalOpenLifts")), "lifts_total": num(top("TotalLifts")),
        "trails_open": num(top("TotalOpenTrails")), "trails_total": num(top("TotalTrails")),
        "comment": None,
        # Optional extras (SPEC.md 6.1, "resort extras"); any of them may be null.
        "operating_status": text(feed.get("OperatingStatus")),
        "conditions": text(snow.get("BaseConditions")),
        "storm_total_in": num(top("StormTotalIn")),
        "open_terrain_acres": num(top("OpenTerrainAcres")),
        "total_terrain_acres": num(top("TotalTerrainAcres")),
        "groomed_trails": num(top("GroomedTrails")),
        "night_trails_open": num(top("OpenNightTrails")),
        "notice": clip(text(snow.get("Alert")), 280),
        "report_text": clip(report_body(text(snow.get("Report"))), 700),
        "weather": resort_weather(feed.get("CurrentConditions") or {}),
        **lifts_trails(feed.get("MountainAreas") or []),
    }
    vals = [v for k in ("mid_mountain", "summit") for v in out[k].values()]
    if all(v is None for v in vals) or out["reported_at"] is None:
        raise ValueError("resort feed has no usable snow numbers")
    return out


def carry_since(new, old, now):
    """Give each lift a status_since time: when a check first saw its current status today.
    The resort feed has no such time (its UpdateDate is the last edit, often days old), so the
    job records the change itself. Null means unchanged since the first check of the day."""
    today = now.date().isoformat()
    prev = {l.get("name"): l for l in (old or {}).get("lifts") or []}
    same_day = ((old or {}).get("lifts_checked_at") or "")[:10] == today
    for l in new.get("lifts") or []:
        p = prev.get(l["name"])
        if not same_day or p is None:
            l["status_since"] = None
        elif p.get("status") != l["status"]:
            l["status_since"] = now.isoformat(timespec="minutes")
        else:
            l["status_since"] = p.get("status_since")
    new["lifts_checked_at"] = now.isoformat(timespec="minutes")


def lifts_only(a, old, now):
    """Lift-hours refresh: update lifts, runs and resort weather; leave snow numbers, SNOTEL,
    summary and history.json as the daily run wrote them."""
    r = old.get("resort")
    if not r:
        print("No resort section in data.json yet; skipping the lift refresh.")
        return 0
    try:
        feed = json.load(open(a.resort_file)) if a.resort_file else json.loads(fetch(RESORT_URL))
    except Exception as e:
        print(f"Resort feed failed ({e}); leaving data.json untouched.", file=sys.stderr)
        return 0
    snow = feed.get("SnowReport") or {}
    top = lambda k: snow.get(k) if snow.get(k) is not None else feed.get(k)
    fresh = {**lifts_trails(feed.get("MountainAreas") or []),
             "lifts_open": num(top("TotalOpenLifts")), "lifts_total": num(top("TotalLifts")),
             "trails_open": num(top("TotalOpenTrails")), "trails_total": num(top("TotalTrails")),
             "weather": resort_weather(feed.get("CurrentConditions") or {})}
    if not fresh["lifts"]:
        print("Resort feed has no lifts; leaving data.json untouched.", file=sys.stderr)
        return 0
    before = {"lifts": r.get("lifts"), "lifts_checked_at": r.get("lifts_checked_at")}
    for k, v in fresh.items():
        if v is not None or k == "weather":
            r[k] = v
    carry_since(r, before, now)
    old["resort"] = r
    validate(old)
    with open(a.out, "w") as f:
        json.dump(old, f, indent=2, allow_nan=False); f.write("\n")
    moved = [l["name"] for l in r["lifts"] if l.get("status_since") == r["lifts_checked_at"]]
    print(f"Wrote {a.out}: lifts refreshed{', changed: ' + ', '.join(moved) if moved else ''}")
    return 0


# ---------------------------------------------------------------- snotel
def parse_snotel(text, sid, name, zone, elev):
    lines = [l for l in text.splitlines() if l.strip() and not l.startswith("#")]
    rows = list(csv.reader(lines))
    if len(rows) < 2:
        raise ValueError(f"{name}: no rows")
    data = [r for r in rows[1:] if len(r) >= 5 and (num(r[1]) is not None or num(r[2]) is not None)]
    if not data:
        raise ValueError(f"{name}: no values")
    cur = data[-1]
    prev = data[-2] if len(data) > 1 else None

    def delta(i):
        a, b = num(cur[i]), num(prev[i]) if prev else None
        return round(a - b, 1) if a is not None and b is not None else None

    return {"id": sid, "name": name, "zone": zone, "elevation_ft": elev,
            "observed_date": cur[0], "snow_depth_in": num(cur[2]), "snow_depth_change_24h_in": delta(2),
            "swe_in": num(cur[1]), "swe_change_24h_in": delta(1), "air_temp_f": num(cur[4])}


# ---------------------------------------------------------------- derived
def flags_for(resort, snotel):
    flags = []
    if not resort:
        return flags
    gains = [s["snow_depth_change_24h_in"] for s in snotel if s and s.get("snow_depth_change_24h_in") is not None]
    top = (resort.get("summit") or {}).get("new_24h_in")
    if top is not None and gains:
        if top >= 10 and not any(g >= 2 for g in gains):
            flags.append({"zone": "summit", "message": f"Resort summit reports {top} in, but no SNOTEL station gained 2 in of depth. Check later today."})
        if top == 0 and sum(g >= 4 for g in gains) >= 2:
            flags.append({"zone": "summit", "message": "Resort summit reports 0 in, but two or more SNOTEL stations gained 4 in or more."})
    return flags


def summary(resort, fc):
    parts = []
    if resort:
        s, m = resort["summit"]["new_24h_in"], resort["mid_mountain"]["new_24h_in"]
        if s is not None and m is not None:
            parts.append(f"{s} in of new snow at the summit and {m} in at mid-mountain in the last 24 hours."
                         if (s or m) else "No new snow in the last 24 hours.")
        elif s is not None or m is not None:
            parts.append(f"{s if s is not None else m} in of new snow in the last 24 hours.")
        if resort.get("lifts_open") is not None and resort.get("trails_open") is not None:
            cond = f" on {resort['conditions'].lower()}" if resort.get("conditions") else ""
            parts.append(f"{resort['lifts_open']} lifts and {resort['trails_open']} runs open{cond}.")
    storm = False
    if fc:
        d = [x or 0 for x in fc]
        t72, t48 = sum(d[:3]), sum(d[:2])
        storm = t48 >= 6
        parts.append(f"The summit forecast shows about {round(t72)} in over the next 3 days." if t72 >= 0.5
                     else "No real snow in the summit forecast for the next 3 days.")
    return {"text": " ".join(parts) or None, "storm_alert": storm}


def snow_from_water(water, temp_f):
    """Inches of summit snow from inches of water: 8:1 at 32 F up to 18:1 at 7 F and colder. Keep in step with app.js."""
    if water is None or temp_f is None or temp_f >= 34:
        return 0
    return water * min(18, max(8, 8 + (32 - temp_f) * 0.4)) * SUMMIT_SNOW_FACTOR


def forecast(now=None):
    """Modeled summit snowfall for the next three 24-hour periods: average of all runs, each model counting equally."""
    h = json.loads(fetch(ENS_URL))["hourly"]
    hour = (now or datetime.now(TZ)).strftime("%Y-%m-%dT%H:00")
    start = h["time"].index(hour) + 1
    models = {}
    for key, water in h.items():
        if not key.startswith("precipitation"):
            continue
        temps = h[key.replace("precipitation", "temperature_2m")]
        snow = [snow_from_water(w, t) for w, t in zip(water, temps)]
        model = re.sub(r"^precipitation(_member\d+)?_", "", key)
        models.setdefault(model, []).append([sum(snow[start + 24 * n:start + 24 * (n + 1)]) for n in range(3)])
    return [sum(sum(r[n] for r in runs) / len(runs) for runs in models.values()) / len(models) for n in range(3)]


def forecast_next24():
    """Modeled summit snowfall for the next 24 hours from this run, saved so tomorrow's report can be compared to it."""
    return round(forecast()[0], 1)


# ---------------------------------------------------------------- history
SEASON_URL = ("https://wcc.sc.egov.usda.gov/reportGenerator/view_csv/customSingleStationReport/daily/"
              "{id}|id=\"\"|name/{start},{end}/WTEQ::value,WTEQ::median_1991,SNWD::value")


def season_start(today):
    return date(today.year if today.month >= 10 else today.year - 1, 10, 1)


def parse_season(text):
    rows = list(csv.reader(l for l in text.splitlines() if l.strip() and not l.startswith("#")))[1:]
    out = {"dates": [], "depth_in": [], "swe_in": [], "swe_median_in": []}
    for r in rows:
        if len(r) < 4:
            continue
        out["dates"].append(r[0]); out["swe_in"].append(num(r[1]))
        out["swe_median_in"].append(num(r[2])); out["depth_in"].append(num(r[3]))
    if not out["dates"]:
        raise ValueError("no season rows")
    return out


LAST_URL = ("https://wcc.sc.egov.usda.gov/reportGenerator/view_csv/customSingleStationReport/daily/"
            "{id}|id=\"\"|name/{start},{end}/SNWD::value,WTEQ::value")
LAST_SEASON_ID = "825:CO:SNTL"  # Tower: drawn as a faint "last season" ridge behind this season's lines


def last_season(now, snotel_dir=None):
    """Tower depth and water for the same stretch of last season (Oct 1 to 30 days past today's date), or None."""
    start = season_start(now.date())
    ly_start = date(start.year - 1, 10, 1)
    try:
        ly_end = date(now.year - 1, now.month, now.day) + timedelta(days=30)
    except ValueError:  # Feb 29
        ly_end = date(now.year - 1, now.month, 28) + timedelta(days=30)
    try:
        if snotel_dir:
            txt = open(f"{snotel_dir}/{LAST_SEASON_ID.replace(':', '_')}.lastseason.csv").read()
        else:
            txt = fetch(LAST_URL.format(id=LAST_SEASON_ID, start=ly_start.isoformat(), end=ly_end.isoformat()))
        rows = list(csv.reader(l for l in txt.splitlines() if l.strip() and not l.startswith("#")))[1:]
        out = {"id": LAST_SEASON_ID, "season_start": ly_start.isoformat(), "dates": [], "depth_in": [], "swe_in": []}
        for r in rows:
            if len(r) >= 3:
                out["dates"].append(r[0]); out["depth_in"].append(num(r[1])); out["swe_in"].append(num(r[2]))
        if not out["dates"]:
            raise ValueError("no rows")
        return out
    except Exception as e:
        print(f"WARN last season: {e}", file=sys.stderr)
        return None


def build_history(old, resort, now, snotel_dir=None, fc24=None):
    """history.json: whole-season SNOTEL series (refetched daily) + one resort row per day (appended)."""
    h = {"schema_version": 1, "season_start": season_start(now.date()).isoformat(),
         "updated_at": now.isoformat(timespec="seconds"), "snotel": {}, "resort": []}
    if old.get("season_start") == h["season_start"]:
        h["resort"] = old.get("resort") or []
        h["snotel"] = old.get("snotel") or {}
    for sid, name, zone, elev in SNOTEL:
        try:
            if snotel_dir:
                txt = open(f"{snotel_dir}/{sid.replace(':', '_')}.season.csv").read()
            else:
                txt = fetch(SEASON_URL.format(id=sid, start=h["season_start"], end=now.date().isoformat()))
            h["snotel"][sid] = {"name": name, "zone": zone, "elevation_ft": elev, **parse_season(txt)}
        except Exception as e:
            print(f"WARN season {name}: {e}", file=sys.stderr)
    ls = last_season(now, snotel_dir)
    if ls:
        h["last_season"] = ls
    elif old.get("last_season"):
        h["last_season"] = old["last_season"]
    if resort and not resort.get("stale"):
        day = (resort.get("reported_at") or now.isoformat())[:10]
        row = {"date": day,
               "mid_base_in": resort["mid_mountain"]["base_depth_in"], "summit_base_in": resort["summit"]["base_depth_in"],
               "mid_24h_in": resort["mid_mountain"]["new_24h_in"], "summit_24h_in": resort["summit"]["new_24h_in"],
               "season_total_in": resort["summit"]["season_total_in"],
               "storm_total_in": resort.get("storm_total_in"),
               # Forecast made at this run for the next 24 h at the summit (modeled); compare with the next day's summit_24h_in.
               "fc_next24_in": fc24}
        same = [r for r in h["resort"] if r.get("date") == day]
        if same and same[0].get("fc_next24_in") is not None:
            row["fc_next24_in"] = same[0]["fc_next24_in"]  # keep the morning forecast; later storm-day runs don't overwrite it
        h["resort"] = [r for r in h["resort"] if r.get("date") != day] + [row]
        h["resort"].sort(key=lambda r: r["date"])
    return h

# ---------------------------------------------------------------- validate
def validate(d):
    assert d["schema_version"] == 1
    assert re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$", d["generated_at"])
    for k in ("summary", "resort", "snotel", "webcam_stakes", "cross_check"):
        assert k in d, k
    assert d["resort"] is None or all(k in d["resort"] for k in ("reported_at", "mid_mountain", "summit"))
    assert isinstance(d["snotel"], list) and isinstance(d["webcam_stakes"], list)
    for s in d["snotel"]:
        assert s["id"] and s["zone"]
    json.loads(json.dumps(d, allow_nan=False))
    if d["resort"] is None and not d["snotel"]:
        raise AssertionError("no data at all")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data.json")
    ap.add_argument("--resort-file")
    ap.add_argument("--snotel-dir", help="dir with <id with : replaced by _>.csv instead of fetching")
    ap.add_argument("--no-forecast", action="store_true")
    ap.add_argument("--history", default="history.json", help="season history file to update ('' to skip)")
    ap.add_argument("--lifts-only", action="store_true",
                    help="lift-hours runs: refresh only lifts, runs and resort weather in an existing data.json")
    ap.add_argument("--only-if-stormy", action="store_true",
                    help="extra daytime runs: do nothing unless it snowed 2+ in or 2+ in is forecast in 24 h")
    a = ap.parse_args()
    now = datetime.now(TZ)
    try:
        old = json.load(open(a.out))
        if old.get("schema_version") != 1:
            old = {}
    except (OSError, ValueError):
        old = {}
    status, errors = {}, []
    if a.lifts_only:
        return lifts_only(a, old, now)
    if a.only_if_stormy:
        r = old.get("resort") or {}
        fell = ((r.get("summit") or {}).get("new_24h_in") or 0) >= 2
        try:
            coming = forecast_next24() >= 2
        except Exception:
            coming = False
        if not (fell or coming or (old.get("summary") or {}).get("storm_alert")):
            print("Not a storm day; skipping this extra run.")
            return 0

    try:
        feed = json.load(open(a.resort_file)) if a.resort_file else json.loads(fetch(RESORT_URL))
        resort = parse_resort(feed); status["resort"] = "ok"
        carry_since(resort, old.get("resort"), now)
    except Exception as e:
        errors.append(f"resort: {e}")
        resort = old.get("resort")
        if resort:
            resort = dict(resort, stale=True); status["resort"] = "stale"
        else:
            status["resort"] = "failed"

    old_by_id = {s.get("id"): s for s in old.get("snotel") or []}
    snotel = []
    for sid, name, zone, elev in SNOTEL:
        try:
            txt = open(f"{a.snotel_dir}/{sid.replace(':', '_')}.csv").read() if a.snotel_dir else fetch(SNOTEL_URL.format(id=sid))
            snotel.append(parse_snotel(txt, sid, name, zone, elev)); status[f"snotel_{zone}"] = "ok"
        except Exception as e:
            errors.append(f"snotel {name}: {e}")
            if sid in old_by_id:
                snotel.append(dict(old_by_id[sid], stale=True)); status[f"snotel_{zone}"] = "stale"
            else:
                status[f"snotel_{zone}"] = "failed"

    fc = None
    if not a.no_forecast:
        try:
            fc = forecast()
        except Exception as e:
            errors.append(f"open-meteo: {e}")

    if status["resort"] == "ok" or any(v == "ok" for k, v in status.items() if k.startswith("snotel")):
        pass
    else:
        print("All sources failed; leaving data.json untouched.\n" + "\n".join(errors), file=sys.stderr)
        return 1

    fresh_resort = resort if status["resort"] == "ok" else None
    sm = summary(fresh_resort, fc)
    if sm["text"] is None and old.get("summary"):
        sm = old["summary"]
    data = {
        "schema_version": 1,
        "generated_at": now.isoformat(timespec="seconds"),
        "summary": sm,
        "resort": resort,
        "snotel": snotel,
        "webcam_stakes": [],  # cam reading not automated; the page just links the cams (SPEC.md 6.1)
        "cross_check": {"flags": flags_for(fresh_resort, [s for s in snotel if not s.get("stale")])},
        "source_status": status,
    }
    validate(data)
    with open(a.out, "w") as f:
        json.dump(data, f, indent=2, allow_nan=False); f.write("\n")
    print(f"Wrote {a.out}: {status}")
    if a.history:
        try:
            old_h = json.load(open(a.history))
        except (OSError, ValueError):
            old_h = {}
        fc24 = None
        if not a.no_forecast:
            try:
                fc24 = forecast_next24()
            except Exception as e:
                print(f"WARN next-24h forecast: {e}", file=sys.stderr)
        h = build_history(old_h, resort, now, a.snotel_dir, fc24)
        with open(a.history, "w") as f:
            json.dump(h, f, separators=(",", ":"), allow_nan=False); f.write("\n")
        print(f"Wrote {a.history}: {len(h['resort'])} resort days, {len(h['snotel'])} SNOTEL series")
    for e in errors:
        print("WARN", e, file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
