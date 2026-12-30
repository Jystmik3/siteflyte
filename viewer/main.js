import 'ol/ol.css';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import TileLayer from 'ol/layer/Tile.js';
import WebGLTileLayer from 'ol/layer/WebGLTile.js';
import VectorLayer from 'ol/layer/Vector.js';
import OSM from 'ol/source/OSM.js';
import XYZ from 'ol/source/XYZ.js';
import GeoTIFF from 'ol/source/GeoTIFF.js';
import VectorSource from 'ol/source/Vector.js';
import Draw, { createBox, createRegularPolygon } from 'ol/interaction/Draw.js';
import Modify from 'ol/interaction/Modify.js';
import Collection from 'ol/Collection.js';
import { defaults as defaultInteractions } from 'ol/interaction/defaults.js';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import { renderProfile } from './profile.js';
import ScaleLine from 'ol/control/ScaleLine.js';
import Attribution from 'ol/control/Attribution.js';
import { Style, Stroke, Fill, Text, Circle as CircleStyle } from 'ol/style.js';
import proj4 from 'proj4';
import { register } from 'ol/proj/proj4.js';
import { transform } from 'ol/proj.js';
import { computeVolume, computeChange, sampleHeights } from './volume.js';
import { fmt, planarLength, planarArea, distanceText, areaText, vertexZFt, pointText, latLonText, pointLatLonText } from './measure.js';
import { createMeasureRunner } from './measurerun.js';
import { siteCrs, localCrs, flightDisplayFt, footerText, NO_SYSTEM } from './crs.js';
import { loadSite, flightFile, renderTimeline, decorateHeader, setupSidebar, renderHandoverPanel, watchFlightUpdates, DATA_BASE } from './site.js';
import { esriKey } from './settings.js';
import GeoJSON from 'ol/format/GeoJSON.js';
import { parseView, viewHash, makeSwipe, setupComparePanel } from './compare.js';
import { setupPanoramas, closePanorama } from './panoramas.js';
import { setupOverlays } from './overlays.js';
import { showProjectPoints } from './drawinglayer.js';
import { NO_FLIGHTS, dayOf, flightWasUpdated, FLIGHT_UPDATED } from './flightfiles.js';
import { threeDLink } from './threed.js';
import { setupSnapshot, creditCanvas } from './snapshot.js';
import { setupMarkupLayer, HIDDEN_NOTE, fillNumbered, isNote, isPin, pinLabel, markupMapText, markupRowText } from './markuplayer.js';
import { createEmpty, extend, buffer, intersects } from 'ol/extent.js';

const $ = (id) => document.getElementById(id);
const status = (msg) => { $('status').textContent = msg; };

const site = await loadSite();
if (!site.flights.length) {
  status(NO_FLIGHTS);
  $('flight').textContent = '';
  $('site-name').textContent = site.name ?? site.site;
  decorateHeader(site);
  document.title = `${site.name ?? site.site} · SiteFlyte`;
  // A module can't return early: wait forever so nothing below runs (and nothing is logged).
  await new Promise(() => {});
}
// The site's own coordinate system (from site.json). A site with photos and no map has none and
// needs none: it is measured in local feet and shows latitude and longitude (crs.local).
const crs = siteCrs(site) ?? (site.flights.every((f) => f.mediaOnly) ? localCrs(site.mediaDays) : null);
if (!crs) {
  status(NO_SYSTEM);
  $('flight').textContent = '';
  $('site-name').textContent = site.name ?? site.site;
  decorateHeader(site);
  document.title = `${site.name ?? site.site} · SiteFlyte`;
  await new Promise(() => {});
}
watchFlightUpdates(site);
proj4.defs(crs.key, crs.proj4);
register(proj4);
$('crs-text').textContent = footerText(site).map;
let view = parseView(site);
// `flight` is what single view shows; in compare it's flight 1 (left/top). Layers *B are flight 2.
let flight = view.compare ? view.a : view.flight;

// Basemaps. USGS National Map tiles are public domain (US only, cached to zoom 16, upscaled beyond).
const usgs = (service, label) => new XYZ({
  url: `https://basemap.nationalmap.gov/arcgis/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`,
  maxZoom: 16, crossOrigin: 'anonymous',
  attributions: `${label}: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map" target="_blank" rel="noopener">USGS The National Map</a>`,
});
// Esri (ArcGIS Location Platform, basemap-only key restricted by referrer). The key is the copy's own
// setting, sent in site.json (settings.js); it is never built into these files.
// Without a key the Esri options are left out and USGS satellite remains.
const ESRI_KEY = esriKey(site);
const POWERED = '<a href="https://www.esri.com" target="_blank" rel="noopener">Powered by Esri</a>';
const esriImagery = () => new XYZ({
  url: `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=${ESRI_KEY}`,
  maxZoom: 22, crossOrigin: 'anonymous',
  attributions: `Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community | ${POWERED}`,
});
// Static basemap tiles are 512 px, so their level 0 matches OpenLayers' 512 px grid directly.
const esriStatic = (style, credit) => new XYZ({
  url: `https://static-map-tiles-api.arcgis.com/arcgis/rest/services/static-basemap-tiles-service/v1/arcgis/${style}/static/tile/{z}/{y}/{x}?token=${ESRI_KEY}`,
  tileSize: 512, maxZoom: 22, crossOrigin: 'anonymous',
  attributions: `${credit} | ${POWERED}`,
});
const BASEMAPS = {
  streets: () => new OSM(),
  ...(ESRI_KEY && {
    'esri-imagery': esriImagery,
    'esri-hybrid': esriImagery,
  }),
  satellite: () => usgs('USGSImageryOnly', 'Imagery'),
  topo: () => usgs('USGSTopo', 'Topo'),
};
if (ESRI_KEY) {
  document.querySelector('#basemap option[value="satellite"]').insertAdjacentHTML('beforebegin',
    '<option value="esri-imagery">Satellite (Esri)</option><option value="esri-hybrid">Satellite + labels (Esri)</option>');
}
// Esri's "imagery/labels" style is only the transparent label overlay, drawn just above the imagery.
const LABELS = {
  'esri-hybrid': () => esriStatic('imagery/labels', 'Labels: Esri, TomTom, Garmin, USGS, © OpenStreetMap contributors'),
};
const base = new TileLayer({ source: new OSM() });
const baseLabels = new TileLayer({ visible: false });

// Same geotiff.js block-cache issue as in volume.js: give COG sources room so tiles don't come back truncated.
const COG_OPTS = { blockSize: 256 * 1024, cacheSize: 256 };
// A photo-only date has no map files: its layers have no source and draw nothing.
const makeOrthoSource = (f) => (f.mediaOnly ? null : new GeoTIFF({
  sources: [{ url: flightFile(f, 'ortho.cog.tif') }], sourceOptions: COG_OPTS, convertToRGB: 'auto', normalize: true, transition: 0,
}));
const makeDsmSource = (f) => (f.mediaOnly ? null : new GeoTIFF({
  sources: [{ url: flightFile(f, 'dsm.cog.tif') }], sourceOptions: COG_OPTS, normalize: false, interpolate: false, transition: 0,
}));
const ortho = new WebGLTileLayer({ source: makeOrthoSource(flight) });

// Display DSM (EPSG:3857 COG): GDAL converted the heights to METERS when reprojecting to web mercator
// (no vertical CRS), so convert back here. `dsmFtOf(f)` = feet per display-DSM unit for that flight
// (its own heights.displayFt; older flights: 1 m = 3.280833… US survey ft unless the site says otherwise).
// Each layer's style variable `k` is that factor, set when its flight is shown.
const dsmFtOf = (f) => flightDisplayFt(site, f);
// One color ramp across ALL flights (so the same color = the same elevation on every date), in feet.
const allFt = site.flights.flatMap((f) => f.dsmRangeFt ?? []);
const MIN_FT = Math.min(...allFt), MAX_FT = Math.max(...allFt);
const ramp = (t) => MIN_FT + t * (MAX_FT - MIN_FT);
const FT = (band, k) => ['*', ['band', band], ['var', k]]; // a band in feet
const LOW = (band, k) => ['<', ['band', band], ['-', ['/', MIN_FT, ['var', k]], 30]]; // tile padding / no data read as 0
const dsmStyle = () => ({
    variables: { k: dsmFtOf(flight) },
    color: ['case',
      ['!=', ['band', 1], ['band', 1]], [0, 0, 0, 0],            // NaN → transparent
      LOW(1, 'k'), [0, 0, 0, 0],                                 // tile padding / no data read as 0 → transparent
      ['interpolate', ['linear'], FT(1, 'k'),
        ramp(0.00), [43, 131, 186, 1],
        ramp(0.25), [171, 221, 164, 1],
        ramp(0.50), [255, 255, 191, 1],
        ramp(0.75), [253, 174, 97, 1],
        ramp(1.00), [215, 25, 28, 1]],
    ],
});
const dsm = new WebGLTileLayer({ source: makeDsmSource(flight), visible: false, opacity: 0.85, style: dsmStyle() });
// Compare: flight 2's layers, drawn only on its side of the divider.
const orthoB = new WebGLTileLayer({ visible: false });
const dsmB = new WebGLTileLayer({ visible: false, opacity: 0.85, style: dsmStyle() });

// Elevation change (compare only): both dates' display DSMs as bands 1 and 2 of one source, subtracted on
// the GPU. They must share a grid (same z19 web-mercator tiling and origin); the pipeline builds them that way.
// Heights in these COGs are display-DSM units (meters; see above), turned into feet with each date's own
// factor (k1, k2). Red = lower on date 2 (removed), blue = higher (added).
const makeChangeSource = (f1, f2) => new GeoTIFF({
  sources: [{ url: flightFile(f1, 'dsm.cog.tif') }, { url: flightFile(f2, 'dsm.cog.tif') }],
  sourceOptions: COG_OPTS, normalize: false, interpolate: false, transition: 0,
});
const D = ['-', FT(2, 'k2'), FT(1, 'k1')]; // ft
const change = new WebGLTileLayer({
  visible: false,
  opacity: 0.9,
  style: {
    variables: { scale: 5, dead: 0.25, k1: dsmFtOf(flight), k2: dsmFtOf(flight) }, // ± color range and no-change band, ft
    color: ['case',
      ['!=', ['band', 1], ['band', 1]], [0, 0, 0, 0],
      ['!=', ['band', 2], ['band', 2]], [0, 0, 0, 0],
      LOW(1, 'k1'), [0, 0, 0, 0],
      LOW(2, 'k2'), [0, 0, 0, 0],
      ['<', ['abs', D], ['var', 'dead']], [0, 0, 0, 0],
      ['interpolate', ['linear'], ['/', D, ['var', 'scale']],
        -1, [178, 24, 43, 1],
        -0.5, [239, 138, 98, 1],
        -0.0001, [253, 219, 199, 1],
        0.0001, [209, 229, 240, 1],
        0.5, [103, 169, 207, 1],
        1, [33, 102, 172, 1]],
    ],
  },
});

const drawn = new VectorSource();
// Measurement colors: yellow = saved markups (and everything when this viewer saves), cyan = this
// browser's own scratch measurements on a view-only link.
// Each finished one can also have its own color and opacity, picked in the details panel.
const SAVED = '#ffcc00', SCRATCH = '#4fd1ff';
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
const styleCache = {}; // not `new Map()`: Map here is OpenLayers' map
const lineStyle = (c, opacity = 1) => {
  const key = `${c}|${opacity}`;
  styleCache[key] ??= new Style({
    stroke: new Stroke({ color: rgba(c, opacity), width: 2.5 }),
    fill: new Fill({ color: rgba(c, 0.15 * opacity) }),
    image: new CircleStyle({ radius: 4, fill: new Fill({ color: rgba(c, opacity) }) }),
  });
  return styleCache[key];
};
const measureStyle = lineStyle(SAVED);
const scratchStyle = lineStyle(SCRATCH);
let markupMode = 'local'; // 'edit' | 'view' from the portal; 'local' when there is no markup service (dev)
const defaultColorOf = (f) => (f.get('saved') || markupMode !== 'view' ? SAVED : SCRATCH);
const colorOf = (f) => f.get('color') || defaultColorOf(f);
const opacityOf = (f) => Math.min(100, Math.max(10, Number(f.get('opacity')) || 100)) / 100;
// Dark label text on light colors, white on dark ones.
const inkOn = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? '#14171c' : '#ffffff';
};
// Finished measurements keep a number and a short label, drawn on the map and listed in the panel.
// The label stays solid at any opacity so it can always be read.
let selected = null; // the measurement open in the details panel
let reporting = false; // the markup report is copying the map: every markup drawn, hidden or not
const halo = new Style({ stroke: new Stroke({ color: '#ffffff', width: 7 }) });
const pinHalo = new Style({ image: new CircleStyle({ radius: 15, stroke: new Stroke({ color: '#ffffff', width: 3 }) }) }); // a selected pin
// The number sits in its own circle, in the contrasting color, so "1" next to "30.94 ft" can't be
// read as "130.94 ft". The circle and the label share one anchor (the line's middle, or the
// area's inside point), the label running to the right of the circle.
const labelPoint = (g) => {
  const t = g.getType();
  if (t === 'LineString') return new Point(g.getCoordinateAt(0.5));
  if (t === 'Polygon') return g.getInteriorPoint();
  return g;
};
// OpenLayers draws every circle (Image) before every label (Text), so the label box starts just
// past the circle's edge: it must never sit over the circle. Styles are cached like lineStyle's.
const labelGeometry = (feat) => labelPoint(feat.getGeometry());
const labelCache = {};
const finishedStyle = (f) => {
  const c = colorOf(f), ink = inkOn(c), n = String(f.get('n'));
  const dy = f.getGeometry().getType() === 'LineString' ? -14 : 0;
  const r = n.length > 2 ? 11 : 9;
  const text = markupMapText(f.get('kind'), f.get('name'), f.get('label'));
  const key = `${c}|${n}|${dy}|${text}`;
  labelCache[key] ??= [...(text ? [new Style({
    geometry: labelGeometry,
    text: new Text({
      text, font: 'bold 13px system-ui, sans-serif', overflow: true,
      fill: new Fill({ color: ink }), backgroundFill: new Fill({ color: c }), padding: [2, 5, 1, 4],
      textAlign: 'left', offsetX: r + 6, offsetY: dy,
    }),
  })] : []), new Style({
    geometry: labelGeometry,
    image: new CircleStyle({ radius: r, fill: new Fill({ color: ink }), stroke: new Stroke({ color: c, width: 2 }), displacement: [0, -dy] }),
    text: new Text({ text: n, font: 'bold 11px system-ui, sans-serif', fill: new Fill({ color: c }), offsetY: dy + 1, overflow: true }),
  })];
  const isPinGeom = f.getGeometry().getType() === 'Point';
  return [...(f === selected ? [isPinGeom ? pinHalo : halo] : []), lineStyle(c, opacityOf(f)), ...labelCache[key]];
};
const measures = new VectorLayer({ source: drawn, style: (f) => {
  if (!f.get('n')) return markupMode === 'view' ? scratchStyle : measureStyle;
  return reporting || markupLayer.shows(f === selected) ? finishedStyle(f) : null; // no style: not drawn, not clickable
} });
const markupLayer = setupMarkupLayer({
  dataBase: DATA_BASE, toggle: $('lyr-markups'), count: $('markup-count'),
  changed: () => {
    if (!markupLayer.on && selected) closeDetails(); // the open one goes too
    renderMeasureList();
    measures.changed();
  },
});

const map = new Map({
  target: 'map',
  // OpenLayers' own default is "only when the map has focus", and #map is focusable (tabindex, so
  // focus can come back to it from dialogs). Without this the wheel did nothing after any click in
  // the side panel until the map was clicked again.
  interactions: defaultInteractions({ onFocusOnly: false }),
  layers: [base, baseLabels, ortho, orthoB, dsm, dsmB, change, measures],
  controls: [new ScaleLine({ units: 'us' }), new Attribution({ collapsible: true })],
  view: new View({ center: [0, 0], zoom: 2, maxZoom: 24 }),
});

// Drone photos and 360° panoramas: pins for the shown flight; click one to open it.
const panos = setupPanoramas({
  map, dataBase: DATA_BASE,
  toggle: $('lyr-panos'), count: $('pano-count'),
  photoToggle: $('lyr-photos'), photoCount: $('photo-count'),
  videoToggle: $('lyr-videos'), videoCount: $('video-count'),
});
$('vid-close').onclick = () => panos.closeVideo();

// Plan overlays: under the markups, on every date; admins place them here.
const plans = setupOverlays({ map, dataBase: DATA_BASE, list: $('plan-list'), section: $('plans'), below: measures, crs: crs.local ? null : crs, off: site.markups === 'none' });
// ?coords=1 (staff): the site's project coordinates, the surveyor's points against the shots.
if (new URLSearchParams(location.search).get('coords') === '1' && site.markups !== 'none' && !crs.local) {
  showProjectPoints(map, DATA_BASE, crs.key, crs.hToFt).then((note) => { if (note) status(note); });
}
$('pano-close').onclick = closePanorama;

// A photo-only date: bring its pins into view, unless some already are and the map is not zoomed
// far out (`always` at the start).
const fitMedia = (always) => panos.loaded.then(() => {
  const e = flight.mediaOnly && panos.extent();
  if (!e) return;
  const size = map.getSize();
  const v = map.getView();
  if (always || !size || v.getResolution() > 5 || !intersects(v.calculateExtent(size), e)) v.fit(e, { padding: [60, 60, 60, 60], maxZoom: 19 });
});
if (flight.mediaOnly) fitMedia(true);
else ortho.getSource().getView().then((v) => {
  map.getView().fit(v.extent, { padding: [20, 20, 20, 20] });
}).catch((e) => status(`Ortho failed: ${e.message}`));
const watchTiles = (src) => src?.on('tileloaderror', () => status(flightWasUpdated() ? FLIGHT_UPDATED : 'A tile failed to load'));
watchTiles(ortho.getSource());

const syncLayers = () => {
  ortho.setVisible($('lyr-ortho').checked);
  dsm.setVisible($('lyr-dsm').checked);
  orthoB.setVisible(view.compare && $('lyr-ortho').checked);
  dsmB.setVisible(view.compare && $('lyr-dsm').checked);
  change.setVisible(view.compare && $('lyr-change').checked);
  $('change-wrap').hidden = !view.compare;
  $('change-legend').hidden = !change.getVisible();
};
$('lyr-change').onchange = syncLayers;
$('change-scale').onchange = (e) => {
  const ft = Number(e.target.value);
  change.updateStyleVariables({ scale: ft });
  $('change-max').textContent = `+${ft} ft`;
  $('change-min').textContent = `−${ft} ft`;
};
// Ortho opacity: lower it to see plan lines or the basemap through the imagery. Remembered per site,
// in this browser only; both dates of a comparison follow it.
const ORTHO_OPACITY_KEY = `siteflyte-ortho-opacity:${DATA_BASE}`;
const orthoOpacity = $('ortho-opacity');
try { const v = Number(localStorage.getItem(ORTHO_OPACITY_KEY)); if (v >= 10 && v <= 100) orthoOpacity.value = String(v); } catch { /* private mode */ }
const applyOrthoOpacity = () => {
  const v = Number(orthoOpacity.value) / 100;
  ortho.setOpacity(v); orthoB.setOpacity(v);
  $('ortho-opacity-pct').textContent = `${orthoOpacity.value}%`;
  orthoOpacity.disabled = !$('lyr-ortho').checked;
};
orthoOpacity.oninput = () => {
  try { localStorage.setItem(ORTHO_OPACITY_KEY, orthoOpacity.value); } catch { /* private mode */ }
  applyOrthoOpacity();
};
$('lyr-ortho').onchange = () => { syncLayers(); applyOrthoOpacity(); };
applyOrthoOpacity();
const BASEMAP_KEY = 'wdd-portal-basemap';
function setBasemap(name) {
  if (!BASEMAPS[name] && name !== 'none') name = 'streets';
  $('basemap').value = name;
  base.setVisible(name !== 'none');
  if (BASEMAPS[name]) base.setSource(BASEMAPS[name]());
  baseLabels.setVisible(!!LABELS[name]);
  baseLabels.setSource(LABELS[name] ? LABELS[name]() : null);
  try { localStorage.setItem(BASEMAP_KEY, name); } catch {}
}
$('basemap').onchange = (e) => setBasemap(e.target.value);
try { setBasemap(localStorage.getItem(BASEMAP_KEY) ?? 'streets'); } catch { setBasemap('streets'); }
setupSidebar(() => map.updateSize());
$('lyr-dsm').onchange = syncLayers;

// --- Compare swipe: each side's layers get a layer extent covering only their part of the map.
// (Not a GL scissor in 'prerender': OpenLayers clears the layer's canvas after that hook, so a scissored clear
// left stale pixels from earlier frames outside the clip, seen as smeared imagery past a flight's edge.)
const SIDE_LAYERS = [[ortho, 1], [dsm, 1], [orthoB, 2], [dsmB, 2]];
function updateClip() {
  const size = map.getSize();
  if (!view.compare || !size) { for (const [layer] of SIDE_LAYERS) layer.setExtent(undefined); return; }
  const [x0, y0, x1, y1] = map.getView().calculateExtent(size);
  const pad = Math.max(x1 - x0, y1 - y0); // outer edges well past the screen
  let e1, e2;
  if (swipe.split === 'h') {
    const cut = x0 + swipe.pos * (x1 - x0);
    e1 = [x0 - pad, y0 - pad, cut, y1 + pad]; e2 = [cut, y0 - pad, x1 + pad, y1 + pad];
  } else {
    const cut = y1 - swipe.pos * (y1 - y0); // top of the screen is max y
    e1 = [x0 - pad, cut, x1 + pad, y1 + pad]; e2 = [x0 - pad, y0 - pad, x1 + pad, cut];
  }
  for (const [layer, side] of SIDE_LAYERS) layer.setExtent(side === 1 ? e1 : e2);
}
const swipe = makeSwipe($('map'), () => updateClip());
map.getView().on('propertychange', updateClip);
map.on('change:size', updateClip);
// Which flight is under a map pixel (compare: depends on the side of the divider).
const sideAt = (px) => {
  if (!view.compare) return 1;
  const [w, h] = map.getSize();
  return (swipe.split === 'h' ? px[0] / w : px[1] / h) < swipe.pos ? 1 : 2;
};

// Cursor position in the site CRS (its own units), plus DSM elevation (ft) when the DSM layer is on.
map.on('pointermove', (e) => {
  if (crs.local) {
    const [lon, lat] = transform(e.coordinate, 'EPSG:3857', 'EPSG:4326');
    $('coords').textContent = latLonText(lat, lon);
    return;
  }
  const [x, y] = transform(e.coordinate, 'EPSG:3857', crs.key);
  let z = '';
  const side = sideAt(e.pixel);
  const layer = side === 1 ? dsm : dsmB;
  if (layer.getVisible()) {
    const v = layer.getData(e.pixel);
    if (v && Number.isFinite(v[0])) z = `  Z ${(v[0] * dsmFtOf(side === 1 ? flight : view.b)).toFixed(2)} ft`;
  }
  if (view.compare) z += `  [${side}]`;
  if (change.getVisible()) {
    const v = change.getData(e.pixel);
    if (v && Number.isFinite(v[0]) && Number.isFinite(v[1])) {
      const d = v[1] * dsmFtOf(view.b) - v[0] * dsmFtOf(view.a);
      z += `  ΔZ ${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(2)} ft`;
    }
  }
  $('coords').textContent = `E ${x.toFixed(2)}  N ${y.toFixed(2)}${z} ${crs.label}`;
});

// --- Measuring: geometry is converted to the site CRS and measured on the plane (grid distance), then shown
// in feet: lengths × hToFt, areas × hToFt² (both 1 on a ftUS or ft site). `toSite` stays in the site's units.
// Drawn in 2D: x/y only (heights come from the DSM), so the 2D wording is unchanged.
const toSite = (coords) => coords.map((c) => transform(c.slice(0, 2), 'EPSG:3857', crs.key));

// Short map label for a finished Distance or Area (a Volume's comes from measurerun.js).
function shortLabel(geom) {
  if (geom.getType() === 'LineString') return `${fmt(planarLength(toSite(geom.getCoordinates()), crs.hToFt))} ft`;
  return `${fmt(planarArea(toSite(geom.getCoordinates()[0]), crs.hToFt), 0)} ft²`;
}

function describe(geom) {
  if (geom.getType() === 'LineString') return distanceText(toSite(geom.getCoordinates()), crs);
  return areaText(toSite(geom.getCoordinates()[0]), crs);
}

// Circle, Rectangle and Polygon (any outline; the 'Shape' tool) draw a Note: a polygon that marks an area needing attention, with a number,
// name and description but no measurement. It saves, edits, shows in 3D and goes in the markup
// report like any other markup. The circle is a 64-sided polygon; the rectangle is north-up.
// OpenLayers would finish one on a second click at the same spot (no size at all, saved as 0 ft²),
// so the second click only counts once it is at least 6 px from the first.
let shapeStart = null; // map coordinate of the first click of the shape being drawn
const startingAt = (fn) => (coords, geom, proj) => { shapeStart = coords[0]; return fn(coords, geom, proj); };
const awayFromStart = (e) => {
  if (!shapeStart) return true;
  const p = map.getPixelFromCoordinate(shapeStart);
  return !p || Math.hypot(e.pixel[0] - p[0], e.pixel[1] - p[1]) >= 6;
};
const SHAPES = {
  Circle: { draw: { type: 'Circle', geometryFunction: startingAt(createRegularPolygon(64)), finishCondition: awayFromStart }, hint: 'Click the center, then click the edge.' },
  Box: { draw: { type: 'Circle', geometryFunction: startingAt(createBox()), finishCondition: awayFromStart }, hint: 'Click one corner, then the opposite corner. Rectangles are drawn north-up.' },
  Shape: { draw: { type: 'Polygon' }, hint: 'Click each corner of the polygon; double-click the last one to finish.' },
};

// --- Volume, change and profile runs, and the open DSMs: measurerun.js (shared with 3D).
const runner = createMeasureRunner({ crs, flightFile });
const getDsm = (f = flight) => runner.getDsm(f);
// A volume markup made in 3D keeps its picked heights: 2D then uses them for the base, like 3D does.
let lastVolumeRing = null, lastVolumeZ = null, lastVolumeFeature = null;

async function runVolume() {
  if (!lastVolumeRing) return;
  if (!view.compare && flight.mediaOnly) { // nothing to compute from: show what was saved
    runner.cancelVolume();
    $('result').textContent = lastVolumeFeature?.get('detail') ?? 'This date has photos and videos only. Open a date with a map to see the volume.';
    return;
  }
  const r = await runner.volume({
    ring: lastVolumeRing, vertexZ: lastVolumeZ, base: $('vol-base').value, custom: parseFloat($('vol-custom').value),
    full: $('vol-full').checked, flights: view.compare ? [view.a, view.b] : [flight],
  }, (t) => { $('result').textContent = t; });
  if (r) window.__lastVolume = r;
}
$('vol-base').onchange = () => { $('vol-custom-wrap').hidden = $('vol-base').value !== 'custom'; runVolume(); };
$('vol-custom').onchange = runVolume;
$('vol-full').onchange = runVolume;

// --- Point: click the map to drop a numbered pin there. It is saved like any markup (named,
// described, in the list and the report), and keeps the spot's coordinates and its height on the
// surface model (the full-detail one, like Volume). In compare, the height is from the date on the
// clicked side of the divider.
// A pin's coordinates and elevation in words; latitude and longitude on a site with no system.
function pinText(coordinate, x, y, zFt, noZ) {
  if (!crs.local) return pointText(x, y, zFt, crs.label, noZ);
  const [lon, lat] = transform(coordinate.slice(0, 2), 'EPSG:3857', 'EPSG:4326');
  return pointLatLonText(lat, lon);
}
let pointRun = 0; // bumped by a tool change or Clear: a pin still reading its height is dropped
async function placePin(e) {
  const run = pointRun; // a second click while this one reads its height drops a second pin
  const [x, y] = transform(e.coordinate, 'EPSG:3857', crs.key);
  const fl = view.compare ? (sideAt(e.pixel) === 1 ? view.a : view.b) : flight;
  $('result').textContent = 'Reading the elevation…';
  let zFt = NaN;
  if (!fl.mediaOnly) try { [zFt] = await sampleHeights(await getDsm(fl), [[x, y]]); } catch (err) { console.warn(err); }
  if (run !== pointRun) return; // the tool changed meanwhile
  const detail = pinText(e.coordinate, x, y, zFt, 'no surface model for this date') + (view.compare ? `  (${fl.date})` : '');
  const f = new Feature(new Point(e.coordinate));
  finishMeasure(f, { label: pinLabel(zFt, fmt), detail, kind: 'Point' });
  drawn.addFeature(f); // after its properties, as Draw does
  $('result').textContent = detail;
}
function clearPoint() { pointRun++; }

let draw = null, tool = 'none';
function setTool(type) {
  if (draw) map.removeInteraction(draw);
  draw = null;
  tool = type;
  clearPoint();
  document.querySelectorAll('.tools button[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === type));
  $('vol-opts').hidden = type !== 'Volume';
  syncModify();
  if (type === 'none') return;
  if (type === 'Point') {
    map.getTargetElement().style.cursor = 'crosshair';
    $('result').textContent = 'Click the map to drop a pin. It keeps the spot\'s coordinates and elevation.';
    return;
  }
  const isVol = type === 'Volume';
  const sh = SHAPES[type];
  draw = new Draw({ source: drawn, ...(sh ? sh.draw : { type: isVol ? 'Polygon' : type }), style: markupMode === 'view' ? scratchStyle : measureStyle });
  if (sh) $('result').textContent = sh.hint;
  draw.on('drawstart', (e) => {
    if (sh) return; // a note shows no numbers while it is drawn
    e.feature.getGeometry().on('change', (ev) => { $('result').textContent = describe(ev.target); });
  });
  draw.on('drawend', (e) => {
    const geom = e.feature.getGeometry();
    if (isVol) { finishVolume(e.feature); return; }
    if (sh) {
      finishMeasure(e.feature, { label: 'Note', detail: '', kind: 'Note' });
      $('result').textContent = 'Note added. Name it and describe what needs attention.';
      return;
    }
    const detail = describe(geom);
    finishMeasure(e.feature, { label: shortLabel(geom), detail, kind: type === 'LineString' ? 'Distance' : 'Area' });
    $('result').textContent = detail;
  });
  map.addInteraction(draw);
  syncModify();
}
document.querySelectorAll('.tools button[data-tool]').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
// Number (and save) a finished measurement, then open its details so it can be named right away.
function finishMeasure(f, props) {
  if (markupMode === 'edit') { f.setProperties({ ...props, n: '…' }); saveMarkup(f).then((ok) => ok && openDetails(f)); }
  else { f.setProperties({ ...props, n: ++measureCount }); setTimeout(() => openDetails(f)); }
}
// A new Volume is labeled with its cut volume (as in 3D), so it is computed before it is kept.
async function finishVolume(f) {
  const ring = toSite(f.getGeometry().getCoordinates()[0]);
  $('result').textContent = 'Computing volume…';
  let m;
  try { m = await runner.volumeMarkup(flight, ring, null); } catch (err) {
    if (drawn.hasFeature(f)) drawn.removeFeature(f);
    $('result').textContent = `Volume failed: ${err.message}`;
    return;
  }
  finishMeasure(f, { label: m.label, detail: m.detail, kind: 'Volume' });
  lastVolumeRing = ring; lastVolumeZ = null; lastVolumeFeature = f; runVolume();
}

// --- Adjusting a finished measurement: with Pan, the selected one (if this link may change it) can be
// reshaped: drag a corner, drag along a line to add a corner, Alt+click a corner to remove it.
// Markups made in 3D keep their picked heights on corners that didn't move; moved or new corners take
// the DSM height, so the markup keeps a height on every corner.
const editTarget = new Collection();
const modify = new Modify({ features: editTarget });
map.addInteraction(modify);
let editBusy = false; // one edit at a time: the next waits until this one is saved
function syncModify() {
  const want = !draw && tool === 'none' && selected && canEdit(selected) && drawn.hasFeature(selected) ? selected : null; // edits only with Pan
  if (editTarget.getLength() === (want ? 1 : 0) && (!want || editTarget.item(0) === want)) return;
  editTarget.clear();
  if (want) editTarget.push(want);
}
let modifyBefore = null, modifyPixel = null;
modify.on('modifystart', (e) => { modifyBefore = e.features.item(0).getGeometry().clone(); modifyPixel = e.mapBrowserEvent?.pixel ?? null; });
modify.on('modifyend', (e) => {
  editBusy = true;
  modify.setActive(false); // no second edit while this one is computed and saved
  commitModify(e).finally(() => { editBusy = false; modify.setActive(true); });
});
async function commitModify(e) {
  const f = e.features.item(0);
  const before = modifyBefore;
  modifyBefore = null;
  const geom = f.getGeometry();
  if (geom.getType() === 'Point') { await commitPin(f, before, e.mapBrowserEvent?.pixel); return; }
  const isLine = geom.getType() === 'LineString';
  const ringOf = (g) => (isLine ? g.getCoordinates() : g.getCoordinates()[0]);
  const old = before ? ringOf(before) : [];
  let coords = ringOf(geom);
  // A click without a drag: Modify may have added a corner where the line was clicked. Not an edit.
  const up = e.mapBrowserEvent?.pixel;
  const clickOnly = modifyPixel && up && Math.hypot(up[0] - modifyPixel[0], up[1] - modifyPixel[1]) < 3 && coords.length > old.length;
  const same = coords.length === old.length && coords.every((c, i) => c[0] === old[i][0] && c[1] === old[i][1]);
  if (clickOnly || same) { if (before && clickOnly) f.setGeometry(before); return; }
  let z = null;
  if (old.length && old.every((c) => Number.isFinite(c[2]))) {
    // Heights: kept where the corner didn't move, from the DSM where it did.
    z = coords.map((c) => old.find((o) => o[0] === c[0] && o[1] === c[1])?.[2] ?? NaN);
    const need = z.map((v, i) => (Number.isFinite(v) ? null : i)).filter((i) => i !== null);
    if (need.length) {
      try {
        const ft = await sampleHeights(await getDsm(), toSite(need.map((i) => coords[i])));
        need.forEach((i, k) => { z[i] = ft[k] / crs.vToFt; });
      } catch (err) { console.warn('No DSM heights', err); }
    }
    if (!z.every(Number.isFinite)) { // no DSM height for a moved corner: undo rather than drop the picked heights
      if (before) f.setGeometry(before);
      $('result').textContent = flight.mediaOnly && !view.compare ? 'Not changed: this shape has heights and this date has no surface model. Open a date with a map to reshape it.' : 'Not changed: no surface height at the new corner. Move it onto the DSM.';
      return;
    }
  }
  coords = coords.map((c, i) => (z ? [c[0], c[1], z[i]] : [c[0], c[1]]));
  geom.setCoordinates(isLine ? coords : [coords], z ? 'XYZ' : 'XY');
  const sitePts = toSite(coords).map((p, i) => (z ? [p[0], p[1], z[i]] : p));
  const open = isLine ? sitePts : sitePts.slice(0, -1);
  const kind = f.get('kind');
  let label, detail;
  try {
    if (isNote(kind)) { label = 'Note'; detail = ''; }
    else if (kind === 'Distance') { label = `${fmt(planarLength(open, crs.hToFt))} ft`; detail = distanceText(open, crs); }
    else if (kind === 'Volume') ({ label, detail } = await runner.volumeMarkup(flight, open, z ? vertexZFt(open, crs) : null));
    else { label = shortLabel(geom); detail = areaText(open, crs); }
  } catch (err) { if (before) f.setGeometry(before); $('result').textContent = `Not changed: ${err.message}`; return; }
  if (!(await storeShape(f, before, label, detail))) return;
  if (profileOf === f) openProfile(f);
  if (f === selected) {
    $('d-detail').textContent = f.get('detail');
    if (kind === 'Volume') {
      lastVolumeRing = open.map((p) => [p[0], p[1]]);
      lastVolumeZ = vertexZFt(open, crs);
      lastVolumeFeature = f;
      runVolume();
    } else $('result').textContent = f.get('detail');
  }
}

// Saves a reshaped (or moved) markup's geometry with its new label and detail; false when it could
// not be saved, the shape then put back as it was.
async function storeShape(f, before, label, detail) {
  if (isSaved(f)) {
    try {
      const geometry = JSON.parse(geojson.writeGeometry(f.getGeometry(), { decimals: 9 }));
      const m = await api(`${MARKUPS_URL}/${f.get('id')}`, { method: 'PATCH', body: JSON.stringify({ geometry, label, detail }) });
      f.setProperties({ label: m.label, detail: m.detail });
    } catch (err) {
      if (before) f.setGeometry(before);
      $('result').textContent = `Not saved: ${err.message}`;
      measures.changed();
      return false;
    }
  } else { f.setProperties({ label, detail }); saveScratch(); }
  renderMeasureList();
  measures.changed();
  return true;
}

// A pin dragged to a new spot: its elevation is read again there. One placed in 3D keeps a height
// (now the surface model's at the new spot).
// In compare, the height is from the date on the side it was dropped on.
async function commitPin(f, before, pixel) {
  const c = f.getGeometry().getCoordinates();
  const was = before?.getCoordinates();
  if (was && was[0] === c[0] && was[1] === c[1]) return;
  const [x, y] = transform(c, 'EPSG:3857', crs.key);
  const fl = view.compare && pixel ? (sideAt(pixel) === 1 ? view.a : view.b) : flight;
  let zFt = NaN, readFailed = false;
  if (!fl.mediaOnly) try { [zFt] = await sampleHeights(await getDsm(fl), [[x, y]]); } catch (err) { readFailed = true; console.warn(err); }
  const had3d = was && Number.isFinite(was[2]);
  if (readFailed || (had3d && !Number.isFinite(zFt))) { // keep the good height rather than lose it
    if (before) f.setGeometry(before);
    $('result').textContent = readFailed ? 'Not moved: the elevation could not be read. Try again.' : fl.mediaOnly ? 'Not moved: this pin has an elevation and this date has no surface model. Open a date with a map to move it.' : 'Not moved: no surface height there. Move it onto the DSM.';
    return;
  }
  if (had3d) f.getGeometry().setCoordinates([c[0], c[1], zFt / crs.vToFt], 'XYZ');
  else f.getGeometry().setCoordinates([c[0], c[1]], 'XY');
  const detail = pinText(c, x, y, zFt) + (view.compare ? `  (${fl.date})` : '');
  if (!(await storeShape(f, before, pinLabel(zFt, fmt), detail))) return;
  if (f === selected) { $('d-detail').textContent = f.get('detail'); $('result').textContent = f.get('detail'); }
}

// --- Elevation profile of the selected Distance line: this date's DSM, or both dates in compare.
let profileOf = null;
const profileSrc = new VectorSource();
map.addLayer(new VectorLayer({ source: profileSrc, zIndex: 100, style: new Style({ image: new CircleStyle({ radius: 6, fill: new Fill({ color: '#ffffff' }), stroke: new Stroke({ color: '#14171c', width: 2 }) }) }) }));
async function openProfile(f) {
  profileOf = f;
  const el = $('profile');
  el.hidden = false;
  const flights = view.compare ? [view.a, view.b] : [flight];
  await runner.profile({ flights, corners: toSite(f.getGeometry().getCoordinates()) }, { show: (t) => { el.textContent = t; }, done: (prof, caution) => {
    if (profileOf !== f) return;
    renderProfile(el, prof, {
      title: `${f.get('n')} · ${f.get('name') || 'Distance'}: elevation profile`,
      labels: flights.map((fl) => fl.date),
      crs,
      csvName: `${String(site.site ?? 'site').toLowerCase()}-${f.get('n')}-profile.csv`,
      onHover: (p) => { profileSrc.clear(); if (p) profileSrc.addFeature(new Feature(new Point(transform([p.x, p.y], crs.key, 'EPSG:3857')))); },
      onClose: closeProfile,
      caution,
    });
  } });
}
function closeProfile() { profileOf = null; runner.cancelProfile(); $('profile').hidden = true; profileSrc.clear(); }
$('d-profile').onclick = () => { if (selected?.get('kind') === 'Distance') openProfile(selected); };
// --- Measurements. Saved markups live on the portal, shared by everyone who can open the site:
// signed-in members and "Can mark up" links save, rename and delete them ('edit'); "View only"
// links see them read-only and keep their own scratch measurements in this browser ('view').
// Without the markup service (local dev) everything is browser-only ('local').
const geojson = new GeoJSON({ featureProjection: 'EPSG:3857' });
const MARKUPS_URL = `${DATA_BASE}/markups`;
const MEASURE_KEY = `wdd-portal-measures:${DATA_BASE}`;
let measureCount = 0; // this browser's scratch numbering
const isSaved = (f) => !!f.get('saved');
const finished = () => drawn.getFeatures().filter((f) => f.get('n'));
const byNumber = (a, b) => (Number(a.get('n')) || 1e9) - (Number(b.get('n')) || 1e9);
// A saved markup changes only for its maker and signed-in staff (the app's `mine`;
// a reply without it, as in dev, leaves every saved markup editable).
const canEdit = (f) => (isSaved(f) ? markupMode === 'edit' && f.get('mine') !== false : true);
const rowText = (f) => markupRowText(f.get('kind'), f.get('name'), f.get('label'));

function savedFeature(m) {
  const f = geojson.readFeature({ type: 'Feature', geometry: m.geometry, properties: {} });
  f.setProperties({ saved: true, id: m.id, n: m.n, kind: m.kind, label: m.label, detail: m.detail, name: m.name ?? '', description: m.description ?? '', color: m.color ?? '', opacity: m.opacity ?? 100, by: m.by, createdAt: m.createdAt, mine: m.mine });
  return f;
}

async function api(url, opts = {}) {
  const headers = opts.body ? { 'content-type': 'application/json' } : {};
  const res = await fetch(url, { cache: 'no-store', ...opts, headers });
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return res.json();
}

async function saveMarkup(f) {
  try {
    const geometry = JSON.parse(geojson.writeGeometry(f.getGeometry(), { decimals: 9 }));
    const m = await api(MARKUPS_URL, { method: 'POST', body: JSON.stringify({ kind: f.get('kind'), label: f.get('label'), detail: f.get('detail'), geometry }) });
    f.setProperties({ saved: true, id: m.id, n: m.n, by: m.by, createdAt: new Date().toISOString(), name: '', description: '', mine: true });
    renderMeasureList();
    return true;
  } catch (e) {
    if (drawn.hasFeature(f)) drawn.removeFeature(f);
    $('result').textContent = `Not saved: ${e.message}`;
    renderMeasureList();
    return false;
  }
}

async function removeMarkup(f) {
  if (!isSaved(f)) { drawn.removeFeature(f); return true; }
  try {
    await api(`${MARKUPS_URL}/${f.get('id')}`, { method: 'DELETE' });
    if (drawn.hasFeature(f)) drawn.removeFeature(f);
    return true;
  } catch (e) { $('result').textContent = `Not removed: ${e.message}`; return false; }
}

function measureRow(f, canRemove) {
  const row = document.createElement('li');
  row.classList.toggle('scratch', defaultColorOf(f) !== SAVED);
  row.style.borderLeftColor = colorOf(f);
  row.classList.toggle('selected', f === selected);
  const txt = document.createElement('button');
  txt.className = 'row-open';
  fillNumbered(txt, f.get('n'), rowText(f), colorOf(f), inkOn(colorOf(f)));
  txt.title = 'Show details';
  txt.onclick = () => openDetails(f);
  row.append(txt);
  if (canRemove) {
    const del = document.createElement('button');
    del.className = 'row-del';
    del.textContent = '×';
    del.title = `Remove ${isSaved(f) ? 'saved markup' : 'measurement'} ${f.get('n')}`;
    del.setAttribute('aria-label', del.title);
    del.onclick = () => removeMarkup(f);
    row.append(del);
  }
  return row;
}

function renderMeasureList() {
  const list = $('measure-list');
  const saved = finished().filter(isSaved).sort(byNumber);
  const mine = finished().filter((f) => !isSaved(f)).sort(byNumber);
  const heading = (text) => { const h = document.createElement('li'); h.className = 'heading'; h.textContent = text; return h; };
  const rows = [];
  if (markupMode === 'edit') {
    if (saved.length || mine.length) rows.push(heading('Saved: everyone with access sees these'));
    rows.push(...[...saved, ...mine].map((f) => measureRow(f, isSaved(f) && canEdit(f))));
  } else if (markupMode === 'view') {
    if (saved.length) rows.push(heading('Saved markups'), ...saved.map((f) => measureRow(f, false)));
    if (mine.length) rows.push(heading('Yours: this browser only'), ...mine.map((f) => measureRow(f, true)));
  } else {
    rows.push(...mine.map((f) => measureRow(f, true)));
  }
  markupLayer.setCount(saved.length + mine.length);
  $('report').hidden = saved.length + mine.length === 0;
  if (!markupLayer.on && rows.length) { const n = document.createElement('li'); n.className = 'note'; n.textContent = HIDDEN_NOTE; rows.unshift(n); }
  list.hidden = rows.length === 0;
  list.replaceChildren(...rows);
}

// --- Details panel (right side): name, description, the measurement and who made it.
let pendingSave = null;
const dStatus = (m) => { $('d-status').textContent = m; };

// The portal stores times in UTC, as "2026-11-20 01:23:45" (SQLite, no zone) or ISO with Z.
// Show them in the viewer's own time zone: "2026-11-19 6:23 PM".
function localDateTime(s) {
  const t = String(s);
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return t.slice(0, 10);
  const p = (n) => String(n).padStart(2, '0');
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${time}`;
}

function openDetails(f) {
  if (selected && selected !== f) { flushDetails(); flushStyle(); }
  selected = f;
  const editable = canEdit(f);
  $('d-title').textContent = `${f.get('n')} · ${f.get('kind')}`;
  $('d-name').value = f.get('name') ?? '';
  $('d-desc').value = f.get('description') ?? '';
  $('d-edit').hidden = !editable;
  $('d-read').hidden = editable;
  $('d-read-name').textContent = f.get('name') || 'Untitled';
  $('d-read-desc').textContent = f.get('description') || 'No description.';
  $('d-detail').textContent = f.get('detail') ?? '';
  $('d-detail').hidden = $('d-measure-h').hidden = isNote(f.get('kind')); // a note has no measurement
  $('d-measure-h').textContent = isPin(f.get('kind')) ? 'Location' : 'Measurement';
  const when = f.get('createdAt') ? ` on ${localDateTime(f.get('createdAt'))}` : '';
  $('d-meta').textContent = isSaved(f)
    ? `Saved by ${f.get('by') ?? 'unknown'}${when}. ${markupMode === 'edit' ? 'Everyone with access sees it.' : 'Read-only on this link.'}`
    : 'Only in this browser.';
  if (editable) $('d-meta').textContent += isPin(f.get('kind'))
    ? ' To move it, use Pan and drag the pin.'
    : ' To adjust it, use Pan: drag a corner, drag a line to add a corner, Alt+click a corner to remove it.';
  $('d-delete').hidden = !editable;
  $('d-style').hidden = !editable;
  $('d-profile').hidden = f.get('kind') !== 'Distance';
  if (profileOf && profileOf !== f) closeProfile();
  syncStyleControls(f);
  dStatus('');
  $('d-empty').hidden = true;
  $('d-body').hidden = false;
  lastOpened = f;
  syncModify();
  showPanel(true);
  renderMeasureList();
  measures.changed();
  // Opening a volume shows its result again (with the current base); one made in 3D keeps its heights.
  // (Not again for the volume just drawn: it is already computing.)
  if (f.get('kind') === 'Volume' && f.getGeometry().getType() === 'Polygon' && f !== lastVolumeFeature) {
    const raw = f.getGeometry().getCoordinates()[0];
    const ring = toSite(raw).map((p, i) => [p[0], p[1], raw[i][2]]);
    lastVolumeRing = ring.map((p) => [p[0], p[1]]);
    lastVolumeZ = vertexZFt(ring, crs);
    lastVolumeFeature = f;
    $('vol-opts').hidden = false;
    runVolume();
  }
}

// The panel with nothing selected: says how to pick a measurement.
function openEmptyDetails() {
  $('d-title').textContent = 'Details';
  $('d-empty').textContent = finished().length
    ? 'Click a measurement on the map (with Pan) or in the list on the left to name it and add a description.'
    : 'No markups yet. Measure with Distance, Area or Volume, or mark something with Point, Circle, Rectangle or Polygon (the tools on the map), then name it and add a description here.';
  $('d-empty').hidden = false;
  $('d-body').hidden = true;
  showPanel(true);
}

function closeDetails() {
  flushDetails();
  flushStyle();
  closeProfile();
  stopVolume();
  selected = null;
  syncModify();
  showPanel(false);
  renderMeasureList();
  measures.changed();
}

// Tab on the map's right edge: opens the panel on the last measurement looked at (or the newest), or closes it.
let lastOpened = null;
const handle = $('details-handle');
function showPanel(open) {
  $('details').hidden = !open;
  document.body.classList.toggle('details-open', open);
  handle.textContent = open ? '›' : '‹';
  handle.title = open ? 'Hide the details panel' : 'Show the details panel';
  handle.setAttribute('aria-label', handle.title);
  handle.setAttribute('aria-expanded', String(open));
}
// Saved markups are swapped for fresh copies on reload, so find the last one again by id.
function lastOpenedNow() {
  if (!lastOpened) return null;
  if (drawn.hasFeature(lastOpened)) return lastOpened;
  const id = isSaved(lastOpened) ? lastOpened.get('id') : null;
  return id ? finished().find((f) => f.get('id') === id) ?? null : null;
}
handle.onclick = () => {
  if (!$('details').hidden) { closeDetails(); return; }
  const all = finished();
  const f = lastOpenedNow() ?? all[all.length - 1];
  if (f) openDetails(f); else openEmptyDetails();
};
showPanel(false);

function queueDetailsSave() {
  if (!selected || !canEdit(selected)) return;
  clearTimeout(pendingSave?.timer);
  pendingSave = { f: selected, timer: setTimeout(flushDetails, 700) };
  dStatus('Editing…');
}

async function flushDetails() {
  if (!pendingSave) return;
  const { f, timer } = pendingSave;
  clearTimeout(timer);
  pendingSave = null;
  const name = $('d-name').value.trim();
  const description = $('d-desc').value.trim();
  if (name === (f.get('name') ?? '') && description === (f.get('description') ?? '')) { dStatus(''); return; }
  if (!isSaved(f)) {
    f.setProperties({ name, description });
    saveScratch();
    renderMeasureList();
    dStatus('Saved in this browser.');
    return;
  }
  dStatus('Saving…');
  try {
    const m = await api(`${MARKUPS_URL}/${f.get('id')}`, { method: 'PATCH', body: JSON.stringify({ name, description }) });
    f.setProperties({ name: m.name, description: m.description });
    renderMeasureList();
    if (selected === f) dStatus('Saved.');
  } catch (e) {
    if (selected === f) dStatus(`Not saved: ${e.message}`);
  }
}

// Color and opacity: shown on the map at once, saved after a short pause (the slider sends many changes).
const PALETTE = [
  ['#ffcc00', 'Yellow'], ['#ff8c1a', 'Orange'], ['#ff3b30', 'Red'], ['#ff4fd8', 'Pink'],
  ['#a970ff', 'Purple'], ['#4fd1ff', 'Blue'], ['#34c759', 'Green'], ['#ffffff', 'White'], ['#000000', 'Black'],
];
let pendingStyle = null;
for (const [hex, name] of PALETTE) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'd-swatch';
  b.dataset.color = hex;
  b.style.background = hex;
  b.title = name;
  b.setAttribute('aria-label', name);
  b.setAttribute('role', 'radio');
  // The default color is stored as "" so it follows the viewer's default.
  b.onclick = () => setStyle({ color: selected && hex === defaultColorOf(selected) ? '' : hex });
  $('d-colors').append(b);
}
function syncStyleControls(f) {
  const c = colorOf(f);
  for (const b of $('d-colors').children) b.setAttribute('aria-checked', String(b.dataset.color === c));
  const pct = Math.round(opacityOf(f) * 100);
  $('d-opacity').value = String(pct);
  $('d-opacity-val').textContent = `${pct}%`;
}
function setStyle(patch) {
  const f = selected;
  if (!f || !canEdit(f)) return;
  f.setProperties(patch);
  syncStyleControls(f);
  renderMeasureList();
  clearTimeout(pendingStyle?.timer);
  pendingStyle = { f, timer: setTimeout(flushStyle, 500) };
  dStatus('Editing…');
}
async function flushStyle() {
  if (!pendingStyle) return;
  const { f, timer } = pendingStyle;
  clearTimeout(timer);
  pendingStyle = null;
  const color = f.get('color') || '';
  const opacity = Math.round(opacityOf(f) * 100);
  if (!isSaved(f)) {
    saveScratch();
    if (selected === f) dStatus('Saved in this browser.');
    return;
  }
  if (selected === f) dStatus('Saving…');
  try {
    const m = await api(`${MARKUPS_URL}/${f.get('id')}`, { method: 'PATCH', body: JSON.stringify({ color, opacity }) });
    f.setProperties({ color: m.color, opacity: m.opacity });
    if (selected === f) dStatus('Saved.');
  } catch (e) {
    if (selected === f) dStatus(`Not saved: ${e.message}`);
  }
}
$('d-opacity').addEventListener('input', (e) => setStyle({ opacity: Number(e.target.value) }));
$('d-opacity').addEventListener('change', flushStyle);

$('d-name').addEventListener('input', queueDetailsSave);
$('d-desc').addEventListener('input', queueDetailsSave);
$('d-name').addEventListener('blur', flushDetails);
$('d-desc').addEventListener('blur', flushDetails);
$('d-close').onclick = closeDetails;
$('d-delete').onclick = async () => {
  const f = selected;
  if (!f) return;
  if (isSaved(f) && !confirm(`Delete markup ${f.get('n')} for everyone with access to this site?`)) return;
  pendingSave = null;
  pendingStyle = null;
  await removeMarkup(f);
};
// Escape, closing the details panel or a new run stops a running volume; it shows no error.
function stopVolume() { if (runner.cancelVolume()) $('result').textContent = 'Volume canceled.'; }
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('pano').open) return; // the native dialog handles its own Escape
  stopVolume();
  if (plans.editing()) { plans.escape(); return; }
  if (!$('vid').hidden) { panos.closeVideo(); return; }
  if (!$('details').hidden && !draw) closeDetails();
});
drawn.on('removefeature', (e) => {
  if (e.feature === lastOpened && !restoring) lastOpened = null; // deleted, not just reloaded
  if (e.feature === selected) { pendingSave = null; pendingStyle = null; closeDetails(); }
});

// Click a finished measurement on the map (with Pan selected) to open its details.
const markupAt = (pixel) => map.forEachFeatureAtPixel(pixel, (f) => (f.get('n') ? f : undefined), { layerFilter: (l) => l === measures, hitTolerance: 6 });
map.on('singleclick', (e) => {
  if (draw || plans.editing()) return;
  if (tool === 'Point') { placePin(e); return; }
  const p = panos.panoAt(e.pixel);
  if (p) { panos.open(p, e.coordinate, e.pixel); return; }
  if (e.originalEvent.altKey && selected) return; // Alt+click removes a corner of the selected markup (Modify)
  const f = markupAt(e.pixel);
  if (f === selected && f) return;
  if (f) openDetails(f);
  else if (selected) closeDetails();
});
map.on('pointermove', (e) => {
  if (draw || e.dragging) return;
  if (tool === 'Point') { map.getTargetElement().style.cursor = 'crosshair'; return; }
  const onPin = panos.hover(e.pixel);
  map.getTargetElement().style.cursor = onPin || markupAt(e.pixel) ? 'pointer' : '';
});

// Scratch measurements (not saved to the portal) persist in this browser, per site.
let restoring = false;
function saveScratch() {
  if (restoring || markupMode === 'edit') return;
  const feats = finished().filter((f) => !isSaved(f));
  try {
    if (feats.length) localStorage.setItem(MEASURE_KEY, geojson.writeFeatures(feats, { decimals: 9 }));
    else localStorage.removeItem(MEASURE_KEY);
  } catch {}
}
drawn.on(['addfeature', 'removefeature', 'clear'], () => { renderMeasureList(); saveScratch(); });

async function loadSavedMarkups() {
  const data = await api(MARKUPS_URL);
  const keepId = selected && isSaved(selected) ? selected.get('id') : null;
  const typing = document.activeElement === $('d-name') || document.activeElement === $('d-desc');
  restoring = true;
  for (const f of finished().filter(isSaved)) { if (f !== selected) drawn.removeFeature(f); }
  const fresh = data.markups.map(savedFeature);
  for (const f of fresh) {
    if (keepId && f.get('id') === keepId) {
      // Keep the open feature object; take the latest text unless it's being typed in.
      if (!typing && !pendingSave) selected.setProperties({ name: f.get('name'), description: f.get('description') });
      if (!pendingStyle) selected.setProperties({ color: f.get('color'), opacity: f.get('opacity') });
    } else drawn.addFeature(f);
  }
  if (keepId && !fresh.some((f) => f.get('id') === keepId)) drawn.removeFeature(selected);
  restoring = false;
  renderMeasureList();
  if (selected && !typing && !pendingSave && drawn.hasFeature(selected)) openDetails(selected);
}

$('clear').onclick = async () => {
  clearPoint();
  lastVolumeRing = null; lastVolumeZ = null; lastVolumeFeature = null;
  if (markupMode === 'edit') {
    // Only the markups this person may change (their own; all of them for signed-in staff).
    const saved = finished().filter((f) => isSaved(f) && canEdit(f));
    if (!saved.length) { $('result').textContent = 'No markups of yours to clear.'; return; }
    if (!confirm(`Delete ${saved.length} saved markup${saved.length > 1 ? 's' : ''} you can change, for everyone with access to this site?`)) return;
    let failed = 0;
    for (const f of saved) if (!(await removeMarkup(f))) failed++;
    $('result').textContent = failed ? `Cleared, but ${failed} couldn't be removed.` : 'Cleared.';
    return;
  }
  for (const f of finished().filter((f) => !isSaved(f))) drawn.removeFeature(f);
  measureCount = 0;
  $('result').textContent = 'Cleared.';
};

(async () => {
  // Public links: no markups, no measuring. The server refuses the markups too.
  if (site.markups === 'none') return;
  if (site.markups === 'edit' || site.markups === 'view') {
    try {
      markupMode = site.markups;
      await loadSavedMarkups();
      // Pick up other people's markups when coming back to the tab.
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !editBusy) loadSavedMarkups().catch(() => {}); });
    } catch (e) { markupMode = 'local'; console.warn('Saved markups unavailable', e); }
  }
  $('measure-hint').textContent = markupMode === 'edit'
    ? 'Measurements you finish are saved for everyone with access to this site. Click one to name it.'
    : markupMode === 'view' ? 'Your measurements (blue) stay in this browser. Click one to see details.' : 'Click a measurement to name it.';
  if (markupMode !== 'edit') {
    try {
      const stored = localStorage.getItem(MEASURE_KEY);
      if (stored) {
        const feats = geojson.readFeatures(stored).filter((f) => f.get('n') && f.get('label'));
        feats.forEach((f) => f.unset('saved'));
        restoring = true;
        drawn.addFeatures(feats);
        restoring = false;
        measureCount = Math.max(0, ...feats.map((f) => Number(f.get('n')) || 0));
      }
    } catch (e) { restoring = false; console.warn('Saved measurements could not be restored', e); }
  }
  renderMeasureList();
  measures.changed();
})();

// --- Timeline / compare: swap layer sources in place; keep the camera, drawings and the last volume polygon.
function applyView(v) {
  view = v;
  flight = v.compare ? v.a : v.flight;
  history.replaceState(null, '', viewHash(v));
  $('flight').textContent = v.compare ? `${v.a.date}  ⇄  ${v.b.date}` : flight.date;
  $('to-3d').href = `./3d.html${location.search}${viewHash(v)}`;
  // A date whose 3D is still converting (or failed) says so on the link.
  const link3d = threeDLink(v.compare ? null : flight);
  $('to-3d').textContent = link3d.text;
  $('to-3d').title = link3d.title;
  // A photo-only date has no 3D, no orthomosaic and no elevation layer to switch on.
  const noMap = !v.compare && !!flight.mediaOnly;
  document.body.classList.toggle('no-map', noMap);
  $('to-3d').hidden = noMap;
  if (noMap && tool === 'Volume') setTool('none'); // its button is hidden there
  ortho.setSource(makeOrthoSource(flight)); watchTiles(ortho.getSource());
  dsm.setSource(makeDsmSource(flight));
  dsm.updateStyleVariables({ k: dsmFtOf(flight) });
  if (v.compare) {
    orthoB.setSource(makeOrthoSource(v.b)); watchTiles(orthoB.getSource());
    dsmB.setSource(makeDsmSource(v.b));
    dsmB.updateStyleVariables({ k: dsmFtOf(v.b) });
    change.updateStyleVariables({ k1: dsmFtOf(flight), k2: dsmFtOf(v.b) });
    change.setSource(makeChangeSource(flight, v.b));
    const cs = change.getSource();
    cs.on('change', () => { if (cs.getState() === 'error') status(`Elevation change unavailable: ${cs.getError()?.message ?? 'the two DSMs are not on the same grid'}`); });
  }
  syncLayers();
  panos.setFlight(dayOf(flight.dir)); // media are filed by day; compare: flight 1's day
  if (noMap) fitMedia(false);
  swipe.show(v.compare, v.compare ? v.split : undefined);
  $('timeline').hidden = v.compare;
  if (!v.compare) renderTimeline($('timeline'), site, flight, selectFlight);
  renderHandoverPanel($('handover'), site, flight, v.compare);
  status(v.compare ? `Comparing ${v.a.date} and ${v.b.date}` : noMap ? `${flight.date}: photos and videos, no map for this date` : `${flight.date} loaded`);
  runVolume(); // same polygon, this view's surface(s)
  if (profileOf) { if (noMap) closeProfile(); else openProfile(profileOf); } // the new date(s)
}
// --- Markup report (WET-98): a PDF with an overview, then each markup with a picture of the map around
// it. The map is moved to each one in turn, every markup drawn (the reported one with its halo), and
// what is on screen copied; the view, the open markup and the layer switch come back afterwards.
// Copying the map's canvases as OpenLayers' own export example does: each layer canvas drawn into
// one with its CSS transform and opacity.
function mapCanvas(maxWidth) {
  const size = map.getSize();
  if (!size || !size[0] || !size[1]) return null;
  const [w, h] = size;
  const pr = window.devicePixelRatio || 1;
  // Drawn straight at the final size (at most maxWidth px across), so a large screen never needs one
  // huge canvas first; that also keeps the PDF small.
  const k = Math.min(1, maxWidth / (w * pr));
  const s = pr * k;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(w * s));
  out.height = Math.max(1, Math.round(h * s));
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  for (const c of map.getViewport().querySelectorAll('.ol-layer canvas, canvas.ol-layer')) {
    if (!c.width || !c.height) continue;
    const op = c.parentNode.style.opacity || c.style.opacity;
    ctx.globalAlpha = op === '' ? 1 : Number(op);
    const m = c.style.transform.match(/^matrix\(([^)]*)\)$/);
    const [a, b, cc, d, e, f] = m ? m[1].split(',').map(Number) : [w / c.width, 0, 0, h / c.height, 0, 0];
    ctx.setTransform(s * a, s * b, s * cc, s * d, s * e, s * f);
    ctx.drawImage(c, 0, 0);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  return out;
}
function copyMap() {
  const out = mapCanvas(1600);
  if (!out) return null;
  try {
    return { dataUrl: out.toDataURL('image/jpeg', 0.85), width: out.width, height: out.height };
  } catch { return null; } // a basemap without CORS taints the canvas: the page says "No picture"
}

// The camera button: the map as it is on screen, at full screen resolution.
setupSnapshot({
  button: $('snap'),
  mode: '2D',
  draw: async () => {
    map.renderSync();
    const out = mapCanvas(8192);
    const credit = map.getViewport().querySelector('.ol-attribution ul')?.textContent;
    return out && creditCanvas(out, credit);
  },
  say: status,
});

// What a markup's picture shows: its shape, or about 100 ft around a pin.
const picExtent = (f) => {
  const g = f.getGeometry();
  return g.getType() === 'Point' ? buffer(g.getExtent(), 30) : g.getExtent();
};

// Moves the map to `extent`, waits for every tile (at most 20 s), then copies it. Never rejects:
// a picture that could not be made is null, and one taken before all tiles came is marked partial.
function snapshotAt(extent) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (partial) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      let pic = null;
      try {
        if (partial) map.renderSync();
        pic = copyMap();
      } catch (e) { console.warn('Markup report: map copy failed', e); }
      if (pic && partial) pic.partial = true;
      resolve(pic);
    };
    const timer = setTimeout(() => finish(true), 20000);
    map.once('rendercomplete', () => finish(false));
    map.getView().fit(extent, { padding: [70, 70, 70, 70], maxZoom: 21, duration: 0 });
    map.render();
  });
}

// While the report copies the map, a cover over the page keeps clicks, drags and the wheel from
// moving it, changing the flight or editing a markup, and says how far along it is.
function reportCover() {
  const el = document.createElement('div');
  el.className = 'report-cover';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  const box = document.createElement('div');
  box.className = 'report-cover-box';
  el.append(box);
  document.body.append(el);
  return { say: (t) => { box.textContent = t; }, remove: () => el.remove() };
}

async function makeReport() {
  const btn = $('report');
  if (btn.disabled) return;
  btn.disabled = true;
  const cover = reportCover();
  cover.say('Getting the markup report ready…');
  const v = map.getView();
  const keep = { center: v.getCenter(), resolution: v.getResolution(), rotation: v.getRotation(), selected, draw };
  let moved = false;
  try {
    await Promise.all([flushDetails(), flushStyle()]); // a name typed just now goes in the report
    const report = await import('./report.js');
    const items = report.reportItems(finished());
    if (!items.length) return;
    const { jsPDF } = await import('jspdf');
    if (keep.draw) map.removeInteraction(keep.draw);
    reporting = true;
    moved = true;
    selected = null; syncModify(); measures.changed();
    const all = createEmpty();
    for (const it of items) extend(all, picExtent(it.feature));
    cover.say('Copying the overview map…');
    const overview = await snapshotAt(all);
    for (const [i, it] of items.entries()) {
      cover.say(`Copying markup ${i + 1} of ${items.length}…`);
      selected = it.feature; measures.changed();
      it.image = await snapshotAt(picExtent(it.feature));
      it.madeText = it.createdAt ? localDateTime(it.createdAt) : '';
    }
    const now = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const day = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
    const siteName = site.name ?? site.site;
    const doc = report.buildReport(jsPDF, {
      siteName,
      flightText: view.compare ? `Comparing ${view.a.date} and ${view.b.date} (pictures show the map as on screen)` : `Flight: ${flight.date}`,
      madeText: localDateTime(now.toISOString()),
      overview, items,
    });
    doc.save(report.reportFileName(siteName, day));
    status(`Markup report saved: ${items.length} markup${items.length === 1 ? '' : 's'}.`);
  } catch (e) {
    status(`Markup report failed: ${e.message}`);
  } finally {
    reporting = false;
    if (moved) {
      // The open markup comes back only if it is still there.
      selected = keep.selected && drawn.hasFeature(keep.selected) ? keep.selected : null;
      if (keep.draw && draw === keep.draw && !map.getInteractions().getArray().includes(keep.draw)) map.addInteraction(keep.draw);
      v.setCenter(keep.center); v.setResolution(keep.resolution); v.setRotation(keep.rotation);
      syncModify();
      measures.changed();
    }
    cover.remove();
    btn.disabled = false;
  }
}
$('report').onclick = makeReport;

const selectFlight = (f) => applyView({ compare: false, flight: f });
$('site-name').textContent = site.name ?? site.site;
decorateHeader(site);
document.title = `${site.name ?? site.site} · SiteFlyte`;
setupComparePanel($('compare'), site, view, applyView);
applyView(view);

window.__map = map; // for debugging in the browser pane
window.__selectFlight = (dir) => selectFlight(site.flights.find((f) => f.dir === dir));
window.__test = { describe, transform, dsm, dsmB, change, computeChange, get dsmFt() { return dsmFtOf(flight); }, getDsm, computeVolume, flightFile, applyView, get view() { return view; }, swipe, setRing: (r) => { lastVolumeRing = r; return runVolume(); } };
