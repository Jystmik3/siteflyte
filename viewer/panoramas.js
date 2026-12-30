// Drone photos and 360° panoramas: pins on the 2D map where each was taken (the shown flight's
// only). A panorama's pin opens a full-screen 360° view (Photo Sphere Viewer, MIT, loaded only
// then, so the map stays light); a photo's pin, drawn with an arrow the way the camera faced,
// opens the photo with zoom and pan. The portal serves the list and files (src/server/panoramas.ts):
//   <data base>/panoramas                         { panoramas: [{ kind: "pano" | "photo", ... }] }
//   <data base>/panoramas/<id>/phone.jpg          shown first (4096 wide for a panorama, 2048 for a photo)
//   <data base>/panoramas/<id>/tiles/<c>_<r>.jpg  a panorama's full-resolution tiles, loaded as you zoom
//   <data base>/panoramas/<id>/full.jpg           a photo at full size, loaded as you zoom
//   <data base>/panoramas/<id>/video.mp4          a video (its flight path is in the list); see videos.js
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import OlMap from 'ol/Map.js';
import View from 'ol/View.js';
import ImageLayer from 'ol/layer/Image.js';
import Static from 'ol/source/ImageStatic.js';
import Projection from 'ol/proj/Projection.js';
import { fromLonLat } from 'ol/proj.js';
import { createEmpty, extend } from 'ol/extent.js';
import { Style, Stroke, Fill, Text, Icon, Circle as CircleStyle } from 'ol/style.js';
import { setupVideos, minutes } from './videos.js';
import { esc } from './handover.js';
import { carouselOf, stepIndex } from './carousel.js';

const FT_PER_M = 3.28084;
const pinStyle = (hover) => new Style({
  image: new CircleStyle({
    radius: hover ? 14 : 12,
    fill: new Fill({ color: '#14171c' }),
    stroke: new Stroke({ color: '#ffffff', width: 2 }),
  }),
  text: new Text({ text: '360', font: 'bold 9px system-ui, sans-serif', fill: new Fill({ color: '#ffffff' }) }),
  zIndex: 10,
});
const PIN = pinStyle(false), PIN_HOVER = pinStyle(true);

// A photo pin: a dot with a camera, and an arrow pointing the way the camera faced (it turns
// with the map). The `Map` name here is OpenLayers', so the style cache is a plain object.
const PHOTO_SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">'
  + '<path d="M16 1 L22 10 L10 10 Z" fill="#ffffff" stroke="#14171c" stroke-width="1.5" stroke-linejoin="round"/>'
  + '<circle cx="16" cy="18" r="8.5" fill="#14171c" stroke="#ffffff" stroke-width="2"/>'
  + '<rect x="11.5" y="15" width="9" height="6.5" rx="1.2" fill="#ffffff"/>'
  + '<circle cx="16" cy="18.25" r="1.9" fill="#14171c"/></svg>');
const photoStyles = {};
function photoStyle(p, hover) {
  const k = `${Math.round(p.yaw ?? 0)}:${hover}`;
  photoStyles[k] ??= new Style({
    image: new Icon({
      src: PHOTO_SVG,
      // The dot's center, not the arrow, sits on the spot.
      anchor: [16, 18],
      anchorXUnits: 'pixels',
      anchorYUnits: 'pixels',
      scale: hover ? 1.2 : 1,
      rotation: ((p.yaw ?? 0) * Math.PI) / 180,
      rotateWithView: true,
    }),
    zIndex: 9,
  });
  return photoStyles[k];
}

// "2026-11-17 7:54 AM" from the camera's local time "2026-11-17T07:54:40".
function when(takenAt) {
  const [d, t] = takenAt.split('T');
  const [h, m] = (t ?? '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? `${d} ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` : d;
}

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
const facing = (yaw) => COMPASS[Math.round((((yaw % 360) + 360) % 360) / 45) % 8];

export function nameOf(p) {
  if (p.name) return p.name;
  const what = { photo: 'Photo', video: 'Video' }[p.kind] ?? 'Panorama';
  return p.takenAt ? `${what} ${when(p.takenAt)}` : what;
}

// "2026-11-17 12:18 PM · 103 ft above takeoff · looking northwest, 7° down"
export function captionOf(p) {
  const bits = [];
  if (p.takenAt) bits.push(when(p.takenAt));
  if (p.kind === 'video') {
    if (!p.track) return bits.join(' · '); // a finished cut: no flight data to describe
    const pts = p.track.points;
    bits.push(minutes(pts[pts.length - 1][0]));
    const hs = pts.map((x) => x[3]).filter((h) => h != null).map((h) => Math.round(h * FT_PER_M));
    if (hs.length) {
      const lo = Math.min(...hs), hi = Math.max(...hs);
      bits.push(hi - lo > 10 ? `${lo}–${hi} ft above takeoff` : `${hi} ft above takeoff`);
    }
    return bits.join(' · ');
  }
  if (p.heightM != null) bits.push(`${Math.round(p.heightM * FT_PER_M)} ft above takeoff`);
  if (p.kind === 'photo') {
    const tilt = p.pitch == null || Math.abs(p.pitch) < 1 ? '' : `, ${Math.round(Math.abs(p.pitch))}° ${p.pitch < 0 ? 'down' : 'up'}`;
    bits.push(`looking ${facing(p.yaw ?? 0)}${tilt}`);
  }
  return bits.join(' · ');
}

export function setupPanoramas({ map, dataBase, toggle, count, photoToggle, photoCount, videoToggle, videoCount }) {
  const source = new VectorSource();
  const photoSource = new VectorSource();
  let hovered = null;
  const layer = new VectorLayer({ source, style: (f) => (f === hovered ? PIN_HOVER : PIN), zIndex: 10 });
  const photoLayer = new VectorLayer({
    source: photoSource,
    style: (f) => photoStyle(f.get('pano'), f === hovered),
    zIndex: 9,
  });
  map.addLayer(photoLayer);
  map.addLayer(layer);
  const videos = setupVideos({
    map, dataBase,
    isHovered: (f) => f === hovered,
    describe: (v) => ({ name: nameOf(v), caption: captionOf(v) }),
  });
  const pinLayers = (l) => l === layer || l === photoLayer || l === videos.layer;
  let all = [];
  let dir = null;

  function show() {
    const mine = all.filter((p) => p.flightDir === dir);
    const pin = (p) => {
      const f = new Feature(new Point(fromLonLat([p.lon, p.lat])));
      f.set('pano', p);
      return f;
    };
    const panos = mine.filter((p) => p.kind !== 'photo' && p.kind !== 'video');
    const photos = mine.filter((p) => p.kind === 'photo');
    const vids = mine.filter((p) => p.kind === 'video');
    videos.show(vids);
    if (videoCount) videoCount.textContent = vids.length ? ` (${vids.length})` : '';
    if (videoToggle) videoToggle.closest('label').hidden = !all.some((p) => p.kind === 'video');
    source.clear();
    source.addFeatures(panos.map(pin));
    photoSource.clear();
    photoSource.addFeatures(photos.map(pin));
    if (count) count.textContent = panos.length ? ` (${panos.length})` : '';
    if (photoCount) photoCount.textContent = photos.length ? ` (${photos.length})` : '';
    if (toggle) toggle.closest('label').hidden = !all.some((p) => p.kind !== 'photo' && p.kind !== 'video');
    if (photoToggle) photoToggle.closest('label').hidden = !all.some((p) => p.kind === 'photo');
  }

  async function load() {
    try {
      const res = await fetch(`${dataBase}/panoramas`, { cache: 'no-store' });
      if (!res.ok) return;
      all = (await res.json()).panoramas.filter((p) => p.ready !== false);
    } catch { all = []; }
    show();
  }

  if (toggle) toggle.onchange = () => layer.setVisible(toggle.checked);
  if (photoToggle) photoToggle.onchange = () => photoLayer.setVisible(photoToggle.checked);
  if (videoToggle) videoToggle.onchange = () => videos.layer.setVisible(videoToggle.checked);

  const pinAt = (pixel) => map.forEachFeatureAtPixel(pixel, (f) => f, { layerFilter: pinLayers, hitTolerance: 7 });
  const panoAt = (pixel) => pinAt(pixel)?.get('pano');

  function hover(pixel) {
    const f = pinAt(pixel) ?? null;
    if (f !== hovered) { hovered = f; layer.changed(); photoLayer.changed(); videos.layer.changed(); }
    return !!f;
  }

  /** The map extent of the shown date's pins and flight paths, or null when it has none. */
  function extent() {
    const e = createEmpty();
    for (const s of [source, photoSource, videos.layer.getSource()]) if (s.getFeatures().length) extend(e, s.getExtent());
    return Number.isFinite(e[0]) ? e : null;
  }

  const loaded = load();
  return {
    loaded, // settles once the list has been read
    extent,
    layer,
    photoLayer,
    setFlight(d) { dir = d; show(); },
    reload: load,
    panoAt,
    hover,
    open(p, coordinate, pixel) {
      if (p.kind === 'video') {
        // On the line (not the play pin at its start): jump to that moment.
        const f = pixel && pinAt(pixel);
        return videos.open(p, coordinate, !!f && f.getGeometry().getType() === 'LineString');
      }
      return openStill(p, all, dataBase);
    },
    closeVideo: () => videos.close(),
  };
}

// --- Stepping through a date's photos (or panoramas) without going back to the map: previous and
// next buttons, the left and right arrow keys, and a strip of small previews along the bottom.
let carousel = null; // { list, index, dataBase } of the open still
let openSeq = 0; // the newest open wins: a panorama still loading its viewer is dropped
function openStill(p, all, dataBase) {
  const { list, index } = carouselOf(all, p);
  carousel = { list, index, dataBase };
  openSeq++;
  return p.kind === 'photo' ? openPhoto(p, dataBase) : openPanorama(p, dataBase, openSeq);
}
function stepStill(delta) {
  if (!carousel || carousel.list.length < 2) return;
  goToStill(stepIndex(carousel.list.length, carousel.index, delta));
}
function goToStill(index) {
  if (!carousel || index === carousel.index) return;
  carousel.index = index;
  const p = carousel.list[index];
  openSeq++;
  return p.kind === 'photo' ? openPhoto(p, carousel.dataBase) : openPanorama(p, carousel.dataBase, openSeq);
}
let stripOf = '';
function showCarousel() {
  const nav = document.getElementById('pano-nav'), strip = document.getElementById('pano-strip');
  if (!nav || !strip) return;
  const many = !!carousel && carousel.list.length > 1;
  nav.hidden = strip.hidden = !many;
  if (!many) { strip.replaceChildren(); stripOf = ''; return; }
  const { list, index, dataBase } = carousel;
  document.getElementById('pano-pos').textContent = `${index + 1} of ${list.length}`;
  const ids = list.map((x) => x.id).join();
  if (ids !== stripOf) {
    stripOf = ids;
    strip.replaceChildren(...list.map((x, i) => {
      const b = document.createElement('button');
      b.title = nameOf(x);
      b.onclick = () => goToStill(i);
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.alt = nameOf(x);
      img.src = `${dataBase}/panoramas/${x.id}/thumb.jpg`;
      b.append(img);
      return b;
    }));
  }
  [...strip.children].forEach((b, i) => {
    b.classList.toggle('on', i === index);
    if (i === index) { b.setAttribute('aria-current', 'true'); b.scrollIntoView({ block: 'nearest', inline: 'center' }); }
    else b.removeAttribute('aria-current');
  });
}
if (typeof document !== 'undefined') {
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on('pano-prev', () => stepStill(-1));
  on('pano-next', () => stepStill(1));
  const dialog = document.getElementById('pano');
  dialog?.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (!document.fullscreenElement) closePanorama();
  });
  dialog?.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    if (document.fullscreenElement) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    stepStill(e.key === 'ArrowLeft' ? -1 : 1);
  });
}

let returnFocus = null;

function showBox(p) {
  const dialog = document.getElementById('pano');
  document.getElementById('pano-title').textContent = nameOf(p);
  document.getElementById('pano-meta').textContent = captionOf(p);
  if (!dialog.open) {
    const opener = document.activeElement;
    returnFocus = opener instanceof HTMLElement && opener !== document.body ? opener : document.getElementById('map');
    dialog.showModal();
  }
  closeViewers();
  showCarousel();
}

// A photo in a small OpenLayers map of its own pixels: wheel/pinch zoom, drag to pan.
// The 2048 copy shows at once; zoom in past it and the full-size copy loads on top.
let photoMap = null;
function openPhoto(p, dataBase) {
  showBox(p);
  const files = `${dataBase}/panoramas/${p.id}`;
  const extent = [0, 0, p.width, p.height];
  const projection = new Projection({ code: 'photo-pixels', units: 'pixels', extent });
  const image = (url) => new ImageLayer({ source: new Static({ url, projection, imageExtent: extent }) });
  const full = image(`${files}/full.jpg`);
  full.setVisible(false);
  const view = new View({ projection, extent, constrainOnlyCenter: true, maxZoom: 8, showFullExtent: true });
  photoMap = new OlMap({
    target: document.getElementById('pano-view'),
    layers: [image(`${files}/phone.jpg`), full],
    view,
    controls: [],
  });
  view.fit(extent);
  // One screen pixel now covers less than a pixel of the 2048 copy: switch on the full size.
  const sharpen = () => {
    if (view.getResolution() < p.width / 2048) {
      full.setVisible(true);
      view.un('change:resolution', sharpen);
    }
  };
  view.on('change:resolution', sharpen);
  if (!document.getElementById('pano').contains(document.activeElement)) document.getElementById('pano-close').focus();
}

let viewer = null;
async function openPanorama(p, dataBase, seq = openSeq) {
  const [{ Viewer }, { CompassPlugin }, { EquirectangularTilesAdapter }] = await Promise.all([
    import('@photo-sphere-viewer/core'),
    import('@photo-sphere-viewer/compass-plugin'),
    import('@photo-sphere-viewer/equirectangular-tiles-adapter'),
    import('@photo-sphere-viewer/core/index.css'),
    import('@photo-sphere-viewer/compass-plugin/index.css'),
  ]);
  if (seq !== openSeq) return; // another one was opened while the viewer loaded
  const files = `${dataBase}/panoramas/${p.id}`;
  // The 4096-wide copy shows at once; zooming in loads full-resolution tiles for just
  // the part being looked at, so the whole 14400-wide original never has to download.
  const tiled = p.tiles
    ? {
        adapter: EquirectangularTilesAdapter,
        panorama: {
          width: p.width,
          cols: p.tiles.cols,
          rows: p.tiles.rows,
          baseUrl: `${files}/phone.jpg`,
          tileUrl: (col, row) => `${files}/tiles/${col}_${row}.jpg`,
        },
      }
    : { panorama: `${files}/phone.jpg` };
  showBox(p);
  // The image's center faces `yaw` (the drone's heading when it was taken). Photo Sphere Viewer's
  // `pan` turns the sphere the opposite way to its own yaw (a pan of +a puts the image center at
  // viewer yaw -a), so the sphere is turned by -yaw: the image center then sits at viewer yaw
  // `yaw`, the viewer's yaw is a compass heading, and north is north. With +yaw a 90° heading
  // came out about 180° off (HHES, 2026-12-14); headings near 0° hid it.
  const yaw = (p.yaw ?? 0) * Math.PI / 180;
  viewer = new Viewer({
    container: document.getElementById('pano-view'),
    ...tiled,
    sphereCorrection: { pan: -yaw },
    defaultYaw: yaw,
    defaultPitch: -0.35, // a little below the horizon, toward the site
    defaultZoomLvl: 20,
    navbar: ['zoom', 'move', 'caption', 'fullscreen'],
    // Photo Sphere Viewer puts the caption in as HTML; the description is typed text.
    caption: esc(p.description),
    loadingTxt: 'Loading the panorama…',
    plugins: [[CompassPlugin, { size: '90px', position: 'top right' }]],
  });
  if (!document.getElementById('pano').contains(document.activeElement)) document.getElementById('pano-close').focus();
}

function closeViewers() {
  viewer?.destroy();
  viewer = null;
  photoMap?.setTarget(undefined);
  photoMap?.dispose();
  photoMap = null;
}

export function closePanorama() {
  openSeq++;
  carousel = null;
  closeViewers();
  const box = document.getElementById('pano');
  if (box?.open) {
    box.close();
    const target = returnFocus?.isConnected ? returnFocus : document.getElementById('map');
    target?.focus({ preventScroll: true });
  }
  returnFocus = null;
}
