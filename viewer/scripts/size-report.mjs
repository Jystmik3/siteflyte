// Bundle sizes of the built viewer (viewer/dist), with a budget check. Run after `npm run build`:
//   npm run size
// Prints every JS and CSS file with its raw and gzip size, then each page's initial load (the HTML's
// entry script, its static imports, module preloads and stylesheets; lazy chunks are not counted).
// Exits 1 when an entry chunk or a page's initial load is over its budget below.
// Budgets are about 15% above the sizes measured on 2026-12-12 (SIZE.md). Raise them on purpose.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, relative, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const KB = 1024;
// Entry chunk of each page (bytes).
const ENTRY_BUDGET = {
  'map.html': { raw: 820 * KB, gzip: 260 * KB },
  '3d.html': { raw: 2140 * KB, gzip: 635 * KB },
};
// Everything a page loads before it runs (bytes).
const INITIAL_BUDGET = {
  'map.html': { raw: 1150 * KB, gzip: 375 * KB },
  '3d.html': { raw: 2460 * KB, gzip: 745 * KB },
};

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
if (!existsSync(dist)) { console.error('No viewer/dist: run `npm run build` first.'); process.exit(2); }

const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
const sizes = new Map(); // dist-relative path (posix) → { raw, gzip }
for (const f of walk(dist)) {
  const rel = relative(dist, f).split('\\').join('/');
  if (!/\.(js|css|html)$/.test(rel)) continue;
  const buf = readFileSync(f);
  sizes.set(rel, { raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length });
}
const kb = (n) => `${(n / KB).toFixed(1)} kB`.padStart(10);

// Static imports of a JS chunk (not `import()`), as dist-relative paths.
function staticImports(rel) {
  const src = readFileSync(join(dist, rel), 'utf8');
  const out = [];
  for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*)["']([^"']+\.js)["']/g)) out.push(posix.normalize(posix.join(posix.dirname(rel), m[1])));
  return out;
}

// What a page loads first: its entry script, module preloads, stylesheets, and their static imports.
function initialLoad(page) {
  const html = readFileSync(join(dist, page), 'utf8');
  const local = (u) => u.replace(/^\//, '').replace(/^\.\//, '');
  const entry = local(/<script type="module"[^>]*src="([^"]+)"/.exec(html)[1]);
  const files = new Set([page, entry]);
  for (const m of html.matchAll(/<link rel="(?:modulepreload|stylesheet)"[^>]*href="([^"]+)"/g)) files.add(local(m[1]));
  const queue = [...files].filter((f) => f.endsWith('.js'));
  while (queue.length) {
    for (const dep of staticImports(queue.shift())) if (!files.has(dep) && sizes.has(dep)) { files.add(dep); queue.push(dep); }
  }
  return { entry, files: [...files] };
}

console.log('File'.padEnd(48), 'raw'.padStart(10), 'gzip'.padStart(10));
for (const [rel, s] of [...sizes].sort((a, b) => b[1].raw - a[1].raw)) console.log(rel.padEnd(48), kb(s.raw), kb(s.gzip));

let over = 0;
const check = (what, s, budget) => {
  const bad = ['raw', 'gzip'].filter((k) => s[k] > budget[k]);
  if (bad.length) { over++; console.log(`  OVER BUDGET: ${what} ${bad.map((k) => `${k} ${kb(s[k]).trim()} > ${kb(budget[k]).trim()}`).join(', ')}`); }
};
for (const page of Object.keys(INITIAL_BUDGET)) {
  const { entry, files } = initialLoad(page);
  const total = files.reduce((t, f) => ({ raw: t.raw + sizes.get(f).raw, gzip: t.gzip + sizes.get(f).gzip }), { raw: 0, gzip: 0 });
  console.log(`\n${page}: entry ${entry} ${kb(sizes.get(entry).raw).trim()} (gzip ${kb(sizes.get(entry).gzip).trim()}); ` +
    `initial load ${files.length} files ${kb(total.raw).trim()} (gzip ${kb(total.gzip).trim()})`);
  check(`${page} entry`, sizes.get(entry), ENTRY_BUDGET[page]);
  check(`${page} initial load`, total, INITIAL_BUDGET[page]);
}
if (over) { console.log(`\n${over} over budget.`); process.exit(1); }
console.log('\nWithin budget.');
