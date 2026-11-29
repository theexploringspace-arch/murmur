// What Murmur promises people must stay true. Since internet mode (the relay) and optional online
// backups exist, "no servers", "never touches the internet", "no backups" and "keys never leave the
// device" are false — a privacy app must never overclaim. The relay's 30-day limit is checked at its source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
const PUBLIC = ['src/js/app.js', 'src/index.html', 'src/manifest.webmanifest'];

test('no false promises anywhere people read them', () => {
  for (const f of PUBLIC) {
    const t = read(f);
    for (const bad of [/never touch the internet/i, /no servers/i, /no backups/i, /never leave it/i, /no cloud/i, /Nothing in the cloud/i])
      assert.doesNotMatch(t, bad, `${f}: ${bad}`);
  }
});

test('the welcome page says what Murmur really does', () => {
  const app = read('src/js/app.js');
  for (const s of ['Private messages, end-to-end encrypted.', 'Nearby, no internet needed.', 'Far away, through a sealed relay.',
    '30 days at most', 'No phone number.', 'Backups are optional and locked with your passphrase']) assert.ok(app.includes(s), s);
  const desc = 'End-to-end encrypted messaging: direct over Wi-Fi nearby, through an encrypted relay far away. No phone number.';
  assert.ok(read('src/index.html').includes(`content="${desc}"`));
  assert.equal(JSON.parse(read('src/manifest.webmanifest')).description, desc);
});

test('"30 days at most" matches what the relay actually does', () => {
  assert.match(read('relay/src/inbox.js'), /export const RETENTION_MS = 30 \* 24 \* 3600 \* 1000;/);
});
