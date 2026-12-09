import { defineConfig } from 'vite';
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, createWriteStream, openSync, readSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DECODER_FILES } from './decoders.js';

// Dev only: a stand-in for the portal's panorama service (src/server/panoramas.ts), kept on disk
// in ../data/demo/panoramas (git-ignored). Images are then served by Vite from the data folder.
function devPanoramas() {
  const dir = fileURLToPath(new URL('../data/demo/panoramas/', import.meta.url));
  const index = `${dir}index.json`;
  const rows = () => (existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) : []);
  const save = (r) => { mkdirSync(dir, { recursive: true }); writeFileSync(index, JSON.stringify(r, null, 1)); };
  return {
    name: 'dev-panoramas',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://x');
        const m = /^\/demo\/panoramas(?:\/([0-9a-f-]{36})(?:\/(ready|(?:phone|thumb|full|original)\.jpg|tiles\.bin|video\.mp4|tiles\/(\d+)_(\d+)\.jpg))?)?$/.exec(url.pathname);
        if (!m) return next();
        const [, id, part, col, row] = m;
        const send = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
        // Like the portal: the list gives the grid only, not where each tile sits in the pack.
        const pub = (r) => ({ ...r, tiles: r.tiles ? { cols: r.tiles.cols, rows: r.tiles.rows } : null });
        if (req.method === 'GET' && !id) return send(200, { canUpload: true, panoramas: rows().map(pub) });
        if (req.method === 'GET' && col !== undefined) {
          const r = rows().find((x) => x.id === id);
          const t = r?.tiles?.tiles?.[Number(row) * r.tiles.cols + Number(col)];
          if (!t) { res.statusCode = 404; return res.end(); }
          const fd = openSync(`${dir}${id}/tiles.bin`, 'r');
          const buf = Buffer.alloc(t[1]);
          readSync(fd, buf, 0, t[1], t[0]);
          closeSync(fd);
          res.setHeader('content-type', 'image/jpeg');
          return res.end(buf);
        }
        if (req.method === 'GET') return next(); // images and video: Vite serves them (with Range) from the data folder
        // A video goes up in pieces, like R2's multipart upload on the portal.
        if (part === 'video.mp4') {
          const folder = `${dir}${id}/`;
          mkdirSync(folder, { recursive: true });
          if (req.method === 'POST' && url.searchParams.has('uploads')) return send(200, { uploadId: 'dev' });
          if (req.method === 'PUT') {
            const n = Number(url.searchParams.get('part'));
            const out = createWriteStream(`${folder}video.part${n}`);
            req.pipe(out);
            out.on('finish', () => send(200, { partNumber: n, etag: `dev-${n}` }));
            return;
          }
          if (req.method === 'POST') {
            let body = '';
            req.on('data', (c) => { body += c; });
            req.on('end', () => {
              const { parts } = JSON.parse(body);
              const out = createWriteStream(`${folder}video.mp4`);
              for (const p of parts.sort((a, b) => a.partNumber - b.partNumber)) {
                out.write(readFileSync(`${folder}video.part${p.partNumber}`));
                rmSync(`${folder}video.part${p.partNumber}`);
              }
              out.end(() => send(200, { ok: true }));
            });
            return;
          }
        }
        if (req.method === 'PUT' && part && /\.(jpg|bin)$/.test(part)) {
          mkdirSync(`${dir}${id}`, { recursive: true });
          const out = createWriteStream(`${dir}${id}/${part}`);
          req.pipe(out);
          out.on('finish', () => send(200, { ok: true }));
          return;
        }
        if (req.method === 'POST' && part === 'ready') { save(rows().map((r) => (r.id === id ? { ...r, ready: true } : r))); return send(200, { ok: true }); }
        if (req.method === 'DELETE' && id) { save(rows().filter((r) => r.id !== id)); rmSync(`${dir}${id}`, { recursive: true, force: true }); return send(200, { ok: true }); }
        if (req.method === 'POST' && !id) {
          let body = '';
          req.on('data', (c) => { body += c; });
          req.on('end', () => {
            const row = { id: crypto.randomUUID(), name: '', description: '', ...JSON.parse(body), ready: false };
            save([...rows(), row]);
            send(201, { id: row.id });
          });
          return;
        }
        res.statusCode = 405; res.end();
      });
    },
  };
}

// Dev only: a stand-in for the portal's plan overlay service (src/server/overlays.ts), on disk in
// ../data/demo/overlays (git-ignored). Tiles are read out of tiles.bin by offset, like the portal.
function devOverlays() {
  const dir = fileURLToPath(new URL('../data/demo/overlays/', import.meta.url));
  const index = `${dir}index.json`;
  const rows = () => (existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) : []);
  const save = (r) => { mkdirSync(dir, { recursive: true }); writeFileSync(index, JSON.stringify(r, null, 1)); };
  const body = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => ok(b)); });
  return {
    name: 'dev-overlays',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, 'http://x');
        const m = /^\/demo\/overlays(?:\/([0-9a-f-]{36})(?:\/(ready|tiles\.bin|original|tiles\/(\d+)_(\d+)_(\d+)))?)?$/.exec(url.pathname);
        if (!m) return next();
        const [, id, part, z, c, r] = m;
        const send = (status, b) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(b)); };
        const pub = (o) => ({ ...o, tiles: { tile: o.tiles.tile, format: o.tiles.format, levels: o.tiles.levels } });
        if (req.method === 'GET' && !id) return send(200, { canEdit: true, overlays: rows().map(pub) });
        const row = rows().find((o) => o.id === id);
        if (req.method === 'GET' && z !== undefined) {
          const p = row?.tiles;
          const l = p?.levels[Number(z)];
          if (!l || Number(c) >= l.cols || Number(r) >= l.rows) { res.statusCode = 404; return res.end(); }
          let at = 0;
          for (let i = 0; i < Number(z); i++) at += p.levels[i].cols * p.levels[i].rows;
          const [offset, length] = p.tiles[at + Number(r) * l.cols + Number(c)];
          const fd = openSync(`${dir}${id}/tiles.bin`, 'r');
          const buf = Buffer.alloc(length);
          readSync(fd, buf, 0, length, offset);
          closeSync(fd);
          res.setHeader('content-type', `image/${p.format}`);
          return res.end(buf);
        }
        if (req.method === 'PUT' && (part === 'tiles.bin' || part === 'original')) {
          mkdirSync(`${dir}${id}`, { recursive: true });
          const out = createWriteStream(`${dir}${id}/${part}`);
          req.pipe(out);
          out.on('finish', () => send(200, { ok: true }));
          return;
        }
        if (req.method === 'POST' && part === 'ready') { save(rows().map((o) => (o.id === id ? { ...o, ready: true } : o))); return send(200, { ok: true }); }
        if (req.method === 'PATCH' && id) {
          const b = JSON.parse(await body(req));
          save(rows().map((o) => (o.id === id ? { ...o, ...b } : o)));
          return send(200, pub(rows().find((o) => o.id === id)));
        }
        if (req.method === 'DELETE' && id) { save(rows().filter((o) => o.id !== id)); rmSync(`${dir}${id}`, { recursive: true, force: true }); return send(200, { ok: true }); }
        if (req.method === 'POST' && !id) {
          const o = { id: crypto.randomUUID(), opacity: 70, transform: null, ...JSON.parse(await body(req)), ready: false };
          save([...rows(), o]);
          return send(201, { id: o.id });
        }
        res.statusCode = 405; res.end();
      });
    },
  };
}

// Dev only: an in-memory stand-in for the portal's markup service (src/server/markups.ts), so the
// viewer's saved-markup modes can be tried locally. Open map.html?markups=edit or ?markups=view;
// without the parameter the viewer stays browser-only, as before.
function devMarkups() {
  let rows = [];
  let n = 0;
  const modeOf = (req) => new URL(req.headers.referer ?? 'http://x/', 'http://x').searchParams.get('markups');
  return {
    name: 'dev-markups',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://x');
        const mode = modeOf(req);
        const send = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
        if (url.pathname === '/demo/site.json' && mode) {
          const site = JSON.parse(readFileSync(new URL('../data/demo/site.json', import.meta.url), 'utf8'));
          return send(200, { ...site, markups: mode });
        }
        const m = /^\/demo\/markups(?:\/([0-9a-f-]{36}))?$/.exec(url.pathname);
        if (!m || !mode) return next();
        if (req.method === 'GET') return send(200, { canEdit: mode === 'edit', markups: rows });
        if (mode !== 'edit') { res.statusCode = 403; return res.end("This link can't change markups."); }
        if (req.method === 'DELETE') { rows = rows.filter((r) => r.id !== m[1]); return send(200, { ok: true }); }
        if (req.method === 'PATCH') {
          let body = '';
          req.on('data', (c) => { body += c; });
          req.on('end', () => {
            const row = rows.find((r) => r.id === m[1]);
            if (!row) { res.statusCode = 404; return res.end('Not found'); }
            const b = JSON.parse(body);
            if (typeof b.name === 'string') row.name = b.name.trim();
            if (typeof b.description === 'string') row.description = b.description.trim();
            if (typeof b.color === 'string') row.color = b.color;
            if (typeof b.opacity === 'number') row.opacity = b.opacity;
            if (b.geometry) Object.assign(row, { geometry: b.geometry, label: b.label, detail: b.detail });
            send(200, { id: row.id, name: row.name, description: row.description, color: row.color, opacity: row.opacity, label: row.label, detail: row.detail, geometry: row.geometry });
          });
          return;
        }
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          const b = JSON.parse(body);
          const row = { id: crypto.randomUUID(), n: ++n, kind: b.kind, geometry: b.geometry, label: b.label, detail: b.detail, name: '', description: '', color: '', opacity: 100, by: 'Dev', createdAt: new Date().toISOString() };
          rows.push(row);
          send(201, row);
        });
      });
    },
  };
}

// Photo Sphere Viewer ships with its own Three.js (nested under @photo-sphere-viewer/core), newer than
// Giro3D's top-level one. Its plugins and the tiles adapter import plain 'three', which would reach
// Giro3D's copy: two Three.js versions in one 360° view breaks rendering. Send them all to core's copy,
// both in the dev pre-bundle (esbuild) and the build (Rollup).
const PSV = /[\\/]@photo-sphere-viewer[\\/]/;
const PSV_THREE = fileURLToPath(new URL('./node_modules/@photo-sphere-viewer/core/node_modules/three/build/three.module.js', import.meta.url));
function psvThree() {
  return {
    name: 'psv-three',
    enforce: 'pre',
    resolveId: (id, importer) => (id === 'three' && importer && PSV.test(importer) ? PSV_THREE : null),
  };
}
const psvThreeEsbuild = {
  name: 'psv-three',
  setup(b) { b.onResolve({ filter: /^three$/ }, (a) => (PSV.test(a.importer) ? { path: PSV_THREE } : undefined)); },
};

// The 3D view's decoders, copied out of node_modules so the viewer serves them itself (decoders.js).
// Build: written beside the pages under their fixed names. Dev: served from node_modules.
function shipDecoders() {
  const file = (f) => fileURLToPath(new URL(`./node_modules/${f.from}`, import.meta.url));
  const types = { wasm: 'application/wasm', js: 'text/javascript' };
  return {
    name: 'ship-decoders',
    generateBundle() {
      for (const f of DECODER_FILES) this.emitFile({ type: 'asset', fileName: f.to, source: readFileSync(file(f)) });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = DECODER_FILES.find((d) => `/${d.to}` === new URL(req.url, 'http://x').pathname);
        if (!f) return next();
        res.setHeader('content-type', types[f.to.split('.').pop()]);
        res.end(readFileSync(file(f)));
      });
    },
  };
}

// Dev: serves ../data at the site root, so /demo/20261117/ortho.cog.tif works (Vite answers Range requests).
// Build: the viewer only (no data), for the portal app: `npm run build:portal` writes it to the portal's public/viewer.
export default defineConfig(({ command }) => ({
  publicDir: command === 'build' ? false : '../data',
  server: { fs: { strict: false } },
  plugins: command === 'build' ? [psvThree(), shipDecoders()] : [psvThree(), shipDecoders(), devMarkups(), devPanoramas(), devOverlays()],
  optimizeDeps: { esbuildOptions: { plugins: [psvThreeEsbuild] } },
  build: { rollupOptions: { input: { main: 'map.html', three: '3d.html', handover: 'handover.html' } } },
}));
