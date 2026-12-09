import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DECODER_FILES, decoderPaths } from './decoders.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

test('decoder folders sit beside the viewer page, on the same origin', () => {
  const p = decoderPaths('https://copy.example/viewer/3d?data=/s/abc/data#x');
  assert.equal(p.lazPerf, 'https://copy.example/viewer/decoders/laz-perf');
  assert.equal(p.draco, 'https://copy.example/viewer/decoders/draco/');
  assert.equal(p.ktx2, 'https://copy.example/viewer/decoders/basis/');
  const dev = decoderPaths('http://127.0.0.1:5180/3d.html');
  assert.equal(dev.draco, 'http://127.0.0.1:5180/decoders/draco/');
});

test('every decoder file is in node_modules and has its own served name', () => {
  for (const f of DECODER_FILES) assert.ok(existsSync(here(`./node_modules/${f.from}`)), f.from);
  assert.equal(new Set(DECODER_FILES.map((f) => f.to)).size, DECODER_FILES.length);
  for (const f of DECODER_FILES) assert.match(f.to, /^decoders\/[a-z-]+\/[\w.-]+$/);
});

test('the 3D view sets all three decoder paths, so nothing falls back to a public CDN', () => {
  const src = readFileSync(here('./main3d.js'), 'utf8');
  assert.match(src, /setLazPerfPath\(DECODERS\.lazPerf\)/);
  assert.match(src, /dracoDecoderPath:\s*DECODERS\.draco/);
  assert.match(src, /ktx2DecoderPath:\s*DECODERS\.ktx2/);
  // Every Tiles3D is given both paths.
  const made = src.match(/new Tiles3D\(/g) ?? [];
  const given = src.match(/new Tiles3D\(\{[^\n]*dracoDecoderPath[^\n]*ktx2DecoderPath/g) ?? [];
  assert.equal(given.length, made.length);
});

test("the viewer's policy no longer allows the CDNs", () => {
  const headers = readFileSync(here('../app/public/_headers'), 'utf8');
  const policy = headers.split('\n').find((l) => l.includes('Content-Security-Policy'));
  assert.ok(policy);
  assert.doesNotMatch(policy, /jsdelivr|unpkg/);
});
