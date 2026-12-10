import test from 'node:test';
import assert from 'node:assert/strict';
import { orgName, contactOf, esriKey, sourceUrl } from './settings.js';

test('nothing set: SiteFlyte, no contact, no Esri key', () => {
  for (const site of [undefined, {}, { org: ' ', contact: null, esriKey: null }]) {
    assert.equal(orgName(site), 'SiteFlyte');
    assert.deepEqual(contactOf(site), { name: '', phone: '', email: '' });
    assert.equal(esriKey(site), '');
  }
});

test('values come from site.json, trimmed', () => {
  const site = { org: ' Example Drones ', contact: { name: 'Pat Example', phone: 5550100, email: ' pat@example.com ' }, esriKey: ' AAPKabcdef0123456789 ' };
  assert.equal(orgName(site), 'Example Drones');
  assert.deepEqual(contactOf(site), { name: 'Pat Example', phone: '', email: 'pat@example.com' });
  assert.equal(esriKey(site), 'AAPKabcdef0123456789');
});

test('an Esri key that could not go into a tile address is ignored', () => {
  assert.equal(esriKey({ esriKey: 'abcdefghij&x=1' }), '');
  assert.equal(esriKey({ esriKey: 'short' }), '');
});

test('the source code link: a plain https address from site.json, or none', () => {
  assert.equal(sourceUrl({ sourceUrl: ' https://git.example.com/acme/siteflyte ' }), 'https://git.example.com/acme/siteflyte');
  for (const bad of [undefined, '', 'http://example.com/code', 'javascript:alert(1)', 'example.com/code', 'https://u:p@example.com/', 'https://example.com/"><script>', 'https://example.com/' + 'x'.repeat(400), 42]) {
    assert.equal(sourceUrl({ sourceUrl: bad }), '');
  }
  assert.equal(sourceUrl(undefined), '');
});
