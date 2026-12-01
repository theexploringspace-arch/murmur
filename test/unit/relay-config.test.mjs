// The staging relay must share NOTHING with production (name, domain, storage, rate limits) and run the
// same code; production's config must stay exactly what serves the live site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** JSON with // and /* comments (Wrangler's .jsonc). Comments inside strings ("https://…") are kept. */
export function parseJsonc(text) {
  let out = '', inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (inStr) { out += c; if (c === '\\') { out += n; i++; } else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i = text.indexOf('*/', i + 2) + 1; continue; }
    out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}
const read = (f) => parseJsonc(readFileSync(join(root, 'relay', f), 'utf8'));
// The app's origin comes from ONE place — capacitor.config.json — so the relays can't drift from it.
const cap = JSON.parse(readFileSync(new URL('../../capacitor.config.json', import.meta.url), 'utf8'));
const APP_ORIGIN = `${cap.server.androidScheme}://${cap.server.hostname}`;
const prod = read('wrangler.jsonc'), stg = read('wrangler.staging.jsonc');
const origins = (c) => c.vars.ALLOWED_ORIGINS.split(',').map((s) => s.trim());

test('the JSONC reader keeps "//" inside strings and drops real comments', () => {
  assert.deepEqual(parseJsonc('{ // c\n "u": "https://x//y", /* z */ "n": [1,] }'), { u: 'https://x//y', n: [1] });
});

test('production config: live domain, the website and the app as the only origins, no workers.dev', () => {
  assert.equal(prod.name, 'murmur-relay');
  assert.deepEqual(prod.routes, [{ pattern: 'relay.princeisgenius.com', custom_domain: true }]);
  assert.equal(prod.workers_dev, false);
  assert.deepEqual(origins(prod), ['https://murmur.princeisgenius.com', APP_ORIGIN]);
});

test('staging shares nothing with production', () => {
  assert.equal(stg.name, 'murmur-relay-staging', 'own Worker -> own Durable Objects -> own mailboxes');
  assert.notEqual(stg.name, prod.name);
  assert.equal(stg.routes, undefined, 'no custom domain (never the live relay.princeisgenius.com)');
  assert.equal(stg.route, undefined);
  assert.equal(stg.env, undefined, 'a standalone file, no inherited environments');
  assert.equal(stg.workers_dev, true);
  assert.equal(stg.preview_urls, false, 'no extra public version URLs');
  const ids = (c) => c.ratelimits.map((r) => r.namespace_id);
  for (const id of ids(stg)) assert.ok(!ids(prod).includes(id), `rate-limit namespace ${id} not shared`);
});

test('staging runs the same code with the same limits and storage layout', () => {
  for (const k of ['main', 'compatibility_date', 'durable_objects', 'migrations', 'observability']) assert.deepEqual(stg[k], prod[k], k);
  const lim = (c) => c.ratelimits.map(({ name, simple }) => ({ name, simple }));
  assert.deepEqual(lim(stg), lim(prod));
});

test('staging accepts exactly the Android app and the staging website on this PC', () => {
  assert.deepEqual(origins(stg), [APP_ORIGIN, 'http://localhost:8080']);
  assert.ok(!origins(stg).includes('https://murmur.princeisgenius.com'), 'the live website keeps using the live relay');
});

test('the default serve port matches the staging origin', () => {
  assert.match(readFileSync(join(root, 'tools/serve.mjs'), 'utf8'), /arg\('--port', 8080\)/);
});
