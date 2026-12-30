import L from "leaflet";
import leafletCss from "leaflet/dist/leaflet.css";
import { PICKER_PREVIEW } from "./picker-preview.js";

const VERSION = typeof __VERSION__ !== "undefined" ? __VERSION__ : "dev";

const DEFAULTS = {
  latitude: null, // null = use the Home Assistant home location (hass.config)
  longitude: null,
  location: null, // { latitude, longitude } as written by the visual editor's location picker
  zoom: 10,
  height: 450,
  dark: false,
  tomtom_key: "",
  show_flow: true,
  show_incidents: true,
  flow_style: null, // auto: relative0 / relative0-dark
  incidents_style: null, // auto: s0 / s0-dark
  show_radar: true,
  radar_source: "nowcoast", // nowcoast | nexrad | rainviewer | auto
  radar_detail_source: "nexrad", // zoomed-in source when radar_source is auto
  radar_smoothing: false,
  radar_hours: 3,
  radar_step_minutes: 10,
  radar_opacity: 0.6,
  forecast_button: false,
  forecast_hours: 18,
  forecast_step_minutes: 15,
  frame_ms: 600,
  show_home_marker: true,
  home_entity: "zone.home",
  autoplay: true,
  full_height: true,
  traffic_refresh_minutes: 5,
  radar_refresh_minutes: 5,
  show_people: true,
  entities: null, // null = every person with GPS + every device_tracker with GPS not owned by a person
  show_zones: false,
  show_quakes: true,
  quake_min_magnitude: 2.5,
  quake_units: "imperial", // imperial (mi) | metric (km)
  quake_radius: null, // in quake_units; null = worldwide (measured from home)
  quake_radius_km: null, // legacy (0.3.0)
  people: null, // { "person.x": { name: "...", image: "<url>" | <media selector value> } }
  quake_refresh_minutes: 5,
  base_url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  base_attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  base_max_zoom: 19, // tile.openstreetmap.org serves z0-19 (z20 returns HTTP 400, checked 2026-10-10)
};

const FLOW_STYLES = ["absolute", "relative", "relative0", "relative0-dark", "relative-delay", "reduced-sensitivity"];
const INC_STYLES = ["s0", "s0-dark", "s1", "s2", "s3", "night"];
const NEXRAD_WMS = "https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q-t.cgi";
const NOWCOAST_WMS = "https://nowcoast.noaa.gov/geoserver/observations/weather_radar/ows";
const NOWCOAST_LAYER = "conus_base_reflectivity_mosaic";
const NOWCOAST_CAPS = "https://nowcoast.noaa.gov/geoserver/observations/weather_radar/conus_base_reflectivity_mosaic/ows?SERVICE=WMS&REQUEST=GetCapabilities&VERSION=1.3.0";
// Hours of history each source actually serves (checked 2026-10-10): nowCOAST capabilities list ~8 h;
// IEM NEXRAD n0q-t serves archive (days), capped at 24 h here; RainViewer public API = 2 h (13 frames).
const SOURCE_MAX_HOURS = { nowcoast: 8, nexrad: 24, rainviewer: 2 };
const RV_API = "https://api.rainviewer.com/public/weather-maps.json";
// RainViewer radar tiles stop at zoom 7 (weather-maps API, checked 2026-11-13).
// Zoom 8 is the first level that would upscale them, so automatic mode switches here.
const RADAR_AUTO_ZOOM = 8;
const RADAR_ATTR = {
  rainviewer: 'Weather data by <a href="https://www.rainviewer.com">RainViewer</a>',
  nowcoast: 'Radar: <a href="https://nowcoast.noaa.gov/">NOAA nowCOAST</a>',
  nexrad: 'NEXRAD radar: <a href="https://mesonet.agron.iastate.edu/">Iowa Environmental Mesonet</a>',
};
// South, north, west, east. nowCOAST's layer is the CONUS mosaic. Iowa n0q also
// composites Alaska, Hawaii, Puerto Rico and Guam. Boxes reach about one radar past the sites.
const RADAR_COVERAGE = {
  nowcoast: [[22, 51, -128, -66]],
  nexrad: [
    [22, 52, -130, -60],
    [51, 72, -180, -129],
    [51, 72, 170, 180],
    [17, 24, -162, -154],
    [16.5, 20, -68.5, -64],
    [12.5, 15, 144, 146],
  ],
};
function radarCovers(source, lat, lon) {
  if (typeof lat !== "number" || typeof lon !== "number") return false;
  return (RADAR_COVERAGE[source] || []).some(([south, north, west, east]) => lat >= south && lat <= north && lon >= west && lon <= east);
}
// Leaflet fades each tile in over 200ms, which leaves a hole if the old radar is removed on load.
// Draw radar tiles at full opacity on the next frame instead.
function sharpRadarLayer(layer) {
  layer._updateOpacity = function () {
    if (!this._map) return;
    L.DomUtil.setOpacity(this._container, this.options.opacity);
    let prune = false;
    for (const key in this._tiles) {
      const tile = this._tiles[key];
      if (!tile.current || !tile.loaded) continue;
      L.DomUtil.setOpacity(tile.el, 1);
      if (tile.active) prune = true;
      else this._onOpaqueTile(tile);
      tile.active = true;
    }
    if (prune && !this._noPrune) this._pruneTiles();
  };
  return layer;
}

function fail(msg) { throw new Error(`map-overlay-card: ${msg}`); }
function num(cfg, k, min, max) {
  const v = cfg[k];
  if (typeof v !== "number" || Number.isNaN(v)) fail(`'${k}' must be a number (got ${JSON.stringify(v)})`);
  if (v < min || v > max) fail(`'${k}' must be between ${min} and ${max} (got ${v})`);
}
function bool(cfg, k) { if (typeof cfg[k] !== "boolean") fail(`'${k}' must be true or false`); }

export function validateConfig(input) {
  if (!input || typeof input !== "object") fail("invalid configuration");
  const known = new Set([...Object.keys(DEFAULTS), "type", "view_layout", "grid_options", "visibility", "layout_options"]);
  for (const k of Object.keys(input)) if (!known.has(k)) fail(`unknown option '${k}'`);
  const c = { ...DEFAULTS, ...input };
  if (typeof c.height === "string" && /^\d+(px|vh)?$/.test(c.height)) c.height = c.height;
  else num(c, "height", 150, 3000);
  if (c.location != null) {
    if (typeof c.location !== "object") fail("'location' must have latitude and longitude");
    c.latitude = c.location.latitude; c.longitude = c.location.longitude;
  }
  if (c.latitude != null || c.longitude != null) { num(c, "latitude", -90, 90); num(c, "longitude", -180, 180); }
  num(c, "zoom", 1, 19);
  num(c, "quake_min_magnitude", -1, 10);
  if (!["imperial", "metric"].includes(c.quake_units)) fail("'quake_units' must be 'imperial' or 'metric'");
  if (c.quake_radius != null) num(c, "quake_radius", 1, 20040);
  if (c.quake_radius_km != null) num(c, "quake_radius_km", 1, 20040);
  if (c.people != null && (typeof c.people !== "object" || Array.isArray(c.people))) fail("'people' must map entity ids to { name, image }");
  num(c, "quake_refresh_minutes", 0, 1440);
  c.quake_refresh_minutes = Math.min(60, Math.max(1, c.quake_refresh_minutes)); // USGS feeds regenerate every 60 s
  num(c, "traffic_refresh_minutes", 1, 60); num(c, "radar_refresh_minutes", 2, 60);
  if (c.entities != null) {
    if (!Array.isArray(c.entities)) fail("'entities' must be a list of person/device_tracker entity ids");
    c.entities = c.entities.map((e) => (typeof e === "string" ? e : e?.entity));
    for (const e of c.entities) if (typeof e !== "string" || !/^(person|device_tracker)\./.test(e)) fail(`'entities': '${e}' is not a person or device_tracker entity`);
    if (!c.entities.length) c.entities = null;
  }
  num(c, "radar_hours", 0.5, 24); num(c, "radar_step_minutes", 2, 120);
  if (!["nowcoast", "nexrad"].includes(c.radar_detail_source)) fail("'radar_detail_source' must be 'nowcoast' or 'nexrad'");
  if (c.radar_source === "nexrad" && c.radar_step_minutes % 5) fail("'radar_step_minutes' must be a multiple of 5 for radar_source nexrad");
  if (c.radar_source === "auto" && c.radar_detail_source === "nexrad" && c.radar_step_minutes % 5) fail("'radar_step_minutes' must be a multiple of 5 when automatic radar uses NEXRAD");
  bool(c, "forecast_button");
  num(c, "forecast_hours", 1, 18);
  if (!FORECAST_STEPS.includes(c.forecast_step_minutes)) fail("'forecast_step_minutes' must be 15, 30 or 60");
  num(c, "radar_opacity", 0, 1); num(c, "frame_ms", 100, 5000);
  for (const k of ["show_quakes", "full_height", "show_people", "show_zones", "radar_smoothing", "dark", "show_flow", "show_incidents", "show_radar", "show_home_marker", "autoplay"]) bool(c, k);
  if (typeof c.tomtom_key !== "string") fail("'tomtom_key' must be a string");
  if (!["nowcoast", "nexrad", "rainviewer", "auto"].includes(c.radar_source)) fail("'radar_source' must be 'nowcoast', 'nexrad', 'rainviewer' or 'auto'");
  if (c.flow_style != null && !FLOW_STYLES.includes(c.flow_style)) fail(`'flow_style' must be one of ${FLOW_STYLES.join(", ")}`);
  if (c.incidents_style != null && !INC_STYLES.includes(c.incidents_style)) fail(`'incidents_style' must be one of ${INC_STYLES.join(", ")}`);
  if (typeof c.base_url !== "string" || !/^https:\/\/.+\{z\}.+\{x\}.+\{y\}/.test(c.base_url)) fail("'base_url' must be an https tile URL containing {z}, {x} and {y}");
  if (typeof c.base_attribution !== "string") fail("'base_attribution' must be a string");
  num(c, "base_max_zoom", 1, 22);
  if (c.zoom > c.base_max_zoom) fail(`'zoom' must be at most ${c.base_max_zoom} (highest zoom the base map serves)`);
  if (c.home_entity && typeof c.home_entity !== "string") fail("'home_entity' must be an entity id");
  return c;
}

const CARD_CSS = `
:host { display:block; }
ha-card { overflow:hidden; position:relative; }
/* Own stacking context so Leaflet's z-indexes (400-1000) never rise above HA's edit-mode overlay. */
.wrap { position:relative; width:100%; isolation:isolate; z-index:0; }
/* Sections view: HA sizes the grid cell; fill it instead of using the px height. */
:host([layout=grid]) { height:100%; }
:host([layout=grid]) ha-card { height:100%; }
:host([layout=grid]) .wrap { height:100% !important; min-height:var(--moc-grid-h, 0px); }
/* Sections "Auto height": the cell has no fixed height, so use the configured height. */
:host([layout=grid]) .wrap.auto { height:var(--moc-h) !important; }
.map { position:absolute !important; top:0; left:0; width:100%; height:100%; touch-action:none; background:#ddd; }
.map.dark { background:#222; }
.map.dark .base-tiles { filter: invert(1) hue-rotate(180deg) brightness(.9) contrast(.9); }
.panel { position:absolute; z-index:1000; left:8px; bottom:22px; right:8px; display:flex; flex-wrap:wrap; gap:6px; align-items:center;
  background:rgba(255,255,255,.88); color:#111; border-radius:10px; padding:6px 8px; font:14px/1.2 system-ui,sans-serif; box-shadow:0 1px 4px rgba(0,0,0,.3); -webkit-font-smoothing:antialiased; }
.wrap.docked .panel { left:0; right:0; bottom:0; border-radius:0; padding:7px 12px; box-shadow:0 -1px 4px rgba(0,0,0,.3); }
.wrap.docked .leaflet-bottom { bottom:var(--moc-bar-h, 40px); }
.panel select { font:inherit; }
.panel > *, .radarctl > * { flex:none; }
.panel button.play { width:36px; padding-left:0; padding-right:0; text-align:center; }
.dark .panel, .panel.dark { background:rgba(30,30,30,.88); color:#eee; }
.panel button { font:inherit; border:1px solid #888; background:transparent; color:inherit; border-radius:6px; padding:3px 8px; cursor:pointer; }
.panel button.on { background:#2a7de1; color:#fff; border-color:#2a7de1; }
.panel label { display:flex; align-items:center; gap:4px; }
.panel input[type=range] { width:80px; }
.time { display:inline-grid; flex:none; font-weight:600; font-variant-numeric:tabular-nums; font-feature-settings:"tnum" 1; white-space:pre; }
.time > span { grid-area:1 / 1; }
.sizer { visibility:hidden; height:0; overflow:hidden; user-select:none; }
.note { position:absolute; z-index:1000; top:8px; left:50px; right:8px; background:rgba(255,235,160,.95); color:#222; padding:4px 8px;
  border-radius:6px; font:12px system-ui,sans-serif; }
.recenter { position:absolute; z-index:1000; top:80px; left:10px; width:34px; height:34px; border-radius:4px; border:2px solid rgba(0,0,0,.2);
  background:#fff; cursor:pointer; font-size:18px; line-height:28px; text-align:center; color:#333; padding:0; }
.radar-smooth { filter: blur(2px); }
/* People: pill = avatar (picture or initials) on the left, friendly name on the right. Fixed light colors: readable on light and dark maps. */
.person { width:auto !important; height:auto !important; margin:0 !important; background:none; border:0; }
.person .pill { position:absolute; left:-23px; top:-23px; }
.pill { display:flex; align-items:center; gap:8px; height:46px; box-sizing:border-box; padding:0 14px 0 1px; border-radius:23px; background:#fff; color:#222;
  border:2px solid var(--primary-color,#03a9f4); box-shadow:0 1px 5px rgba(0,0,0,.5); cursor:pointer; white-space:nowrap; }
.pill .av { flex:none; width:40px; height:40px; border-radius:50%; background:#e0e0e0; display:flex; align-items:center;
  justify-content:center; font:600 15px system-ui,sans-serif; color:#333; }
.pill .av { position:relative; overflow:hidden; }
.pill .av img { position:absolute; inset:0; width:40px; height:40px; object-fit:cover; border-radius:50%; image-rendering:auto; }
.pill .nm { font:600 15px/1 system-ui,sans-serif; max-width:170px; overflow:hidden; text-overflow:ellipsis; }
.people-group { width:auto !important; height:auto !important; background:none; border:0; }
.people-group .bubble { position:absolute; left:0; bottom:10px; transform:translateX(-50%); display:flex; flex-direction:column; gap:4px; padding:5px;
  background:#fff; border:1px solid rgba(0,0,0,.25); border-radius:27px; box-shadow:0 0 0 2px rgba(255,255,255,.55), 0 1px 6px rgba(0,0,0,.6); }
.people-group .bubble::after { content:""; position:absolute; left:50%; bottom:-8px; margin-left:-8px; border:8px solid transparent; border-bottom:0;
  border-top-color:#fff; }
.people-group .pill { box-shadow:none; }
.radarctl { display:contents; }
.quake span { display:flex; align-items:center; justify-content:center; width:100%; height:100%; border-radius:50%; box-sizing:border-box;
  border:2px solid #fff; box-shadow:0 0 0 1px rgba(0,0,0,.55), 0 1px 4px rgba(0,0,0,.5); font-weight:700; font-family:system-ui,sans-serif; cursor:pointer; }
.qpop { font:13px/1.35 system-ui,sans-serif; color:#222; }
.qpop table { border-collapse:collapse; margin:4px 0; }
.qpop th { text-align:left; font-weight:600; padding:1px 8px 1px 0; color:#555; vertical-align:top; }
.qpop td { padding:1px 0; }
.panel button.forecast.down { opacity:.45; border-style:dashed; cursor:not-allowed; }
.fctl { position:absolute; z-index:1000; left:10px; bottom:calc(var(--moc-bar-h, 40px) + 28px); display:flex; align-items:center; gap:8px; padding:6px 8px;
  border-radius:10px; background:rgba(255,255,255,.9); color:#111; font:15px/1.2 system-ui,sans-serif; box-shadow:0 1px 4px rgba(0,0,0,.3); -webkit-font-smoothing:antialiased; }
.fctl.dark { background:rgba(30,30,30,.92); color:#eee; }
.fctl[hidden] { display:none; }
.fctl button { font:inherit; width:32px; padding:3px 0; text-align:center; border:1px solid #888; background:transparent; color:inherit; border-radius:6px; cursor:pointer; }
.fctl input[type=range] { width:220px; margin:0; }
.wrap:not(.docked) .fctl { bottom:calc(var(--moc-bar-h, 40px) + 50px); }
.fctl .span { font-variant-numeric:tabular-nums; white-space:nowrap; }
.forecast-frame { position:absolute; left:0; top:0; pointer-events:none; }
.fctl { max-width:calc(100% - 36px); }
.fctl input[type=range] { flex:0 1 220px; min-width:60px; }
.fctl > :not(input) { flex:none; }
.sep { width:1px; align-self:stretch; background:#999; opacity:.5; }
`;

const LABELS = {
  tomtom_key: "TomTom API key", location: "Map center (empty = home)", zoom: "Zoom", height: "Map height (px)",
  full_height: "Full screen mode", radar_source: "Radar source", radar_hours: "Radar history (h)",
  radar_step_minutes: "Frame step (min)", radar_opacity: "Radar opacity",
  traffic_refresh_minutes: "Traffic refresh (min)", radar_refresh_minutes: "Radar refresh (min)",
  show_radar: "Radar", show_flow: "Traffic flow", show_incidents: "Traffic incidents", show_people: "People",
  entities: "People to show", show_zones: "Show zones",
  show_quakes: "Earthquakes", quake_min_magnitude: "Min magnitude", quake_radius: "Radius", quake_units: "Units", quake_refresh_minutes: "Quake refresh (min)",
  dark: "Dark map", radar_smoothing: "Smooth NEXRAD", autoplay: "Autoplay radar", show_home_marker: "Home marker",
  radar_detail_source: "Zoomed-in radar",
  forecast_button: "Forecast button", forecast_hours: "Forecast ahead (h)", forecast_step_minutes: "Forecast step",
};
const RADAR_NAMES = { nowcoast: "nowCOAST", nexrad: "NEXRAD", rainviewer: "RainViewer" };
const TIME_FORMAT = { weekday: "short", hour: "numeric", minute: "2-digit" };
const formatTime = (d) => d.toLocaleString([], TIME_FORMAT);
const TIME_SAMPLES = (() => {
  const out = new Set();
  for (let day = 0; day < 7; day++) for (let hour = 0; hour < 24; hour++) out.add(formatTime(new Date(2026, 0, 4 + day, hour, 38)));
  return [...out];
})();
function composedAncestors(node) {
  const out = [];
  for (let n = node?.parentNode; n; n = n.parentNode || n.host) if (n.nodeType === 1) out.push(n);
  return out;
}
const radarHelper = (src, detail) => {
  if (src === "auto") {
    const d = RADAR_NAMES[detail] ? detail : DEFAULTS.radar_detail_source;
    return `Out: RainViewer max 2 h. In: ${RADAR_NAMES[d]} max ${SOURCE_MAX_HOURS[d]} h. Longer values are trimmed.`;
  }
  return `${RADAR_NAMES[src]} max ${SOURCE_MAX_HOURS[src]} h (longer values are trimmed)`;
};
const HELPERS = {
  tomtom_key: "Optional. Enables traffic.",
  full_height: "In Layout, turn Auto height on.",
  entities: "Empty = everyone with GPS",
  show_zones: "Areas like Home or Work (see README)",
  quake_radius: "From home. Empty = worldwide",
  quake_min_magnitude: "Last 24 h, from USGS",
  radar_detail_source: "From zoom 8, where it has coverage",
  radar_smoothing: "Iowa NEXRAD only",
  forecast_button: "Simulated radar for the continental US",
  forecast_hours: "From now, up to 18 h",
  forecast_step_minutes: "Time between forecast frames",
};
const FORECAST_DATA = "https://forecasteagle.com/data/rrfs/";
const FORECAST_ATTR = 'Forecast: NOAA RRFS via <a href="https://forecasteagle.com/rrfs/conus/refc">Forecast Eagle</a>';
const FORECAST_NAME = "RRFS forecast";
const FORECAST_STEPS = [15, 30, 60];
const FORECAST_TIMEOUT = 15000;
const FORECAST_REFRESH = 10 * 60000;
const FORECAST_AHEAD = 4;
const FORECAST_TITLE = "Forecast radar (model prediction)";
const leadText = (min) => "+" + Math.floor(min / 60) + ":" + String(min % 60).padStart(2, "0");
const forecastLabel = (lead, time) => leadText(lead) + " · " + time + " · " + FORECAST_NAME;
const forecastPath = (p) => typeof p === "string" && /^[\w./-]+$/.test(p) && !p.includes("..") && !p.startsWith("/");

async function forecastFetch(url, kind, outer) {
  const ac = new AbortController();
  const stop = () => ac.abort();
  outer?.addEventListener("abort", stop);
  const timer = setTimeout(stop, FORECAST_TIMEOUT);
  let err;
  try {
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400 * i));
      if (ac.signal.aborted) throw err || new Error("Forecast timed out");
      let r;
      try {
        r = await fetch(url, { cache: kind === "json" ? "no-cache" : "default", signal: ac.signal });
        if (r.ok) return await r[kind]();
      } catch (e) {
        if (ac.signal.aborted) throw e;
        err = e;
        continue;
      }
      err = new Error("Forecast HTTP " + r.status);
      if (r.status < 500 && r.status !== 429) break;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", stop);
  }
}

function forecastFrames(cat, cfg, now) {
  const field = cat.fields?.refc;
  const cycle = Date.parse(cat.cycle_iso);
  const b = cat.bounds;
  if (cat.raster?.projection !== "EPSG:3857" || !Array.isArray(field?.frames) || !Number.isFinite(cycle) || !forecastPath(cat.base)
    || !Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite)) throw new Error("Unexpected forecast catalog");
  const cadence = (field.cadence_min || cat.step_min || 15) * 60000;
  const all = field.frames.filter((f) => Number.isFinite(f.t) && forecastPath(f.png)).sort((x, y) => x.t - y.t)
    .map((f) => ({ t: f.t, time: new Date(cycle + f.t * 60000), url: FORECAST_DATA + cat.base + "/" + f.png }));
  const first = all.find((f) => +f.time >= now - cadence / 2);
  if (!first) throw new Error("Forecast has expired");
  const frames = all.filter((f) => f.t >= first.t && (f.t - first.t) % cfg.forecast_step_minutes === 0 && f.t - first.t <= cfg.forecast_hours * 60)
    .map((f) => ({ ...f, lead: f.t - first.t }));
  return { frames, bounds: L.latLngBounds([b[1], b[0]], [b[3], b[2]]) };
}

class ForecastStore {
  constructor() { this.blobs = new Map(); this.bitmaps = new Map(); this.ac = new AbortController(); }
  blob(url) {
    let p = this.blobs.get(url);
    if (!p) {
      p = forecastFetch(url, "blob", this.ac.signal);
      p.catch(() => { if (this.blobs.get(url) === p) this.blobs.delete(url); });
      this.blobs.set(url, p);
    }
    return p;
  }
  bitmap(url) {
    let e = this.bitmaps.get(url);
    if (!e) {
      e = { img: null };
      e.ready = this.blob(url).then((b) => createImageBitmap(b)).then((img) => {
        if (this.bitmaps.get(url) !== e) { img.close(); return null; }
        e.img = img;
        return img;
      });
      e.ready.catch(() => { if (this.bitmaps.get(url) === e) this.bitmaps.delete(url); });
      this.bitmaps.set(url, e);
    }
    return e.ready;
  }
  peek(url) { return this.bitmaps.get(url)?.img || null; }
  keep(urls) {
    for (const [url, e] of this.bitmaps) if (!urls.includes(url)) { e.img?.close(); this.bitmaps.delete(url); }
  }
  clear() { this.ac.abort(); this.keep([]); this.blobs.clear(); }
}

const ForecastLayer = L.Layer.extend({
  options: { attribution: FORECAST_ATTR, pane: "forecast" },
  onAdd(map) {
    this._canvas = L.DomUtil.create("canvas", "forecast-frame leaflet-zoom-animated", map.getPane(this.options.pane));
    this._canvas.style.opacity = this._opacity ?? 1;
    this._reset();
  },
  onRemove() { this._canvas.remove(); this._canvas = null; },
  getEvents() { return { moveend: this._reset, resize: this._reset, viewreset: this._reset, zoomanim: this._animateZoom }; },
  setOpacity(o) { this._opacity = o; if (this._canvas) this._canvas.style.opacity = o; },
  setImage(img, bounds) { this._img = img; this._bounds = bounds; if (this._canvas) this._draw(); },
  _reset() {
    const map = this._map, size = map.getSize(), pad = size.multiplyBy(0.25).round();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this._origin = map.containerPointToLayerPoint(pad.multiplyBy(-1));
    this._size = size.add(pad.multiplyBy(2));
    this._center = map.getCenter(); this._zoom = map.getZoom(); this._dpr = dpr;
    const c = this._canvas;
    c.width = Math.max(1, Math.round(this._size.x * dpr)); c.height = Math.max(1, Math.round(this._size.y * dpr));
    c.style.width = this._size.x + "px"; c.style.height = this._size.y + "px";
    L.DomUtil.setPosition(c, this._origin);
    this._draw();
  },
  _animateZoom(e) {
    const map = this._map, scale = map.getZoomScale(e.zoom, this._zoom);
    const viewHalf = map.getSize().multiplyBy(0.5);
    const current = map.project(this._center, e.zoom);
    const topLeftOffset = this._origin.subtract(map.containerPointToLayerPoint([0, 0]));
    const offset = viewHalf.multiplyBy(-scale).add(current).subtract(map._getNewPixelOrigin(e.center, e.zoom)).add(topLeftOffset.multiplyBy(scale));
    L.DomUtil.setTransform(this._canvas, offset, scale);
  },
  _draw() {
    const c = this._canvas, ctx = c.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    const img = this._img;
    if (!img || !img.width) return;
    const map = this._map;
    const at = (ll) => map.project(ll).subtract(map.getPixelOrigin()).subtract(this._origin);
    const a = at(this._bounds.getNorthWest()), z = at(this._bounds.getSouthEast());
    const x0 = Math.max(0, a.x), y0 = Math.max(0, a.y), x1 = Math.min(this._size.x, z.x), y1 = Math.min(this._size.y, z.y);
    if (x1 <= x0 || y1 <= y0) return;
    const sx = img.width / (z.x - a.x), sy = img.height / (z.y - a.y);
    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, (x0 - a.x) * sx, (y0 - a.y) * sy, (x1 - x0) * sx, (y1 - y0) * sy, x0, y0, x1 - x0, y1 - y0);
  },
});

function initials(name) { return (name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join(""); }
function esc(t) { return String(t).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]); }

const USGS_FEED = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/";
function distKm(a, b, c, d) {
  const r = Math.PI / 180, x = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
}
// Yellow (~2-3) -> amber (~4.5) -> red (6+), by magnitude.
function quakeColor(m) {
  const stops = [[2, [255, 214, 0]], [3, [255, 193, 7]], [4.5, [255, 143, 0]], [5.3, [244, 81, 30]], [6, [213, 0, 0]]];
  if (m <= stops[0][0]) return "rgb(255,214,0)";
  for (let i = 1; i < stops.length; i++) if (m <= stops[i][0]) {
    const [m0, c0] = stops[i - 1], [m1, c1] = stops[i], t = (m - m0) / (m1 - m0);
    return `rgb(${c0.map((v, k) => Math.round(v + (c1[k] - v) * t)).join(",")})`;
  }
  return "rgb(213,0,0)";
}
function quakeIcon(m) {
  const size = Math.round(Math.min(44, 26 + Math.max(0, m - 2) * 3));
  const fg = m >= 5 ? "#fff" : "#222";
  return L.divIcon({ className: "quake", iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2],
    html: `<span style="background:${quakeColor(m)};color:${fg};font-size:${size >= 34 ? 13 : 11}px">${m.toFixed(1)}</span>` });
}
function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min ago`;
}
const fmtLen = (km, metric) => (metric ? `${km < 10 ? km.toFixed(1) : Math.round(km)} km` : `${km / 1.609344 < 10 ? (km / 1.609344).toFixed(1) : Math.round(km / 1.609344)} mi`);
function quakePopup(f, dKm, metric) {
  const p = f.properties, g = f.geometry.coordinates;
  const row = (k, v) => (v === null || v === undefined || v === "" ? "" : `<tr><th>${k}</th><td>${esc(v)}</td></tr>`);
  const t = new Date(p.time);
  return `<div class="qpop"><b>M${p.mag.toFixed(1)} ${esc(p.magType || "")}</b><div>${esc(p.place || "Unknown location")}</div><table>
    ${row("Time", t.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}
    ${row("", ago(p.time))}
    ${row("From home", typeof dKm === "number" ? fmtLen(dKm, metric) : null)}
    ${row("Depth", typeof g[2] === "number" ? fmtLen(Math.max(0, g[2]), metric) : null)}
    ${row("Felt reports", p.felt)}
    ${row("MMI", typeof p.mmi === "number" ? p.mmi.toFixed(1) : null)}
    ${row("CDI", typeof p.cdi === "number" ? p.cdi.toFixed(1) : null)}
    ${row("PAGER alert", p.alert)}
    ${row("Tsunami", p.tsunami ? "Possible (see USGS / NOAA)" : "No")}
    ${row("Status", p.status)}
    ${row("Type", p.type)}
  </table>${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">USGS event page</a>` : ""}</div>`;
}

class MapOverlayCard extends HTMLElement {
  static getStubConfig() { return { tomtom_key: "" }; }

  static getConfigElement() { return document.createElement("map-overlay-card-editor"); }

  static getConfigForm() {
    return {
      schema: [
        { name: "tomtom_key", selector: { text: { type: "password" } } },
        { name: "location", selector: { location: {} } },
        { type: "grid", name: "", schema: [
          { name: "zoom", selector: { number: { min: 1, max: 19, mode: "box" } } },
          { name: "height", selector: { number: { min: 150, max: 3000, step: 10, mode: "box" } } },
        ] },
        { name: "full_height", selector: { boolean: {} } },
        { name: "radar_source", selector: { select: { mode: "dropdown", options: [
          { value: "nowcoast", label: "NOAA nowCOAST (US)" },
          { value: "nexrad", label: "NEXRAD Iowa Mesonet (US)" },
          { value: "rainviewer", label: "RainViewer (worldwide)" },
          { value: "auto", label: "Automatic (by zoom)" },
        ] } } },
        { name: "radar_detail_source", selector: { select: { mode: "dropdown", options: [
          { value: "nexrad", label: "NEXRAD Iowa Mesonet (US)" },
          { value: "nowcoast", label: "NOAA nowCOAST (US)" },
        ] } } },
        { name: "radar_hours", selector: { number: { min: 0.5, max: 24, step: 0.5, mode: "box" } } },
        { name: "radar_step_minutes", selector: { number: { min: 2, max: 120, step: 1, mode: "box" } } },
        { name: "radar_opacity", selector: { number: { min: 0, max: 1, step: 0.05, mode: "slider" } } },
        { type: "grid", name: "", schema: [
          { name: "traffic_refresh_minutes", selector: { number: { min: 1, max: 60, mode: "box" } } },
          { name: "radar_refresh_minutes", selector: { number: { min: 2, max: 60, mode: "box" } } },
        ] },
        { type: "expandable", name: "", title: "Forecast radar", schema: [
          { name: "forecast_button", selector: { boolean: {} } },
          { type: "grid", name: "", schema: [
            { name: "forecast_hours", selector: { number: { min: 1, max: 18, step: 1, mode: "box" } } },
            { name: "forecast_step_minutes", selector: { select: { mode: "dropdown", options: [
              ...FORECAST_STEPS.map((v) => ({ value: String(v), label: v + " min" })),
            ] } } },
          ] },
        ] },
        { type: "expandable", name: "", title: "Overlays on at start", schema: [
          { name: "show_radar", selector: { boolean: {} } },
          { name: "show_flow", selector: { boolean: {} } },
          { name: "show_incidents", selector: { boolean: {} } },
          { name: "show_people", selector: { boolean: {} } },
          { name: "show_quakes", selector: { boolean: {} } },
        ] },
        { type: "expandable", name: "", title: "Earthquakes", schema: [
          { name: "quake_min_magnitude", selector: { number: { min: -1, max: 9, step: 0.1, mode: "box" } } },
          { name: "quake_units", selector: { select: { mode: "dropdown", options: [{ value: "imperial", label: "Imperial (mi)" }, { value: "metric", label: "Metric (km)" }] } } },
          { name: "quake_radius", selector: { number: { min: 1, max: 20040, step: 1, mode: "box", unit_of_measurement: "mi" } } },
          { name: "quake_refresh_minutes", selector: { number: { min: 1, max: 60, step: 1, mode: "box" } } },
        ] },
        { type: "expandable", name: "", title: "People and zones", schema: [
          { name: "entities", selector: { entity: { multiple: true, filter: [{ domain: "person" }, { domain: "device_tracker" }] } } },
          { name: "show_zones", selector: { boolean: {} } },
        ] },
        { type: "expandable", name: "", title: "Display", schema: [
          { name: "dark", selector: { boolean: {} } },
          { name: "autoplay", selector: { boolean: {} } },
          { name: "show_home_marker", selector: { boolean: {} } },
          { name: "radar_smoothing", selector: { boolean: {} } },
        ] },
      ],
      computeLabel: (s) => LABELS[s.name],
      computeHelper: (s) => (s.name === "radar_hours" ? radarHelper(DEFAULTS.radar_source) : HELPERS[s.name]),
      assertConfig: (config) => {
        validateConfig(config);
        if (typeof config.height === "string") throw new Error("height as text (e.g. '90vh') is only editable in YAML");
        if (Array.isArray(config.entities) && config.entities.some((e) => typeof e !== "string")) throw new Error("entity options are only editable in YAML");
      },
    };
  }

  _center() {
    const c = this._config;
    if (typeof c.latitude === "number" && typeof c.longitude === "number") return [c.latitude, c.longitude];
    const hc = this._hass?.config;
    if (hc && typeof hc.latitude === "number" && typeof hc.longitude === "number") return [hc.latitude, hc.longitude];
    return null;
  }

  // Home location: zone.home, else HA config.
  _home_ll() {
    const z = this._hass?.states?.["zone.home"]?.attributes;
    if (z && typeof z.latitude === "number" && typeof z.longitude === "number") return [z.latitude, z.longitude];
    const hc = this._hass?.config;
    return hc && typeof hc.latitude === "number" ? [hc.latitude, hc.longitude] : null;
  }

  // Picture URL: per-entity override (URL or media selector value) or entity_picture. Relative URLs go through hass.hassUrl like HA's map.
  _picUrl(id, entityPic) {
    const ov = this._config.people?.[id]?.image;
    let u = "";
    if (typeof ov === "string" && ov) u = ov;
    else if (ov && typeof ov.media_content_id === "string" && !ov.media_content_id.startsWith("media-source://")) u = ov.media_content_id;
    else if (ov && typeof ov.media_content_id === "string") {
      const m = ov.media_content_id.match(/^media-source:\/\/image_upload\/([^/]+)/);
      if (m) u = `/api/image/serve/${m[1]}/512x512`;
      else u = this._resolveMedia(ov.media_content_id) || "";
    }
    if (!u) u = entityPic || "";
    // Never use a small thumbnail: HA image_upload serves 256x256 or 512x512; always take 512.
    u = u.replace(/(\/api\/image\/serve\/[^/]+\/)\d+x\d+/, "$1512x512");
    if (u && u.startsWith("/") && typeof this._hass?.hassUrl === "function") u = this._hass.hassUrl(u);
    return u;
  }

  // Other media sources (e.g. local media): resolve to a signed URL once, then re-render.
  _resolveMedia(mid) {
    this._media = this._media || new Map();
    if (this._media.has(mid)) return this._media.get(mid);
    this._media.set(mid, "");
    this._hass?.callWS?.({ type: "media_source/resolve_media", media_content_id: mid })
      .then((r) => { this._media.set(mid, r?.url || ""); this._peopleSig = null; this._updatePeople(); })
      .catch((e) => console.warn("map-overlay-card: could not resolve picture", mid, e));
    return "";
  }

  _updatePeople() {
    const c = this._config;
    if (!this._map || !this._hass || !this._peopleLayer) return;
    const st = this._hass.states || {};
    const ids = trackedIds(st, c.entities);
    const data = [];
    for (const id of ids) {
      const a = st[id]?.attributes || {};
      if (typeof a.latitude !== "number" || typeof a.longitude !== "number") continue;
      const ov = c.people?.[id] || {};
      data.push({ id, lat: a.latitude, lon: a.longitude, acc: a.gps_accuracy, pic: this._picUrl(id, a.entity_picture), name: (ov.name && String(ov.name).trim()) || a.friendly_name || id });
    }
    const sig = JSON.stringify(data);
    if (sig !== this._peopleSig) {
      this._peopleSig = sig; this._peopleData = data;
      // Accuracy circles: one per entity at its true position.
      for (const cir of this._circles.values()) this._peopleLayer.removeLayer(cir);
      this._circles.clear();
      for (const d of data) if (typeof d.acc === "number" && d.acc > 0)
        this._circles.set(d.id, L.circle([d.lat, d.lon], { radius: d.acc, color: "#03a9f4", weight: 1, fillOpacity: 0.12, interactive: false }).addTo(this._peopleLayer));
      this._renderPeople();
    }
    // Zones
    if (c.show_zones) {
      for (const [id, s] of Object.entries(st)) {
        if (!id.startsWith("zone.")) continue;
        const a = s.attributes || {};
        if (typeof a.latitude !== "number" || typeof a.longitude !== "number" || this._zones.has(id)) continue;
        const z = L.circle([a.latitude, a.longitude], { radius: a.radius || 100, color: id === "zone.home" ? "#03a9f4" : "#ff9800", weight: 1,
          dashArray: a.passive ? "4 4" : null, fillOpacity: 0.1, interactive: false }).bindTooltip(esc(a.friendly_name || id));
        z.addTo(this._peopleLayer); this._zones.set(id, z);
      }
    }
  }

  _pill(d) {
    // <img> over the initials; if the picture fails to load, it removes itself and the initials show.
    const av = `<span class="av">${esc(initials(d.name))}${d.pic ? `<img src="${esc(d.pic)}" alt="" draggable="false" width="40" height="40" decoding="async" onload="window.__mocSharpen && window.__mocSharpen(this)" onerror="console.warn('map-overlay-card: picture failed to load', this.src); this.remove()">` : ""}</span>`;
    return `<span class="pill" data-id="${esc(d.id)}" title="${esc(d.name)}">${av}<span class="nm">${esc(d.name)}</span></span>`;
  }

  // Group people whose markers would overlap at the current zoom into one callout
  // (avatars side by side, pointer at the group's position). Own implementation.
  _renderPeople() {
    if (!this._map || !this._peopleLayer || !this._peopleData) return;
    for (const m of this._markers) this._peopleLayer.removeLayer(m);
    this._markers = []; this._people = new Map();
    const pts = this._peopleData.map((d) => ({ d, p: this._map.latLngToLayerPoint([d.lat, d.lon]) }));
    const near = (a, b) => Math.abs(a.y - b.y) < PILL_H && Math.abs(a.x - b.x) < PILL_W;
    const groups = [];
    for (const it of pts) {
      const g = groups.find((gr) => gr.items.some((o) => near(o.p, it.p)));
      if (g) g.items.push(it); else groups.push({ items: [it] });
    }
    // Merge groups that became close after growing.
    for (let i = 0; i < groups.length; i++) for (let j = groups.length - 1; j > i; j--)
      if (groups[i].items.some((a) => groups[j].items.some((b) => near(a.p, b.p)))) { groups[i].items.push(...groups[j].items); groups.splice(j, 1); }
    const fire = (id) => this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: id }, bubbles: true, composed: true }));
    for (const g of groups) {
      const items = g.items.map((x) => x.d);
      const lat = items.reduce((t, d) => t + d.lat, 0) / items.length, lon = items.reduce((t, d) => t + d.lon, 0) / items.length;
      const icon = items.length === 1
        ? L.divIcon({ className: "person", iconSize: null, html: this._pill(items[0]) })
        : L.divIcon({ className: "people-group", iconSize: null, html: `<div class="bubble">${items.map((d) => this._pill(d)).join("")}</div>` });
      const m = L.marker([lat, lon], { icon, zIndexOffset: 1000 });
      m.on("click", (e) => { const t = e.originalEvent?.target?.closest?.("[data-id]"); fire(t ? t.dataset.id : items[0].id); });
      m.addTo(this._peopleLayer); this._markers.push(m);
      for (const d of items) this._people.set(d.id, { marker: m, group: items.length > 1 });
    }
  }

  _quakeFeed() {
    const m = this._config.quake_min_magnitude;
    const f = m >= 4.5 ? "4.5_day" : m >= 2.5 ? "2.5_day" : m >= 1 ? "1.0_day" : "all_day";
    return `${USGS_FEED}${f}.geojson`;
  }

  async _refreshQuakes() {
    const c = this._config;
    if (!this._map || !this._quakeLayer) return;
    let data;
    try { const r = await fetch(this._quakeFeed(), { cache: "no-store" }); if (!r.ok) throw new Error(`HTTP ${r.status}`); data = await r.json(); }
    catch (e) { console.warn("map-overlay-card: earthquake feed failed", e); return; }
    if (!this._quakeLayer) return;
    const now = Date.now(), home = this._home_ll();
    const metric = c.quake_units === "metric";
    const radKm = c.quake_radius != null ? (metric ? c.quake_radius : c.quake_radius * 1.609344) : c.quake_radius_km;
    const keep = new Set();
    for (const f of data.features || []) {
      const p = f.properties || {}, g = f.geometry?.coordinates;
      if (!g || typeof p.mag !== "number" || p.mag < c.quake_min_magnitude || now - p.time > 86400000) continue;
      const dKm = home ? distKm(home[0], home[1], g[1], g[0]) : null;
      if (radKm && dKm != null && dKm > radKm) continue;
      keep.add(f.id);
      const sig = `${p.updated}`;
      const old = this._quakes.get(f.id);
      if (old && old.sig === sig) continue;
      if (old) this._quakeLayer.removeLayer(old.marker);
      const m = L.marker([g[1], g[0]], { icon: quakeIcon(p.mag), zIndexOffset: 500, title: `M${p.mag.toFixed(1)} ${p.place || ""}` })
        .bindPopup(() => quakePopup(f, dKm, metric), { maxWidth: 280 });
      m.addTo(this._quakeLayer); this._quakes.set(f.id, { marker: m, sig, mag: p.mag });
    }
    for (const [id, q] of this._quakes) if (!keep.has(id)) { this._quakeLayer.removeLayer(q.marker); this._quakes.delete(id); }
    this._quakeUpdated = new Date();
  }

  setConfig(config) {
    this._config = validateConfig(config);
    if (this._built) { this._teardown(); this._setup(); }
  }

  set hass(hass) {
    const prev = this._hass;
    this._hass = hass;
    if (this._built && !this._map) this._tryInit();
    this._updateHome();
    if (!prev || prev.states !== hass.states) this._updatePeople();
  }

  getCardSize() { const h = typeof this._config?.height === "number" ? this._config.height : 450; return Math.ceil(h / 50); }
  // Sections view sizing (developers.home-assistant.io custom-card docs). Users resize with HA's card size controls.
  getGridOptions() { return { columns: "full", rows: 8, min_columns: 6, min_rows: 4 }; }
  // Older HA (2024.3-2024.10) name for the same thing.
  getLayoutOptions() { return { grid_columns: 4, grid_rows: 8, grid_min_columns: 2, grid_min_rows: 4 }; }
  // HA's hui-card sets layout = "grid" when the card sits in a sections grid.
  set layout(v) { this._layout = v; this.toggleAttribute("layout", false); if (v) this.setAttribute("layout", v); if (v === "grid") this._applyGrid(); this._fitPanel(); }
  get layout() { return this._layout; }

  connectedCallback() { if (this._config && !this._built) requestAnimationFrame(() => this._setup()); }
  disconnectedCallback() { this._teardown(); }

  // HA's "Add card" picker (hui-card-picker) mounts a live card with the stub config and sets no preview flag
  // (the `preview` property is only set by the card editor's live preview, where the real map is wanted).
  // Detect the picker by the host of our shadow root and show a static sample instead of the user's map.
  _inPicker() {
    let n = this;
    for (let i = 0; i < 6 && n; i++) { const host = n.getRootNode?.()?.host; if (!host) return false; if (host.localName === "hui-card-picker") return true; n = host; }
    return false;
  }

  _renderPickerPreview() {
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    const btn = (t, on) => `<button class="${on ? "on" : ""}" tabindex="-1">${t}</button>`;
    this.shadowRoot.innerHTML = `<style>${CARD_CSS}
      .wrap.pv { height:180px; background:#cfe3ef url(${PICKER_PREVIEW}) center/cover no-repeat; border-radius:var(--ha-card-border-radius,12px); overflow:hidden; }
      .wrap.pv .panel { bottom:8px; left:6px; right:6px; flex-wrap:nowrap; justify-content:center; font-size:11px; padding:4px 5px; gap:4px; }
      .wrap.pv .panel button { padding:2px 6px; }
      .wrap.pv { container-type:inline-size; }
      @container (max-width: 270px) { .wrap.pv .panel { font-size:10px; gap:3px; padding:4px 3px; } .wrap.pv .panel button { padding:1px 3px; } }</style>
      <ha-card><div class="wrap pv" role="img" aria-label="Map Overlay Card sample"><div class="panel">
      ${btn("Radar", true)}${btn("Flow", true)}${btn("Incidents", false)}${btn("People", true)}${btn("Quakes", false)}</div></div></ha-card>`;
    this._pickerShown = true;
  }

  _setup() {
    if (this._built || !this.isConnected || !this._config) return;
    if (this._inPicker()) { this._renderPickerPreview(); return; }
    this._built = true;
    const c = this._config;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    const h = c.full_height ? "calc(100vh - var(--header-height, 56px) - 32px)" : typeof c.height === "number" ? `${c.height}px` : c.height;
    this.shadowRoot.innerHTML = `<style>${leafletCss}${CARD_CSS}</style>
      <ha-card><div class="wrap" style="height:${h};--moc-h:${h}"><div class="map ${c.dark ? "dark" : ""}"></div>
      <button class="recenter" title="Recenter"><svg viewBox="0 0 24 24" width="20" height="20" style="vertical-align:middle"><path fill="currentColor" d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.94 3A8.99 8.99 0 0 0 13 3.06V1h-2v2.06A8.99 8.99 0 0 0 3.06 11H1v2h2.06A8.99 8.99 0 0 0 11 20.94V23h2v-2.06A8.99 8.99 0 0 0 20.94 13H23v-2h-2.06zM12 19a7 7 0 1 1 0-14 7 7 0 0 1 0 14z"/></svg></button><div class="panel ${c.dark ? "dark" : ""}"></div></div></ha-card>`;
    const root = this.shadowRoot;
    const mapEl = root.querySelector(".map");
    const wrap = root.querySelector(".wrap");
    // Keep gestures on the map from reaching the dashboard (view swipe / scroll).
    for (const ev of ["touchstart", "touchmove", "pointerdown", "wheel", "mousedown"]) wrap.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });

    this._pendingInit = () => this._initMap(root, mapEl, wrap);
    this._wrap = wrap;
    this._bar = root.querySelector(".panel");
    this._onFit = () => this._fitPanel();
    window.addEventListener("resize", this._onFit);
    this._fitPanel();
    this._ro = new ResizeObserver(() => {
      if (!this._map) { this._tryInit(); return; }
      this._map.invalidateSize();
    });
    this._ro.observe(wrap);
    this._ro.observe(mapEl);
    this._fitRo = new ResizeObserver(() => {
      const barH = this._bar.offsetHeight + "px";
      if (wrap.style.getPropertyValue("--moc-bar-h") !== barH) wrap.style.setProperty("--moc-bar-h", barH);
      this._placeForecastCtl();
      cancelAnimationFrame(this._fitFrame);
      this._fitFrame = requestAnimationFrame(() => this._fitPanel());
    });
    this._fitRo.observe(this._bar);
    const host = composedAncestors(this).find((n) => n.localName === "hui-root");
    if (host) for (const sel of [".header", ".tab-bar", "hui-view-container"]) { const el = host.shadowRoot.querySelector(sel); if (el) this._fitRo.observe(el); }
    this._fitFrame = requestAnimationFrame(() => this._fitPanel());
  }

  _fitPanel() {
    const w = this._wrap;
    if (!this._built || !w || !this.isConnected || !this._config) return;
    const c = this._config;
    const up = composedAncestors(this);
    w.classList.toggle("docked", !!c.full_height && this._layout === "panel");
    const panel = this._layout === "panel" ? up.find((n) => n.localName === "hui-panel-view") : null;
    if (!panel) return;
    const options = up.slice(0, up.indexOf(panel)).find((n) => n.localName === "hui-card-options");
    if (!options && !c.full_height) return;
    const rect = w.getBoundingClientRect();
    let top = rect.top + window.scrollY;
    for (const n of up) if (n.scrollTop) top += n.scrollTop;
    let below = this.getBoundingClientRect().bottom - rect.bottom;
    const bar = options?.shadowRoot?.querySelector(".card-actions")?.parentElement;
    if (options && !bar) {
      if (!this._barPending) { this._barPending = true; Promise.resolve(options.updateComplete).then(() => { if (options.shadowRoot?.querySelector(".card-actions")) this._fitPanel(); }); }
      return;
    }
    if (bar) {
      const slot = bar.previousElementSibling;
      if (slot && slot.style.height !== "auto") slot.style.height = "auto";
      below += (slot ? slot.getBoundingClientRect().height - this.getBoundingClientRect().height : 0) + bar.getBoundingClientRect().height;
      if (this._fitRo && !this._barWatched) { this._barWatched = true; this._fitRo.observe(bar); }
    }
    const room = Math.max(150, Math.floor(window.innerHeight - top - below));
    let h = room;
    if (!c.full_height) {
      const fixed = typeof c.height === "number" ? c.height : this._cssHeight ?? (this._cssHeight = rect.height);
      h = Math.min(room, fixed);
    }
    if (w.style.height !== h + "px") w.style.height = h + "px";
  }

  // Sections grid: rows from grid_options (default 8). "auto" = Auto height -> use height/full screen.
  // Otherwise keep at least the grid height (HA: 56px rows, 8px gaps), e.g. while the edit overlay re-wraps the card.
  _applyGrid() {
    const w = this._wrap; if (!w || !this._config) return;
    const rows = this._config.grid_options?.rows ?? 8;
    w.classList.toggle("auto", rows === "auto");
    w.style.setProperty("--moc-grid-h", typeof rows === "number" ? `calc(${rows} * var(--row-height, 56px) + ${rows - 1} * var(--row-gap, 8px))` : "0px");
  }

  _tryInit() {
    const w = this._wrap;
    if (w && this._layout === "grid") this._applyGrid();
    // Wait until the card is laid out and we know where to center (config or hass.config).
    if (this._pendingInit && w && w.clientHeight > 0 && w.clientWidth > 0 && this._center()) this._pendingInit();
  }

  _initMap(root, mapEl, wrap) {
    if (this._map) return;
    const c = this._config;
    const center = this._center();
    this._tornDown = false;
    const map = (this._map = L.map(mapEl, { zoomControl: true, attributionControl: true, maxZoom: c.base_max_zoom, minZoom: 1 }).setView(center, Math.min(c.zoom, c.base_max_zoom)));
    this._people = new Map(); this._zones = new Map(); this._circles = new Map(); this._markers = []; this._peopleSig = null; this._peopleData = null;
    this._peopleLayer = L.layerGroup();
    map.on("zoomend", () => this._renderPeople());
    // Hard zooms wipe tiles on viewprereset, before zoomstart, so the hold has to be taken here.
    map.on("viewprereset", () => this._freezeRadar());
    map.on("zoomstart", () => this._freezeRadar());
    map.on("zoomanim", () => this._thawRadar());
    map.on("zoomend", () => this._thawWhenReady());
    map.on("moveend", () => this._syncRadar());
    // Earthquakes: separate layer, never part of people grouping.
    this._quakeLayer = L.layerGroup(); this._quakes = new Map();
    if (c.show_quakes) this._quakeLayer.addTo(map);
    if (c.show_people) this._peopleLayer.addTo(map);
    map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
    L.tileLayer(c.base_url, {
      maxZoom: c.base_max_zoom, className: "base-tiles",
      referrerPolicy: "strict-origin-when-cross-origin", // OSM tile policy requires a Referer
      attribution: c.base_attribution,
    }).addTo(map);

    // Traffic
    this._flow = this._inc = null;
    if (c.tomtom_key) {
      const k = encodeURIComponent(c.tomtom_key);
      const fs = c.flow_style || (c.dark ? "relative0-dark" : "relative0");
      const is = c.incidents_style || (c.dark ? "s0-dark" : "s0");
      const ttAttr = '&copy; <a href="https://www.tomtom.com">TomTom</a> traffic';
      this._flowUrl = `https://api.tomtom.com/traffic/map/4/tile/flow/${fs}/{z}/{x}/{y}.png?key=${k}&tileSize=256`;
      this._incUrl = `https://api.tomtom.com/traffic/map/4/tile/incidents/${is}/{z}/{x}/{y}.png?key=${k}&t=-1`;
      this._flow = L.tileLayer(this._flowUrl, { maxZoom: 22, zIndex: 300, attribution: ttAttr });
      this._inc = L.tileLayer(this._incUrl, { maxZoom: 22, zIndex: 310, attribution: ttAttr });
      // Re-fetch traffic tiles periodically (cache-busting query parameter).
      this._trafficTimer = setInterval(() => {
        const ts = `&_ts=${Date.now()}`;
        this._flow.setUrl(this._flowUrl + ts); this._inc.setUrl(this._incUrl + ts);
        this._trafficRefreshes = (this._trafficRefreshes || 0) + 1;
        this._lastUpdate = new Date(); if (!this._radarOn) this._show(this._idx);
      }, c.traffic_refresh_minutes * 60000);
      if (c.show_flow) this._flow.addTo(map);
      if (c.show_incidents) this._inc.addTo(map);
    } else {
      const n = document.createElement("div");
      n.className = "note";
      n.textContent = "Traffic layers hidden: add your free TomTom API key in the card settings (tomtom_key).";
      wrap.appendChild(n);
    }

    // Radar
    this._radarOn = c.show_radar;
    this._opacity = c.radar_opacity;
    this._frameMs = c.frame_ms;
    this._playing = c.autoplay;
    this._frames = []; // {time: Date, layer}
    this._idx = 0;
    this._lastUpdate = new Date();
    this._forecastOn = false; this._forecast = null; this._fIdx = 0; this._fDown = false; this._fBtn = this._fCtl = null;
    if (c.forecast_button) {
      const pane = map.createPane("forecast"); pane.style.zIndex = 350; pane.style.pointerEvents = "none";
      this._fLayer = new ForecastLayer();
      map.on("resize", () => this._placeForecastCtl());
    }
    this._buildPanel(root.querySelector(".panel"));
    this._show(this._idx);
    root.querySelector(".recenter").addEventListener("click", () => map.setView(this._center() || center, c.zoom));

    this._refreshFrames();
    if (c.forecast_button) { this._loadForecast(); this._fTimer = setInterval(() => this._loadForecast(), FORECAST_REFRESH); }
    this._refreshTimer = setInterval(() => this._refreshFrames(true), c.radar_refresh_minutes * 60000);
    this._updateHome();
    this._updatePeople();
    this._refreshQuakes();
    this._quakeTimer = setInterval(() => this._refreshQuakes(), c.quake_refresh_minutes * 60000);
    this._restartAnim();
  }

  _teardown() {
    this._tornDown = true;
    this._radarGen = (this._radarGen || 0) + 1;
    this._radarAbort?.abort(); this._radarAbort = null;
    clearTimeout(this._handoffTimer); this._handoffTimer = null;
    clearInterval(this._fTimer); clearTimeout(this._fFlash); cancelAnimationFrame(this._fPlace); this._fAbort?.abort(); this._fStore?.clear();
    this._fTimer = this._fFlash = this._fAbort = this._fStore = this._forecast = this._fCatalog = this._fShown = this._fLayer = this._fBtn = this._fCtl = null;
    this._forecastOn = this._fDown = false;
    clearInterval(this._refreshTimer); clearInterval(this._animTimer); clearInterval(this._trafficTimer);
    clearInterval(this._quakeTimer); this._quakeTimer = null; this._quakeLayer = null; this._quakes = new Map();
    this._refreshTimer = this._animTimer = this._trafficTimer = null;
    this._people = new Map(); this._zones = new Map(); this._circles = new Map(); this._markers = []; this._peopleLayer = null; this._peopleSig = null;
    this._ro?.disconnect(); this._ro = null;
    this._fitRo?.disconnect(); this._fitRo = null; this._barWatched = this._barPending = false; this._cssHeight = undefined; cancelAnimationFrame(this._fitFrame);
    if (this._onFit) window.removeEventListener("resize", this._onFit);
    this._thawRadar();
    if (this._radarIncoming) { const leftover = this._radarIncoming; this._radarIncoming = null; this._discardRadar(leftover); }
    if (this._map) { this._map.remove(); this._map = null; }
    this._frames = []; this._radarShown = null; this._radarPending = null; this._radarCache = null; this._radarIncoming = null;
    this._home = null; this._built = false; this._pendingInit = null;
  }

  _buildPanel(p) {
    const c = this._config;
    const btn = (label, on, fn, title) => { const b = document.createElement("button"); b.textContent = label; b.title = title || label; b.classList.toggle("on", on); b.addEventListener("click", () => b.classList.toggle("on", fn())); p.appendChild(b); return b; };
    // Radar-only controls live in one group that hides when radar is off.
    const host = p; const grp = document.createElement("span"); grp.className = "radarctl"; p.appendChild(grp); p = grp;
    this._radarCtl = grp;
    this._playBtn = btn(this._playing ? "❚❚" : "▶", false, () => { this._playing = !this._playing; this._playBtn.textContent = this._playing ? "❚❚" : "▶"; this._restartAnim(); return false; }, "Play/pause radar");
    this._playBtn.classList.add("play");
    this._timeEl = this._buildTime(); p.appendChild(this._timeEl); this._timeStatus("Radar loading…");
    const speed = document.createElement("label"); speed.innerHTML = `Speed <select><option value="1200">0.5×</option><option value="600">1×</option><option value="300">2×</option><option value="150">4×</option></select>`;
    const sel = speed.querySelector("select"); sel.value = String(this._frameMs); if (!sel.value) { const o = new Option(`${this._frameMs}ms`, this._frameMs); sel.add(o); sel.value = String(this._frameMs); }
    sel.addEventListener("change", () => { this._frameMs = Number(sel.value); this._restartAnim(); }); p.appendChild(speed);
    const op = document.createElement("label"); op.innerHTML = `Opacity <input type="range" min="0" max="1" step="0.05">`;
    const r = op.querySelector("input"); r.value = String(this._opacity); r.addEventListener("input", () => { this._opacity = Number(r.value); this._show(this._idx); }); p.appendChild(op);
    p = host;
    this._timeEl.remove(); p.insertBefore(this._timeEl, grp);
    const s = document.createElement("span"); s.className = "sep"; p.appendChild(s);
    this._radarBtn = btn("Radar", this._radarOn, () => {
      if (this._forecastOn) { this._setForecast(false, true); return true; }
      this._radarOn = !this._radarOn; this._show(this._idx); return this._radarOn;
    });
    if (c.forecast_button) this._fBtn = btn("Forecast", false, () => { if (this._fDown) { this._flashForecastDown(); return false; } this._setForecast(!this._forecastOn); return this._forecastOn; }, FORECAST_TITLE);
    this._fBtn?.classList.add("forecast");
    if (this._flow) btn("Flow", c.show_flow, () => this._toggle(this._flow), "TomTom traffic flow");
    if (this._inc) btn("Incidents", c.show_incidents, () => this._toggle(this._inc), "TomTom traffic incidents");
    btn("People", c.show_people, () => this._toggle(this._peopleLayer), "People and zones");
    btn("Quakes", c.show_quakes, () => this._toggle(this._quakeLayer), "Earthquakes (USGS, last 24 h)");
    if (c.forecast_button) {
      const f = (this._fCtl = document.createElement("div")); f.className = "fctl" + (c.dark ? " dark" : ""); f.hidden = true;
      f.innerHTML = `<span class="span">Forecast time</span><button type="button" title="Previous forecast frame" aria-label="Previous forecast frame">◀</button><span class="span">Now</span><input type="range" min="0" max="0" step="1" value="0" aria-label="Forecast time"><span class="span end"></span><button type="button" title="Next forecast frame" aria-label="Next forecast frame">▶</button>`;
      const [prev, next] = f.querySelectorAll("button");
      prev.addEventListener("click", () => this._stepForecast(this._fIdx - 1));
      next.addEventListener("click", () => this._stepForecast(this._fIdx + 1));
      this._fRange = f.querySelector("input");
      this._fEnd = f.querySelector(".end");
      this._fRange.addEventListener("input", () => this._stepForecast(Number(this._fRange.value)));
      this._wrap.appendChild(f);
    }
  }

  _buildTime() {
    const auto = this._config.radar_source === "auto";
    const sources = auto ? Object.values(RADAR_NAMES).map((n) => ` · ${n}`) : [""];
    const samples = ["Radar loading…", "Radar unavailable"];
    if (this._config.forecast_button) {
      samples.push("Forecast loading…", "Forecast unavailable");
      for (const t of TIME_SAMPLES) samples.push(forecastLabel(18 * 60 + 45, t));
    }
    for (const t of TIME_SAMPLES) {
      samples.push("Updated " + t);
      for (const who of sources) samples.push(t + " (latest)" + who);
    }
    const el = document.createElement("span"); el.className = "time";
    const sizer = document.createElement("span"); sizer.className = "sizer"; sizer.setAttribute("aria-hidden", "true");
    sizer.textContent = samples.join("\n");
    this._timeText = document.createElement("span");
    el.append(sizer, this._timeText);
    return el;
  }

  _timeStatus(text) { if (this._timeText && !this._forecastOn && !this._fFlash) this._timeText.textContent = text; }

  async _loadForecast() {
    this._fAbort?.abort();
    const ac = (this._fAbort = new AbortController());
    const timer = setTimeout(() => ac.abort(), FORECAST_TIMEOUT);
    try {
      const latest = await forecastFetch(FORECAST_DATA + "conus/latest.json", "json", ac.signal);
      if (!forecastPath(latest?.catalog) || !latest.latest_cycle) throw new Error("Unexpected forecast index");
      let cat = this._fCatalog;
      if (!cat || cat.cycle !== latest.latest_cycle) cat = await forecastFetch(FORECAST_DATA + latest.catalog, "json", ac.signal);
      if (this._fAbort !== ac || !this._map) return;
      const next = forecastFrames(cat, this._config, Date.now());
      const cur = this._forecastOn ? this._forecast?.frames[this._fIdx]?.time : null;
      this._fCatalog = cat;
      this._forecast = next;
      this._fIdx = cur ? next.frames.reduce((b, f, i) => (Math.abs(f.time - cur) < Math.abs(next.frames[b].time - cur) ? i : b), 0) : 0;
      this._setForecastDown(false);
      if (this._forecastOn) this._showForecast(this._fIdx);
    } catch (e) {
      if (this._fAbort !== ac || !this._map) return;
      this._forecastFailed(e);
    } finally { clearTimeout(timer); }
  }

  _forecastFailed(e) {
    console.warn("map-overlay-card: forecast failed", e);
    this._forecast = null;
    this._setForecastDown(true);
  }

  _setForecastDown(down) {
    this._fDown = down;
    if (!this._fBtn) return;
    this._fBtn.classList.toggle("down", down);
    this._fBtn.setAttribute("aria-disabled", String(down));
    this._fBtn.title = down ? "Forecast unavailable" : FORECAST_TITLE;
    if (down && this._forecastOn) { this._setForecast(false); this._flashForecastDown(); }
  }

  _flashForecastDown() {
    clearTimeout(this._fFlash);
    this._timeText.textContent = "Forecast unavailable";
    this._fFlash = setTimeout(() => { this._fFlash = null; if (this._map) this._show(this._idx); }, 4000);
  }

  _radarAttribution(on) {
    const attr = this._map.attributionControl;
    this._map.eachLayer((l) => {
      if (!l._mocAttr) return;
      if (on) attr.addAttribution(l._mocAttr); else attr.removeAttribution(l._mocAttr);
    });
  }

  _setForecast(on, radarOn) {
    if (on === this._forecastOn || !this._map) return;
    if (on) {
      clearTimeout(this._fFlash); this._fFlash = null;
      this._radarBefore = this._radarOn;
      this._radarOn = false;
      this._thawRadar();
      this._show(this._idx);
      this._radarAttribution(false);
      this._forecastOn = true;
      this._hold = false;
      this._fIdx = 0;
      if (this._fCatalog) {
        try { this._forecast = forecastFrames(this._fCatalog, this._config, Date.now()); }
        catch (e) { this._forecastFailed(e); return; }
      }
      this._fStore = this._fStore || new ForecastStore();
      this._fLayer.setOpacity(this._opacity);
      this._fLayer.addTo(this._map);
    } else {
      this._map.removeLayer(this._fLayer);
      this._fLayer.setImage(null, null);
      this._fShown = null;
      this._fStore?.keep([]);
      this._forecastOn = false;
      this._radarAttribution(true);
      this._radarOn = radarOn ?? this._radarBefore;
      this._show(this._idx);
      this._restartAnim();
    }
    this._radarBtn.classList.toggle("on", this._radarOn);
    this._fBtn.classList.toggle("on", on);
    this._fCtl.hidden = !on;
    if (on) { this._showForecast(0); this._placeForecastCtl(); this._restartAnim(); }
  }

  _placeForecastCtl() {
    const f = this._fCtl;
    if (!f || f.hidden || !this._map) return;
    cancelAnimationFrame(this._fPlace);
    this._fPlace = requestAnimationFrame(() => {
      if (this._fCtl !== f || f.hidden || !this._map) return;
      f.style.bottom = "";
      const a = this._map.attributionControl.getContainer()?.getBoundingClientRect();
      const r = f.getBoundingClientRect();
      if (a?.width && r.right > a.left && r.bottom > a.top - 4) {
        const lift = r.bottom - a.top + 6;
        f.style.bottom = (parseFloat(getComputedStyle(f).bottom) + lift) + "px";
      }
    });
  }

  _stepForecast(i) {
    if (!this._forecast || !this._forecastOn) return;
    if (this._playing) { this._playing = false; this._playBtn.textContent = "▶"; clearInterval(this._animTimer); this._animTimer = null; }
    this._showForecast(Math.max(0, Math.min(this._forecast.frames.length - 1, i)));
  }

  _showForecast(i) {
    this._radarCtl.style.display = "";
    this._fLayer.setOpacity(this._opacity);
    if (!this._forecast) { this._timeText.textContent = "Forecast loading…"; return; }
    const { frames, bounds } = this._forecast;
    this._fIdx = Math.max(0, Math.min(frames.length - 1, i));
    const f = frames[this._fIdx];
    const next = frames[(this._fIdx + 1) % frames.length];
    const store = this._fStore;
    this._timeText.textContent = forecastLabel(f.lead, formatTime(f.time));
    this._fRange.max = String(frames.length - 1);
    this._fRange.value = String(this._fIdx);
    this._fEnd.textContent = leadText(frames.at(-1).lead);
    const paint = (img) => {
      if (!img || !this._forecastOn || this._fStore !== store || this._forecast?.frames[this._fIdx] !== f) return;
      this._fShown = f.url;
      this._fLayer.setImage(img, bounds);
      store.keep([f.url, next.url]);
      if (next !== f) store.bitmap(next.url).catch(() => {});
    };
    store.keep([f.url, next.url, this._fShown]);
    const img = store.peek(f.url);
    if (img) paint(img);
    else store.bitmap(f.url).then(paint, (e) => {
      if (this._forecastOn && this._fStore === store && this._forecast?.frames[this._fIdx] === f) this._forecastFailed(e);
    });
    for (let k = 1; k <= FORECAST_AHEAD && k < frames.length; k++) store.blob(frames[(this._fIdx + k) % frames.length].url).catch(() => {});
  }

  _tickForecast() {
    const frames = this._forecast?.frames;
    if (!frames?.length) return;
    const last = frames.length - 1;
    if (this._fIdx === last && !this._hold) { this._hold = true; return; }
    const to = this._fIdx >= last ? 0 : this._fIdx + 1;
    if (!this._fStore.peek(frames[to].url)) {
      if (this._fShown === frames[this._fIdx].url) {
        const store = this._fStore, target = frames[to];
        store.bitmap(target.url).catch((e) => { if (this._forecastOn && this._fStore === store) this._forecastFailed(e); });
      }
      return;
    }
    this._hold = false;
    this._showForecast(to);
  }

  _toggle(layer) { if (this._map.hasLayer(layer)) { this._map.removeLayer(layer); return false; } layer.addTo(this._map); return true; }

  _resolvedSource() {
    const c = this._config;
    if (c.radar_source !== "auto") return c.radar_source;
    if (!this._map) return "rainviewer";
    const z = this._map.getZoom();
    const ctr = this._map.getCenter();
    if (z >= RADAR_AUTO_ZOOM && radarCovers(c.radar_detail_source, ctr.lat, ctr.lng)) return c.radar_detail_source;
    return "rainviewer";
  }

  // Keep the current radar picture on screen across a hard zoom. A one-step animated
  // zoom scales the live tiles, so that snapshot is removed in zoomanim.
  _freezeRadar() {
    const frame = this._frames?.[this._idx];
    const root = frame?.layer?.getContainer?.();
    if (!root || !this._map || !this._radarOn) return;
    const mapEl = this._map.getContainer();
    const mapRect = mapEl.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const canvas = document.createElement("canvas");
    canvas.className = "radar-hold";
    canvas.width = Math.max(1, Math.round(mapRect.width * dpr));
    canvas.height = Math.max(1, Math.round(mapRect.height * dpr));
    canvas.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;z-index:450;pointer-events:none;";
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let drew = false;
    for (const img of root.querySelectorAll("img.leaflet-tile")) {
      if (!img.complete || !img.naturalWidth) continue;
      const r = img.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      let op = 1, n = img;
      while (n && n !== mapEl) {
        const s = getComputedStyle(n);
        op *= parseFloat(s.opacity);
        if (s.visibility === "hidden" || s.display === "none") { op = 0; break; }
        n = n.parentElement;
      }
      if (!(op > 0.05)) continue;
      ctx.globalAlpha = Math.min(1, op);
      try { ctx.drawImage(img, r.left - mapRect.left, r.top - mapRect.top, r.width, r.height); drew = true; }
      catch (e) { /* a tile that cannot be drawn is skipped; the live layer remains */ }
    }
    if (!drew) return;
    this._thawRadar();
    mapEl.appendChild(canvas);
    this._holdCanvas = canvas;
  }

  _thawRadar() {
    this._holdCanvas?.remove();
    this._holdCanvas = null;
  }

  _thawWhenReady() {
    if (!this._holdCanvas || !this._map) return;
    if (this._resolvedSource() !== this._radarShown) return; // the source switch removes it when the new frame is up
    const layer = this._frames?.[this._idx]?.layer;
    const gone = () => { if (this._holdCanvas && this._resolvedSource() === this._radarShown) this._thawRadar(); };
    if (layer?._loading) layer.once("load", gone);
    else requestAnimationFrame(() => requestAnimationFrame(gone));
  }

  _syncRadar() {
    if (this._tornDown || !this._map) return;
    const source = this._resolvedSource();
    if (this._radarPending === source) return;
    this._refreshFrames(false);
  }

  async _frameTimes(source, signal) {
    const c = this._config;
    if (source === "rainviewer") {
      const r = await fetch(RV_API, { cache: "no-store", signal });
      if (!r.ok) throw new Error(`RainViewer HTTP ${r.status}`);
      const d = await r.json();
      const size = (window.devicePixelRatio || 1) >= 2 ? 512 : 256;
      let frames = (d.radar?.past || []).map((f) => ({ key: f.path, time: new Date(f.time * 1000), url: `${d.host}${f.path}/${size}/{z}/{x}/{y}/2/1_1.png` }));
      // Plain RainViewer keeps every frame the API returns. Automatic mode honors radar history.
      if (c.radar_source === "auto") {
        const cutoff = Date.now() - this._hours(source) * 3600000;
        const trimmed = frames.filter((f) => +f.time >= cutoff - 60000);
        if (trimmed.length >= 2) frames = trimmed;
      }
      return frames;
    }
    if (source === "nowcoast") {
      const r = await fetch(NOWCOAST_CAPS, { cache: "no-store", signal });
      if (!r.ok) throw new Error(`nowCOAST HTTP ${r.status}`);
      const xml = new DOMParser().parseFromString(await r.text(), "text/xml");
      let dim = null;
      for (const layer of xml.getElementsByTagName("Layer")) {
        const name = [...layer.children].find((e) => e.localName === "Name")?.textContent;
        if (name === NOWCOAST_LAYER || name?.endsWith(":" + NOWCOAST_LAYER)) {
          dim = [...layer.children].find((e) => e.localName === "Dimension" && e.getAttribute("name") === "time");
          if (dim) break;
        }
      }
      if (!dim) dim = [...xml.getElementsByTagName("Dimension")].find((e) => e.getAttribute("name") === "time");
      if (!dim) throw new Error("nowCOAST: no time dimension in capabilities");
      const avail = dim.textContent.trim().split(",").map((t) => new Date(t.trim())).filter((d) => !Number.isNaN(+d)).sort((a, b) => a - b);
      if (!avail.length) throw new Error("nowCOAST: empty time list");
      const latest = +avail[avail.length - 1];
      const step = c.radar_step_minutes * 60000;
      const n = Math.max(2, Math.floor((this._hours(source) * 3600000) / step) + 1);
      const picked = [];
      for (let i = n - 1; i >= 0; i--) {
        const target = latest - i * step;
        if (target < +avail[0] - step / 2) continue;
        let best = avail[0];
        for (const a of avail) if (Math.abs(a - target) < Math.abs(best - target)) best = a;
        if (!picked.length || +picked[picked.length - 1] !== +best) picked.push(best);
      }
      return picked.map((t) => ({ key: t.toISOString(), time: t }));
    }
    // NEXRAD (Iowa Environmental Mesonet): 5-minute composites, ~5-10 min latency.
    const step = c.radar_step_minutes * 60000;
    const latest = Math.floor((Date.now() - 10 * 60000) / 300000) * 300000;
    const n = Math.max(2, Math.floor((this._hours(source) * 3600000) / step) + 1);
    const out = [];
    for (let i = n - 1; i >= 0; i--) { const t = new Date(latest - i * step); out.push({ key: t.toISOString(), time: t }); }
    return out;
  }

  _hours(source) { return Math.min(this._config.radar_hours, SOURCE_MAX_HOURS[source] || 24); }

  _makeLayer(f, source) {
    const layer = this._radarLayer(f, source);
    if (this._config.forecast_button) {
      layer._mocAttr = RADAR_ATTR[source];
      layer.getAttribution = () => (this._forecastOn ? undefined : layer._mocAttr);
    }
    return layer;
  }

  _radarLayer(f, source) {
    const common = { opacity: 0, zIndex: 400 };
    if (source === "rainviewer") {
      return sharpRadarLayer(L.tileLayer(f.url, { ...common, maxNativeZoom: 7, maxZoom: 19, tileSize: 256, attribution: RADAR_ATTR.rainviewer }));
    }
    if (source === "nowcoast") {
      return sharpRadarLayer(L.tileLayer.wms(NOWCOAST_WMS, {
        ...common, layers: NOWCOAST_LAYER, format: "image/png", transparent: true, version: "1.1.1", tileSize: 512,
        time: f.key.replace(/\.\d{3}Z$/, "Z"), attribution: RADAR_ATTR.nowcoast,
      }));
    }
    return sharpRadarLayer(L.tileLayer.wms(NEXRAD_WMS, {
      ...common, className: this._config.radar_smoothing ? "radar-smooth" : "",
      layers: "nexrad-n0q-wmst", format: "image/png", transparent: true, version: "1.1.1", tileSize: 512, zoomOffset: 0,
      time: f.key.replace(/\.\d{3}Z$/, "Z"), attribution: RADAR_ATTR.nexrad,
    }));
  }

  async _framesFor(source, force, signal) {
    const ttl = this._config.radar_refresh_minutes * 60000;
    const hit = this._radarCache?.get(source);
    if (!force && hit && Date.now() - hit.at < ttl) return hit.list.map((f) => ({ ...f, time: new Date(f.time) }));
    const list = await this._frameTimes(source, signal);
    this._radarCache = this._radarCache || new Map();
    this._radarCache.set(source, { at: Date.now(), list: list.map((f) => ({ key: f.key, url: f.url, time: +f.time })) });
    return list;
  }

  _discardRadar(frames) {
    if (!this._map) return;
    for (const f of frames) if (f.layer && !this._frames.includes(f)) this._map.removeLayer(f.layer);
  }

  async _refreshFrames(force) {
    if (this._tornDown || !this._map) return;
    const source = this._resolvedSource();
    clearTimeout(this._handoffTimer); this._handoffTimer = null;
    if (this._radarIncoming) { const leftover = this._radarIncoming; this._radarIncoming = null; this._discardRadar(leftover); }
    this._radarGen = (this._radarGen || 0) + 1;
    const gen = this._radarGen;
    this._radarAbort?.abort();
    const ac = (this._radarAbort = new AbortController());
    this._radarPending = source;
    let list;
    try { list = await this._framesFor(source, force === true, ac.signal); }
    catch (e) {
      if (ac.signal.aborted || gen !== this._radarGen || this._tornDown) return;
      this._radarPending = this._radarShown;
      console.warn("map-overlay-card: radar frame list failed", e);
      if (this._timeEl && !this._frames.length) this._timeStatus("Radar unavailable");
      return;
    }
    if (this._tornDown || !this._map || gen !== this._radarGen) return;
    const switching = this._radarShown != null && this._radarShown !== source && this._frames.length > 0;
    if (switching && !list.length) { this._radarPending = this._radarShown; if (this._timeEl) this._timeStatus("Radar unavailable"); return; }
    const reuse = new Map((switching ? [] : this._frames).map((f) => [f.key, f]));
    const next = list.map((f) => reuse.get(f.key) || { ...f, source, layer: this._makeLayer(f, source) });
    const showAt = switching ? this._matchFrame(next) : Math.min(this._idx, Math.max(0, next.length - 1));
    const ordered = next[showAt] ? [next[showAt], ...next.filter((_, i) => i !== showAt)] : next;
    const layer = next[showAt]?.layer;
    const wait = Boolean(switching && this._radarOn && layer);
    const commit = () => {
      if (this._radarIncoming === next) this._radarIncoming = null;
      if (this._tornDown || !this._map || gen !== this._radarGen) { this._discardRadar(next); return; }
      const drop = this._frames.filter((f) => !next.includes(f));
      this._frames = next;
      this._radarShown = source;
      this._radarPending = source;
      this._idx = !switching && !this._playing ? Math.max(0, next.length - 1) : showAt;
      this._show(this._idx);
      for (const f of drop) this._map.removeLayer(f.layer);
      // Leave the held picture up for this paint, then drop it once the new tiles are on screen.
      requestAnimationFrame(() => { if (gen === this._radarGen) this._thawRadar(); });
    };
    if (wait) {
      this._radarIncoming = next;
      let started = false;
      const go = () => {
        if (started) return;
        started = true;
        clearTimeout(this._handoffTimer); this._handoffTimer = null;
        const finish = () => {
          if (gen !== this._radarGen || this._tornDown || !this._map) {
            if (this._radarIncoming === next) this._radarIncoming = null;
            this._discardRadar(next);
            return;
          }
          commit();
        };
        // One frame for tile opacity, then the next frame swaps so the old picture stays up until the new one is drawn.
        requestAnimationFrame(() => requestAnimationFrame(finish));
      };
      layer.once("load", go);
      this._handoffTimer = setTimeout(go, 8000);
    }
    for (const f of ordered) if (!this._map.hasLayer(f.layer)) f.layer.addTo(this._map);
    if (!wait) commit();
  }

  // Keep the loop on the closest time so a source switch doesn't jump to the start.
  _matchFrame(next) {
    if (!next.length) return 0;
    const cur = this._frames[this._idx]?.time;
    if (!cur) return next.length - 1;
    if (!this._playing && this._idx === this._frames.length - 1) return next.length - 1;
    let best = 0;
    for (let i = 1; i < next.length; i++) if (Math.abs(+next[i].time - +cur) < Math.abs(+next[best].time - +cur)) best = i;
    return best;
  }

  _show(i) {
    if (this._forecastOn) {
      if (this._frames.length) this._idx = Math.min(i, this._frames.length - 1);
      this._frames.forEach((f) => f.layer.setOpacity(0));
      this._showForecast(this._fIdx);
      return;
    }
    if (this._radarCtl) this._radarCtl.style.display = this._radarOn ? "" : "none";
    if (!this._radarOn && this._timeEl) {
      // Radar off: show when the map/traffic was last updated instead of a radar frame time.
      this._timeStatus("Updated " + formatTime(this._lastUpdate || new Date()));
    }
    if (!this._frames.length) return;
    this._idx = i;
    this._frames.forEach((f, j) => f.layer.setOpacity(this._radarOn && j === i ? this._opacity : 0));
    const f = this._frames[i];
    if (this._timeEl && this._radarOn && !this._fFlash) {
      const who = this._config.radar_source === "auto" && this._radarShown ? ` · ${RADAR_NAMES[this._radarShown]}` : "";
      this._timeText.textContent = formatTime(f.time) + (i === this._frames.length - 1 ? " (latest)" : "") + who;
    }
  }

  _restartAnim() {
    clearInterval(this._animTimer); this._animTimer = null;
    if (!this._map) return;
    if (this._forecastOn) {
      if (this._playing) this._animTimer = setInterval(() => this._tickForecast(), this._frameMs);
      return;
    }
    if (this._playing) {
      this._animTimer = setInterval(() => {
        if (!this._frames.length) return;
        // hold a little longer on the latest frame
        const last = this._frames.length - 1;
        if (this._idx === last && !this._hold) { this._hold = true; return; }
        this._hold = false;
        this._show(this._idx >= last ? 0 : this._idx + 1);
      }, this._frameMs);
    } else if (this._frames.length) this._show(this._frames.length - 1);
  }

  _updateHome() {
    const c = this._config;
    if (!this._map || !c?.show_home_marker || !this._hass || !c.home_entity) return;
    const s = this._hass.states?.[c.home_entity];
    const lat = s?.attributes?.latitude, lon = s?.attributes?.longitude;
    if (typeof lat !== "number" || typeof lon !== "number") return;
    if (!this._home) this._home = L.circleMarker([lat, lon], { radius: 7, color: "#fff", weight: 2, fillColor: "#2a7de1", fillOpacity: 1, zIndex: 900 }).bindTooltip(esc(s.attributes.friendly_name || "Home")).addTo(this._map);
    else this._home.setLatLng([lat, lon]);
  }
}

// Visual editor: HA's ha-form, but shown with the effective defaults filled in.
// Only keys the user actually changes (or already had) are written back, so the
// saved config stays minimal and never gains home coordinates unless the pin is set.
const FORM_DEFAULT_KEYS = ["zoom", "height", "radar_source", "radar_detail_source", "radar_hours", "radar_step_minutes", "radar_opacity",
  "traffic_refresh_minutes", "radar_refresh_minutes", "show_radar", "show_flow", "show_incidents", "show_people",
  "show_zones", "show_quakes", "quake_min_magnitude", "quake_refresh_minutes", "quake_units", "full_height", "dark", "autoplay", "show_home_marker", "radar_smoothing", "forecast_button", "forecast_hours", "forecast_step_minutes"];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function formData(config) {
  const d = {};
  for (const k of FORM_DEFAULT_KEYS) d[k] = DEFAULTS[k];
  d.tomtom_key = "";
  const out = { ...d, ...config };
  out.forecast_step_minutes = String(out.forecast_step_minutes);
  // YAML latitude/longitude: show them on the pin instead of the home location.
  if (!config.location && typeof config.latitude === "number" && typeof config.longitude === "number") out.location = { latitude: config.latitude, longitude: config.longitude };
  return out;
}
function formToConfig(orig, data) {
  const out = { ...orig };
  for (let [k, v] of Object.entries(data)) {
    if (k === "forecast_step_minutes" && typeof v === "string" && v !== "") v = Number(v);
    const had = Object.prototype.hasOwnProperty.call(orig, k);
    const empty = v === undefined || v === null || (Array.isArray(v) && !v.length) || (k === "location" && !(v && typeof v.latitude === "number"));
    if (empty) { if (had && k !== "tomtom_key") delete out[k]; continue; }
    if (k === "location" && !had && v.latitude === orig.latitude && v.longitude === orig.longitude) continue; // pin not moved
    if (k === "location" && !had && "latitude" in orig) { delete out.latitude; delete out.longitude; } // moved: location replaces flat coords
    if (!had && k in DEFAULTS && same(v, DEFAULTS[k])) continue; // unchanged default: keep YAML minimal
    if (!had && k === "tomtom_key" && v === "") continue;
    out[k] = v;
  }
  for (const k of Object.keys(out)) if (!(k in data) && FORM_DEFAULT_KEYS.includes(k) && out[k] === undefined) delete out[k];
  return out;
}
class MapOverlayCardEditor extends HTMLElement {
  setConfig(config) {
    MapOverlayCard.getConfigForm().assertConfig(config); // throwing switches HA to the YAML editor
    this._config = config; this._render();
  }
  set hass(h) { this._hass = h; if (this._form) this._form.hass = h; else this._render(); }
  _render() {
    if (!this._config || !this._hass) return;
    const f = MapOverlayCard.getConfigForm();
    // Radar history max follows the selected source.
    const src = this._config.radar_source || DEFAULTS.radar_source;
    const detail = this._config.radar_detail_source || DEFAULTS.radar_detail_source;
    const hoursSrc = src === "auto" ? detail : src;
    const fix = (sch) => sch.flatMap((x) => {
      if (x.schema) return [{ ...x, schema: fix(x.schema) }];
      if (x.name === "radar_detail_source" && src !== "auto") return [];
      if (x.name === "radar_hours") return [{ ...x, selector: { number: { ...x.selector.number, max: SOURCE_MAX_HOURS[hoursSrc] } } }];
      return [x];
    });
    f.schema = fix(f.schema);
    // Radius unit follows quake_units.
    const unit = (this._config.quake_units || DEFAULTS.quake_units) === "metric" ? "km" : "mi";
    const fixU = (sch) => sch.map((x) => (x.schema ? { ...x, schema: fixU(x.schema) } : x.name === "quake_radius" ? { ...x, selector: { number: { ...x.selector.number, unit_of_measurement: unit } } } : x));
    f.schema = fixU(f.schema);
    // Per-person overrides: optional name and picture (HA media selector with image upload -> image_upload integration).
    const st = this._hass.states || {};
    const ids = trackedIds(st, (this._config.entities || []).map((e) => (typeof e === "string" ? e : e.entity)));
    const fname = (id) => st[id]?.attributes?.friendly_name || id;
    if (ids.length) f.schema.push({ type: "expandable", name: "", title: "Names", schema: ids.map((id) => ({ name: `pname:${id}`, selector: { text: {} } })) });
    // Loader: a media selector makes HA load ha-picture-upload (used below for cropped pictures) if it isn't loaded yet.
    if (!customElements.get("ha-picture-upload")) f.schema.push({ name: "_loader", selector: { media: { image_upload: true } } });
    this._picIds = ids; this._fname = fname;
    const lab = f.computeLabel;
    const labelFn = (x) => (x.name?.startsWith("pname:") ? `${fname(x.name.slice(6))}: name` : x.name?.startsWith("pimg:") ? `${fname(x.name.slice(5))}: picture` : lab(x));
    const baseHelper = f.computeHelper;
    f.computeHelper = (x) => (x.name === "radar_hours" ? radarHelper(src, detail) : x.name === "radar_source" && src === "auto" ? "RainViewer out, US radar from zoom 8" : baseHelper(x));
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.addEventListener("value-changed", (ev) => {
        ev.stopPropagation();
        const v = { ...ev.detail.value }; delete v._loader;
        const people = JSON.parse(JSON.stringify(this._config.people || {}));
        for (const k of Object.keys(v)) {
          const m = k.match(/^pname:(.+)$/); if (!m) continue;
          // Keep the text exactly as typed (spaces included) so typing isn't disturbed; the card trims
          // leading/trailing spaces when it uses the name. Blank -> override removed.
          const raw = typeof v[k] === "string" ? v[k] : ""; delete v[k];
          (this._nameDraft = this._nameDraft || {})[m[1]] = raw;
          if (raw.trim()) (people[m[1]] = people[m[1]] || {}).name = raw; else if (people[m[1]]) delete people[m[1]].name;
        }
        for (const id of Object.keys(people)) if (!Object.keys(people[id]).length) delete people[id];
        v.people = Object.keys(people).length ? people : undefined;
        const cfg = formToConfig(this._config, v);
        // Keep the user's own radar_hours; the form only shows it trimmed to the source cap.
        const prev = this._config.radar_hours;
        if (typeof prev === "number" && ev.detail.value.radar_hours === this._shownHours && prev > this._shownHours) cfg.radar_hours = prev;
        this._config = cfg; this._render();
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: cfg }, bubbles: true, composed: true }));
      });
      this.appendChild(this._form);
    }
    this._form.schema = f.schema; this._form.computeLabel = labelFn;
    this._form.computeHelper = (x) => (x.name?.startsWith("pname:") ? "Empty = entity name" : x.name === "_loader" ? "" : f.computeHelper(x));
    this._form.hass = this._hass;
    const data = formData(this._config);
    data.radar_hours = this._shownHours = Math.min(data.radar_hours, SOURCE_MAX_HOURS[hoursSrc]);
    delete data.people;
    for (const id of ids) data[`pname:${id}`] = this._nameDraft?.[id] ?? this._config.people?.[id]?.name ?? "";
    this._renderPics();
    this._form.data = data;
  }
}
// Pill size used for overlap grouping (pill 46px tall; avatar 40 + name up to 170px + padding).
const PILL_H = 50, PILL_W = 220;
// Sharp avatars: browsers shrink a 512px photo to 40px in one step, which aliases/blurs. Pre-scale once per
// image to exactly 40 x devicePixelRatio with stepwise halving + high-quality smoothing, cover-cropped square.
const AV = 40, _sharp = new Map();
window.__mocSharpen = (img) => {
  if (img.dataset.sharp || !img.naturalWidth) return;
  const dpr = Math.min(4, Math.max(1, window.devicePixelRatio || 1)), px = Math.round(AV * dpr), key = img.src + "@" + px;
  const done = (url) => { img.dataset.sharp = "1"; if (url) img.src = url; };
  if (_sharp.has(key)) return done(_sharp.get(key));
  try {
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (side <= px) return done(null); // already small: nothing to gain
    let c = document.createElement("canvas"); c.width = c.height = side;
    let x = c.getContext("2d"); x.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, side, side);
    let cur = side;
    while (cur / 2 >= px) { const n = document.createElement("canvas"); n.width = n.height = Math.round(cur / 2);
      const nx = n.getContext("2d"); nx.imageSmoothingQuality = "high"; nx.drawImage(c, 0, 0, n.width, n.height); c = n; cur = n.width; }
    const f = document.createElement("canvas"); f.width = f.height = px; const fx = f.getContext("2d"); fx.imageSmoothingQuality = "high";
    fx.drawImage(c, 0, 0, px, px);
    const url = f.toDataURL("image/png"); _sharp.set(key, url); done(url);
  } catch (e) { done(null); } // cross-origin image without CORS: keep the original
};

// Which entities get a marker. Default (no list): every person.* plus every device_tracker.* with GPS that no
// person lists in its device_trackers attribute. With a list: those entities, plus the people who own listed trackers
// (the tracker is shown through its person, with the person's name and picture). Trackers owned by a shown person are hidden.
function trackedIds(st, list) {
  const gps = (id) => typeof st[id]?.attributes?.latitude === "number" && typeof st[id]?.attributes?.longitude === "number";
  const owner = {};
  for (const id of Object.keys(st)) if (id.startsWith("person.")) for (const t of st[id].attributes?.device_trackers || []) owner[t] ??= id;
  let ids = list && list.length ? [...list] : Object.keys(st).filter((id) => id.startsWith("person.") || (id.startsWith("device_tracker.") && gps(id)));
  for (const id of [...ids]) if (owner[id] && !ids.includes(owner[id])) ids.splice(ids.indexOf(id), 0, owner[id]);
  ids = [...new Set(ids)];
  return ids.filter((id) => !(owner[id] && ids.includes(owner[id])));
}

// Per-person pictures: HA's own ha-picture-upload with the same square/round crop settings as Settings > People
// (dialog-person-detail: crop, select-media, cropOptions { round: true, quality: 0.75, aspectRatio: 1 }).
// It uploads to the image_upload integration and returns /api/image/serve/<id>/512x512.
const PERSON_CROP = { round: true, quality: 0.75, aspectRatio: 1 };
MapOverlayCardEditor.prototype._renderPics = function () {
  const ids = this._picIds || [];
  if (!this._pics) { this._pics = document.createElement("div"); this._pics.className = "moc-pics"; this.appendChild(this._pics); }
  if (!ids.length) { this._pics.replaceChildren(); return; }
  if (!customElements.get("ha-picture-upload")) {
    if (!this._waitPic) { this._waitPic = true; customElements.whenDefined("ha-picture-upload").then(() => this._render()); }
    this._pics.textContent = "";
    return;
  }
  const key = ids.join("|");
  if (this._picsKey !== key) {
    this._picsKey = key; this._pics.replaceChildren();
    const h = document.createElement("div"); h.textContent = "Pictures"; h.style.cssText = "font-weight:500;margin:16px 0 4px"; this._pics.appendChild(h);
    for (const id of ids) {
      const row = document.createElement("div"); row.style.cssText = "margin:8px 0";
      const lab = document.createElement("div"); lab.textContent = `${this._fname(id)}: picture (empty = entity picture)`; lab.style.cssText = "font-size:14px;margin-bottom:4px";
      const up = document.createElement("ha-picture-upload");
      up.hass = this._hass; up.crop = true; up.selectMedia = true; up.cropOptions = PERSON_CROP; up.dataset.id = id;
      up.addEventListener("change", () => {
        const people = JSON.parse(JSON.stringify(this._config.people || {}));
        if (up.value) (people[id] = people[id] || {}).image = up.value;
        else if (people[id]) { delete people[id].image; if (!Object.keys(people[id]).length) delete people[id]; }
        const cfg = { ...this._config }; if (Object.keys(people).length) cfg.people = people; else delete cfg.people;
        this._config = cfg;
        this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: cfg }, bubbles: true, composed: true }));
      });
      row.append(lab, up); this._pics.appendChild(row);
    }
  }
  for (const up of this._pics.querySelectorAll("ha-picture-upload")) {
    up.hass = this._hass;
    const img = this._config.people?.[up.dataset.id]?.image;
    up.value = typeof img === "string" ? img : null;
  }
};
if (!customElements.get("map-overlay-card-editor")) customElements.define("map-overlay-card-editor", MapOverlayCardEditor);

if (!customElements.get("map-overlay-card")) customElements.define("map-overlay-card", MapOverlayCard);
window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "map-overlay-card"))
  window.customCards.push({
    type: "map-overlay-card",
    name: "Map Overlay Card",
    description: "One map with live traffic (TomTom), an animated weather radar loop and people.",
    preview: true,
    documentationURL: "https://github.com/codemonkey2k5/map-overlay-card",
  });
console.info(`%c MAP-OVERLAY-CARD %c v${VERSION} `, "background:#2a7de1;color:#fff", "");
