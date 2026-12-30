// Drone videos on the 2D map: each one's flight path as a line, with a play pin at the start.
// Clicking either opens a small player over the map (top left, clear of the dates and the
// details panel); while it plays, a marker moves along the path and turns the way the camera
// faces. Clicking the line jumps the video to the moment the drone was there. A video without a
// flight path (a finished cut, `track` null) is just a play pin where it was pinned.
// The path comes from the drone's own flight data (src/client/lib/video.ts on the portal):
//   track.points: [[seconds, lat, lon, heightM, gimbalYaw, gimbalPitch], ...]
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import LineString from 'ol/geom/LineString.js';
import { fromLonLat } from 'ol/proj.js';
import { Style, Stroke, Icon } from 'ol/style.js';
import { setupVideoSize } from './videosize.js';

const GOLD = '#ffc83d';
const svg = (body) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${body}</svg>`);
const PLAY = svg(`<circle cx="16" cy="16" r="10" fill="#14171c" stroke="${GOLD}" stroke-width="2.5"/>`
  + '<path d="M13.5 11.5 L21 16 L13.5 20.5 Z" fill="#ffffff"/>');
const CAMERA = svg('<path d="M16 1 L22 10 L10 10 Z" fill="#ffffff" stroke="#14171c" stroke-width="1.5" stroke-linejoin="round"/>'
  + `<circle cx="16" cy="18" r="7.5" fill="${GOLD}" stroke="#14171c" stroke-width="2"/>`);

const lineStyles = (hover) => [
  new Style({ stroke: new Stroke({ color: 'rgba(20,23,28,.85)', width: hover ? 8 : 6 }), zIndex: 8 }),
  new Style({ stroke: new Stroke({ color: GOLD, width: hover ? 4 : 2.5 }), zIndex: 8 }),
];
const LINE = lineStyles(false), LINE_HOVER = lineStyles(true);
const pinStyle = (hover) => new Style({ image: new Icon({ src: PLAY, scale: hover ? 1.15 : 1 }), zIndex: 10 });
const PIN = pinStyle(false), PIN_HOVER = pinStyle(true);
const markerStyles = {};
const markerStyle = (yaw) => {
  const k = Math.round(yaw);
  return (markerStyles[k] ??= new Style({
    image: new Icon({ src: CAMERA, anchor: [16, 18], anchorXUnits: 'pixels', anchorYUnits: 'pixels', rotation: (k * Math.PI) / 180, rotateWithView: true }),
    zIndex: 12,
  }));
};

export const minutes = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

// Position and heading at `t` seconds, between the two nearest points.
export function trackAt(points, t) {
  if (t <= points[0][0]) return points[0];
  const last = points[points.length - 1];
  if (t >= last[0]) return last;
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid][0] <= t) lo = mid; else hi = mid; }
  const a = points[lo], b = points[hi];
  const f = (t - a[0]) / (b[0] - a[0]);
  const mix = (x, y) => x + (y - x) * f;
  const turn = ((b[4] - a[4] + 540) % 360) - 180; // the short way round
  return [t, mix(a[1], b[1]), mix(a[2], b[2]), a[3] == null ? null : mix(a[3], b[3] ?? a[3]), a[4] + turn * f, a[5]];
}

export function setupVideos({ map, dataBase, isHovered, describe }) {
  const source = new VectorSource();
  const layer = new VectorLayer({
    source,
    style: (f) => (f.getGeometry() instanceof Point
      ? (isHovered(f) ? PIN_HOVER : PIN)
      : (isHovered(f) ? LINE_HOVER : LINE)),
    zIndex: 8,
  });
  const marker = new Feature();
  const markerLayer = new VectorLayer({ source: new VectorSource({ features: [marker] }), zIndex: 12, visible: false });
  map.addLayer(layer);
  map.addLayer(markerLayer);

  const box = document.getElementById('vid');
  const player = document.getElementById('vid-player');
  const fitSize = setupVideoSize({ box, player, grip: document.getElementById('vid-grip'), area: document.getElementById('map') });
  let current = null;
  let frame = 0;

  function show(rows) {
    source.clear();
    for (const v of rows) {
      if (!v.track) {
        const pin = new Feature(new Point(fromLonLat([v.lon, v.lat])));
        pin.set('pano', v);
        source.addFeature(pin);
        continue;
      }
      const coords = v.track.points.map((p) => fromLonLat([p[2], p[1]]));
      const line = new Feature(new LineString(coords));
      const pin = new Feature(new Point(coords[0]));
      line.set('pano', v);
      pin.set('pano', v);
      source.addFeatures([line, pin]);
    }
    if (current && !rows.some((v) => v.id === current.id)) close();
  }

  function follow() {
    if (!current?.track) return;
    const p = trackAt(current.track.points, player.currentTime);
    marker.setGeometry(new Point(fromLonLat([p[2], p[1]])));
    marker.setStyle(markerStyle(p[4]));
  }
  function loop() {
    follow();
    frame = player.paused ? 0 : requestAnimationFrame(loop);
  }
  player.addEventListener('play', () => { cancelAnimationFrame(frame); loop(); });
  player.addEventListener('seeked', follow);
  player.addEventListener('timeupdate', follow);

  // The moment the drone was closest to `coordinate` (map projection).
  function timeNear(v, coordinate) {
    let best = 0, bestD = Infinity;
    for (const p of v.track.points) {
      const [x, y] = fromLonLat([p[2], p[1]]);
      const d = (x - coordinate[0]) ** 2 + (y - coordinate[1]) ** 2;
      if (d < bestD) { bestD = d; best = p[0]; }
    }
    return best;
  }

  function open(v, coordinate, onLine) {
    const files = `${dataBase}/panoramas/${v.id}`;
    if (current?.id !== v.id) {
      current = v;
      const { name, caption } = describe(v);
      document.getElementById('vid-title').textContent = name;
      document.getElementById('vid-meta').textContent = caption;
      player.poster = `${files}/thumb.jpg`;
      player.src = `${files}/video.mp4`;
    }
    box.hidden = false;
    const hint = document.getElementById('vid-hint');
    if (hint) hint.hidden = !v.track; // a finished cut has no marker or path to click
    fitSize();
    markerLayer.setVisible(!!v.track);
    if (onLine && coordinate && v.track) {
      const t = timeNear(v, coordinate);
      if (player.readyState >= 1) player.currentTime = t;
      else player.addEventListener('loadedmetadata', () => { player.currentTime = t; }, { once: true });
    }
    follow();
  }

  function close() {
    cancelAnimationFrame(frame);
    player.pause();
    player.removeAttribute('src');
    player.removeAttribute('poster');
    player.load();
    current = null;
    box.hidden = true;
    markerLayer.setVisible(false);
  }

  return { layer, show, open, close };
}
