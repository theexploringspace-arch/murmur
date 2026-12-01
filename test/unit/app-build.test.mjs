// `node tools/build.mjs --target app`: the Android app's files (Capacitor's webDir). They must be
// the website's files — same code, same CSP — with only the differences the app needs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const build = (...a) => { const o = mkdtempSync(join(tmpdir(), 'murmur-b-')); execFileSync(process.execPath, [join(root, 'tools/build.mjs'), '--out', o, ...a], { stdio: 'pipe' }); return o; };
const web = build(), app = build('--target', 'app');
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const files = (d) => walk(d).map((f) => relative(d, f).split(sep).join('/')).sort();
const read = (d, f) => readFileSync(join(d, f));
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('the app ships exactly the website files, minus the service worker and host config', () => {
  const w = new Set(files(web)), a = files(app);
  assert.deepEqual([...w].filter((f) => !a.includes(f)).sort(), ['_headers', 'sw.js']);
  assert.deepEqual(a.filter((f) => !w.has(f)), [], 'nothing extra in the app');
});

test('only config.js and the build manifests differ; index.html (and its CSP) is identical', () => {
  const differ = files(app).filter((f) => !read(app, f).equals(read(web, f)));
  assert.deepEqual(differ, ['SHA256SUMS', 'build-info.json', 'js/config.js']);
  assert.match(read(app, 'index.html').toString(), /script-src 'self';.*require-trusted-types-for 'script'; trusted-types murmur/, 'strict CSP kept in the app');
});

test('config.js: the app says TARGET app; the website still says web; nothing else changes', () => {
  const w = read(web, 'js/config.js').toString(), a = read(app, 'js/config.js').toString();
  assert.match(w, /export const TARGET = 'web';/);
  assert.match(a, /export const TARGET = 'app';/);
  assert.equal(a.replace("TARGET = 'app'", "TARGET = 'web'"), w);
});

test('the app build-info describes the app, and its fingerprint covers exactly the shipped files', () => {
  const info = JSON.parse(read(app, 'build-info.json'));
  assert.equal(info.target, 'app');
  assert.equal(JSON.parse(read(web, 'build-info.json')).target, 'web');
  const sums = read(app, 'SHA256SUMS').toString().trim().split('\n');
  assert.deepEqual(sums.map((l) => l.split('  ')[1]).sort(), files(app).filter((f) => !['SHA256SUMS', 'build-info.json'].includes(f)).map((f) => './' + f));
  for (const l of sums) { const [h, p] = l.split('  '); assert.equal(sha(read(app, p)), h, p); }
  assert.equal(info.sha256, sha(read(app, 'SHA256SUMS')));
  assert.notEqual(info.fingerprint, JSON.parse(read(web, 'build-info.json')).fingerprint);
});

test('--target app combines with --relay (a test relay) and rejects unknown targets', () => {
  const o = build('--target', 'app', '--relay', 'http://127.0.0.1:9999');
  const cfg = read(o, 'js/config.js').toString();
  assert.match(cfg, /TARGET = 'app'/); assert.match(cfg, /RELAY_URL = 'http:\/\/127\.0\.0\.1:9999'/);
  assert.match(read(o, 'index.html').toString(), /connect-src 'self' blob: http:\/\/127\.0\.0\.1:9999 ws:\/\/127\.0\.0\.1:9999/);
  const r = spawnSync(process.execPath, [join(root, 'tools/build.mjs'), '--target', 'ios', '--out', mkdtempSync(join(tmpdir(), 'x-'))]);
  assert.equal(r.status, 2); assert.match(String(r.stderr), /--target must be web or app/);
});

test('the default output folders match capacitor.config.json and .gitignore', () => {
  const cap = JSON.parse(readFileSync(join(root, 'capacitor.config.json'), 'utf8'));
  assert.equal(cap.webDir, 'dist-app');
  assert.match(readFileSync(join(root, '.gitignore'), 'utf8'), /^dist-app\/\r?$/m);
  assert.ok(!existsSync(join(app, 'sw.js')));
});

test('capacitor.config.json: app files load from the APK only — no remote server, no extra origins, no plugin logging', () => {
  const cap = JSON.parse(readFileSync(join(root, 'capacitor.config.json'), 'utf8'));
  assert.equal(cap.appId, 'com.princeisgenius.murmur');
  // server.url would load the app from a website (whoever controls it gets every native plugin);
  // allowNavigation would hand the bridge to other origins; cleartext would allow plain http.
  assert.equal(cap.server?.url, undefined);
  assert.equal(cap.server?.allowNavigation, undefined);
  assert.notEqual(cap.server?.cleartext, true);
  assert.notEqual(cap.android?.allowMixedContent, true);
  assert.equal(cap.android?.webContentsDebuggingEnabled, undefined, 'left to Capacitor: on in debug builds only');
  // Capacitor's call logging can include the call's arguments (file names, base64 backup data) in
  // logcat, which other debugging tools read. Off; turn on locally only while debugging.
  assert.equal(cap.loggingBehavior, 'none');
});

test('capacitor.config.json: the app has its OWN https origin, never a name the app talks to', () => {
  const cap = JSON.parse(readFileSync(join(root, 'capacitor.config.json'), 'utf8'));
  // Permanent once on the Play Store: the vault lives in this origin's storage. Changing it later
  // would leave every user's data behind. Its own name (not the shared https://localhost) means the
  // relay's allow-list names Murmur's app alone.
  assert.equal(cap.server?.androidScheme, 'https', 'https: a secure context (crypto, camera, location)');
  assert.equal(cap.server?.hostname, 'app.murmur.princeisgenius.com');
  // The app serves its files under this name and intercepts it, so it must never be a host the app
  // fetches from (the website, the relay) — or those requests would never leave the phone.
  for (const used of ['murmur.princeisgenius.com', 'relay.princeisgenius.com']) assert.notEqual(cap.server.hostname, used);
});

test('--relay accepts only a bare http(s) address (a typo must not build an app that never connects)', () => {
  for (const bad of ['murmur-relay-staging.x.workers.dev', 'https://x.workers.dev/v1', 'ftp://x.dev', 'https://x.dev?a=1', '']) {
    const r = spawnSync(process.execPath, [join(root, 'tools/build.mjs'), '--target', 'app', '--relay', bad, '--out', mkdtempSync(join(tmpdir(), 'x-'))]);
    assert.equal(r.status, 2, bad); assert.match(String(r.stderr), /--relay must be just an address/, bad);
  }
  const o = build('--target', 'app', '--relay', 'https://murmur-relay-staging.someone.workers.dev/');
  assert.match(read(o, 'js/config.js').toString(), /RELAY_URL = 'https:\/\/murmur-relay-staging\.someone\.workers\.dev'/, 'trailing slash removed');
  assert.match(read(o, 'index.html').toString(), /wss:\/\/murmur-relay-staging\.someone\.workers\.dev/);
});
