/* Steamboat Snow Report
 * Live in the browser: Open-Meteo (modeled, per elevation zone) and NWS (alerts, forecast, observations).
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
      lat: 40.4531, lon: -106.7713, elevFt: 9029, resortKey: "mid_mountain",
    },
    {
      id: "summit", name: "Summit", where: "Resort summit snow stake, Storm Peak area",
      lat: 40.4487, lon: -106.7469, elevFt: 10315, resortKey: "summit",
      nwsStation: { id: "STORM", name: "Storm Peak Laboratory", elevFt: 10531 },
    },
    {
      id: "buffalo_pass", name: "Buffalo Pass", where: "Tower SNOTEL (backcountry)",
      lat: 40.5374, lon: -106.6768, elevFt: 10610, snotelZone: "buffalo_pass",
    },
    {
      id: "rabbit_ears", name: "Rabbit Ears Pass", where: "Rabbit Ears SNOTEL (backcountry)",
      lat: 40.3678, lon: -106.7404, elevFt: 9390, snotelZone: "rabbit_ears",
    },
  ],
  weekZones: ["summit", "base"],
  links: {
    resortReport: "https://www.steamboat.com/the-mountain/mountain-report",
    resortCams: "https://www.steamboat.com/the-mountain/live-cams",
  },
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
      const res = await fetch(url, { headers, signal: ctrl.signal, cache });
      if (res.status === 404) { const e = new Error("not found"); e.status = 404; throw e; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (err.status === 404 || attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, 5000));
    } finally {
      clearTimeout(t);
    }
  }
}

// WMO weather codes used by Open-Meteo.
const WMO = {
  0: ["Clear", "☀️"], 1: ["Mostly clear", "🌤️"], 2: ["Partly cloudy", "⛅"], 3: ["Overcast", "☁️"],
  45: ["Fog", "🌫️"], 48: ["Freezing fog", "🌫️"],
  51: ["Light drizzle", "🌦️"], 53: ["Drizzle", "🌦️"], 55: ["Heavy drizzle", "🌧️"],
  56: ["Freezing drizzle", "🌧️"], 57: ["Freezing drizzle", "🌧️"],
  61: ["Light rain", "🌦️"], 63: ["Rain", "🌧️"], 65: ["Heavy rain", "🌧️"],
  66: ["Freezing rain", "🌧️"], 67: ["Freezing rain", "🌧️"],
  71: ["Light snow", "🌨️"], 73: ["Snow", "🌨️"], 75: ["Heavy snow", "❄️"], 77: ["Snow grains", "🌨️"],
  80: ["Rain showers", "🌦️"], 81: ["Rain showers", "🌧️"], 82: ["Heavy showers", "🌧️"],
  85: ["Snow showers", "🌨️"], 86: ["Heavy snow showers", "❄️"],
  95: ["Thunderstorm", "⛈️"], 96: ["Thunderstorm, hail", "⛈️"], 99: ["Thunderstorm, hail", "⛈️"],
};
const wmo = (code) => WMO[code] || ["–", "·"];

// ---------------------------------------------------------------------------
// Open-Meteo (modeled), one request per zone at that zone's elevation
// ---------------------------------------------------------------------------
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
    forecast_days: "7",
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,snowfall,cloud_cover",
    hourly: "temperature_2m,snowfall,snow_depth,freezing_level_height,wind_gusts_10m,weather_code",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,precipitation_sum,wind_gusts_10m_max",
  });
  const d = await getJSON(`https://api.open-meteo.com/v1/forecast?${p}`);
  return summarizeOpenMeteo(d);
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

function summarizeOpenMeteo(d) {
  const h = d.hourly, hu = d.hourly_units || {};
  const hourKey = d.current.time.slice(0, 13) + ":00";
  let idx = h.time.indexOf(hourKey);
  if (idx < 0) idx = h.time.length - 1;
  const fl = h.freezing_level_height.slice(idx, idx + 48).map((v) => toFeet(v, hu.freezing_level_height));
  return {
    current: d.current,
    past24: sumRange(h.snowfall, idx - 23, idx + 1),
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
    freezeMin48: Math.min(...fl.filter(isNum)),
    freezeMax48: Math.max(...fl.filter(isNum)),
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
  return d.properties.periods.slice(0, 4);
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

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function tag(kind) {
  return `<span class="tag ${kind}">${kind === "measured" ? "Measured" : "Modeled"}</span>`;
}

function stat(v, k) {
  return `<div class="stat"><div class="v">${v}</div><div class="k">${esc(k)}</div></div>`;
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
      <summary>⚠️ ${esc(a.event)}${until ? ` until ${esc(fmtTime(until))}` : ""}</summary>
      <div class="alert-body">${esc(a.headline || "")}\n\n${esc(a.description || "")}${a.instruction ? `\n\n${esc(a.instruction)}` : ""}</div>
    </details>`;
  }).join("");
}

function renderSummary(daily) {
  const s = daily.data && daily.data.summary;
  if (!s || !s.text) { $("summary").hidden = true; return; }
  $("summary").hidden = false;
  $("summary-text").textContent = s.text;
  $("summary-meta").textContent = `Resort report, updated ${fmtTime(daily.data.generated_at)}`;
}

function measuredBlock(zone, ctx) {
  const d = ctx.daily.data;
  const parts = [];

  if (zone.resortKey) {
    const r = d && d.resort && d.resort[zone.resortKey];
    if (r) {
      parts.push(`<div class="block">
        <div class="block-head">${tag("measured")}<span class="block-src">Resort snow stake · ${esc(fmtTime(d.resort.reported_at))}${d.resort.stale ? " · OLD: resort feed was down" : ""}</span></div>
        <div class="stats">${stat(fmtIn(r.new_24h_in, 0), "24 hr")}${stat(fmtIn(r.new_48h_in, 0), "48 hr")}${stat(fmtIn(r.base_depth_in, 0), "base depth")}</div>
        ${isNum(r.season_total_in) ? `<div class="block-src" style="margin-top:4px">Season total ${fmtIn(r.season_total_in, 0)}</div>` : ""}
      </div>`);
    } else {
      parts.push(`<div class="block"><div class="block-head">${tag("measured")}<span class="block-src">Resort snow stake</span></div>
        <div class="empty">${esc(ctx.daily.status || "Resort reading not available.")}</div></div>`);
    }
  }

  if (zone.snotelZone) {
    const s = d && Array.isArray(d.snotel) && d.snotel.find((x) => x.zone === zone.snotelZone);
    if (s) {
      parts.push(`<div class="block">
        <div class="block-head">${tag("measured")}<span class="block-src">SNOTEL ${esc(s.name)} (${esc(s.id)}), ${fmtNum(s.elevation_ft)} ft · ${esc(s.observed_date || "")}${s.stale ? " · OLD: SNOTEL was down" : ""}</span></div>
        <div class="stats">${stat(fmtIn(s.snow_depth_change_24h_in, 0), "24 hr depth Δ")}${stat(fmtIn(s.snow_depth_in, 0), "snow depth")}${stat(fmtIn(s.swe_in, 1), "water equiv.")}</div>
      </div>`);
    } else {
      parts.push(`<div class="block"><div class="block-head">${tag("measured")}<span class="block-src">SNOTEL</span></div>
        <div class="empty">${esc(ctx.daily.status || "SNOTEL reading not available.")}</div></div>`);
    }
  }

  if (zone.nwsStation) {
    const o = ctx.obs[zone.id];
    const st = zone.nwsStation;
    if (o && (isNum(o.tempF) || isNum(o.windMph))) {
      const wind = isNum(o.windMph) ? `${Math.round(o.windMph)}${isNum(o.gustMph) ? `–${Math.round(o.gustMph)}` : ""}` : "–";
      parts.push(`<div class="block">
        <div class="block-head">${tag("measured")}<span class="block-src">NWS obs · ${esc(st.name)}, ${fmtNum(st.elevFt)} ft · ${esc(fmtTime(o.time))}</span></div>
        <div class="stats">${stat(fmtF(o.tempF), "temp")}${stat(wind, "wind mph")}${stat(esc(o.text || "–"), "sky")}</div>
      </div>`);
    } else {
      parts.push(`<div class="block"><div class="block-head">${tag("measured")}<span class="block-src">NWS obs · ${esc(st.name)}</span></div>
        <div class="empty">${ctx.obsError[zone.id] ? "Observation unavailable right now." : "No recent observation."}</div></div>`);
    }
  }

  if (!parts.length) {
    parts.push(`<div class="block"><div class="empty">No measuring station at this spot. Modeled numbers only.</div></div>`);
  }
  return parts.join("");
}

function modeledBlock(om) {
  return `<div class="block">
    <div class="block-head">${tag("modeled")}<span class="block-src">Open-Meteo at this elevation</span></div>
    <div class="stats">${stat(fmtIn(om.past24), "last 24 hr")}${stat(fmtIn(om.next24), "next 24 hr")}${stat(fmtIn(om.next72), "next 72 hr")}</div>
  </div>`;
}

function renderZones(ctx) {
  const flags = (ctx.daily.data && ctx.daily.data.cross_check && ctx.daily.data.cross_check.flags) || [];
  $("zones").innerHTML = CONFIG.zones.map((z) => {
    const om = ctx.om[z.id];
    let nowHtml;
    if (om) {
      const c = om.current;
      const [desc, icon] = wmo(c.weather_code);
      nowHtml = `<div class="now">
        <div class="icon" aria-hidden="true">${icon}</div>
        <div><div class="temp">${fmtF(c.temperature_2m)}</div>
        <div class="desc">${esc(desc)} · feels ${fmtF(c.apparent_temperature)} · wind ${compass(c.wind_direction_10m)} ${fmtMph(c.wind_speed_10m)}, gusts ${fmtMph(c.wind_gusts_10m)}</div></div>
        <div style="margin-left:auto">${tag("modeled")}</div>
      </div>`;
    } else {
      nowHtml = `<div class="empty">Forecast unavailable right now.</div>`;
    }
    const zf = flags.filter((f) => f.zone === z.id);
    return `<article class="card zone" id="zone-${z.id}">
      <div>
        <div class="zone-head"><h3>${esc(z.name)}</h3><span class="elev">${fmtNum(z.elevFt)} ft</span></div>
        <div class="zone-where">${esc(z.where)}</div>
      </div>
      ${nowHtml}
      ${measuredBlock(z, ctx)}
      ${om ? modeledBlock(om) : ""}
      ${zf.map((f) => `<div class="flag">⚑ ${esc(f.message)}</div>`).join("")}
    </article>`;
  }).join("");
}

function renderGap(ctx) {
  const rows = CONFIG.zones.filter((z) => ctx.om[z.id]).slice().sort((a, b) => a.elevFt - b.elevFt);
  if (!rows.length) { $("gap").innerHTML = `<div class="empty">Forecast unavailable right now.</div>`; return; }
  const max = Math.max(1, ...rows.map((z) => ctx.om[z.id].next72));
  $("gap").innerHTML = rows.map((z) => {
    const v = ctx.om[z.id].next72;
    return `<div class="gap-row">
      <div class="label">${esc(z.name)}<small>${fmtNum(z.elevFt)} ft</small></div>
      <div class="gap-track" role="img" aria-label="${esc(z.name)}: ${roundIn(v, 1)} inches"><div class="gap-bar" style="width:${(v / max) * 100}%"></div></div>
      <div class="val">${fmtIn(v)}</div>
    </div>`;
  }).join("");
}

function renderWeek(ctx) {
  const html = CONFIG.weekZones.map((id) => {
    const z = CONFIG.zones.find((x) => x.id === id);
    const om = ctx.om[id];
    if (!om) return `<div class="week-zone"><h3>${esc(z.name)}</h3><div class="empty">Forecast unavailable.</div></div>`;
    const d = om.daily;
    const start = Math.max(0, om.todayIndex);
    const days = d.time.slice(start, start + 7).map((t, k) => {
      const i = start + k;
      const date = new Date(`${t}T12:00:00`);
      const name = k === 0 ? "Today" : date.toLocaleDateString("en-US", { weekday: "short" });
      const [desc, icon] = wmo(d.weather_code[i]);
      const snow = d.snowfall_sum[i];
      return `<div class="day" title="${esc(desc)}">
        <div class="dname">${name}</div>
        <div class="dicon" aria-label="${esc(desc)}">${icon}</div>
        <div class="dsnow ${snow > 0.05 ? "" : "zero"}">${snow > 0.05 ? fmtIn(snow) : "0\""}</div>
        <div class="dtemps">${fmtF(d.temperature_2m_max[i])} / ${fmtF(d.temperature_2m_min[i])}</div>
      </div>`;
    }).join("");
    return `<div class="week-zone"><h3>${esc(z.name)} · ${fmtNum(z.elevFt)} ft</h3><div class="days">${days}</div></div>`;
  }).join("");
  $("week").innerHTML = html;
}

function renderNwsText(periods, err) {
  if (err || !periods) { $("nws-text").innerHTML = `<p class="empty">NWS forecast unavailable right now.</p>`; return; }
  $("nws-text").innerHTML = periods.map((p) => `<div class="nws-period">
      <h3>${esc(p.name)}</h3><p>${esc(p.detailedForecast)}</p>
    </div>`).join("");
}

function freezeNote(om) {
  const townFt = CONFIG.zones[0].elevFt;
  if (isNum(om.freezeMax48) && om.freezeMax48 < townFt) {
    return "Below town elevation for the next 48 hr, so it stays below freezing everywhere and any precipitation falls as snow.";
  }
  return `Next 48 hr: ${fmtFt(om.freezeMin48)} to ${fmtFt(om.freezeMax48)}. Above this height, precipitation falls as snow.`;
}

function renderStorm(ctx) {
  const summit = ctx.om.summit, town = ctx.om.town;
  const tiles = [];
  if (summit) {
    const g = summit.gustMax48;
    const hold = isNum(g) && g >= 40;
    tiles.push(`<div class="tile">
      <div class="k">Peak summit gust, next 48 hr ${tag("modeled")}</div>
      <div class="v">${fmtMph(g)}</div>
      <div class="d">${summit.gustMax48Time ? `Around ${esc(fmtLocal(summit.gustMax48Time))}. ` : ""}${hold ? "Upper lifts may go on wind hold." : "Below typical wind-hold levels (~40 mph)."}</div>
    </div>`);
    tiles.push(`<div class="tile">
      <div class="k">Freezing level ${tag("modeled")}</div>
      <div class="v">${fmtFt(summit.freezeNowFt)}</div>
      <div class="d">${freezeNote(summit)}</div>
    </div>`);
  }
  const g = ctx.nwsGrid48;
  tiles.push(`<div class="tile">
    <div class="k">Town snowfall, next 48 hr: two models ${tag("modeled")}</div>
    <div class="v">${town ? fmtIn(town.next48) : "–"} <span class="muted" style="font-size:.9rem;font-weight:400">Open-Meteo</span></div>
    <div class="v">${isNum(g) ? fmtIn(g) : "–"} <span class="muted" style="font-size:.9rem;font-weight:400">NWS</span></div>
    <div class="d">${isNum(g) ? "When the two disagree, the forecast is less certain." : "NWS snowfall grid unavailable right now."}</div>
  </div>`);
  $("storm").innerHTML = tiles.join("");
}

function renderResort(daily) {
  const d = daily.data, r = d && d.resort;
  const links = `<p class="links"><a href="${CONFIG.links.resortReport}" rel="noopener">Official mountain report</a> · <a href="${CONFIG.links.resortCams}" rel="noopener">Resort webcams</a></p>`;
  if (!r) {
    $("resort-meta").textContent = "";
    $("resort").innerHTML = `<div class="empty">${esc(daily.status || "Resort status not available.")}</div>${links}`;
    return;
  }
  $("resort-meta").innerHTML = `${tag("measured")} Reported ${esc(fmtTime(r.reported_at))}${r.stale ? " (old, feed was down)" : ""}`;
  const frac = (a, b) => (isNum(a) ? `${a}${isNum(b) ? ` / ${b}` : ""}` : "–");
  $("resort").innerHTML = `<div class="kv">
      <div class="tile"><div class="v">${frac(r.lifts_open, r.lifts_total)}</div><div class="k">Lifts open</div></div>
      <div class="tile"><div class="v">${frac(r.trails_open, r.trails_total)}</div><div class="k">Trails open</div></div>
    </div>
    ${r.comment ? `<p class="note">“${esc(r.comment)}”</p>` : ""}
    ${links}`;
}

function renderCam(daily) {
  const cams = (daily.data && Array.isArray(daily.data.webcam_stakes)) ? daily.data.webcam_stakes : [];
  const link = `<p class="links"><a href="${CONFIG.links.resortCams}" rel="noopener">See the resort's snow cams yourself</a></p>`;
  const explain = `<p class="note">Automatic reading of the resort's two snow stake cams isn't running yet. Open the cams yourself to see the stakes.</p>`;
  if (!cams.length) {
    $("cam").innerHTML = `<div class="empty">${esc(daily.status || "No webcam check today.")}</div>${explain}${link}`;
    return;
  }
  $("cam").innerHTML = cams.map((w) => {
    const status = ["accepted", "flagged", "skipped"].includes(w.status) ? w.status : "skipped";
    const src = w.source === "opensnow" ? " · via OpenSnow (resort cam unavailable)" : "";
    return `<div class="cam-row">
      <h3>${esc(w.cam_name || "Snow stake cam")}${isNum(w.elevation_ft) ? ` · ${fmtNum(w.elevation_ft)} ft` : ""}</h3>
      <div class="block-src">${esc(w.window || "")}${w.frame_time ? ` · frame ${esc(fmtTime(w.frame_time))}` : ""}${esc(src)}</div>
      <div class="kv">
        <div class="tile"><div class="v">${status === "skipped" ? "–" : fmtIn(w.reading_in, 0)}</div><div class="k">Stake reading</div></div>
        <div class="tile"><div class="v">${esc(w.confidence || "–")}</div><div class="k">Read confidence</div></div>
        <div class="tile"><div class="v status-${status}">${esc(status)}</div><div class="k">Status</div></div>
      </div>
      ${w.note ? `<p class="note">${esc(w.note)}</p>` : ""}
    </div>`;
  }).join("") + explain + link;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const ctx = { om: {}, obs: {}, obsError: {}, daily: { data: null, status: "" }, nwsGrid48: null };

  const omTasks = CONFIG.zones.map((z) =>
    fetchOpenMeteo(z).then((v) => { ctx.om[z.id] = v; }).catch((e) => console.warn("Open-Meteo", z.id, e))
  );
  const obsTasks = CONFIG.zones.filter((z) => z.nwsStation).map((z) =>
    nwsLatestObs(z.nwsStation.id).then((v) => { ctx.obs[z.id] = v; })
      .catch((e) => { ctx.obsError[z.id] = true; console.warn("NWS obs", z.id, e); })
  );
  const dailyTask = loadDaily().then((v) => { ctx.daily = v; });
  const alertsTask = nwsAlerts().then(renderAlerts).catch((e) => console.warn("NWS alerts", e));
  const pointTask = nwsPoint(CONFIG.nwsPoint.lat, CONFIG.nwsPoint.lon);
  const textTask = pointTask.then(nwsForecastText).then((p) => renderNwsText(p))
    .catch((e) => { console.warn("NWS forecast", e); renderNwsText(null, e); });
  const gridTask = pointTask.then(nwsGridSnow48).then((v) => { ctx.nwsGrid48 = v; })
    .catch((e) => console.warn("NWS grid", e));

  await Promise.all([...omTasks, ...obsTasks, dailyTask]);
  $("sample-banner").hidden = !ctx.daily.sample;
  renderSummary(ctx.daily);
  renderZones(ctx);
  renderGap(ctx);
  renderWeek(ctx);
  renderResort(ctx.daily);
  renderCam(ctx.daily);

  await gridTask;
  renderStorm(ctx);
  await Promise.all([alertsTask, textTask]);

  const failed = CONFIG.zones.filter((z) => !ctx.om[z.id]).length;
  $("updated").textContent = `Updated ${new Date().toLocaleTimeString("en-US", { timeZone: CONFIG.tz, hour: "numeric", minute: "2-digit" })} MT${failed ? ` · ${failed} zone forecast${failed > 1 ? "s" : ""} unavailable` : ""}`;
}

main();
