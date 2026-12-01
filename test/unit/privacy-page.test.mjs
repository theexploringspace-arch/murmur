// The privacy policy (src/privacy/index.html): reachable on every host, safe to show, and true —
// the promises it makes are checked against the code that keeps them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RETENTION_MS } from '../../relay/src/inbox.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const page = read('src/privacy/index.html');
const text = page.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('it is a FOLDER page (/privacy/): Cloudflare Pages redirects any other .html, and the offline install forbids redirects', () => {
  assert.ok(existsSync(join(root, 'src', 'privacy', 'index.html')));
  assert.equal(existsSync(join(root, 'src', 'privacy.html')), false);
});

test('it is a plain page: no scripts, nothing loaded from elsewhere, its own strict CSP', () => {
  assert.doesNotMatch(page, /<script/i);
  assert.doesNotMatch(page, /\son\w+=/i, 'no inline event handlers');
  for (const m of page.matchAll(/\s(?:src|href)="([^"]+)"/g)) assert.doesNotMatch(m[1], /^(https?:)?\/\//, `local only: ${m[1]}`);
  const csp = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /script-src/);
  assert.doesNotMatch(read('src/privacy/privacy.css'), /@import|url\(/, 'no external fonts or images');
});

test('what it promises is what the code does', () => {
  // Retention on the relay: the policy says 30 days; the relay deletes after RETENTION_MS.
  assert.equal(RETENTION_MS, 30 * 24 * 3600 * 1000);
  assert.match(text, /after 30 days/);
  assert.match(text, /expires 30 days after it was last refreshed/);
  // "No analytics or trackers": the website may only connect to itself and the relay.
  const connect = read('src/_headers').match(/connect-src ([^;\n]+)/)[1].trim().split(/\s+/);
  assert.deepEqual(connect.sort(), ["'self'", 'blob:', 'https://relay.princeisgenius.com', 'wss://relay.princeisgenius.com'].sort());
  assert.match(text, /No advertising, analytics, crash reporting or tracking/);
  // "Android's cloud backup and phone-to-phone transfer are off".
  assert.match(read('android/app/src/main/AndroidManifest.xml'), /android:allowBackup="false"/);
  // "Hide my IP" on by default for calls.
  assert.match(read('src/js/app.js'), /const hide = S\.settings\.calls\?\.hideIp !== false;/);
  // Every Android permission the app declares is explained.
  const perms = [...read('android/app/src/main/AndroidManifest.xml').matchAll(/android\.permission\.([A-Z_]+)/g)].map((m) => m[1]);
  const explained = { CAMERA: 'Camera', RECORD_AUDIO: 'Microphone', MODIFY_AUDIO_SETTINGS: 'Microphone', ACCESS_FINE_LOCATION: 'Location', ACCESS_COARSE_LOCATION: 'Location', INTERNET: 'Internet' };
  for (const p of perms) {
    assert.ok(explained[p], `new permission ${p}: explain it in the privacy policy and here`);
    assert.match(text, new RegExp(`${explained[p]} —`), `${p} is explained`);
  }
});

test('the app links to it, at the website\'s address (the app\'s own address means nothing outside it)', () => {
  assert.match(read('src/js/app.js'), /'data-testid': 'privacy-policy', onclick: \(\) => P\.openExternal\(new URL\('privacy\/', P\.publicBase\(\)\)\.href\)/);
});
