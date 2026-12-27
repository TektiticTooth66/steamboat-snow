/* Steamboat Snow Report
 * Live in the browser: Open-Meteo (modeled, per elevation zone) and NWS (alerts, forecast, observations, and the backup when Open-Meteo is down).
 * Also live: the resort report (snow, lifts, runs, stations) from its public feed (mtnpowder.com), rechecked every 2 minutes while the page is open.
 * Daily file: data.json, written each morning by a GitHub Actions job (scripts/update_data.py: resort report, SNOTEL, summary).
 * No API keys. See SPEC.md and CLAUDE.md.
 */
"use strict";

// ---------------------------------------------------------------------------
// Config: zones, coordinates and stations. Adjust here.
// ---------------------------------------------------------------------------
const CONFIG = {
  tz: "America/Denver",
  staleHours: 36,
  nwsPoint: { lat: 40.485, lon: -106.8317 },        // town
  nwsSummitPoint: { lat: 40.4487, lon: -106.7469 }, // for mountain-zone alerts
  zones: [
    {
      id: "town", name: "Town", where: "Downtown Steamboat Springs",
      lat: 40.485, lon: -106.8317, elevFt: 6700,
      nwsStation: { id: "KSBS", name: "Steamboat Springs airport (KSBS)", elevFt: 6880 },
    },
    {
      id: "base", name: "Base area", where: "Gondola Square",
      lat: 40.4573, lon: -106.8045, elevFt: 6900,
    },
    {
      id: "mid_mountain", name: "Mid-mountain", where: "Resort mid-mountain snow stake",
      lat: 40.4531, lon: -106.7713, elevFt: 9029, resortKey: "mid_mountain", snowFactor: 1,
    },
    {
      id: "summit", name: "Summit", where: "Resort summit snow stake, Storm Peak area",
      lat: 40.4487, lon: -106.7469, elevFt: 10315, resortKey: "summit", snowFactor: 1.25,
      nwsStation: { id: "STORM", name: "Storm Peak Laboratory", elevFt: 10531 },
    },
    {
      id: "rabbit_ears", name: "Rabbit Ears Pass", where: "Rabbit Ears SNOTEL (backcountry)",
      lat: 40.3678, lon: -106.7404, elevFt: 9390, snotelZone: "rabbit_ears",
    },
  ],
  weekZones: ["summit", "mid_mountain"],
  forecastDays: 10,
  resortFeed: { url: "https://mtnpowder.com/feed?resortId=6", everyMs: 2 * 60e3 },
  autoRefreshMs: 15 * 60e3, // recheck every source while the page is visible (Open-Meteo at most hourly, see OM_REUSE_MS)
  links: {
    resortReport: "https://www.steamboat.com/the-mountain/mountain-report",
    resortCams: "https://www.steamboat.com/the-mountain/live-cams",
  },
  // The resort's snow cams are YouTube live streams; shown with YouTube's own embed player, autoplaying muted once scrolled near.
  cams: [
    { id: "mid", name: "Mid Mountain Snow Cam", elevFt: 9080, yt: "lKc9xwndUK4", note: "Stake shows the 24 hours to the 5:00 a.m. clearing (official)." },
    { id: "summit", name: "Champagne Powder Snow Cam", elevFt: 10384, yt: "Vz_BJ5NJOM0", note: "Stake shows overnight snow since the 4:00 p.m. clearing (unofficial)." },
  ],
};

const FT_PER_M = 3.28084;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function safeUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === "https:" ? url.href : null;
  } catch { return null; }
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const fmtIn = (v, digits = 1) => (isNum(v) ? `${roundIn(v, digits)}"` : "–");
const fmtF = (v) => (isNum(v) ? `${Math.round(v)}°` : "–");
const fmtMph = (v) => (isNum(v) ? `${Math.round(v)} mph` : "–");
const fmtFt = (v) => (isNum(v) ? `${(Math.round(v / 100) * 100).toLocaleString("en-US")} ft` : "–");
const fmtNum = (v) => (isNum(v) ? v.toLocaleString("en-US") : "–");

function roundIn(v, digits) {
  if (v > 0 && v < 0.1) return "<0.1";
  const r = Number(v.toFixed(digits));
  return r.toLocaleString("en-US", { maximumFractionDigits: digits });
}

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return d.toLocaleString("en-US", {
    timeZone: CONFIG.tz, weekday: "short", hour: "numeric", minute: "2-digit",
  });
}

// Open-Meteo times are already local Mountain time with no offset ("2026-12-18T14:00").
function fmtLocal(t) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(t || "");
  if (!m) return "";
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return d.toLocaleString("en-US", { timeZone: "UTC", weekday: "short", hour: "numeric", minute: "2-digit" });
}

function hoursAgo(iso) {
  const d = new Date(iso);
  return isNaN(d) ? Infinity : (Date.now() - d.getTime()) / 3.6e6;
}

function compass(deg) {
  if (!isNum(deg)) return "";
  return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(deg / 45) % 8];
}

async function getJSON(url, { headers = {}, retries = 1, timeoutMs = 15000, cache } = {}) {
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers, signal: ctrl.signal, cache: cache || "no-cache" }); // always ask the source, so Refresh is real
      if (res.status === 404) { const e = new Error("not found"); e.status = 404; throw e; }
      if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
      return await res.json();
    } catch (err) {
      if (err.status === 404 || err.status === 429 || attempt >= retries) throw err; // 429: over a limit, a quick retry only adds to it
      await new Promise((r) => setTimeout(r, 5000));
    } finally {
      clearTimeout(t);
    }
  }
}

// WMO weather codes used by Open-Meteo -> [description, icon key]
const WMO = {
  0: ["Clear", "sun"], 1: ["Mostly clear", "sun"], 2: ["Partly cloudy", "partly"], 3: ["Overcast", "cloud"],
  45: ["Fog", "fog"], 48: ["Freezing fog", "fog"],
  51: ["Light drizzle", "rain"], 53: ["Drizzle", "rain"], 55: ["Heavy drizzle", "rain"],
  56: ["Freezing drizzle", "rain"], 57: ["Freezing drizzle", "rain"],
  61: ["Light rain", "rain"], 63: ["Rain", "rain"], 65: ["Heavy rain", "rain"],
  66: ["Freezing rain", "rain"], 67: ["Freezing rain", "rain"],
  71: ["Light snow", "snow"], 73: ["Snow", "snow"], 75: ["Heavy snow", "heavysnow"], 77: ["Snow grains", "snow"],
  80: ["Rain showers", "rain"], 81: ["Rain showers", "rain"], 82: ["Heavy showers", "rain"],
  85: ["Snow showers", "snow"], 86: ["Heavy snow showers", "heavysnow"],
  95: ["Thunderstorm", "storm"], 96: ["Thunderstorm, hail", "storm"], 99: ["Thunderstorm, hail", "storm"],
};
const wmo = (code) => WMO[code] || ["–", "cloud"];
const isSnowCode = (c) => [71, 73, 75, 77, 85, 86].includes(c);

// Small line icons (24x24, stroke = currentColor).
const ICONS = {
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
  partly: '<path d="M8.5 3.5v1.8M3.2 8.8H5M4.7 5l1.3 1.3M12.3 5L11 6.3"/><path d="M5.6 11.2a3.6 3.6 0 1 1 6.2-3.4"/><path d="M8 19.5h10a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.6 1A3 3 0 0 0 8 19.5z"/>',
  cloud: '<path d="M6.5 18.5h11a4 4 0 0 0 .5-8 6 6 0 0 0-11.5 1.6A3.3 3.3 0 0 0 6.5 18.5z"/>',
  fog: '<path d="M6.5 13.5h11a4 4 0 0 0 .5-8 6 6 0 0 0-11.5 1.6"/><path d="M4 17h16M6 20.5h12"/>',
  rain: '<path d="M6.5 14.5h11a4 4 0 0 0 .5-8 6 6 0 0 0-11.5 1.6A3.3 3.3 0 0 0 6.5 14.5z"/><path d="M8 17.5l-1 3M12 17.5l-1 3M16 17.5l-1 3"/>',
  snow: '<path d="M6.5 13.5h11a4 4 0 0 0 .5-8 6 6 0 0 0-11.5 1.6A3.3 3.3 0 0 0 6.5 13.5z"/><path d="M8 17v3.5M6.5 18.75h3M16 17v3.5M14.5 18.75h3M12 18.5v3.5M10.5 20.25h3"/>',
  heavysnow: '<path d="M6.5 11.5h11a4 4 0 0 0 .5-8 6 6 0 0 0-11.5 1.6A3.3 3.3 0 0 0 6.5 11.5z"/><path d="M7 14.5v3M5.5 16h3M12 14v3M10.5 15.5h3M17 14.5v3M15.5 16h3M9.5 19v3M8 20.5h3M14.5 19v3M13 20.5h3"/>',
  storm: '<path d="M6.5 13.5h11a4 4 0 0 0 .5-8 6 6 0 0 0-11.5 1.6A3.3 3.3 0 0 0 6.5 13.5z"/><path d="M12.5 15l-2.5 4h3l-2 3.5"/>',
  wind: '<path d="M3 9h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7"/>',
  flake: '<path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5"/>',
  lift: '<path d="M2 5l20-2.5M12 3.8V9"/><rect x="7" y="9" width="10" height="7" rx="1.5"/><path d="M7 19h10M9 16v3M15 16v3"/>',
  thermo: '<path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0z"/><path d="M12 9v7"/>',
  mountain: '<path d="M2.5 20L9.5 7l4 6.5 2.5-4 5.5 10.5z"/><path d="M7.4 11l2.1 1.6 1.7-1.3"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  chart: '<path d="M3.5 20.5h17M5.5 17l4-5 3.5 3 5.5-8"/>',
  camera: '<rect x="2.5" y="7" width="13" height="10" rx="2"/><path d="M15.5 10.5l6-3v9l-6-3"/>',
  doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  gauge: '<path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/>',
  storm2: '<path d="M6.5 13.5h11a4 4 0 0 0 .5-8 6 6 0 0 0-11.5 1.6A3.3 3.3 0 0 0 6.5 13.5z"/><path d="M9 16.5v1M12 17v1M15 16.5v1M10.5 20v1M13.5 20v1"/>',
  skierIc: '<circle cx="15" cy="4" r="2"/><path d="M13.5 6.5L10 11l3.5 3-2 4.5M10 11l-3 2M13 8l4 2 1.5 6M3 18.5l17 3"/>',
};
function icon(name, cls = "ic") {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.cloud}</svg>`;
}

// Trail-map difficulty signs.
const LEVELS = [
  ["green", "Easier", '<circle cx="9" cy="9" r="7" fill="#2f9e44"/>'],
  ["blue", "More difficult", '<rect x="2" y="2" width="14" height="14" fill="#1c64c8"/>'],
  ["blue_black", "Advanced intermediate", '<rect x="1" y="4" width="10" height="10" fill="#1c64c8"/><rect x="9" y="5" width="8" height="8" fill="#111" transform="rotate(45 13 9)"/>'],
  ["black", "Most difficult", '<rect x="4" y="4" width="10" height="10" fill="#111" transform="rotate(45 9 9)"/>'],
  ["double_black", "Experts only", '<rect x="1.5" y="5" width="7" height="7" fill="#111" transform="rotate(45 5 8.5)"/><rect x="9.5" y="5" width="7" height="7" fill="#111" transform="rotate(45 13 8.5)"/>'],
  ["park", "Terrain parks", '<rect x="2" y="3" width="14" height="12" rx="6" fill="#e8590c"/>'],
];
const levelSign = (svg) => `<svg class="sign" viewBox="0 0 18 18" aria-hidden="true">${svg}</svg>`;

// ---------------------------------------------------------------------------
// Open-Meteo (modeled), one request per zone at that zone's elevation
// ---------------------------------------------------------------------------
// Forecasts are kept in the browser to save Open-Meteo calls (the models update every few hours at most). A copy under
// an hour old is reused unless the visitor asks for a refresh, and one under 6 hours old covers an outage.
// With neither, the zone falls back to the National Weather Service grid.
const OM_REUSE_MS = 60 * 60e3, OM_KEEP_MS = 6 * 3.6e6;
const reusable = (age, force) => !force && age < OM_REUSE_MS;
async function fetchForecast(zone, force) {
  const key = `om2:${zone.id}`;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(key) || "null"); } catch { /* ignore */ }
  const age = saved ? Date.now() - saved.t : Infinity;
  const fromSaved = () => summarizeOpenMeteo(atThisHour(saved.d), zone);
  if (reusable(age, force)) { try { return fromSaved(); } catch { /* fetch instead */ } }
  try {
    const d = await fetchOpenMeteo(zone);
    try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d })); } catch { /* ignore */ }
    return summarizeOpenMeteo(d, zone);
  } catch (e) {
    console.warn("Open-Meteo", zone.id, e);
    if (age < OM_KEEP_MS) { try { return { ...fromSaved(), savedAt: saved.t }; } catch { /* use the backup */ } }
    return { ...summarizeOpenMeteo(await nwsGridForecast(zone), zone), source: "nws" };
  }
}
const omSource = (om) => (om && om.source === "nws" ? "National Weather Service" : "Open-Meteo");
const localNow = () => new Date().toLocaleString("sv-SE", { timeZone: CONFIG.tz }).replace(" ", "T");

// Sets d.current from the hourly values for the present hour.
function atThisHour(d) {
  const time = localNow().slice(0, 16), i = d.hourly.time.indexOf(`${time.slice(0, 13)}:00`);
  if (i < 0) throw new Error("forecast does not cover this hour");
  d.current = { time };
  for (const [k, v] of Object.entries(d.hourly)) if (k !== "time") d.current[k] = v[i];
  return d;
}

// Ten hourly variables and nothing else: Open-Meteo counts a request with more than ten as several calls.
// Current conditions and daily figures are worked out from the hours.
async function fetchOpenMeteo(zone) {
  const p = new URLSearchParams({
    latitude: zone.lat,
    longitude: zone.lon,
    elevation: (zone.elevFt / FT_PER_M).toFixed(0), // meters; drives statistical downscaling
    timezone: CONFIG.tz,
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    precipitation_unit: "inch",
    past_days: "3",
    forecast_days: String(CONFIG.forecastDays),
    hourly: "temperature_2m,apparent_temperature,precipitation,snow_depth,freezing_level_height,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code,cloud_cover",
  });
  const { hourly, hourly_units } = await getJSON(`https://api.open-meteo.com/v1/forecast?${p}`);
  return atThisHour({ hourly, hourly_units, daily: dailyFromHourly(hourly, zone) });
}

// Convert a length value to inches / feet using the unit Open-Meteo reports.
// (With precipitation_unit=inch, snow_depth and freezing level come back in ft; otherwise m.)
function toInches(v, unit) {
  if (!isNum(v)) return null;
  if (unit === "ft") return v * 12;
  if (unit === "m") return v * FT_PER_M * 12;
  if (unit === "inch") return v;
  if (unit === "cm") return v / 2.54;
  return v;
}
function toFeet(v, unit) {
  if (!isNum(v)) return null;
  return unit === "m" ? v * FT_PER_M : v;
}

function sumRange(arr, from, to) {
  let s = 0;
  for (let i = Math.max(0, from); i < Math.min(arr.length, to); i++) if (isNum(arr[i])) s += arr[i];
  return s;
}
function maxRange(arr, from, to) {
  let m = null;
  for (let i = Math.max(0, from); i < Math.min(arr.length, to); i++) if (isNum(arr[i]) && (m === null || arr[i] > m)) m = arr[i];
  return m;
}

// Snow from forecast water: inches of snow per inch of water, 8:1 at freezing up to 18:1 at 7°F and colder.
// Open-Meteo's own snowfall field uses a flat 7:1, which reads low against the resort's measured totals.
// zone.snowFactor lifts the summit above mid-mountain, since forecast grid cells sit below the peak.
function snowFromWater(water, tempF, zone) {
  if (!isNum(water) || !isNum(tempF) || tempF >= 34) return 0;
  return water * Math.min(18, Math.max(8, 8 + (32 - tempF) * 0.4)) * (zone.snowFactor || 1);
}

function summarizeOpenMeteo(d, zone) {
  d.hourly.snowfall = d.hourly.precipitation.map((w, k) => snowFromWater(w, d.hourly.temperature_2m[k], zone));
  d.daily.snowfall_sum = d.daily.time.map((day) => d.hourly.time.reduce((t, h, k) => t + (h.startsWith(day) ? d.hourly.snowfall[k] : 0), 0));
  const h = d.hourly, hu = d.hourly_units || {};
  const hourKey = d.current.time.slice(0, 13) + ":00";
  let idx = h.time.indexOf(hourKey);
  if (idx < 0) idx = h.time.length - 1;
  d.current.snowfall = h.snowfall[idx];
  const fl = h.freezing_level_height.slice(idx, idx + 48).map((v) => toFeet(v, hu.freezing_level_height));
  return {
    current: d.current,
    past24: idx >= 23 ? sumRange(h.snowfall, idx - 23, idx + 1) : null, // the NWS backup has no past hours
    next24: sumRange(h.snowfall, idx + 1, idx + 25),
    next48: sumRange(h.snowfall, idx + 1, idx + 49),
    next72: sumRange(h.snowfall, idx + 1, idx + 73),
    depthIn: toInches(h.snow_depth[idx], hu.snow_depth),
    gustMax48: maxRange(h.wind_gusts_10m, idx + 1, idx + 49),
    gustMax48Time: (() => {
      const m = maxRange(h.wind_gusts_10m, idx + 1, idx + 49);
      const j = h.wind_gusts_10m.indexOf(m, idx + 1);
      return j >= 0 ? h.time[j] : null;
    })(),
    freezeNowFt: toFeet(h.freezing_level_height[idx], hu.freezing_level_height),
    freezeMin48: fl.some(isNum) ? Math.min(...fl.filter(isNum)) : null,
    freezeMax48: fl.some(isNum) ? Math.max(...fl.filter(isNum)) : null,
    hours48: h.time.slice(idx + 1, idx + 49).map((t, k) => ({
      t, snow: h.snowfall[idx + 1 + k], temp: h.temperature_2m[idx + 1 + k], gust: h.wind_gusts_10m[idx + 1 + k],
    })),
    hourly: h, hourlyUnits: hu,
    daily: d.daily,
    todayIndex: d.daily.time.indexOf(d.current.time.slice(0, 10)),
  };
}

// ---------------------------------------------------------------------------
// National Weather Service
// ---------------------------------------------------------------------------
const NWS = "https://api.weather.gov";
const NWS_HEADERS = { Accept: "application/geo+json" }; // browsers send their own User-Agent

async function nwsPoint(lat, lon) {
  const key = `nws-points:${lat},${lon}`;
  try {
    const cached = JSON.parse(localStorage.getItem(key) || "null");
    if (cached && Date.now() - cached.t < 24 * 3.6e6) return cached.v;
  } catch { /* ignore */ }
  const d = await getJSON(`${NWS}/points/${lat},${lon}`, { headers: NWS_HEADERS });
  const v = {
    forecast: d.properties.forecast,
    forecastGridData: d.properties.forecastGridData,
    observationStations: d.properties.observationStations,
  };
  try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), v })); } catch { /* ignore */ }
  return v;
}

async function nwsForecastText(point) {
  const d = await getJSON(point.forecast, { headers: NWS_HEADERS });
  return d.properties.periods;
}

// ISO 8601 duration like PT6H, P1D, P1DT6H -> hours
function isoDurationHours(s) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(s || "");
  if (!m) return 0;
  return (+m[1] || 0) * 24 + (+m[2] || 0) + (+m[3] || 0) / 60;
}

async function nwsGridSnow48(point) {
  const d = await getJSON(point.forecastGridData, { headers: NWS_HEADERS });
  const sa = d.properties.snowfallAmount;
  if (!sa || !Array.isArray(sa.values) || !sa.values.length) return null;
  const now = Date.now(), end = now + 48 * 3.6e6;
  let mm = 0;
  for (const { validTime, value } of sa.values) {
    if (!isNum(value)) continue;
    const [startStr, dur] = validTime.split("/");
    const start = Date.parse(startStr);
    const stop = start + isoDurationHours(dur) * 3.6e6;
    const overlap = Math.min(stop, end) - Math.max(start, now);
    if (overlap > 0 && stop > start) mm += value * (overlap / (stop - start));
  }
  const unit = sa.uom || "wmoUnit:mm";
  return unit.endsWith(":m") ? mm * 39.3701 : mm / 25.4; // inches
}

// Backup forecast: the NWS grid cell for a zone (about 7 days), in the same shape as an Open-Meteo reply.
async function nwsGridForecast(zone) {
  const point = await nwsPoint(zone.lat, zone.lon);
  const p = (await getJSON(point.forecastGridData, { headers: NWS_HEADERS })).properties;
  // One entry per hour. Totals (rain and snow water) are spread evenly over their period.
  const series = (name, conv, isTotal) => {
    const out = new Map();
    for (const { validTime, value } of (p[name] && p[name].values) || []) {
      const [start, dur] = validTime.split("/"), n = Math.round(isoDurationHours(dur));
      for (let k = 0; k < n; k++) if (value !== null) out.set(Date.parse(start) + k * 3.6e6, conv(isTotal ? value / n : value));
    }
    return out;
  };
  // Grid cells sit above or below the zone; adjust temperature by the standard 6.5°C per km.
  const cellM = p.elevation && p.elevation.value;
  const lift = isNum(cellM) ? (cellM - zone.elevFt / FT_PER_M) * 0.0065 : 0;
  const toF = (c) => (c + lift) * 9 / 5 + 32, toMph = (k) => k / 1.609344, same = (v) => v;
  const temp = series("temperature", toF), water = series("quantitativePrecipitation", (mm) => mm / 25.4, true);
  const sky = series("skyCover", same), wx = series("weather", same);
  const src = {
    temperature_2m: temp, apparent_temperature: series("apparentTemperature", toF), precipitation: water,
    wind_speed_10m: series("windSpeed", toMph), wind_direction_10m: series("windDirection", same),
    wind_gusts_10m: series("windGust", toMph), cloud_cover: sky,
  };
  const code = (t) => {
    const c = sky.get(t);
    const w = (wx.get(t) || []).filter((x) => x.weather && (water.get(t) > 0.004 || !/chance/.test(x.coverage || "")));
    const has = (re) => w.find((x) => re.test(x.weather));
    const heavy = (x) => (x.intensity === "heavy" ? 2 : x.intensity === "moderate" ? 1 : 0);
    let x;
    if (has(/thunder/)) return 95;
    if ((x = has(/snow|blizzard/))) return [71, 73, 75][heavy(x)];
    if ((x = has(/rain|drizzle|sleet/))) return [61, 63, 65][heavy(x)];
    if (has(/fog/)) return 45;
    return !isNum(c) ? null : c < 15 ? 0 : c < 35 ? 1 : c < 70 ? 2 : 3;
  };
  const stamps = [...temp.keys()].sort((a, b) => a - b);
  if (!stamps.length) throw new Error("no NWS grid temperatures");
  const hourly = { time: stamps.map((t) => new Date(t).toLocaleString("sv-SE", { timeZone: CONFIG.tz }).replace(" ", "T").slice(0, 13) + ":00") };
  for (const [k, m] of Object.entries(src)) hourly[k] = stamps.map((t) => m.get(t) ?? null);
  hourly.weather_code = stamps.map(code);
  hourly.snow_depth = stamps.map(() => null); // not in the NWS grid
  hourly.freezing_level_height = stamps.map(() => null);
  return atThisHour({ hourly, hourly_units: {}, daily: dailyFromHourly(hourly, zone) });
}

// Daily figures, from today on.
function dailyFromHourly(hourly, zone) {
  // Skip a last day with only a few hours in it.
  const today = localNow().slice(0, 10), byDay = {};
  hourly.time.forEach((t, k) => { (byDay[t.slice(0, 10)] = byDay[t.slice(0, 10)] || []).push(k); });
  const time = Object.keys(byDay).filter((d) => d === today || (d > today && byDay[d].length >= 18));
  const daily = { time };
  const per = (key, field, fn) => { daily[key] = time.map((d) => { const v = byDay[d].map((k) => hourly[field][k]).filter(isNum); return v.length ? fn(v) : null; }); };
  const max = (v) => Math.max(...v), min = (v) => Math.min(...v);
  per("weather_code", "weather_code", max);
  per("temperature_2m_max", "temperature_2m", max);
  per("temperature_2m_min", "temperature_2m", min);
  per("apparent_temperature_min", "apparent_temperature", min);
  per("precipitation_sum", "precipitation", (v) => v.reduce((a, b) => a + b, 0));
  per("precipitation_hours", "precipitation", (v) => v.filter((x) => x > 0.004).length);
  per("wind_speed_10m_max", "wind_speed_10m", max);
  per("wind_gusts_10m_max", "wind_gusts_10m", max);
  daily.wind_direction_10m_dominant = time.map((d, i) => { // direction at the windiest hour
    const k = byDay[d].find((j) => hourly.wind_speed_10m[j] === daily.wind_speed_10m_max[i]);
    return k === undefined ? null : hourly.wind_direction_10m[k];
  });
  const sun = time.map((d) => sunTimes(d, zone.lat, zone.lon));
  daily.sunrise = sun.map((x) => x[0]);
  daily.sunset = sun.map((x) => x[1]);
  return daily;
}

// Sunrise and sunset as local "YYYY-MM-DDTHH:MM", within a couple of minutes (NOAA's short formula).
function sunTimes(day, lat, lon) {
  const rad = Math.PI / 180, noon = Date.parse(`${day}T19:00:00Z`);
  const g = (2 * Math.PI / 365) * ((noon - Date.parse(`${day.slice(0, 4)}-01-01T00:00:00Z`)) / 864e5 - 0.5);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g);
  const ha = Math.acos(Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(dec)) - Math.tan(lat * rad) * Math.tan(dec)) / rad;
  return [1, -1].map((s) => new Date(Date.parse(`${day}T00:00:00Z`) + (720 - 4 * (lon + s * ha) - eq) * 6e4)
    .toLocaleString("sv-SE", { timeZone: CONFIG.tz }).replace(" ", "T").slice(0, 16));
}

// Latest observation, taking the newest non-null value of each field from the last few reports
// (individual reports often have missing temperature or wind).
async function nwsLatestObs(stationId) {
  const d = await getJSON(`${NWS}/stations/${stationId}/observations?limit=8`, { headers: NWS_HEADERS });
  const feats = d.features || [];
  if (!feats.length) return null;
  const pick = (field) => {
    for (const f of feats) {
      const v = f.properties[field];
      if (v && isNum(v.value)) return { value: v.value, unit: v.unitCode, time: f.properties.timestamp };
    }
    return null;
  };
  const conv = (o, kind) => {
    if (!o) return null;
    if (kind === "temp") return o.unit.endsWith("degC") ? o.value * 9 / 5 + 32 : o.value;
    if (kind === "speed") {
      if (o.unit.endsWith("km_h-1")) return o.value / 1.609344;
      if (o.unit.endsWith("m_s-1")) return o.value * 2.236936;
      return o.value;
    }
    return o.value;
  };
  const temp = pick("temperature"), wind = pick("windSpeed"), gust = pick("windGust");
  const textFeat = feats.find((f) => f.properties.textDescription);
  // Only use values from the last 3 hours.
  const fresh = (o) => (o && hoursAgo(o.time) <= 3 ? o : null);
  return {
    time: (fresh(temp) || fresh(wind) || {}).time || feats[0].properties.timestamp,
    tempF: conv(fresh(temp), "temp"),
    windMph: conv(fresh(wind), "speed"),
    gustMph: conv(fresh(gust), "speed"),
    text: textFeat && hoursAgo(textFeat.properties.timestamp) <= 3 ? textFeat.properties.textDescription : "",
  };
}

async function nwsAlerts() {
  const pts = [CONFIG.nwsPoint, CONFIG.nwsSummitPoint];
  const results = await Promise.all(pts.map((p) =>
    getJSON(`${NWS}/alerts/active?point=${p.lat},${p.lon}`, { headers: NWS_HEADERS })
  ));
  const byId = new Map();
  for (const r of results) for (const f of r.features || []) byId.set(f.properties.id || f.id, f.properties);
  return [...byId.values()];
}

// ---------------------------------------------------------------------------
// data.json (daily, from the GitHub Actions job)
// ---------------------------------------------------------------------------
async function loadDaily() {
  const sample = new URLSearchParams(location.search).has("sample");
  const file = sample ? "data.sample.json" : "data.json";
  try {
    const d = await getJSON(`${file}?t=${Date.now()}`, { retries: 0, cache: "no-store" });
    if (d.schema_version !== 1) return { data: null, status: `Daily data has an unknown format (schema ${esc(d.schema_version)}).`, sample };
    // A sample file is shown even when its date is old, for layout testing.
    if (!sample && hoursAgo(d.generated_at) > CONFIG.staleHours) {
      return { data: null, status: `Daily report is out of date (last updated ${fmtTime(d.generated_at)}).`, sample };
    }
    return { data: d, status: "", sample };
  } catch (err) {
    return { data: null, status: err.status === 404 ? "No daily report yet today." : "Daily report could not be loaded.", sample };
  }
}

// Live resort report from the resort's public feed. Same shape as data.json's "resort" (update_data.py: parse_resort).
// The unique t= keeps shared caches from serving an old copy, or one saved without the header that lets a browser read it.
const feedNum = (v) => { const f = v == null || String(v).trim() === "" ? NaN : Number(v); return Number.isFinite(f) ? Math.round(f * 10) / 10 : null; };
const feedIso = (t) => { const d = new Date(String(t || "").replace(/([+-]\d\d)(\d\d)$/, "$1:$2")); return isNaN(d) ? null : d.toISOString(); };
function feedText(v) {
  if (v == null) return null;
  const doc = new DOMParser().parseFromString(String(v).replace(/<[^>]+>/g, " "), "text/html"); // inert: nothing runs or loads
  const s = doc.documentElement.textContent.replace(/\s+/g, " ").trim();
  return s && s !== "--" ? s : null;
}
function clipText(s, n) {
  if (!s || s.length <= n) return s;
  const c = s.slice(0, n), end = Math.max(c.lastIndexOf(". "), c.lastIndexOf("! "), c.lastIndexOf("? "));
  return end > n / 3 ? c.slice(0, end + 1) : `${c.slice(0, c.lastIndexOf(" "))}…`;
}
function reportBody(s) {
  if (!s) return s;
  const parts = s.replace(/^[A-Z][a-z]+ \d{1,2}, \d{4}\s*-\s*/, "").split(/(?<=[.!?])\s+/);
  return parts.filter((p) => !/good morning|this is \w+ with|remember the easiest|ikon pass app/i.test(p)).join(" ") || null;
}
const TRAIL_LEVELS = { GreenCircle: "green", BlueSquare: "blue", BlueBlackSquare: "blue_black", BlackDiamond: "black", DoubleBlackDiamond: "double_black" };

function parseResortFeed(feed) {
  const snow = feed.SnowReport || {};
  const top = (k) => (snow[k] ?? feed[k]);
  const zone = (area, elev) => {
    const a = snow[area] || {};
    return {
      elevation_ft: elev, new_24h_in: feedNum(a.Last24HoursIn), new_48h_in: feedNum(a.Last48HoursIn), new_72h_in: feedNum(a.Last72HoursIn),
      new_7d_in: feedNum(a.Last7DaysIn), base_depth_in: feedNum(a.BaseIn), season_total_in: feedNum(top("SeasonTotalIn")),
    };
  };
  const weather = {};
  for (const [key, name] of [["Base", "base"], ["MidMountain", "mid_mountain"], ["Summit", "summit"]]) {
    const c = (feed.CurrentConditions || {})[key];
    if (!c) continue;
    weather[name] = {
      observed_at: feedIso(c.FeedSavedTime), temp_f: feedNum(c.TemperatureF), wind_chill_f: feedNum(c.WindChillF),
      wind_mph: feedNum(c.WindStrengthMph), gust_mph: feedNum(c.WindGustsMph), wind_dir: feedText(c.WindDirection),
      skies: feedText(c.Skies), high_f: feedNum(c.TemperatureHighF), low_f: feedNum(c.TemperatureLowF),
    };
  }
  const day = new Date().toLocaleDateString("en-US", { timeZone: CONFIG.tz, weekday: "long" });
  const lifts = [], levels = {}, groomed = [], groomedLv = {};
  for (const a of feed.MountainAreas || []) {
    const area = String(a.Name || "").toLowerCase();
    if (/snowshoe|activities|boundary|uphill|food/.test(area)) continue;
    for (const l of a.Lifts || []) {
      const st = String(l.StatusEnglish || l.Status || "").toLowerCase();
      const h = (l.Hours || {})[day];
      lifts.push({
        name: String(l.Name || "").trim(),
        status: st.includes("hold") ? "hold" : st === "open" ? "open" : l.StatusId === 3 ? "hold" : l.StatusId === 0 ? "scheduled" : "closed",
        hours: h && h.Open ? `${h.Open}–${h.Close}` : null,
        status_since: null,
      });
    }
    for (const t of a.Trails || []) {
      const lvl = area.includes("park") ? "park" : TRAIL_LEVELS[t.TrailIcon] || "other";
      const open = String(t.StatusEnglish || "").toLowerCase().includes("open");
      const c = (levels[lvl] ||= { open: 0, total: 0 });
      c.total += 1;
      if (open) c.open += 1;
      if (open && t.Grooming === "Yes") {
        const n = String(t.Name || "").trim();
        groomed.push(n);
        (groomedLv[lvl] ||= []).push(n);
      }
    }
  }
  if (!lifts.length) throw new Error("resort feed has no lifts");
  Object.values(groomedLv).forEach((v) => v.sort());
  return {
    source_url: CONFIG.links.resortReport,
    reported_at: feedIso(snow.LastUpdate || feed.LastUpdate),
    mid_mountain: zone("MidMountainArea", 9029), summit: zone("SummitArea", 10315),
    lifts_open: feedNum(top("TotalOpenLifts")), lifts_total: feedNum(top("TotalLifts")),
    trails_open: feedNum(top("TotalOpenTrails")), trails_total: feedNum(top("TotalTrails")),
    operating_status: feedText(feed.OperatingStatus), conditions: feedText(snow.BaseConditions),
    storm_total_in: feedNum(top("StormTotalIn")), open_terrain_acres: feedNum(top("OpenTerrainAcres")),
    total_terrain_acres: feedNum(top("TotalTerrainAcres")), groomed_trails: feedNum(top("GroomedTrails")),
    night_trails_open: feedNum(top("OpenNightTrails")), notice: clipText(feedText(snow.Alert), 280),
    report_text: clipText(reportBody(feedText(snow.Report)), 700), weather, lifts,
    trails_by_level: Object.keys(levels).length ? levels : null,
    groomed_runs: groomed.length ? groomed.sort() : null,
    groomed_by_level: groomed.length ? groomedLv : null,
  };
}

async function fetchLiveResort() {
  const feed = await getJSON(`${CONFIG.resortFeed.url}&t=${Date.now()}`, { retries: 0, timeoutMs: 5000, cache: "no-store" });
  return { ...parseResortFeed(feed), fetched_at: new Date().toISOString() };
}

// Put the live report over the one in data.json (a blank in the feed keeps the saved value).
// Keep a lift's "since" time only if the job saw the same status earlier today.
function applyLiveResort(ctx) {
  const live = ctx.live;
  if (!live) return;
  if (!ctx.daily.data) ctx.daily.data = { resort: { mid_mountain: {}, summit: {} } };
  const r = (ctx.daily.data.resort ||= { mid_mountain: {}, summit: {} });
  const dayOf = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: CONFIG.tz });
  const sameDay = r.lifts_checked_at && dayOf(r.lifts_checked_at) === dayOf(Date.now());
  const prev = new Map((r.lifts || []).map((l) => [l.name, l]));
  for (const l of live.lifts) {
    const p = prev.get(l.name);
    l.status_since = sameDay && p && p.status === l.status ? p.status_since : null;
  }
  for (const [k, v] of Object.entries(live)) {
    if (v === null || k === "fetched_at") continue;
    if (k === "mid_mountain" || k === "summit") r[k] = { ...r[k], ...Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null)) };
    else r[k] = v;
  }
  delete r.stale;
}

// Recheck the resort on its own while the page is open and visible.
let liveCtx = null, liveTry = 0;
const resortKey = (v) => JSON.stringify(v ? { ...v, fetched_at: 0, weather: 0, lifts: v.lifts.map((l) => [l.name, l.status]) } : null);
async function recheckResort() {
  if (document.hidden || refreshing || !liveCtx || liveCtx.daily.sample || Date.now() - liveTry < CONFIG.resortFeed.everyMs) return;
  liveTry = Date.now();
  const ctx = liveCtx, before = resortKey(ctx.live);
  try { ctx.live = await fetchLiveResort(); } catch (e) { console.warn("Resort feed", e); }
  if (ctx !== liveCtx) return; // a full refresh finished meanwhile
  applyLiveResort(ctx);
  const restore = keepOpen();
  renderLifts(ctx);
  renderWindRisk(ctx);
  renderNow(ctx);
  if (resortKey(ctx.live) !== before) {
    renderReport(ctx);
    renderMeter(ctx);
    renderCrowd(ctx);
    renderVerdict(ctx);
    renderSnowpack(ctx);
    renderLadder(ctx);
  }
  restore();
}

// Re-rendering replaces fold-outs; remember which were open so an automatic update doesn't close them.
function keepOpen() {
  const key = (d) => `${d.closest("[id]")?.id}|${d.className}`;
  const open = new Set([...document.querySelectorAll("details[open]")].map(key));
  return () => document.querySelectorAll("details").forEach((d) => { if (open.has(key(d))) d.open = true; });
}

// history.json (season series, from the GitHub Actions job). Optional: the page works without it.
async function loadHistory() {
  try { return await getJSON(`history.json?t=${Date.now()}`, { retries: 0, cache: "no-store" }); }
  catch { return null; }
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------
const M = `<span class="dot m" title="Measured"></span>`;   // measured marker
const F = `<span class="dot f" title="Forecast model"></span>`; // modeled marker
const tag = (kind) => `<span class="tag ${kind}">${kind === "measured" ? "Measured" : "Model"}</span>`;
const frac = (a, b) => (isNum(a) ? `${a}<small>/${isNum(b) ? b : "–"}</small>` : "–");
const inch = (v) => (isNum(v) ? `${roundIn(v, v < 10 && v % 1 ? 1 : 0)}<small>"</small>` : "–");

function resortWeather(r, key) {
  const w = r && r.weather && r.weather[key];
  return w && hoursAgo(w.observed_at) <= 3 && isNum(w.temp_f) ? w : null;
}

// ---------------------------------------------------------------------------
// Powder alert + "right now" strip
// ---------------------------------------------------------------------------
function renderPowder(ctx) {
  const s = ctx.om.summit;
  const n48 = s ? s.next48 : null;
  const flag = (isNum(n48) && n48 >= 6) || (ctx.daily.data && ctx.daily.data.summary && ctx.daily.data.summary.storm_alert);
  $("powder").hidden = !flag;
  if (flag) {
    $("powder").innerHTML = `${icon("heavysnow")}<div><strong>Powder alert.</strong> About ${isNum(n48) ? roundIn(n48, 0) : "6+"} inches forecast at the summit in the next 48 hours. <span class="muted-inv">Forecast model, ${isNum(n48) && ctx.blend ? "Open-Meteo" : omSource(s)}.</span></div>`;
  }
}

function renderNow(ctx) {
  const d = ctx.daily.data, r = d && d.resort;
  const old = r && r.stale ? ` <span class="old">old</span>` : "";
  const t = (label, value, sub, src) => `<div class="now-tile"><div class="nt-k">${label}</div><div class="nt-v">${value}</div><div class="nt-s">${sub || "&nbsp;"}</div><div class="nt-src">${src}</div></div>`;
  const tiles = [];
  if (r) {
    tiles.push(t("Summit new snow, 24 hr", inch(r.summit.new_24h_in), `Mid-mountain ${fmtIn(r.mid_mountain.new_24h_in, 0)}`, `${M} Resort stake${old}`));
    tiles.push(t("Summit base depth", inch(r.summit.base_depth_in), `Mid-mountain ${fmtIn(r.mid_mountain.base_depth_in, 0)}`, `${M} Resort report${old}`));
  } else {
    tiles.push(`<div class="now-tile wide"><div class="nt-k">Resort report</div><div class="nt-s">${esc(ctx.daily.status || "Not available right now.")}</div></div>`);
  }
  // Summit weather: resort station, else NWS Storm Peak Lab, else model.
  const ws = resortWeather(r, "summit"), ob = ctx.obs.summit, om = ctx.om.summit;
  if (ws) {
    tiles.push(t("Summit now", `${fmtF(ws.temp_f)}<small>F</small>`, `${esc(ws.skies || "")}${isNum(ws.wind_mph) ? `${ws.skies ? ", " : ""}${esc(ws.wind_dir || "")} ${ws.wind_mph}${isNum(ws.gust_mph) ? `–${ws.gust_mph}` : ""} mph` : ""}`, `${M} Resort weather station`));
  } else if (ob && isNum(ob.tempF)) {
    tiles.push(t("Summit now", `${fmtF(ob.tempF)}<small>F</small>`, isNum(ob.windMph) ? `Wind ${Math.round(ob.windMph)}${isNum(ob.gustMph) ? `–${Math.round(ob.gustMph)}` : ""} mph` : "", `${M} NWS, Storm Peak Lab`));
  } else if (om) {
    const c = om.current;
    tiles.push(t("Summit now", `${fmtF(c.temperature_2m)}<small>F</small>`, `${esc(wmo(c.weather_code)[0])}, wind ${Math.round(c.wind_speed_10m)} mph`, `${F} Forecast model`));
  }
  if (r && r.conditions) {
    tiles.push(t("Surface", `<span class="nt-text">${esc(r.conditions)}</span>`, isNum(r.groomed_trails) ? `${r.groomed_trails} runs groomed` : "", `${M} Resort report${old}`));
  }
  $("now").innerHTML = tiles.join("");
}

// ---------------------------------------------------------------------------
// Snowpack: illustrated mountain with the snow layers drawn from the resort's numbers
// ---------------------------------------------------------------------------
// [x, elevation ft]: Open-Meteo elevation data (Copernicus 90 m DEM) sampled along town → gondola base → mid-mountain stake
// → summit stake → Storm Peak ridge → Mount Werner → south slope, lightly smoothed. Horizontal spacing is compressed in the
// flat valley so the mountain gets most of the width.
const MTN_PROFILE = [[0,6736],[7,6734],[14,6769],[21,6836],[28,6854],[35,6855],[42,6878],[49,6885],[55,6888],[62,6900],[69,6916],[76,6934],[83,6937],[96,6954],[110,7004],[123,7070],[136,7176],[149,7333],[162,7542],[176,7786],[189,7946],[202,8004],[215,8104],[228,8280],[242,8461],[255,8644],[268,8832],[281,8967],[294,9003],[302,8990],[310,9038],[318,9100],[326,9104],[334,9103],[342,9132],[350,9244],[358,9420],[366,9582],[374,9760],[382,9953],[390,10119],[398,10248],[406,10329],[414,10355],[422,10333],[426,10262],[430,10173],[434,10128],[438,10120],[442,10123],[446,10148],[450,10184],[454,10205],[458,10205],[462,10201],[466,10216],[470,10241],[474,10275],[478,10330],[482,10354],[486,10336],[491,10310],[496,10279],[501,10244],[506,10205],[510,10195],[515,10233],[520,10272],[525,10288],[530,10290],[534,10288],[539,10294],[544,10302],[549,10312],[554,10335],[558,10370],[563,10372],[568,10306],[573,10206],[578,10104],[582,9996],[587,9910],[592,9864],[597,9837],[602,9827],[606,9822],[611,9780],[616,9683],[621,9582],[626,9521],[630,9488],[635,9437],[640,9314]];
const MTN = {
  w: 640, h: 300, lo: 6400, hi: 12100,
  ridge: MTN_PROFILE,
  back: [[0, 7600], [70, 8100], [140, 8700], [210, 9100], [300, 9800], [380, 10250], [440, 10050], [520, 10700], [600, 10350], [640, 10100]],
  stakes: [{ key: "mid_mountain", x: 294, elev: 9080, label: "Mid-mountain" }, { key: "summit", x: 422, elev: 10315, label: "Summit" }],
  pxPerIn: 1.9,
  // Approximate lift lines along the profile (bottom x, top x). Positions are schematic, not surveyed.
  lifts: [
    { name: "Steamboat Gondola", a: 84, b: 292, h: 13 }, { name: "Thunderhead Express", a: 200, b: 300, h: 24 },
    { name: "Storm Peak Express", a: 322, b: 414, h: 14 }, { name: "Sunshine Express", a: 434, b: 484, h: 14 },
    { name: "Morningside", a: 522, b: 566, h: 14 },
  ],
};

const mY = (elev) => MTN.h - 18 - ((elev - MTN.lo) / (MTN.hi - MTN.lo)) * (MTN.h - 40);
function ridgeAt(pts, x) {
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) { const [x0, e0] = pts[i - 1], [x1, e1] = pts[i]; return e0 + ((x - x0) / (x1 - x0)) * (e1 - e0); }
  }
  return pts[pts.length - 1][1];
}
function smoothPath(points) { // points: [x,y]; Catmull-Rom to cubic Bezier
  let d = `M${points[0][0]},${points[0][1].toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i], p1 = points[i], p2 = points[i + 1], p3 = points[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0]},${p2[1].toFixed(1)}`;
  }
  return d;
}
const closeDown = (d) => `${d} L${MTN.w},${MTN.h} L0,${MTN.h} Z`;

function depthAt(elev, mid, top) { // inches of snow on the ground at an elevation, from the two resort readings
  if (!isNum(mid) && !isNum(top)) return 0;
  const m = isNum(mid) ? mid : top, s = isNum(top) ? top : mid;
  if (elev <= 6900) return m * Math.max(0, (elev - 6650) / 250) * 0.8;
  if (elev <= 9029) return m * (0.8 + 0.2 * (elev - 6900) / (9029 - 6900));
  if (elev >= 10315) return s;
  return m + (s - m) * (elev - 9029) / (10315 - 9029);
}


// o: { r, grow, fresh, snowing, wind, phase, cloudy, quality, liftStatus, groomedFrac, bumps, skiers, past }
function mountainSvg(o) {
  const r = o.r;
  const xs = []; for (let x = 0; x <= MTN.w; x += 8) xs.push(x);
  const base = (e) => depthAt(e, r && r.mid_mountain.base_depth_in, r && r.summit.base_depth_in);
  const nw = (e) => depthAt(e, r && r.mid_mountain.new_24h_in, r && r.summit.new_24h_in);
  const ground = xs.map((x) => [x, mY(ridgeAt(MTN.ridge, x))]);
  const packed = xs.map((x) => { const e = ridgeAt(MTN.ridge, x); return [x, mY(e) - base(e) * MTN.pxPerIn * o.grow]; });
  const freshL = xs.map((x, i) => { const e = ridgeAt(MTN.ridge, x); const n = nw(e); return [x, packed[i][1] - (n > 0 ? Math.max(2.5, n * MTN.pxPerIn) : 0) * o.fresh]; });
  const surf = (x) => ridgeAt(freshL, x);
  const back = xs.map((x) => [x, mY(ridgeAt(MTN.back, x)) - 6]);
  const ticks = [7000, 8000, 9000, 10000].map((e) => `<g class="tick"><line x1="0" x2="${MTN.w}" y1="${mY(e)}" y2="${mY(e)}"/><text x="6" y="${mY(e) - 4}">${fmtNum(e)} ft</text></g>`).join("");
  // Pines on the lower and middle slopes, standing on the snow surface.
  const trees = [];
  for (let x = 96; x < 620; x += 13) {
    const e = ridgeAt(MTN.ridge, x);
    if (e > 10250 || (x * 7) % 5 === 0) continue;
    const y = surf(x) + 9 + ((x * 13) % 9);
    const s = 6 + ((x * 3) % 5);
    trees.push(`<path class="pine" d="M${x},${(y - s * 1.9).toFixed(1)} L${(x + s * 0.55).toFixed(1)},${y.toFixed(1)} L${(x - s * 0.55).toFixed(1)},${y.toFixed(1)} Z"/>`);
  }
  // Sky to match the header: time of day, then sun/moon/stars/clouds.
  const sky = [];
  if (o.phase === "night") for (let i = 0; i < 26; i++) sky.push(`<circle class="m-star" cx="${(i * 149) % MTN.w}" cy="${(i * 37) % 90 + 6}" r="${0.6 + (i % 3) * 0.35}"/>`);
  if (!o.cloudy && !o.past) {
    if (o.phase === "night") sky.push(`<circle class="m-moon" cx="560" cy="36" r="11"/><circle class="m-moon-cut" cx="566" cy="32" r="10"/>`);
    else sky.push(`<circle class="m-sun" cx="${o.phase === "dusk" ? 610 : 120}" cy="${o.phase === "day" ? 34 : 70}" r="13"/>`);
  }
  if (o.cloudy && !o.past) {
    const cl = (x, y, s) => `<path class="m-cloud" transform="translate(${x},${y}) scale(${s})" d="M0,20 a14,14 0 0 1 14,-14 a20,20 0 0 1 36,-4 a16,16 0 0 1 26,12 a10,10 0 0 1 2,20 h-74 a10,10 0 0 1 -4,-14 z"/>`;
    sky.push(cl(60, 18, 0.9), cl(250, 6, 1.1), cl(520, 14, 0.8));
  }
  // Lifts: cable 15 px above the snow, towers down to the snow, chairs along it. Colored by today's status.
  const lifts = (o.liftStatus ? MTN.lifts : []).map((L) => {
    const st = o.liftStatus[L.name];
    if (!st) return "";
    const y1 = surf(L.a) - L.h, y2 = surf(L.b) - L.h;
    const at = (t) => [L.a + (L.b - L.a) * t, y1 + (y2 - y1) * t];
    const towers = [], chairs = [];
    const nT = Math.max(2, Math.round((L.b - L.a) / 38));
    for (let k = 1; k < nT; k++) { const [x, y] = at(k / nT); towers.push(`<line class="l-tower" x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${x.toFixed(1)}" y2="${(surf(x) + 2).toFixed(1)}"/>`); }
    if (st !== "closed") for (let k = 0.5; k < nT * 3; k++) { const [x, y] = at(k / (nT * 3)); chairs.push(`<rect class="l-chair" x="${(x - 1.6).toFixed(1)}" y="${(y + 1).toFixed(1)}" width="3.2" height="3.4" rx=".8"/>`); }
    const hold = o.wind && isNum(o.wind.gust) && o.wind.gust >= 40 && st !== "closed" && EXPOSED_LIFTS.some((k) => L.name.includes(k));
    return `<g class="lift st-${st}${hold ? " hold" : ""}"><title>${esc(L.name)}: ${st === "scheduled" ? "open today" : st}${hold ? ", likely wind hold" : ""}</title>
      ${towers.join("")}<line class="l-cable" x1="${L.a}" y1="${y1.toFixed(1)}" x2="${L.b}" y2="${y2.toFixed(1)}"/>${chairs.join("")}
      <circle class="l-end" cx="${L.a}" cy="${y1.toFixed(1)}" r="2.2"/><circle class="l-end" cx="${L.b}" cy="${y2.toFixed(1)}" r="2.2"/>
      ${hold ? `<text class="l-name" x="${L.b}" y="${(y2 - 5).toFixed(1)}" text-anchor="middle">⚑</text>` : ""}</g>`;
  }).join("");
  // Grooming: corduroy on the lower mountain and Sunshine, as much as the share of open runs groomed today; bumps on Storm Peak's steeps.
  const tex = [];
  if (o.groomedFrac > 0) {
    for (const [a, b] of [[100, 290], [430, 520]]) {
      const end = a + (b - a) * Math.min(1, o.groomedFrac * 1.6);
      for (let x = a; x < end; x += 2.4) tex.push(`<line class="cord" x1="${x.toFixed(1)}" y1="${(surf(x) + 1.2).toFixed(1)}" x2="${(x - 1.4).toFixed(1)}" y2="${(surf(x) + 5).toFixed(1)}"/>`);
    }
  }
  if (o.bumps) for (let x = 352; x < 410; x += 6) { const y = surf(x); tex.push(`<path class="bump" d="M${x - 3},${(y + 0.5).toFixed(1)} q3,-4 6,0"/>`); }
  // Stakes with callouts
  const stakes = MTN.stakes.map((st) => {
    const z = r && r[st.key];
    const gy = mY(ridgeAt(MTN.ridge, st.x));
    const top = gy - 86;
    const right = st.x > 400;
    const bx = right ? st.x + 12 : st.x - 142;
    const lines = z ? [`${isNum(z.base_depth_in) ? Math.round(z.base_depth_in) : "–"}" base`, o.past ? (isNum(z.new_24h_in) ? `${Math.round(z.new_24h_in)}" new that day` : "") : `${isNum(z.new_24h_in) ? z.new_24h_in : "–"}" new · 24 hr`].filter(Boolean) : ["no report"];
    let pennant = "";
    if (st.key === "summit" && o.wind && isNum(o.wind.gust) && !o.past) {
      const sg = Math.sin(((o.wind.dir + 180) * Math.PI) / 180) >= 0 ? 1 : -1;
      const len = 12 + Math.min(26, o.wind.gust * 0.55), droop = Math.max(0, 16 - o.wind.gust * 0.6);
      pennant = `<path class="pennant${o.wind.anim ? " flap" : ""}" d="M${st.x},${top} L${st.x + sg * len},${top + 4 + droop} L${st.x},${top + 9} Z"/>`;
    }
    return `<g class="stake" data-stake="${st.key}" tabindex="0" role="button" aria-label="${esc(st.label)} stake: tap for a close-up">
      <line class="pole" x1="${st.x}" x2="${st.x}" y1="${gy}" y2="${top}"/>${pennant}
      ${[0, 1, 2, 3, 4, 5, 6].map((k) => `<line class="band${k % 2}" x1="${st.x}" x2="${st.x}" y1="${gy - k * 12.3}" y2="${gy - (k + 1) * 12.3}"/>`).join("")}
      <rect class="stake-hit" x="${st.x - 10}" y="${top}" width="20" height="${gy - top}"/>
      <g class="callout" transform="translate(${bx},${Math.max(26, top - 6)})">
        <rect width="130" height="${lines.length > 1 ? 52 : 34}" rx="3"/>
        <text x="8" y="16" class="cl-h">${esc(st.label.toUpperCase())} · ${fmtNum(st.elev)} FT</text>
        ${lines.map((l, k) => `<text x="8" y="${33 + k * 14}" class="cl-v">${esc(l)}</text>`).join("")}
      </g>
    </g>`;
  }).join("");
  const flakes = o.snowing ? Array.from({ length: 36 }, (_, i) => {
    const x = (i * 97) % MTN.w, dl = ((i * 37) % 60) / 10, du = 6 + ((i * 13) % 50) / 10, rr = 1.2 + (i % 3) * 0.6;
    return `<circle class="flake" cx="${x}" cy="-8" r="${rr}" style="animation-delay:-${dl}s;animation-duration:${du}s"/>`;
  }).join("") : "";
  let gusts = "";
  const wind = o.wind;
  if (wind && isNum(wind.gust) && wind.gust >= 15 && !o.past) {
    const left = Math.sin(((wind.dir + 180) * Math.PI) / 180) < 0;
    const n = Math.min(12, Math.round(wind.gust / 4)), dur = Math.max(1.4, 6 - wind.gust / 12);
    gusts = Array.from({ length: n }, (_, i) => {
      const y = 30 + ((i * 47) % 150), x0 = (i * 173) % MTN.w;
      return `<g transform="translate(${wind.anim ? 0 : x0},${y})"><path class="gust${wind.anim ? (left ? " anim left" : " anim") : ""}" d="M0,0 c10,-3 20,3 30,0 s20,-3 30,0" style="animation-duration:${(dur + (i % 3) * 0.5).toFixed(1)}s;animation-delay:-${((i * 0.83) % dur).toFixed(2)}s"/></g>`;
    }).join("");
  }
  // Skiers: more of them on busy days.
  const spots = [372, 236, 468, 160, 330, 540];
  const skiersG = r && !o.past ? spots.slice(0, Math.max(1, o.skiers || 1)).map((x, k) => {
    const p = [x - 8, surf(x - 8)], q = [x + 8, surf(x + 8)];
    return skier(x, surf(x) + 1, k === 0 ? 1.3 : 1, "on-mtn", slopeDeg(p, q), true);
  }).join("") : "";
  const q = o.quality;
  const freshCls = !isNum(q) ? "" : q >= 15 ? " q-light" : q < 10 ? " q-dense" : "";
  const narrow = window.innerWidth < 600;
  return `<svg viewBox="${narrow ? `60 10 ${MTN.w - 60} ${MTN.h - 10}` : `0 0 ${MTN.w} ${MTN.h}`}" class="mtn-svg ph-${o.past ? "day" : o.phase}" role="img" aria-label="The mountain drawn from elevation data with ${o.past ? "the snow on that date" : "today's snow"}: summit ${r ? Math.round(r.summit.base_depth_in) : "unknown"} inches, mid-mountain ${r ? Math.round(r.mid_mountain.base_depth_in) : "unknown"} inches. Tap the slope or a stake for details.">
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="sky1"/><stop offset="1" class="sky2"/></linearGradient>
      <pattern id="fluff" width="7" height="7" patternUnits="userSpaceOnUse"><rect width="7" height="7" fill="#ffffff"/><circle cx="2" cy="2" r="1.3" fill="#e3eefa"/><circle cx="5.5" cy="5" r="1" fill="#edf4fb"/></pattern>
      <pattern id="dense" width="6" height="3" patternUnits="userSpaceOnUse"><rect width="6" height="3" fill="#e4ebf2"/><line x1="0" y1="2.5" x2="6" y2="2.5" stroke="#cdd9e5" stroke-width=".6"/></pattern></defs>
    <rect width="${MTN.w}" height="${MTN.h}" fill="url(#sky)"/>
    ${sky.join("")}${ticks}
    <path class="back" d="${closeDown(smoothPath(back))}"/>
    <path class="fresh${freshCls}" d="${closeDown(smoothPath(freshL))}"/>
    <path class="packed" d="${closeDown(smoothPath(packed))}"/>
    <path class="rock" d="${closeDown(smoothPath(ground))}"/>
    ${tex.join("")}${trees.join("")}${lifts}${skiersG}${stakes}
    <g class="gusts">${gusts}</g><g class="flakes">${flakes}</g>
    <rect class="mtn-hit" width="${MTN.w}" height="${MTN.h}" fill="transparent"/>
  </svg>`;
}

// What the page knows at an elevation: depth from the two stakes, temperature and forecast blended between zones.
function mtnInfoAt(ctx, r, elev, past) {
  const lerpZones = (get) => {
    const pts = ["base", "mid_mountain", "summit"].map((id) => { const z = CONFIG.zones.find((x) => x.id === id); return [z.elevFt, get(z)]; }).filter(([, v]) => isNum(v));
    if (!pts.length) return null;
    if (elev <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) if (elev <= pts[i][0]) { const [e0, v0] = pts[i - 1], [e1, v1] = pts[i]; return v0 + ((elev - e0) / (e1 - e0)) * (v1 - v0); }
    return pts[pts.length - 1][1];
  };
  const depth = r ? depthAt(elev, r.mid_mountain.base_depth_in, r.summit.base_depth_in) : null;
  const nw = r ? depthAt(elev, r.mid_mountain.new_24h_in, r.summit.new_24h_in) : null;
  const where = elev >= 10200 ? "near the summit" : elev >= 9300 ? "between mid-mountain and the summit" : elev >= 8800 ? "around mid-mountain" : elev >= 7100 ? "the lower mountain" : "the base and valley";
  const rows = [[`Snow on the ground`, isNum(depth) ? `${Math.round(depth)}"` : "–"], [past ? "New that day" : "New, 24 hr", isNum(nw) ? `${Math.round(nw)}"` : "–"]];
  if (!past) {
    const t = lerpZones((z) => zoneVals(z, ctx).temp);
    const n24 = lerpZones((z) => (ctx.om[z.id] ? ctx.om[z.id].next24 : null));
    const n72 = lerpZones((z) => (ctx.om[z.id] ? ctx.om[z.id].next72 : null));
    rows.push([`Temperature now`, isNum(t) ? `${Math.round(t)}°F` : "–"], [`Forecast snow`, isNum(n24) ? `${fmtIn(n24)} / ${fmtIn(n72)}` : "–"]);
  }
  return `<div class="mi-h">${fmtNum(Math.round(elev / 10) * 10)} ft <span>${where}</span></div>
    <dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
    <p>${past ? "Estimated between the measured stakes." : "Estimated between the measured stakes and weather points; forecast is next 24 / 72 hr."}</p>`;
}

// A close-up of a new-snow stake, in inches.
function stakeZoom(z, label, past) {
  const v = z && isNum(z.new_24h_in) ? z.new_24h_in : null;
  const top = Math.max(12, Math.ceil(((v || 0) * 1.25) / 6) * 6);
  const H = 220, T = 14, B = 22, Y = (x) => H - B - (x / top) * (H - T - B);
  const ticks = [];
  for (let i = 0; i <= top; i++) {
    const major = i % 6 === 0;
    ticks.push(`<line class="${major ? "tk-maj" : "tk"}" x1="${major ? 44 : 50}" x2="58" y1="${Y(i).toFixed(1)}" y2="${Y(i).toFixed(1)}"/>`);
    if (major) ticks.push(`<text class="tk-n" x="40" y="${(Y(i) + 3.5).toFixed(1)}" text-anchor="end">${i}"</text>`);
  }
  const bands = [];
  for (let i = 0; i < top; i += 3) bands.push(`<rect class="${(i / 3) % 2 ? "zb1" : "zb0"}" x="58" y="${Y(i + 3).toFixed(1)}" width="10" height="${(Y(i) - Y(i + 3)).toFixed(1)}"/>`);
  return `<div class="zoom-card"><div class="zc-h">${esc(label)}</div>
    <svg viewBox="0 0 130 ${H}" class="zoom-svg" role="img" aria-label="${esc(label)}: ${isNum(v) ? `${v} inches` : "no reading"} of new snow on the stake">
      <rect class="zb-board" x="20" y="${H - B}" width="100" height="6" rx="2"/>
      ${bands.join("")}${ticks.join("")}
      ${isNum(v) && v > 0 ? `<path class="z-snow" d="M20,${H - B} L20,${(Y(v) + 3).toFixed(1)} Q40,${(Y(v) - 2).toFixed(1)} 70,${Y(v).toFixed(1)} T120,${(Y(v) + 2).toFixed(1)} L120,${H - B} Z"/>
      <line class="z-line" x1="62" x2="126" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/>` : ""}
      <text class="z-v" x="124" y="${(Math.max(T + 14, Y(v || 0) - 8)).toFixed(1)}" text-anchor="end">${isNum(v) ? `${v}"` : "–"}</text>
    </svg><div class="zc-s">${past ? "New snow that day" : "New snow in 24 hr, resort stake"}</div></div>`;
}

// History for the time slider: resort numbers where the job logged them, else Tower SNOTEL depth scaled to today's resort bases.
function snowpackTimeline(ctx) {
  const h = ctx.hist, r = ctx.daily.data && ctx.daily.data.resort;
  const tw = h && h.snotel && h.snotel["825:CO:SNTL"];
  if (!tw || !r) return [];
  const ti = lastIndex(tw.depth_in);
  const tNow = ti >= 0 ? tw.depth_in[ti] : null;
  if (!isNum(tNow) || tNow <= 0) return [];
  const kS = r.summit.base_depth_in / tNow, kM = r.mid_mountain.base_depth_in / tNow;
  const news = dailyNew(h);
  const rows = {};
  tw.dates.forEach((d, i) => {
    const v = tw.depth_in[i];
    if (!isNum(v)) return;
    const n = news[d] ? news[d].v : 0;
    rows[d] = { date: d, est: true, mid_mountain: { base_depth_in: v * kM, new_24h_in: n }, summit: { base_depth_in: v * kS, new_24h_in: n } };
  });
  for (const x of h.resort || []) if (isNum(x.summit_base_in)) rows[x.date] = { date: x.date, est: false, mid_mountain: { base_depth_in: x.mid_base_in, new_24h_in: x.mid_24h_in }, summit: { base_depth_in: x.summit_base_in, new_24h_in: x.summit_24h_in } };
  const list = Object.values(rows).sort((a, b) => (a.date < b.date ? -1 : 1));
  const first = list.findIndex((x) => x.summit.base_depth_in > 0.5);
  return first < 0 ? [] : list.slice(Math.max(0, first - 3));
}

function renderSnowpack(ctx) {
  const d = ctx.daily.data, r = d && d.resort;
  const sum = ctx.om.summit && ctx.om.summit.current;
  const snowing = !!(sum && (sum.snowfall > 0 || isSnowCode(sum.weather_code)));
  const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const wind = sum ? { gust: sum.wind_gusts_10m, speed: sum.wind_speed_10m, dir: sum.wind_direction_10m, anim: !reduce } : null;
  const q = snowQuality(ctx);
  const liftStatus = r && r.lifts ? Object.fromEntries(r.lifts.map((l) => [l.name, l.status])) : null;
  const tb = (r && r.trails_by_level) || {};
  const steepOpen = ((tb.black && tb.black.open) || 0) + ((tb.double_black && tb.double_black.open) || 0);
  let crowd = null; try { crowd = crowdEstimate(ctx); } catch { /* ignore */ }
  const today = {
    r, snowing: snowing && !reduce, wind, phase: skyPhase(ctx), cloudy: !!(sum && (snowing || sum.weather_code >= 2)),
    quality: q && r && r.summit.new_24h_in >= 1 ? q.ratio : null, liftStatus,
    groomedFrac: r && isNum(r.groomed_trails) && r.trails_open > 0 ? r.groomed_trails / r.trails_open : 0,
    bumps: steepOpen > 0,
    skiers: crowd ? { Quiet: 1, Moderate: 2, Busy: 4, "Very busy": 6 }[crowd.level] || 1 : 1,
  };
  const fig = $("mountain");
  const draw = (o, g, f) => { fig.innerHTML = mountainSvg({ ...o, grow: g, fresh: f }); };
  let current = today;
  if (reduce || !r) draw(today, 1, 1);
  else {
    const t0 = performance.now();
    const ease = (x) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
    const step = (t) => {
      if (current !== today) return;
      const k = (t - t0) / 1400;
      draw(today, ease(k), ease((k - 0.75) / 0.6));
      if (k < 1.4) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  const key = () => {
    const el = $("lift-key");
    if (current !== today || !liftStatus) { el.innerHTML = ""; return; }
    el.innerHTML = `<span class="lk-h">Lifts drawn</span>` + MTN.lifts.filter((L) => liftStatus[L.name]).map((L) => {
      const st = liftStatus[L.name];
      return `<span class="lk st-${st}"><i></i>${esc(L.name.replace(/ Express$/, "").replace("Steamboat ", ""))} <em>${st === "scheduled" || st === "open" ? "open" : st === "hold" ? "on hold" : "closed"}</em></span>`;
    }).join("");
  };
  key();
  const note = () => (current === today
    ? (r ? `Tap the slope or a stake for details.${r.stale ? " Resort report is old: the feed was down." : ""}` : (ctx.daily.status || "No resort report yet."))
    : `${current.est ? "Estimated from Tower SNOTEL." : "Resort report that day."}`);
  $("mountain-note").textContent = note();

  // Tap: info at a point, or the stake close-up.
  const info = $("mtn-info");
  fig.onclick = (e) => {
    const svg = fig.querySelector("svg");
    if (!svg) return;
    const stake = e.target.closest("[data-stake]");
    if (stake) { const pm = $("pack-more"); if (pm) pm.open = true; const z = $("stake-zoom"); z.querySelectorAll(".zoom-card").forEach((c, i) => c.classList.toggle("pick", MTN.stakes[i].key === stake.dataset.stake)); z.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" }); }
    const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY;
    const loc = p.matrixTransform(svg.getScreenCTM().inverse());
    const x = Math.max(0, Math.min(MTN.w, loc.x)), elev = ridgeAt(MTN.ridge, x);
    info.innerHTML = mtnInfoAt(ctx, current.r, elev, current !== today) + `<button type="button" class="mi-x" aria-label="Close">×</button>`;
    const box = fig.getBoundingClientRect();
    info.style.left = `${Math.min(box.width - 210, Math.max(4, e.clientX - box.left - 100))}px`;
    info.style.top = `${Math.max(4, e.clientY - box.top - 150)}px`;
    info.hidden = false;
  };
  info.onclick = (e) => { if (e.target.closest(".mi-x")) info.hidden = true; };

  // Stake close-ups
  const zoom = (rr, past) => { $("stake-zoom").innerHTML = MTN.stakes.slice().reverse().map((st) => stakeZoom(rr && rr[st.key], `${st.label} stake, ${fmtNum(st.elev)} ft`, past)).join(""); };
  zoom(r, false);
  const pm = $("pack-more");
  if (pm && !pm.dataset.touched) {
    pm.open = !!(r && ((isNum(r.summit.new_24h_in) && r.summit.new_24h_in >= 1) || (isNum(r.mid_mountain.new_24h_in) && r.mid_mountain.new_24h_in >= 1)));
    pm.addEventListener("toggle", () => { pm.dataset.touched = "1"; }, { once: true });
  }

  // Time slider
  const tl = snowpackTimeline(ctx);
  const box = $("mtn-time");
  if (tl.length > 5) {
    const fmtD = (s) => new Date(`${s}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    box.innerHTML = `<button type="button" class="mt-play" aria-label="Play the season">▶</button>
      <input type="range" min="0" max="${tl.length}" value="${tl.length}" step="1" aria-label="Pick a date this season">
      <span class="mt-lab">Today</span>`;
    box.hidden = false;
    const inp = box.querySelector("input"), lab = box.querySelector(".mt-lab"), play = box.querySelector(".mt-play");
    const show = (i) => {
      info.hidden = true;
      if (i >= tl.length) { current = today; draw(today, 1, 1); zoom(r, false); lab.textContent = "Today"; }
      else {
        const row = tl[i];
        current = { r: row, est: row.est, past: true, phase: "day", grow: 1, fresh: 1 };
        draw(current, 1, 1); zoom(row, true);
        lab.textContent = `${fmtD(row.date)}${row.est ? " (est.)" : ""}`;
      }
      $("mountain-note").textContent = note();
      key();
    };
    inp.oninput = () => show(+inp.value);
    let timer = 0;
    play.onclick = () => {
      if (timer) { clearInterval(timer); timer = 0; play.textContent = "▶"; return; }
      if (+inp.value >= tl.length) inp.value = 0;
      play.textContent = "❚❚";
      timer = setInterval(() => {
        const i = +inp.value + 1;
        inp.value = i; show(i);
        if (i >= tl.length) { clearInterval(timer); timer = 0; play.textContent = "▶"; }
      }, reduce ? 400 : 120);
    };
  } else box.hidden = true;

  // Side stats
  const rows = [];
  if (r) {
    rows.push([`Season total`, inch(r.summit.season_total_in), `${M} Resort, since opening`]);
    if (isNum(r.storm_total_in) && r.storm_total_in > 0) rows.push([`Storm total`, inch(r.storm_total_in), `${M} Resort, current storm`]);
    if (isNum(r.summit.new_7d_in)) rows.push([`Last 7 days`, inch(r.summit.new_7d_in), `${M} Resort, summit`]);
    if (isNum(r.summit.new_48h_in)) rows.push([`Last 48 hours`, inch(r.summit.new_48h_in), `${M} Resort, summit`]);
  }
  const h = ctx.hist;
  const pct = h && h.snotel && h.snotel["825:CO:SNTL"];
  if (pct) {
    const i = lastIndex(pct.swe_in);
    if (i >= 0 && isNum(pct.swe_median_in[i]) && pct.swe_median_in[i] > 0) {
      rows.push([`Snowpack vs normal`, `${Math.round((pct.swe_in[i] / pct.swe_median_in[i]) * 100)}<small>%</small>`, `${M} SNOTEL Tower, water content vs 1991–2020 median`]);
    }
  }
  $("pack-stats").innerHTML = rows.length
    ? rows.map(([k, v, s]) => `<div class="ps-row"><div class="ps-k">${k}<div class="ps-s">${s}</div></div><div class="ps-v">${v}</div></div>`).join("")
    : `<p class="empty">No snow totals yet.</p>`;
}
function lastIndex(arr) { for (let i = (arr || []).length - 1; i >= 0; i--) if (isNum(arr[i])) return i; return -1; }

// ---------------------------------------------------------------------------
// Season chart: SNOTEL snow depth since Oct 1, plus the resort's summit base by day
// ---------------------------------------------------------------------------
function renderSeason(ctx) {
  const h = ctx.hist;
  if (!h || !h.snotel || !Object.keys(h.snotel).length) {
    $("season").innerHTML = `<p class="empty">The season chart appears after the daily job's first run.</p>`;
    return;
  }
  const W = window.innerWidth < 600 ? 380 : 640, H = 240, L = 34, R = 10, T = 12, B = 26;
  const day = (s) => Date.parse(`${s}T12:00:00Z`);
  const start = day(h.season_start);
  const series = [
    { id: "825:CO:SNTL", label: "Tower 10,610 ft", cls: "s-tower" },
    { id: "709:CO:SNTL", label: "Rabbit Ears 9,390 ft", cls: "s-rabbit" },
    { id: "457:CO:SNTL", label: "Dry Lake 8,240 ft", cls: "s-dry" },
  ].filter((s) => h.snotel[s.id]);
  const resort = (h.resort || []).filter((x) => isNum(x.summit_base_in));
  let end = start + 60 * 864e5, max = 20;
  for (const s of series) {
    const o = h.snotel[s.id];
    o.dates.forEach((d, i) => { end = Math.max(end, day(d)); if (isNum(o.depth_in[i])) max = Math.max(max, o.depth_in[i]); });
  }
  resort.forEach((x) => { end = Math.max(end, day(x.date)); max = Math.max(max, x.summit_base_in); });
  const today = end;
  // Last season at Tower, shifted forward one year so it lines up by date; shows up to 3 weeks past today.
  const ls = h.last_season;
  const shift = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y + 1, m - 1, d, 12); };
  const lsv = ls ? soften(ls.depth_in) : [];
  const ghost = ls ? ls.dates.map((d, i) => [shift(d), lsv[i]]).filter(([t, v]) => isNum(v) && t <= today + 21 * 864e5) : [];
  if (ghost.length) { end = Math.max(end, ghost[ghost.length - 1][0]); ghost.forEach(([, v]) => { max = Math.max(max, v); }); }
  end += 5 * 864e5;
  max = Math.ceil((max * 1.1) / 12) * 12;
  const X = (t) => L + ((t - start) / (end - start)) * (W - L - R);
  const Y = (v) => T + (1 - v / max) * (H - T - B);
  const grid = [];
  for (let v = 0; v <= max; v += max > 72 ? 24 : 12) grid.push(`<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${v}"</text>`);
  const months = [];
  const m0 = new Date(start); m0.setUTCDate(1);
  for (let m = new Date(m0); m.getTime() <= end; m.setUTCMonth(m.getUTCMonth() + 1)) {
    const t = m.getTime(); if (t < start) continue;
    months.push(`<line class="mline" x1="${X(t)}" x2="${X(t)}" y1="${T}" y2="${H - B}"/><text x="${X(t) + 4}" y="${H - 8}">${m.toLocaleString("en-US", { month: "short", timeZone: "UTC" })}</text>`);
  }
  const ridges = series.map((s) => {
    const o = h.snotel[s.id];
    const v = soften(o.depth_in);
    const pts = o.dates.map((d, i) => (isNum(v[i]) ? [X(day(d)), Y(v[i])] : null)).filter(Boolean);
    return { s, pts };
  }).filter((r) => r.pts.length > 1);
  const grads = ridges.map(({ s }) => `<linearGradient id="g-${s.cls}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="gs-top ${s.cls}"/><stop offset="1" class="gs-bot ${s.cls}"/></linearGradient>`).join("");
  const areas = ridges.map(({ s, pts }) => {
    const lastP = pts[pts.length - 1];
    return `<path class="ridge ${s.cls}" fill="url(#g-${s.cls})" d="${monoPath(pts)} L${lastP[0].toFixed(1)},${Y(0)} L${pts[0][0].toFixed(1)},${Y(0)} Z"/>`;
  }).join("");
  const paths = areas + ridges.map(({ s, pts }) => `<path class="line ${s.cls}" d="${monoPath(pts)}"/>`).join("");
  const ends = ridges.map(({ s, pts }) => ({ s, x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
  const endLabels = `<g class="end-labels">${ends.map((e) => `<text class="end-l ${e.s.cls}" x="${(e.x - 22).toFixed(1)}" y="${(e.y + 4).toFixed(1)}" text-anchor="end">${esc(e.s.label.replace(/ [\d,]+ ft$/, ""))}</text>`).join("")}</g>`;
  let ghostS = "", ghostNote = "";
  if (ghost.length > 1) {
    const gp = monoPath(ghost.map(([t, v]) => [X(t), Y(v)]));
    const gl = ghost[ghost.length - 1];
    ghostS = `<path class="ghost-area" d="${gp} L${X(gl[0]).toFixed(1)},${Y(0)} L${X(ghost[0][0]).toFixed(1)},${Y(0)} Z"/><path class="ghost-line" d="${gp}"/>
      <text class="ghost-t" x="${(X(gl[0]) - 4).toFixed(1)}" y="${(Y(gl[1]) - 6).toFixed(1)}" text-anchor="end">last season</text>
      <line class="today-l" x1="${X(today).toFixed(1)}" x2="${X(today).toFixed(1)}" y1="${T}" y2="${H - B}"/>`;
    const tw = h.snotel["825:CO:SNTL"];
    const ti = tw ? lastIndex(tw.depth_in) : -1;
    const same = ghost.filter(([t]) => t <= today).pop();
    if (ti >= 0 && same) {
      const diff = tw.depth_in[ti] - same[1];
      ghostNote = `<p class="ghost-note">Tower has <b>${roundIn(tw.depth_in[ti], 0)}"</b> on the ground, ${Math.abs(diff) < 1 ? "about the same as" : `${roundIn(Math.abs(diff), 0)}" ${diff > 0 ? "more" : "less"} than`} this date last season (${roundIn(same[1], 0)}").</p>`;
    }
  }
  let skierS = "";
  if (ridges.length) {
    const p = ridges[0].pts, a = p[Math.max(0, p.length - 5)], b = p[p.length - 1];
    skierS = skier(b[0] - 3, b[1] + 0.5, 1.05, "", slopeDeg(a, b), true);
  }
  const dots = resort.map((x) => `<circle class="rdot" cx="${X(day(x.date)).toFixed(1)}" cy="${Y(x.summit_base_in).toFixed(1)}" r="3.2"><title>${esc(x.date)}: resort summit base ${x.summit_base_in}"</title></circle>`).join("");
  $("season").innerHTML = `${ghostNote}<svg viewBox="0 0 ${W} ${H}" class="season-svg" role="img" aria-label="Snow depth this season at three SNOTEL stations and the resort summit.">
      <defs>${grads}</defs><g class="grid">${grid.join("")}${months.join("")}</g>${ghostS}${paths}${dots}${skierS}${endLabels}</svg>
    <div class="chart-legend">${series.map((s) => `<span class="lg-line"><i class="sw ${s.cls}"></i>${esc(s.label)}</span>`).join("")}
      ${ghost.length > 1 ? `<span class="lg-line"><i class="sw ghost-sw"></i>Tower last season, same dates</span>` : ""}
      ${resort.length ? `<span><i class="sw rdot-sw"></i>Resort summit base (from ${esc(resort[0].date)})</span>` : ""}</div>
    ${snowCalendar(h)}
    ${sweBars(h)}`;
}


// ---------------------------------------------------------------------------
// Season calendar: new snow by day. Resort summit stake where we have it, Tower SNOTEL depth gain before that.
// ---------------------------------------------------------------------------
function snowCalendar(h) {
  const byDate = dailyNew(h);
  const dates = Object.keys(byDate).sort();
  if (!dates.length) return "";
  const bin = (v) => (v >= 10 ? 5 : v >= 6 ? 4 : v >= 3 ? 3 : v >= 1 ? 2 : v > 0 ? 1 : 0);
  const first = new Date(`${h.season_start}T12:00:00Z`), last = new Date(`${dates[dates.length - 1]}T12:00:00Z`);
  const months = [];
  for (let m = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1)); m <= last; m.setUTCMonth(m.getUTCMonth() + 1)) {
    const y = m.getUTCFullYear(), mo = m.getUTCMonth(), days = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
    const pad = new Date(Date.UTC(y, mo, 1)).getUTCDay();
    let total = 0;
    const cells = Array.from({ length: pad }, () => `<i class="cal-pad"></i>`);
    for (let d = 1; d <= days; d++) {
      const key = `${y}-${String(mo + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const x = byDate[key];
      if (x) total += x.v;
      cells.push(x ? `<i class="cal-d b${bin(x.v)}${x.v > 0 ? ` src-${x.src}` : ""}" title="${key}: ${roundIn(x.v, 0)}\" ${x.src === "r" ? "resort summit" : "Tower SNOTEL depth gain"}">${d}</i>` : `<i class="cal-d none">${d}</i>`);
    }
    months.push(`<div class="cal-m"><div class="cal-h">${new Date(Date.UTC(y, mo, 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC" })} <span>${roundIn(total, 0)}"</span></div>
      <div class="cal-g"><b>S</b><b>M</b><b>T</b><b>W</b><b>T</b><b>F</b><b>S</b>${cells.join("")}</div></div>`);
  }
  const vals = dates.map((k) => ({ k, ...byDate[k] }));
  const big = vals.reduce((a, b) => (b.v > a.v ? b : a), vals[0]);
  const six = vals.filter((x) => x.v >= 6).length;
  return `<h4 class="sub-h">Snow by day</h4>
    <p class="cal-sum"><b>${six}</b> days with 6" or more. Biggest day <b>${roundIn(big.v, 0)}"</b> on ${esc(new Date(`${big.k}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }))}</p>
    <div class="cal">${months.join("")}</div>
    <div class="chart-legend cal-legend"><span><i class="cal-key b1"></i>&lt;1"</span><span><i class="cal-key b2"></i>1–3"</span><span><i class="cal-key b3"></i>3–6"</span><span><i class="cal-key b4"></i>6–10"</span><span><i class="cal-key b5"></i>10"+</span><span><i class="cal-key b3 src-s"></i>Tower SNOTEL depth gain (before resort data)</span></div>`;
}

function sweBars(h) {
  const rows = Object.values(h.snotel).map((o) => {
    const i = lastIndex(o.swe_in);
    if (i < 0) return "";
    const v = o.swe_in[i], med = o.swe_median_in[i];
    const scale = Math.max(v, med || 0, 1) * 1.15;
    const p = isNum(med) && med > 0 ? Math.round((v / med) * 100) : null;
    return `<div class="swe-row">
      <div class="swe-k">${esc(o.name)}<small>${fmtNum(o.elevation_ft)} ft</small></div>
      <div class="swe-track"><div class="swe-bar" style="width:${(v / scale) * 100}%"></div>${isNum(med) ? `<div class="swe-med" style="left:${(med / scale) * 100}%" title="Normal for today: ${med} in"></div>` : ""}</div>
      <div class="swe-v">${roundIn(v, 1)}" <small>${p !== null ? `${p}% of normal` : ""}</small></div>
    </div>`;
  }).join("");
  return `<h4 class="sub-h">Water in the snowpack ${tag("measured")}</h4>
    <div class="swe">${rows}</div>
    <div class="chart-legend"><span><i class="sw swe-sw"></i>Water in the snow today</span><span><i class="sw swe-med-sw"></i>1991–2020 median for today</span></div>`;
}

// ---------------------------------------------------------------------------
// Morning report, lifts and runs
// ---------------------------------------------------------------------------
function renderReport(ctx) {
  const d = ctx.daily.data, r = d && d.resort;
  const parts = [];
  if (r && r.notice) parts.push(`<div class="notice">${icon("flake")}<span>${esc(r.notice)}</span></div>`);
  if (r && r.report_text) {
    parts.push(`<blockquote class="resort-words"><p>${esc(r.report_text)}</p>
      <footer>From Steamboat's morning snow report, ${esc(fmtTime(r.reported_at))}. <a href="${CONFIG.links.resortReport}" rel="noopener">Read the full report</a></footer></blockquote>`);
  }
  if (!parts.length) parts.push(`<p class="empty">${esc(ctx.daily.status || "No morning report yet.")}</p>`);
  $("report").innerHTML = parts.join("");
  const q = $("report").querySelector(".resort-words");
  if (q && r.report_text.length > 260) {
    q.classList.add("clamped");
    const more = document.createElement("button");
    more.type = "button"; more.className = "more-btn"; more.textContent = "Show the rest"; more.setAttribute("aria-expanded", "false");
    more.onclick = () => { const open = q.classList.toggle("clamped") === false; more.textContent = open ? "Show less" : "Show the rest"; more.setAttribute("aria-expanded", String(open)); };
    q.querySelector("p").after(more);
  }
}

const LIFT_LABEL = { open: "Open", scheduled: "Runs today", hold: "On hold", closed: "Closed" };
const liftList = (ls) => (ls.length ? `<ul class="lift-list">${ls.map((l) => `<li class="st-${l.status}"><span class="ldot" aria-hidden="true"></span><span class="lname">${esc(l.name)}</span><span class="lstat">${LIFT_LABEL[l.status] || ""}${l.hours && l.status !== "closed" ? ` · ${esc(l.hours)}` : ""}</span></li>`).join("")}</ul>` : "");
const LIFT_ORDER = { hold: 0, open: 1, scheduled: 2, closed: 3 };
// When the lift statuses on the page were read: live from the feed, or the job's last check when the feed can't be reached.
function liftsAsOf(ctx, r) {
  const live = ctx.live;
  if (live && hoursAgo(live.fetched_at) < 0.5) return `<p class="lifts-asof">${M} Live from the resort, last updated ${esc(fmtClock(live.fetched_at))}</p>`;
  const at = live ? live.fetched_at : r && (r.lifts_checked_at || r.reported_at);
  return at ? `<p class="lifts-asof old">${M} Not live right now. Last updated ${esc(fmtTime(at))}</p>` : "";
}
function renderLifts(ctx) {
  const resort = ctx.daily.data && ctx.daily.data.resort;
  const r = resort;
  if (!r) { $("lifts").innerHTML = `<p class="empty">${esc(ctx.daily.status || "Lift status not available.")}</p>`; $("runs").innerHTML = ""; return; }
  const lifts = (r.lifts || []).slice().sort((a, b) => (LIFT_ORDER[a.status] - LIFT_ORDER[b.status]) || a.name.localeCompare(b.name));
  const chip = (l) => `<li class="st-${l.status}" title="${esc(`${LIFT_LABEL[l.status] || ""}${l.hours && l.status !== "closed" ? `, ${l.hours}` : ""}`)}"><span class="ldot" aria-hidden="true"></span>${esc(l.name)}${l.status === "hold" ? " <em>on hold</em>" : ""}</li>`;
  const up = lifts.filter((l) => l.status !== "closed"), shut = lifts.filter((l) => l.status === "closed");
  const holds = lifts.filter((l) => l.status === "hold").length;
  const hrs = [...new Set(up.map((l) => l.hours).filter(Boolean))];
  $("lifts").innerHTML = `<div class="big-count">${frac(r.lifts_open, r.lifts_total)}<span>lifts ${!lifts.some((l) => l.status === "open") && lifts.some((l) => l.status === "scheduled") ? "scheduled" : "open"}${holds ? `, <b class="n-hold">${holds} on hold</b>` : ""}</span></div>
    ${liftsAsOf(ctx, resort)}
    ${liftChanges(lifts)}
    <div id="wind-risk"></div>
    ${up.length ? `<ul class="lift-chips">${up.map(chip).join("")}</ul>` : ""}
    ${hrs.length === 1 ? `<p class="lift-hrs">All open lifts: ${esc(hrs[0])}</p>` : ""}
    ${shut.length ? `<details class="groomed"><summary>${shut.length} lifts closed</summary><ul class="lift-chips">${shut.map(chip).join("")}</ul></details>` : ""}`;
  const lv = r.trails_by_level || {};
  const levels = LEVELS.filter(([k]) => lv[k]).map(([k, name, svg]) => {
    const { open, total } = lv[k];
    return `<div class="run-row">${levelSign(svg)}<div class="run-k">${name}</div>
      <div class="run-track"><div class="run-bar lv-${k}" style="width:${total ? (open / total) * 100 : 0}%"></div></div>
      <div class="run-v">${open}<small>/${total}</small></div></div>`;
  }).join("");
  const groomed = r.groomed_runs || [];
  $("runs").innerHTML = `<div class="big-count">${frac(r.trails_open, r.trails_total)}<span>runs open${isNum(r.open_terrain_acres) ? `, ${fmtNum(r.open_terrain_acres)} of ${fmtNum(r.total_terrain_acres)} acres` : ""}</span></div>
    ${levels}
    ${groomedBlock(groomed, r.groomed_by_level)}
    ${isNum(r.night_trails_open) && r.night_trails_open > 0 ? `<p class="note">Night skiing: ${r.night_trails_open} runs lit tonight.</p>` : ""}`;
  $("lifts-meta").innerHTML = `${M} Resort report, ${esc(fmtTime(r.reported_at))}${r.stale ? " (old, feed was down)" : ""}`;
}

// Groomers by difficulty (the feed doesn't say which lift a run is off).
function groomedBlock(all, byLv) {
  if (!all.length) return "";
  const groups = byLv ? [...LEVELS, ["other", "Other", ""]].filter(([k]) => byLv[k] && byLv[k].length) : [];
  if (!groups.length) return `<details class="groomed"><summary>${all.length} runs groomed today</summary><p>${all.map(esc).join(", ")}</p></details>`;
  return `<details class="groomed groomed-lv"><summary>${all.length} runs groomed today
      <span class="g-counts">${groups.map(([k, name, svg]) => `<span title="${esc(name)}">${svg ? levelSign(svg) : ""}${byLv[k].length}</span>`).join("")}</span></summary>
    ${groups.map(([k, name, svg]) => `<div class="g-lv"><h4>${svg ? levelSign(svg) : ""}${esc(name)}</h4><p>${byLv[k].map(esc).join(", ")}</p></div>`).join("")}
  </details>`;
}

function fmtClock(iso) {
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleString("en-US", { timeZone: CONFIG.tz, hour: "numeric", minute: "2-digit" });
}

// Lifts whose status changed today, newest first. The time is the 15-minute check that first saw it.
function liftChanges(lifts) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: CONFIG.tz });
  const ch = lifts.filter((l) => l.status_since && new Date(l.status_since).toLocaleDateString("en-CA", { timeZone: CONFIG.tz }) === today)
    .sort((a, b) => new Date(b.status_since) - new Date(a.status_since));
  if (!ch.length) return "";
  const verb = { open: "opened about", hold: "on hold since about", closed: "closed about", scheduled: "scheduled as of" };
  return `<ul class="lift-changes" aria-label="Lift changes today">${ch.map((l) =>
    `<li class="st-${l.status}"><span class="ldot" aria-hidden="true"></span><b>${esc(l.name)}</b> ${verb[l.status] || ""} ${esc(fmtClock(l.status_since))}</li>`).join("")}</ul>`;
}

// Hourly wind-hold risk for the exposed lifts during lift hours. Only shown when some hour
// reaches WIND_RISK_MPH; on calm days it renders nothing.
const WIND_RISK_MPH = 35, WIND_HOLD_MPH = 40;
function renderWindRisk(ctx) {
  const el = $("wind-risk");
  if (el) el.innerHTML = windHoldStrip(ctx);
}
function windHoldStrip(ctx) {
  const r = ctx.daily.data && ctx.daily.data.resort;
  const rows = [
    { zone: "summit", label: "Upper lifts", lifts: exposedLifts(r).filter((n) => !/gondola/i.test(n)) },
    { zone: "mid_mountain", label: "Gondola", lifts: exposedLifts(r).filter((n) => /gondola/i.test(n)) },
  ].filter((x) => ctx.om[x.zone] && x.lifts.length);
  if (!rows.length) return "";
  // Today's lift hours, or tomorrow's once today's are over.
  const om0 = ctx.om[rows[0].zone], now = om0.current.time;
  let day = now.slice(0, 10);
  if (+now.slice(11, 13) >= 15) day = om0.daily.time[om0.todayIndex + 1] || day;
  const hours = [8, 9, 10, 11, 12, 13, 14, 15];
  const gustsFor = (zone) => {
    const h = ctx.om[zone].hourly;
    return hours.map((hr) => {
      const i = h.time.indexOf(`${day}T${String(hr).padStart(2, "0")}:00`);
      return i >= 0 ? h.wind_gusts_10m[i] : null;
    });
  };
  const data = rows.map((x) => ({ ...x, g: gustsFor(x.zone) }));
  const peak = Math.max(...data.flatMap((x) => x.g.filter(isNum)));
  if (!(peak >= WIND_RISK_MPH)) return "";
  const lvl = (g) => (!isNum(g) ? "na" : g >= WIND_HOLD_MPH ? "likely" : g >= WIND_RISK_MPH ? "possible" : "low");
  const hl = (hr) => (hr === 12 ? "12p" : hr > 12 ? `${hr - 12}p` : `${hr}a`);
  const whenWord = day === now.slice(0, 10) ? "today" : "tomorrow";
  return `<div class="wind-risk" role="group" aria-label="Wind-hold risk by hour, ${whenWord}">
    <p class="wr-title">Wind-hold risk ${whenWord}</p>
    <div class="wr-grid" style="--n:${hours.length}">
      <span></span>${hours.map((hr) => `<span class="wr-h">${hl(hr)}</span>`).join("")}
      ${data.map((x) => `<span class="wr-k" title="${esc(x.lifts.join(", "))}">${esc(x.label)}</span>${x.g.map((g, k) =>
        `<span class="wr-c wr-${lvl(g)}" title="${esc(`${hl(hours[k])}: gusts ${fmtMph(g)}`)}">${isNum(g) ? Math.round(g) : ""}</span>`).join("")}`).join("")}
    </div>
    <p class="wr-key"><span class="wr-c wr-possible"></span>Gusts ${WIND_RISK_MPH}+ mph, hold possible <span class="wr-c wr-likely"></span>${WIND_HOLD_MPH}+ mph, hold likely</p>
    <p class="meta">${F} ${omSource(om0)} hourly gusts in mph, summit and mid-mountain. Upper lifts: ${esc(data[0].lifts.join(", "))}.</p>
  </div>`;
}

// ---------------------------------------------------------------------------
// Elevation ladder: every zone, measured next to modeled
// ---------------------------------------------------------------------------
function zoneNow(z, ctx) {
  const r = ctx.daily.data && ctx.daily.data.resort;
  const om = ctx.om[z.id];
  const code = om ? om.current.weather_code : null;
  const ic = icon(wmo(code)[1], "ic wx");
  const rw = { base: "base", mid_mountain: "mid_mountain", summit: "summit" }[z.id];
  const w = rw ? resortWeather(r, rw) : null;
  if (w) return { html: `${ic}<b>${fmtF(w.temp_f)}</b><span>${esc(w.wind_dir || "")} ${isNum(w.wind_mph) ? `${w.wind_mph} mph` : ""}</span>`, dot: M, src: "resort weather station" };
  const o = ctx.obs[z.id];
  if (o && isNum(o.tempF)) return { html: `${ic}<b>${fmtF(o.tempF)}</b><span>${isNum(o.windMph) ? `${Math.round(o.windMph)} mph` : ""}</span>`, dot: M, src: `NWS ${z.nwsStation.name}` };
  if (om) { const c = om.current; return { html: `${ic}<b>${fmtF(c.temperature_2m)}</b><span>${compass(c.wind_direction_10m)} ${Math.round(c.wind_speed_10m)} mph</span>`, dot: F, src: "forecast model" }; }
  return { html: "–", dot: "", src: "" };
}

function renderLadder(ctx) {
  const d = ctx.daily.data;
  const zones = CONFIG.zones.filter((z) => z.id !== "rabbit_ears").sort((a, b) => b.elevFt - a.elevFt);
  const max72 = Math.max(1, ...zones.map((z) => (ctx.om[z.id] ? ctx.om[z.id].next72 : 0)));
  const rows = zones.map((z) => {
    const om = ctx.om[z.id];
    const now = zoneNow(z, ctx);
    let past = { v: om ? fmtIn(om.past24) : "–", dot: om ? F : "", src: "model" }, depth = { v: "–", dot: "", src: "" };
    if (z.resortKey && d && d.resort) {
      const rz = d.resort[z.resortKey];
      past = { v: fmtIn(rz.new_24h_in, 0), dot: M, src: "resort stake" };
      depth = { v: fmtIn(rz.base_depth_in, 0), dot: M, src: "resort base" };
    } else if (z.snotelZone && d && Array.isArray(d.snotel)) {
      const s = d.snotel.find((x) => x.zone === z.snotelZone);
      if (s) {
        past = { v: isNum(s.snow_depth_change_24h_in) ? `${s.snow_depth_change_24h_in > 0 ? "+" : ""}${roundIn(s.snow_depth_change_24h_in, 0)}"` : "–", dot: M, src: `SNOTEL ${s.name}, depth change` };
        depth = { v: fmtIn(s.snow_depth_in, 0), dot: M, src: `SNOTEL ${s.name}` };
      }
    }
    const n72 = om ? om.next72 : null;
    const flags = (d && d.cross_check && d.cross_check.flags || []).filter((f) => f.zone === z.id);
    return `<div class="lad-row">
      <div class="lad-place"><b>${esc(z.name)}</b><span>${fmtNum(z.elevFt)} ft, ${esc(z.where)}</span></div>
      <div class="lad-now" title="${esc(now.src)}">${now.dot}${now.html}</div>
      <div class="lad-c" data-k="Last 24 hr" title="${esc(past.src)}">${past.dot}${past.v}</div>
      <div class="lad-c" data-k="Snow depth" title="${esc(depth.src)}">${depth.dot}${depth.v}</div>
      <div class="lad-c" data-k="Next 24 hr" title="forecast model">${om ? F + fmtIn(om.next24) : "–"}</div>
      <div class="lad-c lad-72" data-k="Next 72 hr" title="forecast model">${om ? `${F}<span class="v72">${fmtIn(n72)}</span><span class="bar72"><i style="width:${(n72 / max72) * 100}%"></i></span>` : "–"}</div>
      ${flags.map((f) => `<div class="lad-flag">⚑ ${esc(f.message)}</div>`).join("")}
    </div>`;
  }).join("");
  const el = $("ladder");
  const showTable = el.classList.contains("show-table");
  el.innerHTML = `<div class="lad-svgwrap">${ladderSvg(ctx)}</div><div class="lad-phone">${ladderPhone(ctx)}</div>
    <button type="button" class="lad-toggle">${showTable ? "Show the mountain view" : "Show as a table, with sources"}</button>
    <div class="lad-table"><div class="lad-head"><div>Place</div><div>Now</div><div>Last 24 hr</div><div>Snow depth</div><div>Next 24 hr</div><div>Next 72 hr</div></div>${rows}</div>`;
  el.querySelector(".lad-toggle").onclick = () => { el.classList.toggle("show-table"); renderLadder(ctx); };
}

// ---------------------------------------------------------------------------
// 10-day forecast, storm and wind, NWS text, cams
// ---------------------------------------------------------------------------
function renderWeek(ctx) {
  const id = "summit", baseId = "mid_mountain";
  const z = CONFIG.zones.find((x) => x.id === id), zb = CONFIG.zones.find((x) => x.id === baseId);
  const om = ctx.om[id], ob = ctx.om[baseId];
  if (!om) { $("week").innerHTML = `<p class="empty">Forecast unavailable right now.</p>`; return; }
  const d = om.daily, start = Math.max(0, om.todayIndex);
  const bz = ctx.blend && ctx.blend[id], bb = ctx.blend && ctx.blend[baseId];
  const top = Math.max(4, ...d.snowfall_sum.slice(start, start + CONFIG.forecastDays).filter(isNum));
  const wtop = bz ? Math.max(2, ...d.time.slice(start, start + CONFIG.forecastDays).map((t) => (bz.daily[t] ? bz.daily[t].p90 : 0))) : 1;
  const days = d.time.slice(start, start + CONFIG.forecastDays).map((t, k) => {
    const i = start + k;
    const name = k === 0 ? "Today" : new Date(`${t}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" });
    const [desc, ic] = wmo(d.weather_code[i]);
    const sn = d.snowfall_sum[i];
    const bd = bz && bz.daily[t];
    const bi = ob ? ob.daily.time.indexOf(t) : -1;
    const baseSn = bb && bb.daily[t] ? bb.daily[t].avg : (bi >= 0 ? ob.daily.snowfall_sum[bi] : null);
    const baseHi = bi >= 0 ? ob.daily.temperature_2m_max[bi] : null;
    return `<button type="button" class="day" data-zone="${id}" data-i="${i}" aria-expanded="false" aria-controls="detail-${id}" title="${esc(desc)}: tap for hour by hour">
        <span class="dname">${name} <small>${+t.slice(8)}</small></span>
        ${icon(ic, "ic dicon")}
        <span class="dtemps"><b>${fmtF(d.temperature_2m_max[i])}</b> ${fmtF(d.temperature_2m_min[i])}</span>
        ${bd ? dayRange(bd, wtop) : `<span class="dsnow-bar"><i style="height:${isNum(sn) ? Math.min(100, (sn / top) * 100) : 0}%"></i></span>
        <span class="dsnow ${sn > 0.05 ? "" : "zero"}">${sn > 0.05 ? fmtIn(sn) : "0\""}</span>`}
        <span class="dbase"><span>Mid</span> ${isNum(baseSn) ? `${r0(baseSn)}"` : "–"}${isNum(baseHi) ? `, ${fmtF(baseHi)}` : ""}</span>
      </button>`;
  }).join("");
  $("week").innerHTML = `<div class="week-zone"><div class="week-k">Summit ${fmtNum(z.elevFt)} ft, mid-mountain ${fmtNum(zb ? zb.elevFt : 9029)} ft on the bottom line</div><div class="days">${days}</div><div class="day-detail" id="detail-${id}" hidden></div></div>`;
  $("week-src").textContent = om.source === "nws" ? "National Weather Service, first week only (Open-Meteo is unavailable)" : "Open-Meteo";
  $("week").onclick = (e) => {
    const b = e.target.closest(".day");
    if (!b) return;
    const panel = $(`detail-${b.dataset.zone}`);
    const wasOpen = b.getAttribute("aria-expanded") === "true";
    document.querySelectorAll(`.day[data-zone="${b.dataset.zone}"]`).forEach((x) => { x.setAttribute("aria-expanded", "false"); x.classList.remove("sel"); });
    if (window.innerWidth < 700) {
      const z = CONFIG.zones.find((x) => x.id === b.dataset.zone);
      const t = ctx.om[b.dataset.zone].daily.time[+b.dataset.i];
      panel.hidden = true;
      openSheet(`${z.name}, ${new Date(`${t}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}`, dayDetail(ctx, b.dataset.zone, +b.dataset.i));
      return;
    }
    if (wasOpen) { panel.hidden = true; return; }
    b.setAttribute("aria-expanded", "true"); b.classList.add("sel");
    panel.innerHTML = dayDetail(ctx, b.dataset.zone, +b.dataset.i);
    panel.hidden = false;
  };
}

function dayRange(bd, wtop) { // vertical range bar with a skier at the most likely amount
  const H = 46, Y = (v) => H - 4 - (v / wtop) * (H - 12);
  const p = Math.round(bd.prob(1) * 100);
  return `<svg viewBox="0 0 40 ${H}" class="drange" aria-hidden="true">
      <line class="trk" x1="20" x2="20" y1="${Y(wtop)}" y2="${H - 4}"/>
      <rect class="rng" x="16" y="${Y(bd.p90).toFixed(1)}" width="8" height="${Math.max(3, Y(bd.p10) - Y(bd.p90)).toFixed(1)}" rx="4"/>
      <line class="med" x1="14" x2="26" y1="${Y(bd.avg).toFixed(1)}" y2="${Y(bd.avg).toFixed(1)}"/>
      ${skier(33, Y(bd.avg) + 3, 0.6)}
    </svg>
    <span class="dsnow ${bd.avg >= 0.05 ? "" : "zero"}">${r0(bd.avg)}"</span>
    <span class="drng">${bd.p90 >= 0.5 ? `${r0(bd.p10)}–${r0(bd.p90)}"` : "&nbsp;"}</span>
    <span class="dprob">${p >= 5 ? `${p}% 1"+` : "&nbsp;"}</span>`;
}

function hhmm(t) { // "2026-12-21T07:21" -> "7:21 a.m."
  const m = /T(\d\d):(\d\d)/.exec(t || ""); if (!m) return "–";
  const h = +m[1];
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "a.m." : "p.m."}`;
}
function hourLabel(h) { return h === 0 ? "12a" : h === 12 ? "noon" : h < 12 ? `${h}a` : `${h - 12}p`; }

function dayDetail(ctx, zoneId, i) {
  const z = CONFIG.zones.find((x) => x.id === zoneId);
  const om = ctx.om[zoneId], d = om.daily, h = om.hourly, hu = om.hourlyUnits || {};
  const date = d.time[i];
  const idx = h.time.map((t, k) => (t.startsWith(date) ? k : -1)).filter((k) => k >= 0);
  const col = (name) => idx.map((k) => h[name] ? h[name][k] : null);
  const snow = col("snowfall"), temp = col("temperature_2m"), gust = col("wind_gusts_10m"), wind = col("wind_speed_10m");
  const fl = col("freezing_level_height").map((v) => toFeet(v, hu.freezing_level_height));
  const cloud = col("cloud_cover"), codes = col("weather_code"), feel = col("apparent_temperature"), wdir = col("wind_direction_10m");
  const hrs = idx.map((k) => +h.time[k].slice(11, 13));
  const liftSnow = snow.reduce((a, v, k) => a + (hrs[k] >= 9 && hrs[k] < 16 && isNum(v) ? v : 0), 0);
  const nightSnow = snow.reduce((a, v, k) => a + (hrs[k] < 9 && isNum(v) ? v : 0), 0);
  const gMax = Math.max(...gust.filter(isNum)), gAt = hrs[gust.indexOf(gMax)];
  const liftG = Math.max(0, ...gust.filter((v, k) => hrs[k] >= 9 && hrs[k] < 16 && isNum(v)));
  const flv = fl.filter(isNum), cl = cloud.filter(isNum);
  const avgCloud = cl.length ? Math.round(cl.reduce((a, b) => a + b, 0) / cl.length) : null;
  const title = new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
  const stat = (k, v, s) => `<div class="dd-stat"><div class="k">${k}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ""}</div>`;
  const stats = [
    stat("High / low", `${fmtF(d.temperature_2m_max[i])} / ${fmtF(d.temperature_2m_min[i])}`, isNum(d.apparent_temperature_min[i]) ? `Feels like ${fmtF(d.apparent_temperature_min[i])} at the coldest` : ""),
    stat("Snow in lift hours", fmtIn(liftSnow), `${fmtIn(nightSnow)} before 9 a.m.`),
    stat("Peak gust", fmtMph(gMax), `${isNum(gAt) ? `Around ${hourLabel(gAt)}` : ""}${liftG >= 40 ? ", wind holds possible" : liftG >= 30 ? ", breezy on lifts" : ""}`),
    stat("Wind", `${compass(d.wind_direction_10m_dominant[i])} ${fmtMph(d.wind_speed_10m_max[i])}`, "Strongest sustained wind"),
    stat("Freezing level", !flv.length ? "–" : Math.min(...flv) < 1000 ? `Under ${fmtFt(Math.max(...flv))}` : `${fmtFt(Math.min(...flv)).replace(" ft", "")}–${fmtFt(Math.max(...flv))}`, flv.length && Math.max(...flv) < z.elevFt ? "Below this spot all day" : flv.length ? "Above this level, rain is possible" : ""),
    stat("Sky", isNum(avgCloud) ? `${avgCloud}% cloud` : "–", `${isNum(d.precipitation_hours[i]) ? `${d.precipitation_hours[i]} hr with precipitation` : ""}`),
    stat("Sunrise / sunset", `${hhmm(d.sunrise[i]).replace(" a.m.", "")} / ${hhmm(d.sunset[i]).replace(" p.m.", "")}`, "a.m. / p.m."),
    stat("Water", fmtIn(d.precipitation_sum[i], 2), "Liquid equivalent of rain and snow"),
  ].join("");
  // Hourly chart: snow bars + temperature line
  const W = 640, H = 150, L = 30, R = 30, T = 14, B = 24, n = idx.length || 24, bw = (W - L - R) / n;
  const sTop = Math.max(0.3, ...snow.filter(isNum));
  const tv = temp.filter(isNum), tMin = Math.min(...tv) - 3, tMax = Math.max(...tv) + 3;
  const yS = (v) => H - B - (v / sTop) * (H - T - B), yT = (v) => T + (1 - (v - tMin) / (tMax - tMin)) * (H - T - B);
  const lift = `<rect class="liftband" x="${L + 9 * bw}" y="${T}" width="${7 * bw}" height="${H - T - B}"/>`;
  const bars = snow.map((v, k) => (isNum(v) && v > 0 ? `<rect class="hbar" x="${(L + k * bw + 1).toFixed(1)}" y="${yS(v).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${(H - B - yS(v)).toFixed(1)}"><title>${hourLabel(hrs[k])}: ${roundIn(v, 1)}"</title></rect>` : "")).join("");
  const line = temp.map((v, k) => (isNum(v) ? `${(L + k * bw + bw / 2).toFixed(1)},${yT(v).toFixed(1)}` : null)).filter(Boolean).join(" ");
  const xl = hrs.map((hr, k) => (hr % 6 === 0 ? `<text class="hlabel" x="${(L + k * bw + bw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${hourLabel(hr)}</text>` : "")).join("");
  const chart = `<svg viewBox="0 0 ${W} ${H}" class="hourly-svg dd-chart" role="img" aria-label="Hourly snow and temperature for ${esc(title)}">
    ${lift}<line class="base" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>${bars}
    <polyline class="tline" points="${line}"/>
    <text class="hlabel" x="${W - R + 4}" y="${yT(Math.max(...tv)) + 4}">${fmtF(Math.max(...tv))}</text>
    <text class="hlabel" x="${W - R + 4}" y="${yT(Math.min(...tv)) + 4}">${fmtF(Math.min(...tv))}</text>
    <text class="hlabel" x="${L - 4}" y="${T + 8}" text-anchor="end">${roundIn(sTop, 1)}"</text>${xl}</svg>
    <div class="chart-legend"><span><i class="sw hbar-sw"></i>Snow per hour</span><span><i class="sw tline-sw"></i>Temperature</span><span><i class="sw liftband-sw"></i>Lift hours</span></div>`;
  // Every 3 hours
  const rows = idx.map((k, j) => j).filter((j) => hrs[j] % 3 === 0).map((j) => `<tr>
      <td>${hourLabel(hrs[j])}</td><td>${icon(wmo(codes[j])[1], "ic")}</td><td>${fmtF(temp[j])} <small>feels ${fmtF(feel[j])}</small></td>
      <td>${compass(wdir[j])} ${isNum(wind[j]) ? Math.round(wind[j]) : "–"} <small>gusts ${isNum(gust[j]) ? Math.round(gust[j]) : "–"} mph</small></td>
      <td>${isNum(snow[j]) && snow[j] > 0 ? fmtIn(snow[j]) : "–"}</td><td>${isNum(cloud[j]) ? `${Math.round(cloud[j])}%` : "–"}</td></tr>`).join("");
  const table = `<table class="dd-table"><thead><tr><th>Time</th><th></th><th>Temp</th><th>Wind, gust</th><th>Snow</th><th>Cloud</th></tr></thead><tbody>${rows}</tbody></table>`;
  // NWS words for that day (town point)
  const nws = (ctx.nwsPeriods || []).filter((p) => (p.startTime || "").startsWith(date));
  const nwsHtml = nws.length ? `<div class="dd-nws"><h4>National Weather Service, town</h4>${nws.map((p) => `<p><b>${esc(p.name)}:</b> ${esc(p.detailedForecast)}</p>`).join("")}</div>` : "";
  const bd = ctx.blend && ctx.blend[zoneId] && ctx.blend[zoneId].daily[date];
  const mb = ctx.blend && ctx.blend.mid_mountain && ctx.blend.mid_mountain.daily[date];
  const odds = (n) => `<span>${n}"+ <b>${Math.round(bd.prob(n) * 100)}%</b></span>`;
  const oddsLine = bd ? `<div class="dd-snow"><div class="dd-snow-n">${r0(bd.avg)}"</div><div><b>${esc(z.name)} snow</b>${bd.p90 >= 0.5 ? `, range ${r0(bd.p10)} to ${r0(bd.p90)}"` : ""}<br>${mb && zoneId === "summit" ? `Mid-mountain ${r0(mb.avg)}"` : ""}<div class="dd-snow-odds">${odds(1)}${odds(3)}${odds(6)}</div></div></div>` : "";
  return `<div class="dd-head"><h4>${esc(title)}, ${esc(z.name)} ${fmtNum(z.elevFt)} ft</h4><span class="meta">${F}Forecast, ${om.source === "nws" ? "National Weather Service (snow: Open-Meteo)" : "Open-Meteo"}</span></div>${oddsLine}
    <div class="dd-stats">${stats}</div>${chart}${table}${nwsHtml}`;
}

function renderNwsText(periods, err) {
  if (err || !periods) { $("nws-text").innerHTML = `<p class="empty">NWS forecast unavailable right now.</p>`; return; }
  $("nws-text").innerHTML = periods.slice(0, 4).map((p) => `<div class="nws-period"><h4>${esc(p.name)}</h4><p>${esc(p.detailedForecast)}</p></div>`).join("");
}

function freezeNote(om) {
  const townFt = CONFIG.zones[0].elevFt;
  if (isNum(om.freezeMax48) && om.freezeMax48 < townFt) return "Below town for the next 48 hr: everything falls as snow.";
  return `Next 48 hr: ${fmtFt(om.freezeMin48)} to ${fmtFt(om.freezeMax48)}. Above it, precipitation falls as snow.`;
}

function renderStorm(ctx) {
  const summit = ctx.om.summit, town = ctx.om.town;
  const lines = [];
  if (summit) {
    const g = summit.gustMax48, hold = isNum(g) && g >= 40;
    lines.push(`<p class="wx-line ${hold ? "warn" : ""}">${F}Summit gusts up to <b>${fmtMph(g)}</b>${summit.gustMax48Time ? ` around ${esc(fmtLocal(summit.gustMax48Time))}` : ""} in the next 48 hours. ${hold ? "Upper lifts may go on wind hold." : "That's below typical wind-hold levels (about 40 mph)."}</p>`);
    const fz = isNum(summit.freezeMax48) && summit.freezeMax48 < CONFIG.zones[0].elevFt
      ? "Below town for the next 48 hours, so everything falls as snow."
      : `It ranges from ${fmtFt(summit.freezeMin48)} to ${fmtFt(summit.freezeMax48)} over the next 48 hours.`;
    if (isNum(summit.freezeNowFt)) lines.push(`<p class="wx-line">${F}Freezing level is <b>${fmtFt(summit.freezeNowFt)}</b> now. ${fz}</p>`);
  }
  if (summit) lines.push(feelsStrip(summit));
  const g = ctx.nwsGrid48;
  lines.push(`<p class="wx-line">${F}Town snow in the next 48 hours: ${town && town.source !== "nws" ? `<b>${fmtIn(town.next48)}</b> from Open-Meteo, ` : ""}<b>${isNum(g) ? fmtIn(g) : "–"}</b> from the National Weather Service.</p>`);
  $("storm").innerHTML = lines.join("");
}

function renderCam(daily) {
  const url = CONFIG.links.resortCams;
  $("cam").innerHTML = CONFIG.cams.map((c) => `<div class="cam">
      <iframe class="cam-frame" loading="lazy" title="${esc(c.name)}" src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(c.yt)}?autoplay=1&mute=1&playsinline=1&rel=0" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
      <h4><a href="${url}" rel="noopener">${esc(c.name)}</a> <span>${fmtNum(c.elevFt)} ft</span></h4>
      <p>${esc(c.note)} <a href="https://www.youtube.com/watch?v=${esc(c.yt)}" rel="noopener">Open on YouTube</a></p>
    </div>`).join("");
}

function renderAlerts(alerts) {
  const el = $("alerts");
  if (!alerts || !alerts.length) { el.innerHTML = ""; return; }
  const sevRank = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3, Unknown: 4 };
  alerts.sort((a, b) => (sevRank[a.severity] ?? 5) - (sevRank[b.severity] ?? 5));
  el.innerHTML = alerts.map((a) => {
    const cls = /warning/i.test(a.event) ? "warning" : "advisory";
    const until = a.ends || a.expires;
    return `<details class="alert ${cls}">
      <summary><b>${esc(a.event)}</b>${until ? ` until ${esc(fmtTime(until))}` : ""} <span class="alert-more">Details</span></summary>
      <div class="alert-body">${esc(a.headline || "")}\n\n${esc(a.description || "")}${a.instruction ? `\n\n${esc(a.instruction)}` : ""}</div>
    </details>`;
  }).join("");
}



// ---------------------------------------------------------------------------
// Measured snow quality: inches of new snow per inch of water at the SNOTEL stations.
// Uses the shortest window (1-3 days) with at least 3" of depth gain; settling makes it read a little low.
// ---------------------------------------------------------------------------
function snowQuality(ctx) {
  const h = ctx.hist;
  if (!h || !h.snotel) return null;
  const out = [];
  for (const o of Object.values(h.snotel)) {
    // Add up the days in the last 5 when both depth and water rose (snow days), so settling on dry days doesn't count.
    const n = o.dates.length - 1;
    let dd = 0, dw = 0, days = 0;
    for (let k = n; k > Math.max(0, n - 5); k--) {
      const a = o.depth_in[k] - o.depth_in[k - 1], w = o.swe_in[k] - o.swe_in[k - 1];
      if (isNum(a) && isNum(w) && a > 0 && w >= 0.05) { dd += a; dw += w; days++; }
    }
    if (dd >= 3 && dw >= 0.1) out.push({ name: o.name, elev: o.elevation_ft, days, depth: dd, water: Math.round(dw * 100) / 100, ratio: dd / dw, end: o.dates[n] });
  }
  if (!out.length) return null;
  const ratio = out.reduce((s, x) => s + x.ratio, 0) / out.length;
  const label = ratio >= 15 ? "Champagne: light and dry" : ratio >= 10 ? "Average density" : "Dense and heavy";
  return { ratio, label, stations: out };
}
function qualityHtml(q) {
  if (!q) return "";
  return `<div class="quality"><div class="q-main"><div class="k">${M}New snow quality</div><div class="v">${Math.round(q.ratio)}:1</div><div class="s">${esc(q.label)}</div></div>
    <ul>${q.stations.map((x) => `<li><b>${esc(x.name)}</b> ${fmtNum(x.elev)} ft: ${roundIn(x.depth, 0)}" of snow from ${x.water}" of water on ${x.days} snow day${x.days > 1 ? "s" : ""} = ${Math.round(x.ratio)}:1</li>`).join("")}</ul></div>`;
}

// ---------------------------------------------------------------------------
// Powder meter: a 0-10 score built from measured new snow plus forecast snow, wind and temperature.
// Every point is listed so readers can see why.
// ---------------------------------------------------------------------------
const POWDER_LABELS = [[8, "Deep powder day"], [6, "Powder day"], [4, "Fresh snow"], [2, "Soft spots"], [0, "Groomer day"]];
function powderScore(ctx) {
  const r = ctx.daily.data && ctx.daily.data.resort;
  const om = ctx.om.summit;
  if (!r && !om) return null;
  const why = [];
  let score = 0;
  let fresh = r && isNum(r.summit.new_24h_in) ? r.summit.new_24h_in : null, freshSrc = "measured at the summit stake";
  if (fresh === null && om) { fresh = om.past24; freshSrc = "forecast model estimate"; }
  if (isNum(fresh)) {
    const p = Math.min(7, Math.floor(fresh));
    score += p;
    why.push([p, `${roundIn(fresh, 0)}" new in 24 hr, ${freshSrc}`]);
  }
  if (r && isNum(fresh) && fresh < 2 && isNum(r.summit.new_48h_in) && r.summit.new_48h_in - fresh >= 6) {
    score += 1; why.push([1, `Leftovers: ${roundIn(r.summit.new_48h_in, 0)}" in the last 48 hr, still soft in the trees`]);
  }
  if (om) {
    // Snow still to fall during today's lift hours (now until 4 p.m.).
    const today = om.current.time.slice(0, 10), nowHr = +om.current.time.slice(11, 13);
    let liftSnow = 0;
    om.hourly.time.forEach((t, k) => { const hr = +t.slice(11, 13); if (t.startsWith(today) && hr >= Math.max(9, nowHr) && hr < 16 && isNum(om.hourly.snowfall[k])) liftSnow += om.hourly.snowfall[k]; });
    const n = om.next24;
    if (liftSnow >= 2) { score += 1; why.push([1, `About ${roundIn(liftSnow, 0)}" forecast during lift hours today: runs refill`]); }
    else if (n >= 5) { score += 2; why.push([2, `About ${roundIn(n, 0)}" more forecast in the next 24 hr`]); }
    else if (n >= 2) { score += 1; why.push([1, `About ${roundIn(n, 0)}" more forecast in the next 24 hr`]); }
    const g = Math.max(...om.hours48.slice(0, 12).map((x) => x.gust).filter(isNum), om.current.wind_gusts_10m || 0);
    if (g >= 40) { score -= 2; why.push([-2, `Summit gusts near ${Math.round(g)} mph: wind holds and wind-packed snow`]); }
    else if (g >= 28) { score -= 1; why.push([-1, `Breezy up top, gusts near ${Math.round(g)} mph`]); }
  }
  const q = snowQuality(ctx);
  if (q && isNum(fresh) && fresh >= 2) {
    if (q.ratio >= 15) { score += 1; why.push([1, `Light, dry snow: ${Math.round(q.ratio)}:1 measured at SNOTEL`]); }
    else if (q.ratio < 9) { score -= 1; why.push([-1, `Dense snow: ${Math.round(q.ratio)}:1 measured at SNOTEL`]); }
  }
  const w = resortWeather(r, "summit");
  const temp = w ? w.temp_f : (om ? om.current.temperature_2m : null);
  if (isNum(temp) && isNum(fresh) && fresh >= 1) {
    if (temp <= 20) { score += 1; why.push([1, `${Math.round(temp)}°F at the summit keeps new snow light`]); }
    else if (temp >= 32) { score -= 1; why.push([-1, `${Math.round(temp)}°F at the summit makes new snow heavy`]); }
  }
  score = Math.max(0, Math.min(10, score));
  return { score, label: POWDER_LABELS.find(([min]) => score >= min)[1], why };
}

function renderMeter(ctx) {
  const p = powderScore(ctx);
  if (!p) { $("meter").hidden = true; return; }
  $("meter").hidden = false;
  const segs = Array.from({ length: 10 }, (_, i) => `<i class="${i < p.score ? "on" : ""}${i >= 6 ? " deep" : ""}"></i>`).join("");
  $("meter").innerHTML = `<summary><span class="meter-k">Powder meter</span><span class="meter-bar" role="img" aria-label="${p.score} out of 10">${segs}</span><span class="meter-score">${p.score}<small>/10</small></span><span class="meter-why-t">Why</span></summary>
    <ul class="meter-why">${p.why.map(([n, t]) => `<li><span class="pt ${n > 0 ? "plus" : n < 0 ? "minus" : ""}">${n > 0 ? "+" : ""}${n}</span>${esc(t)}</li>`).join("") || "<li>No new snow and a quiet forecast.</li>"}</ul>
    <p class="meter-note">1 point per inch of new snow (up to 7), plus leftovers and snow still falling, minus wind, adjusted for temperature and snow density.</p>`;
}

// ---------------------------------------------------------------------------
// Next 48 hours: hourly snowfall at the summit, with lift hours shaded
// ---------------------------------------------------------------------------
function renderHourly(ctx) {
  const om = ctx.om.summit;
  if (!om || !om.hours48.length) { $("hourly").innerHTML = `<p class="empty">Forecast unavailable right now.</p>`; return; }
  const hrs = om.hours48;
  const W = 640, H = 170, L = 4, R = 4, T = 22, B = 30;
  const bw = (W - L - R) / hrs.length;
  const top = Math.max(0.5, ...hrs.map((x) => x.snow).filter(isNum));
  const Y = (v) => T + (1 - v / top) * (H - T - B);
  const hourOf = (t) => +t.slice(11, 13);
  let lifts = 0, total = 0;
  const bars = [], labels = [], segs = [];
  hrs.forEach((x, i) => {
    const hr = hourOf(x.t), x0 = L + i * bw;
    const liftHr = hr >= 9 && hr < 16; // ~8:30 a.m. to 3:30 p.m.
    const kind = liftHr ? "liftband" : (hr < 7 || hr >= 18) ? "nightband" : "";
    const last = segs[segs.length - 1];
    if (last && last.kind === kind) last.w += bw; else segs.push({ kind, x: x0, w: bw });
    const v = isNum(x.snow) ? x.snow : 0;
    total += v; if (liftHr) lifts += v;
    if (v > 0) bars.push(`<rect class="hbar" x="${x0 + 1}" y="${Y(v).toFixed(1)}" width="${Math.max(1, bw - 2)}" height="${(H - B - Y(v)).toFixed(1)}"><title>${esc(fmtLocal(x.t))}: ${roundIn(v, 1)}"</title></rect>`);
    if (hr === 0) {
      const name = new Date(`${x.t.slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" });
      labels.push(`<line class="midnight" x1="${x0}" x2="${x0}" y1="${T - 4}" y2="${H - B + 14}"/><text class="dayname" x="${x0 + 3}" y="${H - 4}">${name}</text>`);
    } else if (hr % 6 === 0) {
      labels.push(`<text class="hlabel" x="${x0}" y="${H - B + 12}" text-anchor="middle">${hr === 12 ? "noon" : hr < 12 ? `${hr}a` : `${hr - 12}p`}</text>`);
    }
  });
  const bands = segs.filter((g) => g.kind).map((g) => `<rect class="${g.kind}" x="${g.x.toFixed(1)}" y="${T - 4}" width="${g.w.toFixed(1)}" height="${H - T - B + 4}"/>`);
  const b = ctx.blend && ctx.blend.summit;
  if (total < 0.05 && (!b || b.cum48[47].p90 < 0.5)) {
    $("hourly").innerHTML = `<p class="dry-line">No snow in the forecast for the next 48 hours.</p>`;
    return;
  }
  let band = "", legendExtra = "";
  if (b) {
    const ctop = Math.max(1, b.cum48[47].p90 * 1.1);
    const CY = (v) => T + (1 - v / ctop) * (H - T - B);
    const xs = (k) => L + (k + 1) * bw;
    const up = b.cum48.map((d, k) => [xs(k), CY(d.p90)]);
    const lo = b.cum48.map((d, k) => [xs(k), CY(d.p10)]);
    const md = b.cum48.map((d, k) => [xs(k), CY(d.avg)]);
    const end = b.cum48[47];
    band = `<path class="cumband" d="${monoPath(up)} ${monoPath(lo, false, true)} Z"/><path class="cumline" d="${monoPath(md)}"/>
      ${skier(md[47][0] - 10, md[47][1] + 0.5, 1.1, "", slopeDeg(md[40], md[47]), true)}
      <text class="ytop" x="${L}" y="12">running total: about ${r0(end.avg)}" (${r0(end.p10)}–${r0(end.p90)}") by ${esc(fmtLocal(hrs[47].t).replace(/:00/, ""))}</text>`;
    legendExtra = `<span><i class="sw cumband-sw"></i>Running total, likely range</span>`;
  }
  $("hourly").innerHTML = `<div class="hourly-sum"><span><b>${fmtIn(total)}</b> next 48 hr</span><span><b>${fmtIn(lifts)}</b> during lift hours</span><span><b>${fmtIn(total - lifts)}</b> overnight and off-hours</span></div>
    <svg viewBox="0 0 ${W} ${H}" class="hourly-svg" role="img" aria-label="Hourly snowfall at the summit for the next 48 hours, ${roundIn(total, 1)} inches in total.">
      ${bands.join("")}<line class="base" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>${bars.join("")}${band}${labels.join("")}
      <text class="ytop" x="${W - R}" y="12" text-anchor="end">bars: max ${roundIn(top, 1)}"/hr</text>
    </svg>
    <div class="chart-legend"><span><i class="sw liftband-sw"></i>Lifts running (about 8:30 a.m. to 3:30 p.m.)</span><span><i class="sw nightband-sw"></i>Night</span><span><i class="sw hbar-sw"></i>Snow per hour</span>${legendExtra}</div>`;
}


// ---------------------------------------------------------------------------
// Snow odds: our blend of four ensemble forecasts (143 runs) from Open-Meteo's ensemble API.
// Each model counts equally (ECMWF 51 runs, GFS 31, ICON 40, GEM 21), each run equally within its model.
// ---------------------------------------------------------------------------
const ENS_MODELS = { ecmwf_ifs025: "European (ECMWF)", gfs025: "American (GFS)", icon_seamless: "German (ICON)", gem_global: "Canadian (GEM)" };
const ENS_KEYS = { ecmwf_ifs025_ensemble: "ecmwf_ifs025", ncep_gefs025: "gfs025", icon_seamless_eps: "icon_seamless", gem_global_ensemble: "gem_global" };
// One request serves both zones. They read the mid-mountain grid cell: the summit sits on a cell edge, and the Canadian
// model there falls in the dry cell east of the divide. Only temperature depends on elevation (see ensembleRuns).
async function fetchEnsemble(force) {
  const key = "ens1";
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(key) || "null"); } catch { /* ignore */ }
  const age = saved ? Date.now() - saved.t : Infinity;
  if (reusable(age, force)) return saved.hourly;
  const at = CONFIG.zones.find((z) => z.id === "mid_mountain");
  const p = new URLSearchParams({
    latitude: at.lat, longitude: at.lon, elevation: (at.elevFt / FT_PER_M).toFixed(0),
    hourly: "precipitation,temperature_2m", models: Object.keys(ENS_MODELS).join(","), forecast_days: String(CONFIG.forecastDays),
    cell_selection: "nearest",
    precipitation_unit: "inch", temperature_unit: "fahrenheit", timezone: CONFIG.tz,
  });
  try {
    const { hourly } = await getJSON(`https://ensemble-api.open-meteo.com/v1/ensemble?${p}`, { timeoutMs: 25000 });
    try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), hourly })); } catch { /* ignore */ }
    return hourly;
  } catch (e) {
    if (age < OM_KEEP_MS) return saved.hourly;
    throw e;
  }
}
function ensembleRuns(hourly, zone) {
  // Open-Meteo adjusts temperature by 6.5°C per km (0.0117°F per meter), so other elevations need no second request.
  const at = CONFIG.zones.find((z) => z.id === "mid_mountain");
  const shift = ((at.elevFt - zone.elevFt) / FT_PER_M) * 0.0117;
  const runs = [];
  for (const [k, arr] of Object.entries(hourly)) {
    // Keys look like precipitation_member07_ncep_gefs025; the suffix names differ from the request names.
    if (!k.startsWith("precipitation")) continue;
    const model = ENS_KEYS[k.replace(/^precipitation(_member\d+)?_/, "")];
    const raw = hourly[k.replace("precipitation", "temperature_2m")];
    const temps = raw && raw.map((v) => (isNum(v) ? v + shift : null));
    if (model && temps) runs.push({ model, has: arr.map((w, i) => isNum(w) && isNum(temps[i])), v: arr.map((w, i) => snowFromWater(w, temps[i], zone)), water: arr.map((w) => (isNum(w) ? w * (zone.snowFactor || 1) : 0)) });
  }
  if (!runs.length) throw new Error("no ensemble runs");
  const per = {};
  runs.forEach((r) => { per[r.model] = (per[r.model] || 0) + 1; });
  const nModels = Object.keys(per).length;
  runs.forEach((r) => { r.w = 1 / nModels / per[r.model]; });
  return { time: hourly.time, runs, models: per };
}
function wq(vals, q) { // weighted quantile of [{x, w}]
  const s = vals.slice().sort((a, b) => a.x - b.x);
  const tot = s.reduce((a, b) => a + b.w, 0);
  let c = 0;
  for (const v of s) { c += v.w; if (c >= q * tot) return v.x; }
  return s[s.length - 1].x;
}
function dist(ens, fn) {
  const vals = ens.runs.map((r) => ({ x: fn(r), w: r.w }));
  const prob = (t) => vals.reduce((a, v) => a + (v.x >= t ? v.w : 0), 0) / vals.reduce((a, v) => a + v.w, 0);
  const avg = vals.reduce((a, v) => a + v.x * v.w, 0) / vals.reduce((a, v) => a + v.w, 0);
  return { p10: wq(vals, 0.1), avg, p90: Math.max(avg, wq(vals, 0.9)), prob };
}
// One snow number per zone: every hourly, daily and next-N-hours amount comes from the blend.
function applyBlend(om, b) {
  const h = om.hourly, now = h.time.indexOf(om.current.time.slice(0, 13) + ":00");
  h.time.forEach((t, k) => { if (isNum(b.hourly[t])) h.snowfall[k] = b.hourly[t]; });
  om.daily.time.forEach((d, i) => { if (b.daily[d]) { om.daily.snowfall_sum[i] = b.daily[d].avg; om.daily.precipitation_sum[i] = b.water[d]; } });
  om.next24 = sumRange(h.snowfall, now + 1, now + 25);
  om.next48 = sumRange(h.snowfall, now + 1, now + 49);
  om.next72 = sumRange(h.snowfall, now + 1, now + 73);
  om.hours48.forEach((x) => { if (isNum(b.hourly[x.t])) x.snow = b.hourly[x.t]; });
}
function blend(ens, nowTime) {
  let i0 = ens.time.indexOf(nowTime.slice(0, 13) + ":00");
  if (i0 < 0) i0 = 0;
  const sum = (v, a, b) => { let t = 0; for (let k = a; k < Math.min(b, v.length); k++) t += v[k]; return t; };
  const next72 = dist(ens, (r) => sum(r.v, i0 + 1, i0 + 73));
  const cum48 = [];
  for (let h = 1; h <= 48; h++) cum48.push(dist(ens, (r) => sum(r.v, i0 + 1, i0 + 1 + h)));
  const days = {};
  ens.time.forEach((t, k) => { const d = t.slice(0, 10); (days[d] = days[d] || []).push(k); });
  // Models end at different ranges (the German one after about 7.5 days). A day uses only the runs that cover all
  // of it, so a model that has run out isn't counted as "no snow".
  const cover = {}, daily = {};
  for (const [d, ks] of Object.entries(days)) {
    const runs = ens.runs.filter((r) => ks.every((k) => r.has[k]));
    if (!runs.length) continue; // the page falls back to the single forecast for this day
    cover[d] = { runs, tot: runs.reduce((a, r) => a + r.w, 0) };
    daily[d] = dist({ runs }, (r) => ks.reduce((a, k) => a + r.v[k], 0));
  }
  const models = Object.keys(ens.models).map((m) => {
    const rs = ens.runs.filter((r) => r.model === m).map((r) => ({ x: sum(r.v, i0 + 1, i0 + 73), w: 1 }));
    return { name: ENS_MODELS[m], runs: rs.length, avg: rs.reduce((a, x) => a + x.x, 0) / rs.length };
  });
  const hourly = Object.fromEntries(ens.time.filter((t) => cover[t.slice(0, 10)]).map((t) => {
    const k = ens.time.indexOf(t), c = cover[t.slice(0, 10)];
    return [t, c.runs.reduce((a, r) => a + r.v[k] * r.w, 0) / c.tot];
  }));
  const water = {};
  for (const [d, c] of Object.entries(cover)) water[d] = c.runs.reduce((a, r) => a + r.w * days[d].reduce((t, k) => t + r.water[k], 0), 0) / c.tot;
  return { hourly, water, next72, cum48, daily, models, runs: ens.runs.length };
}
const r0 = (v) => (v < 0.95 ? (v < 0.05 ? "0" : roundIn(v, 1)) : String(Math.round(v)));
function outlookSentence(b, where) {
  const x = b.next72;
  if (x.p90 < 0.5) return `<b>Next 72 hr at the ${where}: little or no snow.</b> Nine in ten forecasts show under half an inch.`;
  const lo = Math.floor(x.p10), hi = Math.max(Math.ceil(x.p90), lo + 1);
  return `<b>Next 72 hr at the ${where}: ${lo} to ${hi} inches, about ${r0(x.avg)}.</b>`;
}

// A little skier, feet at (0,0), skiing downhill to the right.
// A little skier in a low, forward stance. (x, y) is where the skis touch the snow. angle tilts him to the slope
// (degrees, screen coords); flip makes him face left, so on a rising line he is heading downhill.
function skier(x, y, s = 1, cls = "", angle = 0, flip = false) {
  const a = Math.max(-35, Math.min(35, angle || 0));
  return `<g class="skier ${cls}" transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${a.toFixed(1)}) scale(${flip ? -s : s},${s})" aria-hidden="true">
    <g class="sk-spray"><circle cx="-13" cy="-2.2" r="1.7"/><circle cx="-16.2" cy="-3.6" r="1.25"/><circle cx="-15.4" cy="-0.9" r="1"/><circle cx="-18.6" cy="-2" r="0.8"/></g>
    <path class="sk-ski back" d="M-12,-1 L8.6,-1 Q11.2,-1 11.8,-3.1"/>
    <path class="sk-pole" d="M6.4,-11.4 L-7.6,-4.2 M7.9,-11.8 L-6,-3.4"/>
    <circle class="sk-basket" cx="-7.6" cy="-4.2" r="1"/><circle class="sk-basket" cx="-6" cy="-3.4" r="1"/>
    <path class="sk-leg back" d="M-2.2,-10.6 L2.8,-6.8 L0.6,-2"/>
    <rect class="sk-boot" x="-0.6" y="-3.1" width="3.8" height="2.2" rx="0.7"/>
    <path class="sk-ski" d="M-10.5,0.4 L10.4,0.4 Q13,0.4 13.6,-1.8"/>
    <path class="sk-leg" d="M-1.2,-10.2 L4.5,-6.3 L2.5,-1.5"/>
    <rect class="sk-boot" x="1.3" y="-2.6" width="3.9" height="2.3" rx="0.7"/>
    <path class="sk-arm back" d="M2.8,-16 L5.2,-13.2 L6.6,-11.5"/>
    <path class="sk-torso" d="M-1.4,-10.9 Q0.6,-14.6 3.4,-16.6"/>
    <path class="sk-arm" d="M3.8,-16.3 L6.6,-13.8 L8.1,-11.9"/>
    <circle class="sk-glove" cx="6.6" cy="-11.5" r="1.05"/><circle class="sk-glove" cx="8.1" cy="-11.9" r="1.15"/>
    <circle class="sk-helmet" cx="5.5" cy="-20" r="2.85"/>
    <rect class="sk-goggle" x="6" y="-20.7" width="2.9" height="1.7" rx="0.8"/>
  </g>`;
}
// Slope angle in degrees between two screen points.
const slopeDeg = (p, q) => (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI;

// Smooth curve through points without overshooting (monotone cubic), for charts. x must increase.
function monoSegs(pts) {
  const n = pts.length, dx = [], m = [], t = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0] || 1e-6; m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]);
  const segs = [];
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    segs.push({ a: pts[i], c1: [pts[i][0] + h, pts[i][1] + t[i] * h], c2: [pts[i + 1][0] - h, pts[i + 1][1] - t[i + 1] * h], b: pts[i + 1] });
  }
  return segs;
}
const fp = (p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
// reverse: draw the same curve from the last point back to the first (for closing a band).
function monoPath(pts, move = true, reverse = false) {
  if (pts.length < 2) return pts.length ? `${move ? "M" : "L"}${fp(pts[0])}` : "";
  const segs = monoSegs(pts);
  if (!reverse) return `${move ? "M" : "L"}${fp(pts[0])}` + segs.map((g) => ` C${fp(g.c1)} ${fp(g.c2)} ${fp(g.b)}`).join("");
  return `${move ? "M" : "L"}${fp(pts[pts.length - 1])}` + segs.reverse().map((g) => ` C${fp(g.c2)} ${fp(g.c1)} ${fp(g.a)}`).join("");
}
// Gentle 1-2-1 smoothing of a daily series (sensor jitter), skipping gaps; the newest value is kept as measured.
function soften(vals) {
  return vals.map((v, i) => {
    if (!isNum(v) || i === vals.length - 1) return v;
    const a = isNum(vals[i - 1]) ? vals[i - 1] : v, b = isNum(vals[i + 1]) ? vals[i + 1] : v;
    return (a + 2 * v + b) / 4;
  });
}

function renderOdds(ctx) {
  const b = ctx.blend && ctx.blend.summit;
  if (!b) { $("odds").innerHTML = `<p class="dry-line">Snow odds unavailable right now.</p>`; return; }
  const x = b.next72;
  const raw = Math.max(2, x.p90 * 1.15, ...b.models.map((m) => m.avg * 1.15));
  const step = raw > 24 ? 6 : raw > 12 ? 3 : raw > 6 ? 2 : 1;
  const top = Math.ceil(raw / step) * step;
  const L = 16, R = 584, X = (v) => L + (v / top) * (R - L), base = 62;
  const ticks = [];
  for (let v = 0; v <= top; v += step) ticks.push(`<line class="tk" x1="${X(v).toFixed(1)}" x2="${X(v).toFixed(1)}" y1="${base}" y2="${base + 10}"/><text class="tl" x="${X(v).toFixed(1)}" y="${base + 32}" text-anchor="middle">${v}"</text>`);
  for (let v = step / 2; v < top && step > 1; v += step) ticks.push(`<line class="tk sm" x1="${X(v).toFixed(1)}" x2="${X(v).toFixed(1)}" y1="${base}" y2="${base + 6}"/>`);
  if (step === 1) for (let v = 0.5; v < top; v += 1) ticks.push(`<line class="tk sm" x1="${X(v).toFixed(1)}" x2="${X(v).toFixed(1)}" y1="${base}" y2="${base + 6}"/>`);
  const chips = [1, 3, 6, 12].map((t) => { const p = Math.round(x.prob(t) * 100); return `<div class="chip ${p >= 60 ? "hi" : p >= 30 ? "mid" : ""}"><span>${t}"+</span><b>${p}%</b></div>`; }).join("");
  $("odds").innerHTML = `<p class="odds-line">${outlookSentence(b, "summit")}</p>
    <svg viewBox="0 0 600 100" class="odds-bar odds-ruler" role="img" aria-label="Next 72 hours at the summit: likely ${r0(x.p10)} to ${r0(x.p90)} inches, about ${r0(x.avg)}">
      <line class="base" x1="${L}" x2="${R}" y1="${base}" y2="${base}"/>${ticks.join("")}
      <rect class="rng" x="${X(x.p10).toFixed(1)}" y="${base - 16}" width="${Math.max(6, X(x.p90) - X(x.p10)).toFixed(1)}" height="13" rx="6.5"><title>Likely range ${r0(x.p10)} to ${r0(x.p90)} inches</title></rect>
      ${b.models.map((m) => `<circle class="mdot" cx="${X(m.avg).toFixed(1)}" cy="${base - 9.5}" r="4.5"><title>${esc(m.name)}: about ${r0(m.avg)}"</title></circle>`).join("")}
      ${skier(X(x.avg), base - 19, 1.9)}
    </svg>
    <div class="chips"><span class="chips-k">Chance of at least</span><div class="chip-row">${chips}</div></div>
    <p class="models-line">${b.models.map((m) => `<span>${esc(m.name)} <b>${r0(m.avg)}"</b></span>`).join("")}</p>`;
}

// ---------------------------------------------------------------------------
// Theme: Auto (match device) / Light / Dark, saved on this device
// ---------------------------------------------------------------------------
function setupHeadings() {
  document.querySelectorAll("[data-ic]").forEach((h) => { h.insertAdjacentHTML("afterbegin", `<span class="h-ic">${icon(h.dataset.ic)}</span>`); });
}

function setupTheme() {
  const btn = $("theme-btn");
  const order = ["auto", "light", "dark"], names = { auto: "Auto", light: "Light", dark: "Dark" };
  const show = (t) => { btn.textContent = `Theme: ${names[t]}`; btn.setAttribute("aria-label", `Color theme: ${names[t]}. Tap to change.`); };
  let t = "auto";
  try { t = localStorage.getItem("theme") || "auto"; } catch { /* ignore */ }
  show(t);
  btn.addEventListener("click", () => {
    t = order[(order.indexOf(t) + 1) % order.length];
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem("theme", t); } catch { /* ignore */ }
    show(t);
  });
}


// ---------------------------------------------------------------------------
// Crowd hint: an estimate from the calendar, new snow and how much terrain is open. Not live lift lines.
// ---------------------------------------------------------------------------
function nthWeekday(y, m, wd, n) { // m 0-based, wd 0=Sun; n-th occurrence
  const d = new Date(Date.UTC(y, m, 1));
  const first = (wd - d.getUTCDay() + 7) % 7;
  return 1 + first + (n - 1) * 7;
}
function denverToday() {
  const s = new Date().toLocaleDateString("en-CA", { timeZone: CONFIG.tz }); // YYYY-MM-DD
  const [y, m, d] = s.split("-").map(Number);
  return { y, m: m - 1, d, wd: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}
function holidayName({ y, m, d }) {
  if ((m === 11 && d >= 19) || (m === 0 && d <= 4)) return "holiday weeks";
  if (m === 0) { const mlk = nthWeekday(y, 0, 1, 3); if (d >= mlk - 2 && d <= mlk) return "MLK weekend"; }
  if (m === 1) { const pres = nthWeekday(y, 1, 1, 3); if (d >= pres - 2 && d <= pres) return "Presidents' Day weekend"; }
  if (m === 10) { const tg = nthWeekday(y, 10, 4, 4); if (d >= tg && d <= tg + 3) return "Thanksgiving weekend"; }
  if (m === 2 && d >= 7 && d <= 29) return "spring break season";
  return null;
}
function crowdEstimate(ctx) {
  const r = ctx.daily.data && ctx.daily.data.resort;
  const t = denverToday();
  const why = [];
  let pts = 0;
  if (t.wd === 0 || t.wd === 6) { pts += 2; why.push("weekend"); }
  const hol = holidayName(t);
  if (hol) { pts += 2; why.push(hol); }
  const fresh = r && r.summit.new_24h_in;
  if (isNum(fresh) && fresh >= 6) { pts += 2; why.push(`${fresh}" of new snow`); }
  else if (isNum(fresh) && fresh >= 3) { pts += 1; why.push(`${fresh}" of new snow`); }
  if (r && isNum(r.lifts_open) && isNum(r.lifts_total) && r.lifts_open < r.lifts_total / 2) { pts += 1; why.push(`only ${r.lifts_open} of ${r.lifts_total} lifts open`); }
  const w = resortWeather(r, "summit");
  if (w && isNum(w.temp_f) && w.temp_f <= -5) { pts -= 1; why.push("bitter cold keeps some people home"); }
  const level = pts >= 5 ? "Very busy" : pts >= 3 ? "Busy" : pts >= 1 ? "Moderate" : "Quiet";
  return { level, pts, why };
}
function renderCrowd(ctx) {
  const c = crowdEstimate(ctx);
  const tip = c.pts >= 3
    ? "Lines at the base peak from opening to about 10:30. Be on the first chair, or ride up after 10:30 and stay up top. Lunch from 11:30 to 1 is busiest in the lodges."
    : c.pts >= 1 ? "Short waits at the base around opening; most lifts walk on by late morning." : "Expect walk-on lifts most of the day.";
  $("crowd").innerHTML = `<div class="crowd-level lvl-${c.level.toLowerCase().replace(" ", "-")}">Crowds: ${esc(c.level.toLowerCase())}</div>
    <div class="crowd-why">${c.why.length ? `${esc(c.why.join(", ").replace(/^./, (x) => x.toUpperCase()))}. ` : "Weekday, no holiday, under 3\" new. "}${esc(tip)}</div>`;
}

function dayName(date, ahead) { // from a week out the weekday alone is ambiguous, so add the date
  return new Date(`${date}T12:00:00`).toLocaleDateString("en-US", ahead >= 7 ? { weekday: "long", month: "short", day: "numeric" } : { weekday: "long" });
}

// ---------------------------------------------------------------------------
// Storm tracker: the resort's running storm total, what the models still expect, and forecast vs what fell
// ---------------------------------------------------------------------------
function nextSnowDay(om) {
  if (!om) return null;
  const d = om.daily, start = Math.max(0, om.todayIndex);
  for (let i = start; i < d.time.length; i++) {
    if (isNum(d.snowfall_sum[i]) && d.snowfall_sum[i] >= 1) {
      const name = i === start ? "today" : dayName(d.time[i], i - start);
      return { name, amount: d.snowfall_sum[i], i };
    }
  }
  return null;
}
function stormMoreToCome(om) { // modeled snow until the first 12-hour dry spell
  if (!om) return 0;
  let total = 0, dry = 0;
  for (const x of om.hours48) {
    const v = isNum(x.snow) ? x.snow : 0;
    if (v < 0.02) { dry++; if (dry >= 12) break; } else { dry = 0; total += v; }
  }
  return total;
}
function renderStormTracker(ctx) {
  const r = ctx.daily.data && ctx.daily.data.resort;
  const om = ctx.om.summit;
  const parts = [];
  const recent = r && ((isNum(r.summit.new_48h_in) && r.summit.new_48h_in > 0) || (isNum(r.summit.new_24h_in) && r.summit.new_24h_in > 0));
  const more = stormMoreToCome(om);
  const active = r && isNum(r.storm_total_in) && r.storm_total_in > 0 && (recent || more >= 0.5);
  if (active) {
    parts.push(`<div class="st-tiles">
      <div class="st-tile"><div class="k">${M}Storm total so far</div><div class="v">${fmtIn(r.storm_total_in, 0)}</div><div class="d">Resort, summit</div></div>
      <div class="st-tile"><div class="k">${M}Last 24 / 48 hr</div><div class="v">${fmtIn(r.summit.new_24h_in, 0)} <small>/ ${fmtIn(r.summit.new_48h_in, 0)}</small></div><div class="d">Resort, summit</div></div>
      <div class="st-tile"><div class="k">${F}Still to come</div><div class="v">${more >= 0.5 ? `about ${fmtIn(more, 0)}` : "Tapering off"}</div><div class="d">${more >= 0.5 ? "Model, until the next 12-hour dry spell" : "Little more snow in the next 48 hr"}</div></div>
    </div>`);
  }
  parts.push(qualityHtml(snowQuality(ctx)));
  // Forecast vs what fell: each morning the job saves the next-24-hour summit forecast; the next morning's report is the answer.
  const rows = (ctx.hist && ctx.hist.resort) || [];
  const pairs = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    if (isNum(a.fc_next24_in) && isNum(b.summit_24h_in)) pairs.push({ date: b.date, fc: a.fc_next24_in, got: b.summit_24h_in });
  }
  if (pairs.length) {
    const last = pairs.slice(-7).reverse();
    parts.push(`<h4 class="sub-h">Forecast vs what fell</h4>
      <table class="fvm"><thead><tr><th>Morning of</th><th>${F}Forecast</th><th>${M}Reported</th><th></th></tr></thead><tbody>
      ${last.map((p) => { const diff = p.got - p.fc; const cls = Math.abs(diff) < 1 ? "ok" : diff > 0 ? "more" : "less";
        const lbl = Math.abs(diff) < 1 ? "On target" : diff > 0 ? `${roundIn(diff, 0)}" more than forecast` : `${roundIn(-diff, 0)}" less than forecast`;
        return `<tr><td>${esc(new Date(`${p.date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }))}</td><td>${fmtIn(p.fc)}</td><td>${fmtIn(p.got, 0)}</td><td class="${cls}">${lbl}</td></tr>`; }).join("")}
      </tbody></table>`);
  }
  const panel = $("stormtrack").closest(".panel");
  panel.classList.toggle("folded", !active);
  const meta = panel.querySelector(".st-meta") || panel.querySelector(".panel-head").appendChild(Object.assign(document.createElement("span"), { className: "meta st-meta" }));
  meta.textContent = active ? "" : "No storm right now";
  const tg = panel.querySelector(".fold-btn") || panel.querySelector(".panel-head").appendChild(Object.assign(document.createElement("button"), { type: "button", className: "fold-btn" }));
  tg.hidden = active || !parts.filter(Boolean).length;
  const sync = () => { const open = panel.classList.contains("unfolded"); tg.textContent = open ? "Hide" : "Show details"; tg.setAttribute("aria-expanded", String(open)); };
  tg.onclick = () => { panel.classList.toggle("unfolded"); sync(); };
  sync();
  $("stormtrack").innerHTML = parts.join("");
}

// ---------------------------------------------------------------------------
// The one-liner at the top: should I go?
// ---------------------------------------------------------------------------
function renderVerdict(ctx) {
  const r = ctx.daily.data && ctx.daily.data.resort;
  const om = ctx.om.summit;
  const p = powderScore(ctx);
  if (!p) { $("verdict").hidden = true; return; }
  const bits = [];
  if (p.score >= 6) bits.push("go early");
  const fresh = r && r.summit.new_24h_in;
  if (isNum(fresh) && fresh > 0) bits.push(`${roundIn(fresh, 0)}" new up top${r.conditions ? ` on ${r.conditions.toLowerCase()}` : ""}`);
  else if (r && r.conditions) bits.push(`${r.conditions.toLowerCase()}`);
  const w = resortWeather(r, "summit");
  const temp = w ? w.temp_f : om && om.current.temperature_2m;
  const feels = w && isNum(w.wind_chill_f) ? w.wind_chill_f : om && om.current.apparent_temperature;
  if (isNum(feels) && feels <= 0) bits.push(`bundle up, it feels like ${Math.round(feels)}°F at the summit`);
  else if (isNum(temp) && temp >= 40) bits.push(`warm at ${Math.round(temp)}°F, so expect soft, heavy snow by afternoon`);
  else if (isNum(temp)) bits.push(`${Math.round(temp)}°F at the summit`);
  if (om) {
    const g = Math.max(...om.hours48.slice(0, 10).map((x) => x.gust).filter(isNum), 0);
    if (g >= 40) bits.push(`gusts near ${Math.round(g)} mph could put upper lifts on wind hold`);
  }
  const more = om ? om.next24 : 0;
  if (more >= 2) bits.push(`about ${roundIn(more, 0)}" more on the way in the next 24 hours`);
  else if (!ctx.blend) { const nx = nextSnowDay(om); if (nx && nx.i > om.todayIndex) bits.push(`next snow ${nx.name}`); }
  const c = crowdEstimate(ctx);
  if (c.pts >= 3) bits.push(`${c.level.toLowerCase()} crowds likely`);
  const text = bits.length ? `${bits[0].charAt(0).toUpperCase()}${bits[0].slice(1)}${bits.slice(1, 4).map((b) => `; ${b}`).join("")}.` : "";
  const word = $("day-word");
  word.textContent = p.label;
  word.dataset.level = p.score >= 6 ? "powder" : p.score >= 4 ? "fresh" : "calm";
  document.title = `${p.label}: Steamboat Snow Report`;
  $("verdict").hidden = !text;
  $("verdict").textContent = text;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Daily new snow by date: resort summit stake where we have it, Tower SNOTEL depth gain before that.
// ---------------------------------------------------------------------------
function dailyNew(h) {
  const byDate = {};
  const tower = h && h.snotel && h.snotel["825:CO:SNTL"];
  if (tower) {
    for (let i = 1; i < tower.dates.length; i++) {
      const g = tower.depth_in[i] - tower.depth_in[i - 1];
      if (isNum(g)) byDate[tower.dates[i]] = { v: Math.max(0, g), src: "s" };
    }
  }
  for (const r of (h && h.resort) || []) if (isNum(r.summit_24h_in)) byDate[r.date] = { v: r.summit_24h_in, src: "r" };
  return byDate;
}

// ---------------------------------------------------------------------------
// Storm layers: the season's storms stacked like a snow pit, oldest at the bottom.
// A storm is a run of days with 1"+ new snow, allowing one dry day inside it; storms under 3" are left out.
// ---------------------------------------------------------------------------
function seasonStorms(h) {
  const byDate = dailyNew(h);
  const dates = Object.keys(byDate).sort();
  const dnum = (s) => Date.parse(`${s}T12:00:00Z`) / 864e5;
  const storms = [];
  let cur = null;
  for (const k of dates) {
    const x = byDate[k];
    if (x.v < 1) continue;
    if (cur && dnum(k) - dnum(cur.end) <= 2) { cur.end = k; cur.total += x.v; cur.days++; if (x.src === "r") cur.r = true; else cur.s = true; }
    else { cur = { start: k, end: k, total: x.v, days: 1, r: x.src === "r", s: x.src === "s" }; storms.push(cur); }
  }
  return storms.filter((s) => s.total >= 3);
}

function renderLayers(ctx) {
  const el = $("layers");
  if (!el) return;
  const h = ctx.hist;
  const storms = h ? seasonStorms(h) : [];
  if (!storms.length) { el.innerHTML = ""; return; }
  const r = ctx.daily.data && ctx.daily.data.resort;
  const tower = h.snotel && h.snotel["825:CO:SNTL"];
  const depth = r && isNum(r.summit.base_depth_in) ? { v: r.summit.base_depth_in, src: "resort summit base" }
    : tower ? { v: tower.depth_in[lastIndex(tower.depth_in)], src: "Tower SNOTEL" } : null;
  const sum = storms.reduce((a, s) => a + s.total, 0);
  const narrow = window.innerWidth < 600;
  const W = narrow ? 380 : 640, H = Math.min(420, Math.max(220, 40 + storms.length * 30)), T = 16, B = 26;
  const px0 = narrow ? 40 : 70, pw = narrow ? 120 : 170;
  const top = Math.max(sum, depth ? depth.v : 0) * 1.08;
  const Y = (v) => H - B - (v / top) * (H - T - B);
  const fmtD = (s) => new Date(`${s}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  let acc = 0;
  const bands = [], labels = [];
  storms.forEach((s, i) => {
    const y0 = Y(acc), y1 = Y(acc + s.total);
    const age = storms.length > 1 ? i / (storms.length - 1) : 1; // 0 oldest .. 1 newest
    const wav = (y) => { // a slightly wavy layer boundary, like a real pit wall
      const pts = []; for (let x = px0; x <= px0 + pw; x += pw / 8) pts.push([x, y + Math.sin((x + i * 37) / 17) * 1.4]);
      return pts;
    };
    const topPts = wav(y1), botPts = wav(y0).reverse();
    bands.push(`<path class="layer" style="--age:${age.toFixed(2)}" d="M${topPts.map(fp).join(" L")} L${botPts.map(fp).join(" L")} Z"><title>${fmtD(s.start)}${s.end !== s.start ? `–${fmtD(s.end)}` : ""}: ${roundIn(s.total, 0)}" new snow</title></path>`);
    labels.push({ y: (y0 + y1) / 2, mid: (y0 + y1) / 2, text: `${fmtD(s.start)}${s.end !== s.start ? `–${fmtD(s.end)}` : ""}`, v: `${roundIn(s.total, 0)}"`, src: s.r ? "" : " (Tower est.)" });
    acc += s.total;
  });
  // spread labels so they don't overlap
  labels.sort((a, b) => b.y - a.y);
  for (let i = 1; i < labels.length; i++) if (labels[i - 1].y - labels[i].y < 15) labels[i].y = labels[i - 1].y - 15;
  const lx = px0 + pw + 14;
  const lab = labels.map((l) => `<line class="lead" x1="${px0 + pw + 2}" x2="${lx - 3}" y1="${l.mid.toFixed(1)}" y2="${l.y.toFixed(1)}"/>
      <text class="lt" x="${lx}" y="${(l.y + 4).toFixed(1)}"><tspan class="lv">${l.v}</tspan> ${esc(l.text)}${l.src}</text>`).join("");
  const ruler = [];
  for (let v = 0; v <= top; v += top > 80 ? 24 : 12) ruler.push(`<line x1="${px0 - 6}" x2="${px0}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${px0 - 9}" y="${Y(v) + 3.5}" text-anchor="end">${v}"</text>`);
  const dl = depth ? `<line class="today" x1="${px0 - 4}" x2="${px0 + pw + 4}" y1="${Y(depth.v)}" y2="${Y(depth.v)}"/>
      <rect class="today-bg" x="${px0 + pw / 2 - 72}" y="${Y(depth.v) - 17}" width="144" height="14" rx="3"/>
      <text class="today-t" x="${px0 + pw / 2}" y="${Y(depth.v) - 6}" text-anchor="middle">On the ground today: ${roundIn(depth.v, 0)}"</text>` : "";
  el.innerHTML = `<h4 class="sub-h">Storm layers</h4>
    <svg viewBox="0 0 ${W} ${H}" class="layers-svg" role="img" aria-label="Snowfall by storm this season, stacked oldest at the bottom: ${storms.length} storms, ${roundIn(sum, 0)} inches in total.">
      <defs><pattern id="grain" width="6" height="6" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".6" class="grain"/><circle cx="4" cy="4" r=".5" class="grain"/></pattern></defs>
      <rect class="pit-wall" x="${px0 - 2}" y="${T - 6}" width="${pw + 4}" height="${H - B - T + 8}" rx="4"/>
      ${bands.join("")}<rect x="${px0}" y="${Y(acc)}" width="${pw}" height="${Y(0) - Y(acc)}" fill="url(#grain)" pointer-events="none"/>
      <line class="ground" x1="${px0 - 10}" x2="${px0 + pw + 10}" y1="${Y(0)}" y2="${Y(0)}"/>
      <g class="ruler">${ruler.join("")}</g>${dl}${lab}
    </svg>`;
}

// ---------------------------------------------------------------------------
// Conditions by elevation, drawn on a side view of the mountain (desktop). Phones keep the table.
// ---------------------------------------------------------------------------
function zoneVals(z, ctx) {
  const d = ctx.daily.data, om = ctx.om[z.id], r = d && d.resort;
  const rw = { base: "base", mid_mountain: "mid_mountain", summit: "summit" }[z.id];
  const w = rw ? resortWeather(r, rw) : null, o = ctx.obs[z.id];
  let temp = null, wind = "";
  if (w) { temp = w.temp_f; wind = isNum(w.wind_mph) ? `${w.wind_dir || ""} ${w.wind_mph} mph` : ""; }
  else if (o && isNum(o.tempF)) { temp = o.tempF; wind = isNum(o.windMph) ? `${Math.round(o.windMph)} mph` : ""; }
  else if (om) { temp = om.current.temperature_2m; wind = `${compass(om.current.wind_direction_10m)} ${Math.round(om.current.wind_speed_10m)} mph`; }
  let past = om ? om.past24 : null, depth = null;
  if (z.resortKey && r) { past = r[z.resortKey].new_24h_in; depth = r[z.resortKey].base_depth_in; }
  else if (z.snotelZone && d && Array.isArray(d.snotel)) {
    const s = d.snotel.find((x) => x.zone === z.snotelZone);
    if (s) { past = s.snow_depth_change_24h_in; depth = s.snow_depth_in; }
  }
  return { temp, wind, past, depth, n24: om ? om.next24 : null, n72: om ? om.next72 : null, code: om ? om.current.weather_code : null };
}

// Phones: a ladder, highest first. A rail runs down the left with a pin per place; each row has
// the place, its elevation, temperature and wind, then 24-hour snow, depth and the next 72 hours.
function ladderPhone(ctx) {
  const zones = CONFIG.zones.filter((z) => z.id !== "rabbit_ears").sort((a, b) => b.elevFt - a.elevFt);
  const rows = zones.map((z) => {
    const v = zoneVals(z, ctx);
    const measured = !!(z.resortKey || z.snotelZone);
    const pastTxt = isNum(v.past) ? `${z.snotelZone && v.past > 0 ? "+" : ""}${roundIn(v.past, 0)}"` : "–";
    const stat = (dot, k, val) => `<div class="lp-st"><span class="lp-k">${dot}${k}</span><b>${val}</b></div>`;
    return `<div class="lp-row" role="listitem">
      <div class="lp-top">
        <div class="lp-name"><b>${esc(z.name.replace(/ area$/i, ""))}</b><span>${fmtNum(z.elevFt)} ft</span></div>
        <div class="lp-now">${icon(wmo(v.code)[1], "ic wx")}<b>${isNum(v.temp) ? `${Math.round(v.temp)}°` : "–"}</b><span>${esc(v.wind.trim())}</span></div>
      </div>
      <div class="lp-stats">
        ${stat(measured ? M : F, "Last 24 hr", pastTxt)}
        ${stat(isNum(v.depth) ? M : "", "Depth", isNum(v.depth) ? `${roundIn(v.depth, 0)}"` : "–")}
        ${stat(F, "Next 72 hr", isNum(v.n72) ? fmtIn(v.n72) : "–")}
      </div>
    </div>`;
  }).join("");
  return `${ladderPhoneMtn(ctx)}<div class="lp" role="list" aria-label="Conditions at each elevation, highest first">${rows}</div>`;
}

// The phone mountain: the same side view as desktop, drawn wide and short, with a pin and name per place.
function ladderPhoneMtn(ctx) {
  const W = 360, H = 190;
  const Y = (e) => H - 8 - (e - 6400) * 0.037;
  const sx = (x) => (x / 760) * W;
  const front = [[0, 6600], [40, 6700], [120, 6780], [205, 6900], [260, 7500], [300, 8250], [350, 9029], [410, 9550], [460, 10050], [490, 10315], [525, 10568], [565, 10250], [610, 9500], [650, 8700], [700, 8000], [760, 7600]];
  const back = [[430, 8200], [520, 8700], [600, 9050], [680, 9390], [730, 9250], [760, 9050]];
  const toPts = (a) => a.map(([x, e]) => [sx(x), Y(e)]);
  const area = (a) => `${smoothPath(toPts(a))} L${W},${H} L0,${H} Z`;
  const slots = { town: { x: 40, lx: 4, a: "start" }, base: { x: 205, lx: 0, a: "middle" }, mid_mountain: { x: 350, lx: 0, a: "middle" }, summit: { x: 490, lx: 0, a: "middle" } };
  const short = { town: "Town", base: "Base", mid_mountain: "Mid", summit: "Summit" };
  const pins = CONFIG.zones.filter((z) => slots[z.id]).map((z) => {
    const sl = slots[z.id], x = sx(sl.x), y = Y(z.elevFt);
    const v = zoneVals(z, ctx);
    const ly = y - 26;
    return `<g class="pm">
      <line class="pm-stem" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${(ly + 6).toFixed(1)}" y2="${(y - 5).toFixed(1)}"/>
      <circle class="pm-pin" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5"/>
      <text class="pm-name" x="${(x + sl.lx).toFixed(1)}" y="${(ly - 10).toFixed(1)}" text-anchor="${sl.a}">${short[z.id]}</text>
      <text class="pm-temp" x="${(x + sl.lx).toFixed(1)}" y="${(ly + 3).toFixed(1)}" text-anchor="${sl.a}">${isNum(v.temp) ? `${Math.round(v.temp)}°` : "–"}</text>
    </g>`;
  }).join("");
  return `<svg class="pm-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Side view of the mountain with town, base, mid-mountain and summit pinned at their elevations.">
    <defs><linearGradient id="pm-snow" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="ls1"/><stop offset=".55" class="ls2"/><stop offset="1" class="ls3"/></linearGradient></defs>
    <path class="lad-front pm-front" d="${area(front)}" fill="url(#pm-snow)"/>
    ${pins}
  </svg>`;
}

function ladderSvg(ctx) {
  const W = 760, H = 380;
  const Y = (e) => 360 - (e - 6400) * 0.0639;
  const front = [[0, 6600], [40, 6700], [120, 6780], [205, 6900], [260, 7500], [300, 8250], [350, 9029], [410, 9550], [460, 10050], [490, 10315], [525, 10568], [565, 10250], [610, 9500], [650, 8700], [700, 8000], [760, 7600]];
  const back = [[430, 8200], [520, 8700], [600, 9050], [680, 9390], [730, 9250], [760, 9050]];
  const toPts = (a) => a.map(([x, e]) => [x, Y(e)]);
  const area = (a) => `${smoothPath(toPts(a))} L${W},${H} L0,${H} Z`;
  const slots = { town: { x: 40, cx: 70 }, base: { x: 205, cx: 205 }, mid_mountain: { x: 350, cx: 350 }, summit: { x: 490, cx: 490 } };
  const cards = CONFIG.zones.filter((z) => slots[z.id]).map((z) => {
    const v = zoneVals(z, ctx), sl = slots[z.id], py = Y(z.elevFt), cy = py - 98, cx = Math.min(W - 66, Math.max(66, sl.cx));
    const pastTxt = isNum(v.past) ? (z.snotelZone ? `${v.past > 0 ? "+" : ""}${roundIn(v.past, 0)}"` : `${roundIn(v.past, 0)}"`) : "–";
    return `<g class="lc">
      <line class="lc-lead" x1="${sl.x}" x2="${cx}" y1="${py - 6}" y2="${cy + 84}"/>
      <circle class="lc-pin" cx="${sl.x}" cy="${py}" r="5"/>
      <g transform="translate(${cx - 64},${cy})">
        <rect class="lc-card" width="128" height="84" rx="9"/>
        <text class="lc-name" x="10" y="17">${esc(z.name.replace(/ Pass$/, "").replace(/ area$/i, "").toUpperCase())}</text><text class="lc-el" x="118" y="17" text-anchor="end">${fmtNum(z.elevFt)} ft</text>
        <text class="lc-temp" x="10" y="46">${isNum(v.temp) ? `${Math.round(v.temp)}°` : "–"}</text><text class="lc-wind" x="58" y="44">${esc(v.wind.trim())}</text>
        <text class="lc-row" x="10" y="63">24 hr <tspan>${pastTxt}</tspan>   depth <tspan>${isNum(v.depth) ? `${roundIn(v.depth, 0)}"` : "–"}</tspan></text>
        <text class="lc-row" x="10" y="77">Next 24 hr <tspan>${isNum(v.n24) ? fmtIn(v.n24) : "–"}</tspan>   72 hr <tspan>${isNum(v.n72) ? fmtIn(v.n72) : "–"}</tspan></text>
      </g></g>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="lad-svg" role="img" aria-label="Conditions at each elevation, pinned on a side view of the mountain. The table view has the same numbers with sources.">
    <defs><linearGradient id="lad-snow" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="ls1"/><stop offset=".55" class="ls2"/><stop offset="1" class="ls3"/></linearGradient></defs>
    <path class="lad-front" d="${area(front)}" fill="url(#lad-snow)"/>
    <text class="lad-tag" x="548" y="${Y(10568) + 46}" text-anchor="middle">Mount Werner</text>
    ${cards}
  </svg>`;
}

// ---------------------------------------------------------------------------
// Wind-exposed upper-mountain lifts (our list), used for wind-hold hints.
// ---------------------------------------------------------------------------
const EXPOSED_LIFTS = ["Storm Peak", "Sunshine", "Morningside", "Pony Express", "Four Points", "Gondola"];
// Summit feels-like temperature through lift hours; today, or tomorrow once lifts close.
function feelsStrip(om) {
  const now = om.current.time, h = om.hourly;
  let day = now.slice(0, 10);
  if (+now.slice(11, 13) >= 15) day = om.daily.time[om.todayIndex + 1] || day;
  const hours = [8, 9, 10, 11, 12, 13, 14, 15];
  const v = hours.map((hr) => { const i = h.time.indexOf(`${day}T${String(hr).padStart(2, "0")}:00`); return i >= 0 ? h.apparent_temperature[i] : null; });
  if (!v.some(isNum)) return "";
  const min = Math.min(...v.filter(isNum)), k = v.indexOf(min);
  const hl = (hr) => (hr === 12 ? "12p" : hr > 12 ? `${hr - 12}p` : `${hr}a`);
  // Colder = deeper blue: 30°F+ lightest, -10°F or below darkest.
  const step = (t) => !isNum(t) ? "na" : t <= -10 ? 4 : t <= 0 ? 3 : t <= 10 ? 2 : t <= 20 ? 1 : 0;
  const when = day === now.slice(0, 10) ? "today" : "tomorrow";
  return `<div class="feels" role="group" aria-label="Summit feels-like temperature by hour, ${when}. Coldest ${hl(hours[k])}, ${Math.round(min)} degrees.">
    <p class="wr-title">Summit feels-like, ${when} <span class="feels-min">Coldest ${hl(hours[k])}, ${fmtF(min)}</span></p>
    <div class="wr-grid feels-grid" style="--n:${hours.length}">
      ${hours.map((hr) => `<span class="wr-h">${hl(hr)}</span>`).join("")}
      ${v.map((t, j) => `<span class="wr-c fl-${step(t)}${j === k ? " fl-min" : ""}">${isNum(t) ? `${Math.round(t)}°` : ""}</span>`).join("")}
    </div>
    <p class="meta">${F} ${omSource(om)}, temperature with wind chill, summit</p>
  </div>`;
}

function exposedLifts(r) {
  const names = (r && r.lifts || []).map((l) => l.name);
  return names.filter((n) => EXPOSED_LIFTS.some((k) => n.toLowerCase().includes(k.toLowerCase())));
}

// ---------------------------------------------------------------------------
// Header scene: an illustrated Mount Werner skyline, sky by time of day, weather in the sky.
// ---------------------------------------------------------------------------
function skyPhase(ctx) {
  const now = new Date().toLocaleString("sv-SE", { timeZone: CONFIG.tz }).replace(" ", "T").slice(0, 16);
  const d = ctx && ctx.om && (ctx.om.town || ctx.om.base);
  let rise = null, set = null;
  if (d && d.daily && d.daily.sunrise) { const i = Math.max(0, d.todayIndex); rise = d.daily.sunrise[i]; set = d.daily.sunset[i]; }
  const mins = (t) => { const m = /T(\d\d):(\d\d)/.exec(t || ""); return m ? +m[1] * 60 + +m[2] : null; };
  const n = mins(now), r = mins(rise) ?? 7 * 60 + 20, s = mins(set) ?? 16 * 60 + 40;
  if (n < r - 40 || n > s + 45) return "night";
  if (n < r + 50) return "dawn";
  if (n > s - 60) return "dusk";
  return "day";
}

function heroScene(ctx) {
  const phase = skyPhase(ctx);
  const sum = ctx && ctx.om && ctx.om.summit && ctx.om.summit.current;
  const code = sum ? sum.weather_code : null;
  const snowing = !!(sum && (sum.snowfall > 0 || isSnowCode(code)));
  const cloudy = snowing || (isNum(code) && code >= 2);
  const r = ctx && ctx.daily && ctx.daily.data && ctx.daily.data.resort;
  const base = r && isNum(r.summit.base_depth_in) ? r.summit.base_depth_in : 30;
  const capDrop = 10 + Math.min(30, base * 0.5); // more snow, longer white caps
  const sq = (a) => a.map(([x, y]) => [x, 240 - (240 - y) * 0.66]); // keep the range low so the title stays clear
  const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Main massif (right two-thirds), peaks: Sunshine, Storm Peak, Mount Werner. y: 0 top, 240 bottom.
  const ridge = sq([[330, 240], [420, 200], [500, 176], [580, 150], [650, 118], [700, 92], [745, 64], [775, 52], [805, 66], [845, 74], [885, 56], [910, 46], [940, 60], [975, 58], [1010, 40], [1040, 30], [1075, 46], [1120, 74], [1165, 96], [1200, 104]]);
  const far = sq([[0, 150], [90, 128], [180, 140], [280, 106], [380, 120], [470, 96], [560, 112], [640, 84], [720, 100], [820, 78], [930, 90], [1040, 70], [1120, 86], [1200, 80]]);
  const close = (d) => `${d} L1200,240 L0,240 Z`;
  const capTop = [], capBot = [];
  for (let x = 600; x <= 1200; x += 10) {
    const y = ridgeAt(ridge, x), f = Math.max(0, Math.min(1, (176 - y) / 60));
    if (f <= 0) continue;
    capTop.push([x, y]); capBot.push([x, y + capDrop * f + Math.sin(x / 13) * 4 * f]);
  }
  const capPath = capTop.length > 2 ? `${smoothPath(capTop)} L${capBot.reverse().map(([x, y]) => `${x},${y.toFixed(1)}`).join(" L")} Z` : "";
  const trees = [];
  for (let x = 345; x < 1200; x += 7) {
    const e = ridgeAt(ridge, x), yy = e + 10 + ((x * 7) % 41);
    if (e > 150 && yy < 228 && (x * 13) % 5 !== 0) trees.push(`<path class="hs-tree" d="M${x},${(yy - 8).toFixed(1)} l3.4,8 h-6.8 z"/>`);
  }
  const peaks = sq([[775, 52], [910, 46], [1040, 30]]).map(([x, y], k) => [x, y, ["Sunshine Peak", "Storm Peak", "Mount Werner"][k]]).map(([x, y, n]) => `<g class="hs-peak"><circle cx="${x}" cy="${y}" r="2"/><text x="${x}" y="${y - 7}" text-anchor="middle">${n}</text></g>`).join("");
  // Gondola from the base to Thunderhead
  const g0 = [560, 226], g1 = [760, 172];
  const cabins = [0.18, 0.42, 0.66, 0.88].map((t) => { const x = g0[0] + (g1[0] - g0[0]) * t, y = g0[1] + (g1[1] - g0[1]) * t; return `<g class="hs-cabin" transform="translate(${x.toFixed(1)},${y.toFixed(1)})"><line y2="5"/><rect x="-4" y="5" width="8" height="7" rx="1.5"/></g>`; }).join("");
  const sky = [];
  if (phase === "night") {
    for (let i = 0; i < 40; i++) sky.push(`<circle class="hs-star" cx="${(i * 137) % 1200}" cy="${(i * 53) % 120 + 6}" r="${0.6 + (i % 3) * 0.4}" style="animation-delay:-${(i % 7) * 0.7}s"/>`);
    if (!cloudy) sky.push(`<g class="hs-moon"><circle cx="640" cy="40" r="14"/><circle cx="647" cy="35" r="13" class="hs-moon-cut"/></g>`);
  } else if (!cloudy) {
    const sx = phase === "dawn" ? 420 : phase === "dusk" ? 1140 : 1110, sy = phase === "day" ? 40 : 110;
    sky.push(`<g class="hs-sun"><circle cx="${sx}" cy="${sy}" r="${phase === "day" ? 16 : 20}"/>${phase === "day" ? Array.from({ length: 10 }, (_, k) => { const a = (k / 10) * Math.PI * 2; return `<line x1="${(sx + Math.cos(a) * 22).toFixed(1)}" y1="${(sy + Math.sin(a) * 22).toFixed(1)}" x2="${(sx + Math.cos(a) * 29).toFixed(1)}" y2="${(sy + Math.sin(a) * 29).toFixed(1)}"/>`; }).join("") : ""}</g>`);
  }
  if (cloudy) {
    const cl = (x, y, s) => `<g class="hs-cloud${reduce ? "" : " drift"}" transform="translate(${x},${y}) scale(${s})" style="animation-duration:${60 + x / 10}s"><path d="M0,20 a14,14 0 0 1 14,-14 a20,20 0 0 1 36,-4 a16,16 0 0 1 26,12 a10,10 0 0 1 2,20 h-74 a10,10 0 0 1 -4,-14 z"/></g>`;
    sky.push(cl(330, 72, 1.1), cl(560, 58, 1.3), cl(1110, 58, 0.9), cl(120, 86, 0.9));
  }
  const flakes = snowing && !reduce ? Array.from({ length: 50 }, (_, i) => `<circle class="hs-flake" cx="${(i * 89) % 1200}" cy="-6" r="${1 + (i % 3) * 0.6}" style="animation-delay:-${((i * 37) % 70) / 10}s;animation-duration:${5 + ((i * 13) % 40) / 10}s"/>`).join("") : "";
  const hero = document.querySelector(".hero");
  if (hero) hero.dataset.sky = phase;
  return `<svg class="hero-scene" viewBox="0 0 1200 240" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    ${sky.join("")}
    <path class="hs-far" d="${close(smoothPath(far))}"/>
    <path class="hs-mtn" d="${close(smoothPath(ridge))}"/>
    <path class="hs-cap" d="${capPath}"/>
    ${trees.join("")}
    <line class="hs-cable" x1="${g0[0]}" y1="${g0[1]}" x2="${g1[0]}" y2="${g1[1]}"/>${cabins}
    ${peaks}
    <g class="hs-flakes">${flakes}</g>
    <path class="ridge-front" d="M0,240 L0,222 C160,212 300,200 430,208 C560,216 640,204 760,206 C880,208 980,220 1200,214 L1200,240 Z"/>
  </svg>`;
}

function renderHero(ctx) {
  const box = $("hero-scene");
  if (box) box.innerHTML = heroScene(ctx);
  else { const hero = document.querySelector(".hero"); if (hero) hero.dataset.sky = skyPhase(ctx); }
}

// ---------------------------------------------------------------------------
// Page snowfall: drifts behind the panels while it's snowing at the summit; a burst of flakes on powder days.
// ---------------------------------------------------------------------------
const snowFx = { on: false, burst: 0, flakes: [], raf: 0 };
function setSnowFx(snowing, powder) {
  const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const force = new URLSearchParams(location.search).get("fx");
  if (force === "snow") snowing = true;
  if (force === "powder") powder = true;
  const cv = $("snowfx");
  if (!cv || reduce) return;
  snowFx.on = snowing;
  if (powder && !sessionStorage.getItem("burst")) { snowFx.burst = 1; try { sessionStorage.setItem("burst", "1"); } catch { /* ignore */ } }
  if (!snowFx.on && !snowFx.burst) { cv.hidden = true; return; }
  cv.hidden = false;
  const ctx2 = cv.getContext("2d");
  const size = () => { cv.width = innerWidth * devicePixelRatio; cv.height = innerHeight * devicePixelRatio; };
  size(); addEventListener("resize", size);
  const make = (burst) => ({
    x: burst ? innerWidth / 2 + (Math.random() - 0.5) * 120 : Math.random() * innerWidth,
    y: burst ? innerHeight * 0.35 : -10 - Math.random() * innerHeight,
    r: burst ? 2 + Math.random() * 3 : 1 + Math.random() * 2.2,
    vx: burst ? (Math.random() - 0.5) * 9 : (Math.random() - 0.3) * 0.4,
    vy: burst ? -4 - Math.random() * 6 : 0.5 + Math.random() * 1.1,
    ph: Math.random() * 6.28, burst,
  });
  if (snowFx.on && !snowFx.flakes.some((f) => !f.burst)) for (let i = 0; i < 90; i++) snowFx.flakes.push(make(false));
  if (snowFx.burst) { for (let i = 0; i < 140; i++) snowFx.flakes.push(make(true)); snowFx.burst = 0; }
  if (snowFx.raf) return;
  const tick = () => {
    if (document.hidden) { snowFx.raf = requestAnimationFrame(tick); return; }
    const dpr = devicePixelRatio;
    ctx2.clearRect(0, 0, cv.width, cv.height);
    ctx2.fillStyle = getComputedStyle(cv).color;
    snowFx.flakes = snowFx.flakes.filter((f) => {
      f.ph += 0.02;
      if (f.burst) { f.vy += 0.18; f.vx *= 0.985; } 
      f.x += f.vx + (f.burst ? 0 : Math.sin(f.ph) * 0.3); f.y += f.vy;
      if (!f.burst && f.y > innerHeight + 10) { if (!snowFx.on) return false; f.y = -10; f.x = Math.random() * innerWidth; }
      if (f.burst && f.y > innerHeight + 10) return false;
      ctx2.globalAlpha = f.burst ? 0.95 : 0.7;
      ctx2.beginPath(); ctx2.arc(f.x * dpr, f.y * dpr, f.r * dpr, 0, 6.283); ctx2.fill();
      return true;
    });
    if (snowFx.flakes.length) snowFx.raf = requestAnimationFrame(tick);
    else { snowFx.raf = 0; cv.hidden = true; }
  };
  snowFx.raf = requestAnimationFrame(tick);
}

// ---------------------------------------------------------------------------
// Bottom sheet for day details on phones.
// ---------------------------------------------------------------------------
function openSheet(title, html) {
  let back = $("sheet-back");
  if (!back) {
    back = document.createElement("div");
    back.id = "sheet-back"; back.className = "sheet-back";
    back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title"><div class="sheet-grab" aria-hidden="true"><i></i></div>
      <div class="sheet-top"><h3 id="sheet-title"></h3><button type="button" class="sheet-x">Close</button></div><div class="sheet-body"></div></div>`;
    document.body.appendChild(back);
    const close = () => { back.classList.remove("open"); document.body.classList.remove("sheet-lock"); setTimeout(() => { back.hidden = true; }, 220); };
    back.addEventListener("click", (e) => { if (e.target === back || e.target.closest(".sheet-x")) close(); });
    addEventListener("keydown", (e) => { if (e.key === "Escape" && !back.hidden) close(); });
    const sheet = back.querySelector(".sheet"), grab = back.querySelector(".sheet-grab");
    let y0 = null;
    const down = (e) => { y0 = e.touches[0].clientY; sheet.style.transition = "none"; };
    const move = (e) => { if (y0 === null) return; const dy = Math.max(0, e.touches[0].clientY - y0); sheet.style.transform = `translateY(${dy}px)`; };
    const up = (e) => { if (y0 === null) return; const dy = (e.changedTouches[0].clientY - y0); y0 = null; sheet.style.transition = ""; sheet.style.transform = ""; if (dy > 90) close(); };
    for (const t of [grab, back.querySelector(".sheet-top")]) { t.addEventListener("touchstart", down, { passive: true }); t.addEventListener("touchmove", move, { passive: true }); t.addEventListener("touchend", up); }
    back.closeSheet = close;
  }
  back.querySelector("#sheet-title").textContent = title;
  back.querySelector(".sheet-body").innerHTML = html;
  back.querySelector(".sheet-body").scrollTop = 0;
  back.hidden = false;
  document.body.classList.add("sheet-lock");
  requestAnimationFrame(() => back.classList.add("open"));
}

// ---------------------------------------------------------------------------
// Refresh: pull down at the top of the page on a phone, the header button, coming back after 2+ minutes, or every 15 minutes.
// ---------------------------------------------------------------------------
let lastCheck = 0, refreshing = false;
async function refresh(force = false) {
  if (refreshing) return;
  refreshing = true;
  document.body.classList.add("refreshing");
  const restore = keepOpen();
  try { await main(true, force); restore(); } finally { refreshing = false; document.body.classList.remove("refreshing"); }
}
function setupRefresh() {
  const btn = $("refresh-btn");
  if (btn) btn.addEventListener("click", () => refresh(true));
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastCheck > CONFIG.resortFeed.everyMs) refresh(); });
  setInterval(() => {
    if (document.hidden || document.body.classList.contains("sheet-lock")) return;
    if (lastCheck && Date.now() - lastCheck > CONFIG.autoRefreshMs) refresh(); else recheckResort();
  }, 30e3);
  const ptr = $("ptr");
  let y0 = null, dy = 0;
  addEventListener("touchstart", (e) => { if (scrollY <= 0 && !document.body.classList.contains("sheet-lock")) { y0 = e.touches[0].clientY; dy = 0; } }, { passive: true });
  addEventListener("touchmove", (e) => {
    if (y0 === null) return;
    dy = e.touches[0].clientY - y0;
    if (dy <= 0 || scrollY > 0) { ptr.style.transform = ""; ptr.classList.remove("show", "ready"); return; }
    const pull = Math.min(110, dy * 0.55);
    ptr.classList.add("show");
    ptr.classList.toggle("ready", pull > 62);
    ptr.style.transform = `translate(-50%, ${pull}px) rotate(${pull * 3}deg)`;
  }, { passive: true });
  addEventListener("touchend", () => {
    if (y0 === null) return;
    const go = ptr.classList.contains("ready");
    y0 = null; ptr.style.transform = ""; ptr.classList.remove("show", "ready");
    if (go) refresh(true);
  });
}

function renderUpdated(ctx) {
  const failed = CONFIG.zones.filter((z) => !ctx.om[z.id]).length;
  const got = Object.values(ctx.om), backup = got.some((o) => o.source === "nws");
  const oldest = Math.min(...got.map((o) => o.savedAt || Infinity));
  const d = ctx.daily.data;
  const age = d && d.generated_at ? (Date.now() - Date.parse(d.generated_at)) / 36e5 : null;
  const stale = (isNum(age) && age > 30) || !d || failed > 0;
  const t = new Date().toLocaleTimeString("en-US", { timeZone: CONFIG.tz, hour: "numeric", minute: "2-digit" });
  const bits = [`Updated ${t} MT`];
  if (d && isNum(age) && age > 30) bits.push(`daily data is ${Math.round(age)} hours old`);
  else if (!d) bits.push("no daily data");
  if (failed) bits.push(`${failed} forecast${failed > 1 ? "s" : ""} unavailable`);
  if (backup) bits.push("Using National Weather Service forecasts");
  if (isNum(oldest)) bits.push(`Forecast from ${new Date(oldest).toLocaleTimeString("en-US", { timeZone: CONFIG.tz, hour: "numeric", minute: "2-digit" })}`);
  const el = $("updated");
  el.textContent = bits.join(". ");
  el.classList.toggle("stale", stale);
  lastCheck = Date.now();
}

// ---------------------------------------------------------------------------
// Snow day countdown: the next day the blend gives a real shot at 6"+, else the next day with snow.
// ---------------------------------------------------------------------------
function renderCountdown(ctx) {
  const el = $("countdown");
  const b = ctx.blend && ctx.blend.summit;
  if (!el) return;
  if (!b) { el.hidden = true; return; }
  const today = new Date().toLocaleString("sv-SE", { timeZone: CONFIG.tz }).slice(0, 10);
  const days = Object.entries(b.daily).filter(([d]) => d >= today).sort(([a], [c]) => (a < c ? -1 : 1));
  const dn = (d) => (d === today ? "today" : dayName(d, dcount(d)));
  const big = days.find(([, x]) => x.prob(6) >= 0.2);
  const pct = (p) => `${Math.round(p * 100)}%`;
  const dcount = (d) => Math.round((Date.parse(`${d}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 864e5);
  let html;
  if (big) {
    const [d, x] = big, n = dcount(d);
    html = `<span class="cd-n">${n === 0 ? "Today" : n === 1 ? "1 day" : `${n} days`}</span><span>Next 6"+ day at the summit: <b>${dn(d)}</b>, ${pct(x.prob(6))} chance (about ${r0(x.avg)}").</span>`;
  } else {
    const snow = days.find(([, x]) => x.prob(1) >= 0.4 || x.avg >= 1);
    if (snow) {
      const [d, x] = snow, n = dcount(d);
      html = `<span class="cd-n">${n === 0 ? "Today" : n === 1 ? "1 day" : `${n} days`}</span><span>No 6"+ day in sight. Next snow: <b>${dn(d)}</b>, about ${r0(x.avg)}" (${pct(x.prob(1))} chance of 1"+).</span>`;
    } else html = `<span class="cd-n">Dry</span><span>No real snow in the summit forecast for the next 10 days.</span>`;
  }
  el.innerHTML = html;
  el.hidden = false;
}

// ---------------------------------------------------------------------------
// Season card: a 1200x630 image of this season's numbers, to share or download.
// ---------------------------------------------------------------------------
function seasonStats(ctx) {
  const h = ctx.hist, r = ctx.daily.data && ctx.daily.data.resort;
  const news = h ? dailyNew(h) : {};
  const vals = Object.entries(news).map(([k, x]) => ({ k, v: x.v }));
  const big = vals.reduce((a, x) => (!a || x.v > a.v ? x : a), null);
  const tw = h && h.snotel && h.snotel["825:CO:SNTL"];
  const ti = tw ? lastIndex(tw.swe_in) : -1;
  const pctN = ti >= 0 && isNum(tw.swe_median_in[ti]) && tw.swe_median_in[ti] > 0 ? Math.round((tw.swe_in[ti] / tw.swe_median_in[ti]) * 100) : null;
  return {
    season: r && isNum(r.summit.season_total_in) ? r.summit.season_total_in : null,
    base: r && isNum(r.summit.base_depth_in) ? r.summit.base_depth_in : null,
    big, six: vals.filter((x) => x.v >= 6).length, storms: h ? seasonStorms(h).length : 0, pctN,
    lifts: r ? `${r.lifts_open}/${r.lifts_total}` : null,
  };
}

function skierImage() { // the page's skier as a standalone SVG image, for the canvas
  const css = `.sk-ski{fill:none;stroke:#0f2236;stroke-width:1.5;stroke-linecap:round}.sk-ski.back{opacity:.7}.sk-pole{fill:none;stroke:#cfd8e2;stroke-width:.8;stroke-linecap:round}.sk-basket{fill:none;stroke:#cfd8e2;stroke-width:.6}.sk-leg{fill:none;stroke:#1f3150;stroke-width:3.3;stroke-linecap:round;stroke-linejoin:round}.sk-leg.back{stroke:#15233b}.sk-boot,.sk-glove{fill:#1a1d22}.sk-torso{fill:none;stroke:#d7322b;stroke-width:5.4;stroke-linecap:round}.sk-arm{fill:none;stroke:#d7322b;stroke-width:2.1;stroke-linecap:round;stroke-linejoin:round}.sk-arm.back{stroke:#a3221d}.sk-helmet{fill:#f4f6f9;stroke:#1a1d22;stroke-width:.5}.sk-goggle{fill:#f2a516;stroke:#1a1d22;stroke-width:.5}.sk-spray circle{fill:#fff;stroke:#b8cde3;stroke-width:.4}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-24 -26 48 32" width="240" height="160"><style>${css}</style>${skier(0, 0, 1, "", -24, true)}</svg>`;
  return new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`; });
}

async function drawSeasonCard(ctx) {
  const st = seasonStats(ctx);
  const W = 1200, H = 630, cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  try { await document.fonts.ready; } catch { /* ignore */ }
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#0b1d36"); sky.addColorStop(0.6, "#1d4a7c"); sky.addColorStop(1, "#5f8fc3");
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 70; i++) { g.fillStyle = `rgba(255,255,255,${0.25 + (i % 4) * 0.15})`; g.beginPath(); g.arc((i * 173) % W, (i * 97) % 330, 1 + (i % 3) * 0.7, 0, 6.283); g.fill(); }
  // Mountain from the real profile, right side
  const px = (x) => 430 + (x / 640) * 800, py = (e) => H - 40 - ((e - 6400) / (11000 - 6400)) * 420;
  const pts = [[-10, H + 6], [250, H + 2]].concat(MTN_PROFILE.map(([x, e]) => [px(x), py(e)]));
  const path = (dy) => { const p = new Path2D(); p.moveTo(pts[0][0], pts[0][1] + dy); for (const [x, y] of pts) p.lineTo(x, y + dy); p.lineTo(W + 10, H); p.lineTo(-10, H); p.closePath(); return p; };
  g.fillStyle = "#f4f8fd"; g.fill(path(-10));
  g.fillStyle = "#24476e"; g.fill(path(18));
  const sk = await skierImage();
  if (sk) { const sx = px(372), sy = py(ridgeAt(MTN_PROFILE, 372)) - 10; g.drawImage(sk, sx - 60, sy - 92, 120, 80); }
  // Text
  const cond = (w, s) => `${w} ${s}px "Barlow Condensed", "Arial Narrow", sans-serif`;
  g.fillStyle = "#9fc2e4"; g.font = cond(600, 26); g.fillText("STEAMBOAT SNOW REPORT", 60, 74);
  g.fillStyle = "#ffffff"; g.font = cond(700, 64); g.fillText("THIS SEASON SO FAR", 60, 138);
  const dateTxt = new Date().toLocaleDateString("en-US", { timeZone: CONFIG.tz, month: "long", day: "numeric", year: "numeric" });
  g.fillStyle = "#cfe0f1"; g.font = `500 24px "Barlow", sans-serif`; g.fillText(`As of ${dateTxt}`, 60, 176);
  const big = [
    [st.season, "\"", "SNOWFALL"], [st.base, "\"", "SUMMIT BASE"],
  ];
  let x = 60;
  for (const [v, u, k] of big) {
    g.fillStyle = "#ffffff"; g.font = cond(700, 120); const t = isNum(v) ? `${Math.round(v)}` : "–"; g.fillText(t, x, 320);
    const w = g.measureText(t).width; g.font = cond(700, 60); g.fillText(u, x + w + 4, 284);
    g.fillStyle = "#9fc2e4"; g.font = cond(600, 22); g.fillText(k, x + 4, 352);
    x += Math.max(220, w + 90);
  }
  const small = [
    st.big ? [`${Math.round(st.big.v)}"`, `BIGGEST DAY · ${new Date(`${st.big.k}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }).toUpperCase()}`] : null,
    [`${st.six}`, `DAYS WITH 6"+`],
    [`${st.storms}`, "STORMS OF 3\"+"],
    isNum(st.pctN) ? [`${st.pctN}%`, "SNOWPACK VS NORMAL"] : null,
  ].filter(Boolean);
  small.forEach(([v, k], i) => {
    const sx = 60 + (i % 2) * 230, sy = 430 + Math.floor(i / 2) * 92;
    g.fillStyle = "#ffffff"; g.font = cond(700, 50); g.fillText(v, sx, sy);
    g.fillStyle = "#9fc2e4"; g.font = cond(600, 18); g.fillText(k, sx + 2, sy + 26);
  });
  g.fillStyle = "rgba(255,255,255,.7)"; g.font = `500 16px "Barlow", sans-serif`; g.textAlign = "right";
  g.fillText("tektitictooth66.github.io/steamboat-snow", W - 40, 44);
  g.fillText("Resort summit stake · NRCS SNOTEL Tower", W - 40, 66); g.textAlign = "left";
  return cv;
}

async function renderSeasonCard(ctx) {
  const el = $("season-card");
  if (!el || !ctx.daily.data || !ctx.daily.data.resort) { if (el) el.innerHTML = ""; return; }
  const cv = await drawSeasonCard(ctx);
  const url = cv.toDataURL("image/png");
  el.innerHTML = `<div class="sc-row"><img class="sc-img" src="${url}" alt="Season card: this season's snowfall, summit base, biggest day and powder days" width="1200" height="630">
    <div class="sc-btns"><button type="button" class="sc-share">Share the season card</button><a class="sc-dl" download="steamboat-season.png" href="${url}">Download image</a></div></div>`;
  const share = el.querySelector(".sc-share");
  share.onclick = async () => {
    try {
      const blob = await new Promise((res) => cv.toBlob(res, "image/png"));
      const file = new File([blob], "steamboat-season.png", { type: "image/png" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: "Steamboat this season", text: "Steamboat snow so far this season" });
      else el.querySelector(".sc-dl").click();
    } catch { /* cancelled */ }
  };
}

// ---------------------------------------------------------------------------
// Jump bar: the four chapters, with the one on screen marked
// ---------------------------------------------------------------------------
function setupJump() {
  const nav = $("jump");
  if (!nav || !("IntersectionObserver" in window)) return;
  const links = [...nav.querySelectorAll("a")];
  const mark = (id) => links.forEach((a) => { const on = a.getAttribute("href") === `#${id}`; a.classList.toggle("on", on); if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current"); });
  const seen = new Map();
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => seen.set(e.target.id, e.isIntersecting));
    const first = links.map((a) => a.getAttribute("href").slice(1)).find((id) => seen.get(id));
    if (first) mark(first);
  }, { rootMargin: "-56px 0px -55% 0px" });
  document.querySelectorAll(".chapter").forEach((c) => io.observe(c));
}

async function main(isRefresh = false, force = false) {
  const ctx = { om: {}, obs: {}, obsError: {}, daily: { data: null, status: "" }, hist: null, nwsGrid48: null };

  const omTasks = CONFIG.zones.map((z) =>
    fetchForecast(z, force).then((v) => { ctx.om[z.id] = v; }).catch((e) => console.warn("Forecast", z.id, e)));
  const obsTasks = CONFIG.zones.filter((z) => z.nwsStation).map((z) =>
    nwsLatestObs(z.nwsStation.id).then((v) => { ctx.obs[z.id] = v; })
      .catch((e) => { ctx.obsError[z.id] = true; console.warn("NWS obs", z.id, e); }));
  ctx.blend = {};
  const ensTask = fetchEnsemble(force)
    .then((h) => { ctx.ens = Object.fromEntries(CONFIG.weekZones.map((id) => [id, ensembleRuns(h, CONFIG.zones.find((z) => z.id === id))])); })
    .catch((e) => console.warn("Ensemble", e));
  const dailyTask = loadDaily().then((v) => { ctx.daily = v; });
  liveTry = Date.now();
  const sample = new URLSearchParams(location.search).has("sample");
  const resortTask = sample ? null : fetchLiveResort().then((v) => { ctx.live = v; }).catch((e) => console.warn("Resort feed", e));
  const histTask = loadHistory().then((v) => { ctx.hist = v; });
  const alertsTask = nwsAlerts().then(renderAlerts).catch((e) => console.warn("NWS alerts", e));
  const pointTask = nwsPoint(CONFIG.nwsPoint.lat, CONFIG.nwsPoint.lon);
  const textTask = pointTask.then(nwsForecastText).then((p) => { ctx.nwsPeriods = p; renderNwsText(p); })
    .catch((e) => { console.warn("NWS forecast", e); renderNwsText(null, e); });
  const gridTask = pointTask.then(nwsGridSnow48).then((v) => { ctx.nwsGrid48 = v; })
    .catch((e) => console.warn("NWS grid", e));

  if (!isRefresh) {
    setupTheme();
    setupRefresh();
    setupJump();
    renderCam();
    renderHero(ctx);
  }
  await Promise.all([dailyTask, histTask, resortTask]);
  applyLiveResort(ctx);
  liveCtx = ctx;
  $("sample-banner").hidden = !ctx.daily.sample;
  renderReport(ctx);
  renderLifts(ctx);
  renderSeason(ctx);
  renderLayers(ctx);
  await Promise.all([...omTasks, ...obsTasks, ensTask]);
  for (const id of Object.keys(ctx.ens || {})) {
    const now = ctx.om[id] ? ctx.om[id].current.time : new Date().toLocaleString("sv-SE", { timeZone: CONFIG.tz }).replace(" ", "T");
    try { ctx.blend[id] = blend(ctx.ens[id], now); if (ctx.om[id]) applyBlend(ctx.om[id], ctx.blend[id]); } catch (e) { console.warn("Blend", id, e); }
  }
  if (!Object.keys(ctx.blend).length) ctx.blend = null;
  renderPowder(ctx);
  renderNow(ctx);
  renderMeter(ctx);
  renderOdds(ctx);
  renderHourly(ctx);
  renderStormTracker(ctx);
  renderCrowd(ctx);
  renderVerdict(ctx);
  renderCountdown(ctx);
  renderSnowpack(ctx);
  renderLadder(ctx);
  renderWindRisk(ctx);
  renderWeek(ctx);
  renderHero(ctx);
  renderSeasonCard(ctx).catch((e) => console.warn("Season card", e));
  {
    const sc = ctx.om.summit && ctx.om.summit.current;
    setSnowFx(!!(sc && (sc.snowfall > 0 || isSnowCode(sc.weather_code))), (powderScore(ctx) || {}).score >= 7);
  }

  await gridTask;
  renderStorm(ctx);
  await Promise.all([alertsTask, textTask]);

  renderUpdated(ctx);
}

main();
