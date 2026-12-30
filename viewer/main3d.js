import { Vector3, Plane } from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import Instance from '@giro3d/giro3d/core/Instance.js';
import CoordinateSystem from '@giro3d/giro3d/core/geographic/CoordinateSystem.js';
import PointCloud from '@giro3d/giro3d/entities/PointCloud.js';
import COPCSource from '@giro3d/giro3d/sources/COPCSource.js';
import Tiles3D from '@giro3d/giro3d/entities/Tiles3D.js';
import { sizeMeshCache } from './meshcache.js';
import { setLazPerfPath } from '@giro3d/giro3d/sources/las/config.js';
import { decoderPaths } from './decoders.js';
import { loadSite, currentFlight, flightFile, renderTimeline, decorateHeader, setupSidebar, renderHandoverPanel, watchFlightUpdates, DATA_BASE } from './site.js';
import { parseView, viewHash, makeSwipe, setupComparePanel } from './compare.js';
import { siteCrs, footerText, NO_SYSTEM } from './crs.js';
import { NO_FLIGHTS, withFlightVersion } from './flightfiles.js';
import { setupMeasure3d } from './measure3d.js';
import { setupSnapshot } from './snapshot.js';
import { threeDNote, DETAIL_KEY, detailLevel, detailThreshold } from './threed.js';

const $ = (id) => document.getElementById(id);
const status = (m) => { $('status').textContent = m; };

const site = await loadSite();
// A photo-only date has nothing in 3D: its photos are on the 2D page.
const to2d = (hash) => { location.replace(`./map.html${location.search}${hash}`); return new Promise(() => {}); };
if (site.flights.length && currentFlight(site).mediaOnly) await to2d(`#${currentFlight(site).dir}`);
if (!site.flights.length) {
  status(NO_FLIGHTS);
  $('flight').textContent = '';
  $('site-name').textContent = site.name ?? site.site;
  decorateHeader(site);
  document.title = `${site.name ?? site.site} · SiteFlyte`;
  // A module can't return early: wait forever so nothing below runs (and nothing is logged).
  await new Promise(() => {});
}
// The site's own coordinate system (from site.json). Without one nothing can be placed or measured.
const siteDef = siteCrs(site);
if (!siteDef) {
  status(NO_SYSTEM);
  $('flight').textContent = '';
  $('site-name').textContent = site.name ?? site.site;
  decorateHeader(site);
  document.title = `${site.name ?? site.site} · SiteFlyte`;
  await new Promise(() => {});
}
watchFlightUpdates(site);
const view = parseView(site);
// One flight, or two in compare (flight 1 left/top, flight 2 right/bottom of the divider).
const flights = view.compare ? [view.a, view.b] : [view.flight];
const has = (f, layer) => (f.layers ?? []).includes(layer);
// Compare shows point clouds only. One textured mesh can take 1.5 GB or more of the browser's
// memory (meshcache.js); two at once would stall on their coarsest tiles or close the tab.
const showsMesh = (f) => has(f, 'mesh') && !view.compare;

$('flight').textContent = view.compare ? `${view.a.date}  ⇄  ${view.b.date}` : view.flight.date;
$('site-name').textContent = site.name ?? site.site;
decorateHeader(site);
document.title = `${site.name ?? site.site} · SiteFlyte`;
$('to-2d').href = `./map.html${location.search}${viewHash(view)}`;
// Giro3D entities are heavy to swap in place; a date or compare change reloads the page on the new hash.
const go = (v) => { location.hash = viewHash(v).slice(1); location.reload(); };
window.addEventListener('hashchange', () => location.reload()); // back/forward, edited URL
$('timeline').hidden = view.compare;
if (!view.compare) renderTimeline($('timeline'), site, view.flight, (f) => (f.mediaOnly ? to2d(`#${f.dir}`) : go({ compare: false, flight: f })));
setupComparePanel($('compare'), site, view, go);
if (!$('compare').hidden && site.flights.some((f) => has(f, 'mesh'))) {
  const note = document.createElement('p');
  note.className = 'hint';
  note.textContent = 'Compare uses the point cloud only. The textured mesh is turned off while two dates are open.';
  $('compare').append(note);
}
renderHandoverPanel($('handover'), site, view.flight, view.compare);

// Scene CRS = the site CRS, so X/Y/Z are in the site's own units, like the point cloud.
const crs = CoordinateSystem.register(siteDef.key, siteDef.proj4);
$('crs-text').textContent = footerText(site).threeD;

const instance = new Instance({ target: 'view', crs, backgroundColor: '#14171c' });
setupSidebar(() => instance.notifyChange());

// --- Compare: one plane through the camera and the divider line on screen. Flight 1 keeps the side
// the plane's normal points to, flight 2 the other. Planes are shared objects, updated before each render.
const planes = flights.map(() => new Plane());
const clipFor = (i) => (view.compare ? [planes[i]] : null);
const swipe = makeSwipe($('view'), () => instance.notifyChange());
// The camera button: WebGL keeps a frame only until the next one is drawn, so draw one and copy
// it right after, before the browser clears it.
setupSnapshot({
  button: $('snap'),
  mode: '3D',
  draw: () => new Promise((resolve) => {
    const take = () => {
      instance.removeEventListener('after-render', take);
      try {
        const src = instance.renderer.domElement;
        const out = document.createElement('canvas');
        out.width = src.width;
        out.height = src.height;
        const ctx = out.getContext('2d');
        if (!ctx || !src.width || !src.height) return resolve(null);
        ctx.drawImage(src, 0, 0);
        resolve(out);
      } catch { resolve(null); }
    };
    instance.addEventListener('after-render', take);
    instance.notifyChange(instance.view.camera);
  }),
  say: status,
});
swipe.show(view.compare, view.compare ? view.split : undefined);
const tmpA = new Vector3(), tmpB = new Vector3(), tmpC = new Vector3();
instance.addEventListener('before-render', () => {
  if (!view.compare) return;
  const cam = instance.view.camera;
  cam.updateMatrixWorld();
  const p = 2 * swipe.pos - 1; // divider in NDC
  // Two points on the divider line, plus a point clearly on flight 1's side.
  const [a, b, one] = swipe.split === 'h'
    ? [[p, -1], [p, 1], [p - 0.5, 0]]
    : [[-1, -p], [1, -p], [0, -p + 0.5]];
  tmpA.set(a[0], a[1], 0.5).unproject(cam);
  tmpB.set(b[0], b[1], 0.5).unproject(cam);
  tmpC.set(one[0], one[1], 0.5).unproject(cam);
  planes[0].setFromCoplanarPoints(cam.position, tmpA, tmpB);
  if (planes[0].distanceToPoint(tmpC) < 0) planes[0].negate();
  planes[1].copy(planes[0]).negate();
});

// --- Per flight: point cloud and textured mesh.
// The decoders are served by this copy (decoders.js), not fetched from a public CDN.
const DECODERS = decoderPaths(location.href);
setLazPerfPath(DECODERS.lazPerf);
const t0 = performance.now();
let detail = 'normal';
try { detail = detailLevel(localStorage.getItem(DETAIL_KEY)); } catch {}
const sets = flights.map((f, i) => {
  const set = { f, cloud: null, mesh: null, box: null };
  if (has(f, 'pointcloud')) {
    set.cloud = new PointCloud({ source: new COPCSource({ url: `${location.origin}${flightFile(f, 'pointcloud.copc.laz')}` }) });
    set.cloud.pointSize = 2;
    set.cloud.clippingPlanes = clipFor(i);
    set.ready = instance.add(set.cloud).then(() => {
      // Only once added: Giro3D's setter tells the instance, which a new cloud doesn't have yet.
      set.added = true;
      set.cloud.subdivisionThreshold = detailThreshold(detail);
      const attrs = set.cloud.getSupportedAttributes().map((a) => a.name);
      const color = attrs.find((n) => /^colou?r$/i.test(n));
      if (color) { set.cloud.setColoringMode('attribute'); set.cloud.setActiveAttribute(color); }
      set.box = set.cloud.getBoundingBox();
      return set;
    });
  } else set.ready = Promise.resolve(set);
  if (showsMesh(f)) {
    // Obj2Tiles --local output: vertices are local to PIX4D's offset (ftUS), glTF Y-up.
    // The root URL stays plain (child tiles resolve against it); the plugin versions every
    // URL the tileset loads, root included, so a replaced flight isn't read from the cache.
    set.mesh = new Tiles3D({ url: `${location.origin}${DATA_BASE}/${f.dir}/mesh/tileset.json`, dracoDecoderPath: DECODERS.draco, ktx2DecoderPath: DECODERS.ktx2 });
    set.mesh.tiles.registerPlugin({ name: 'SITEFLYTE_FLIGHT_VERSION', preprocessURL: (url) => withFlightVersion(String(url), f) });
    set.mesh.visible = false;
    set.mesh.clippingPlanes = clipFor(i);
    instance.add(set.mesh).then(() => {
      // After add: Giro3D makes every mesh in the view share one cache.
      sizeMeshCache(set.mesh.tiles.lruCache);
      set.mesh.object3d.position.set(...f.meshOffset);
      set.mesh.object3d.rotation.x = -Math.PI / 2;
      set.mesh.object3d.updateMatrixWorld(true);
      instance.notifyChange(set.mesh);
    }).catch((e) => console.error('mesh', f.dir, e));
  }
  return set;
});

const label = (s) => (view.compare ? `[${sets.indexOf(s) + 1}] ${s.f.short ?? s.f.date}` : s.f.date);
const missing = (layer) => sets.filter((s) => !has(s.f, layer)).map(label);
const markLayer = (id, layer) => {
  const none = missing(layer);
  if (none.length === sets.length) { $(id).disabled = true; $(id).parentElement.append(' (not available)'); }
  else if (none.length) $(id).parentElement.append(` (not on ${none.join(', ')})`);
};
markLayer('lyr-pc', 'pointcloud');
if (view.compare) { $('lyr-mesh').disabled = true; $('lyr-mesh').parentElement.append(' (off while comparing)'); }
else markLayer('lyr-mesh', 'mesh');

// Camera: frame the first point cloud that loads.
let framed = false;
Promise.allSettled(sets.map((s) => s.ready)).then((res) => {
  const lines = res.map((r, i) => (r.status === 'rejected' ? `${label(sets[i])}: failed (${r.reason?.message})` :
    sets[i].cloud ? `${label(sets[i])}: point cloud ready` : `${label(sets[i])}: ${threeDNote(sets[i].f) ?? 'no point cloud'}`));
  status(`${lines.join('\n')}\n${Math.round(performance.now() - t0)} ms`);
  res.forEach((r) => r.status === 'rejected' && console.error(r.reason));
});
for (const s of sets) {
  s.ready.then(() => {
    if (framed || !s.box) return;
    framed = true;
    const box = s.box;
    const center = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const cam = instance.view.camera;
    cam.position.set(center.x - size.x * 0.6, center.y - size.y * 0.9, center.z + Math.max(size.x, size.y) * 0.7);
    cam.lookAt(center);
    const controls = new MapControls(cam, instance.domElement);
    controls.target.copy(center);
    controls.enableDamping = true;
    instance.view.setControls(controls);
    instance.notifyChange(instance.view.camera);
    $('info').textContent = `Box ${(size.x * siteDef.hToFt).toFixed(0)} × ${(size.y * siteDef.hToFt).toFixed(0)} × ${(size.z * siteDef.vToFt).toFixed(1)} ft`;
  }).catch(() => {});
}
// A date whose 3D is still converting, or failed, says so rather than looking broken.
if (!sets.some((s) => s.cloud)) status((!view.compare && threeDNote(view.flight)) || 'No 3D data for this date yet.');

const each = (fn) => sets.forEach((s) => fn(s));
$('lyr-pc').onchange = (e) => each((s) => { if (s.cloud) { s.cloud.visible = e.target.checked; instance.notifyChange(s.cloud); } });
$('lyr-mesh').onchange = (e) => each((s) => { if (s.mesh) { s.mesh.visible = e.target.checked; instance.notifyChange(s.mesh); } });
const showDetail = () => document.querySelectorAll('#pt-detail button').forEach((b) => b.classList.toggle('on', b.dataset.detail === detail));
showDetail();
document.querySelectorAll('#pt-detail button').forEach((b) => {
  b.onclick = () => {
    detail = detailLevel(b.dataset.detail);
    try { localStorage.setItem(DETAIL_KEY, detail); } catch {}
    showDetail();
    // A cloud still being added takes the new level when it is (set.ready above).
    each((s) => { if (s.cloud && s.added) s.cloud.subdivisionThreshold = detailThreshold(detail); });
  };
});
$('pt-size').oninput = (e) => each((s) => { if (s.cloud) { s.cloud.pointSize = Number(e.target.value); instance.notifyChange(s.cloud); } });

setInterval(() => {
  const loading = sets.filter((s) => s.cloud?.loading);
  if (loading.length) $('info').textContent = loading.map((s) => `${label(s)} ${(s.cloud.progress * 100).toFixed(0)}%`).join(' · ');
}, 500);

// Measuring: picks on the point cloud. Saved markups are the same ones the 2D map shows.
const measure = setupMeasure3d({ instance, site, siteDef, view, sets, flightFile, dataBase: DATA_BASE, $ });

window.__g = { instance, sets, planes, swipe, view, measure };
