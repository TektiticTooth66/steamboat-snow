#!/usr/bin/env python3
"""Build data.json for the Steamboat Snow Report (schema_version 1, see SPEC.md 6.1).

Runs in GitHub Actions. Standard library only, no keys, no AI.
Sources: NRCS SNOTEL CSV, the resort's own report feed (mtnpowder.com, the same
feed steamboat.com's mountain report page loads), Open-Meteo (for the summary).

If a source fails, its section keeps the previous data.json value and is marked
"stale": true. If every source fails, data.json is left untouched.
Usage: update_data.py [--out data.json] [--resort-file F] [--snotel-dir D] [--no-forecast]
"""
import argparse, csv, io, json, re, sys, urllib.request
from datetime import datetime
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
OM_URL = ("https://api.open-meteo.com/v1/forecast?latitude=40.4487&longitude=-106.7469&elevation=3144"
          "&daily=snowfall_sum&precipitation_unit=inch&timezone=America%2FDenver&forecast_days=3")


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
    }
    vals = [v for k in ("mid_mountain", "summit") for v in out[k].values()]
    if all(v is None for v in vals) or out["reported_at"] is None:
        raise ValueError("resort feed has no usable snow numbers")
    return out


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
            parts.append(f"Resort report: {s} in at the summit and {m} in at mid-mountain in the last 24 hours.")
        elif s is not None or m is not None:
            parts.append(f"Resort report: {s if s is not None else m} in in the last 24 hours.")
    storm = False
    if fc:
        d = [x or 0 for x in fc]
        t72, t48 = sum(d[:3]), sum(d[:2])
        storm = t48 >= 6
        parts.append(f"Forecast for the summit: about {round(t72)} in over the next 3 days (modeled).")
    return {"text": " ".join(parts) or None, "storm_alert": storm}


def forecast():
    j = json.loads(fetch(OM_URL))
    return [num(x) or 0 for x in j["daily"]["snowfall_sum"]]


def skipped_cams(now):
    base = {"source": "resort", "frame_time": None, "reading_in": None, "confidence": None, "status": "skipped",
            "note": "Camera reading is not automated yet."}
    return [
        dict(base, cam="mid_mountain", cam_name="Mid Mountain Snow Cam (Thunderhead)", elevation_ft=9080,
             cleared_daily_at="05:00", window="24 hr to 5:00 a.m. clearing (official stake)"),
        dict(base, cam="summit", cam_name="Champagne Powder Snow Cam (Sunshine Peak)", elevation_ft=10384,
             cleared_daily_at="16:00", window="Overnight, since 4:00 p.m. clearing (unofficial)"),
    ]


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
    a = ap.parse_args()
    now = datetime.now(TZ)
    try:
        old = json.load(open(a.out))
        if old.get("schema_version") != 1:
            old = {}
    except (OSError, ValueError):
        old = {}
    status, errors = {}, []

    try:
        feed = json.load(open(a.resort_file)) if a.resort_file else json.loads(fetch(RESORT_URL))
        resort = parse_resort(feed); status["resort"] = "ok"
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
        "webcam_stakes": skipped_cams(now),
        "cross_check": {"flags": flags_for(fresh_resort, [s for s in snotel if not s.get("stale")])},
        "source_status": status,
    }
    validate(data)
    with open(a.out, "w") as f:
        json.dump(data, f, indent=2, allow_nan=False); f.write("\n")
    print(f"Wrote {a.out}: {status}")
    for e in errors:
        print("WARN", e, file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
