// platform.js: the website must behave exactly as before; the app build must route sharing,
// saving and links through the native plugins — and never let a file name escape the share folder.
// App behaviour is tested on the REAL `--target app` build output, with a fake Capacitor bridge
// standing in for Android (the real bridge is covered by the on-device checks in docs/ANDROID.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const appOut = mkdtempSync(join(tmpdir(), 'murmur-app-'));
execFileSync(process.execPath, [join(root, 'tools/build.mjs'), '--target', 'app', '--out', appOut], { stdio: 'pipe' });
const WEB = await import(pathToFileURL(join(root, 'src/js/platform.js')).href);
const APP = await import(pathToFileURL(join(appOut, 'js/platform.js')).href);

/** A stand-in for Android's injected bridge that records every plugin call. */
function fakeBridge({ cancelShare = false, native = true } = {}) {
  const calls = [];
  const rec = (plugin, method, ret) => async (o) => { calls.push([plugin, method, o]); if (typeof ret === 'function') return ret(o); return ret; };
  globalThis.Capacitor = {
    isNativePlatform: () => native,
    Plugins: {
      Share: { share: cancelShare ? async (o) => { calls.push(['Share', 'share', o]); throw new Error('Share canceled'); } : rec('Share', 'share', {}) },
      Filesystem: { writeFile: rec('Filesystem', 'writeFile', (o) => ({ uri: `file:///data/user/0/app/cache/${o.path}` })),
        rmdir: rec('Filesystem', 'rmdir', () => { throw new Error('Directory does not exist'); }) },
      Browser: { open: rec('Browser', 'open', undefined) },
      SystemBars: { setStyle: rec('SystemBars', 'setStyle', undefined) },
    },
  };
  return calls;
}
const noBridge = () => { delete globalThis.Capacitor; };

test('website: not the app, keeps its service worker, invite links use its own address', () => {
  noBridge();
  assert.equal(WEB.IS_APP, false);
  assert.equal(WEB.USE_SERVICE_WORKER, true);
  assert.equal(WEB.publicBase({ href: 'https://murmur.princeisgenius.com/index.html?x=1' }), 'https://murmur.princeisgenius.com/');
  assert.equal(WEB.publicBase({ href: 'http://127.0.0.1:8080/' }), 'http://127.0.0.1:8080/', 'local test builds keep their own address');
});

test('website: a page script defining window.Capacitor changes nothing', () => {
  const calls = fakeBridge();
  assert.equal(WEB.plugin('Share'), null);
  assert.equal(WEB.nativeShare(), false);
  assert.equal(calls.length, 0);
  noBridge();
});

test('app build: invite links point at the website, never at the app\'s own address', () => {
  fakeBridge();
  assert.equal(APP.IS_APP, true);
  assert.equal(APP.USE_SERVICE_WORKER, false);
  assert.equal(APP.publicBase({ href: 'https://app.murmur.princeisgenius.com/' }), 'https://murmur.princeisgenius.com/');
  noBridge();
});

test('app build opened in an ordinary browser (no bridge): falls back to the web paths', () => {
  noBridge();
  assert.equal(APP.plugin('Share'), null);
  assert.equal(APP.nativeShare(), false);
  fakeBridge({ native: false }); // Capacitor's web runtime reports isNativePlatform() === false
  assert.equal(APP.nativeShare(), false);
  noBridge();
});

test('app: text/link sharing goes to the native share sheet; closing it is an AbortError', async () => {
  let calls = fakeBridge();
  assert.equal(APP.canShareText(), true);
  await APP.shareText({ title: 'Murmur invite', text: 'hi', url: 'https://murmur.princeisgenius.com/#i=x' });
  assert.deepEqual(calls, [['Share', 'share', { title: 'Murmur invite', text: 'hi', url: 'https://murmur.princeisgenius.com/#i=x', dialogTitle: 'Murmur invite' }]]);
  calls = fakeBridge({ cancelShare: true });
  await assert.rejects(APP.shareText({ text: 'x' }), (e) => e.name === 'AbortError');
  noBridge();
});

test('app: web links open in the system browser (Custom Tab); anything else is refused', async () => {
  const calls = fakeBridge();
  await APP.openExternal('https://example.com/a?b=1');
  assert.deepEqual(calls, [['Browser', 'open', { url: 'https://example.com/a?b=1' }]]);
  for (const bad of ['javascript:alert(1)', 'file:///data/data/x', 'intent://x#Intent;end', 'content://x'])
    await assert.rejects(APP.openExternal(bad), /Only web links/, bad);
  assert.equal(calls.length, 1, 'nothing else reached the plugin');
  noBridge();
});

test('file names from other people can never leave the share folder', () => {
  const cases = {
    '../../databases/vault.db': '_.._databases_vault.db',
    '..': 'file', '.': 'file', '': 'file', [undefined]: 'file',
    '.hidden': 'hidden', 'report.pdf. . ': 'report.pdf',
    'a/b\\c:d*e?f"g<h>i|j': 'a_b_c_d_e_f_g_h_i_j',
    'line\nbreak\u0000.txt': 'line_break_.txt',
    'photo.jpg': 'photo.jpg', 'Résumé 2026.docx': 'Résumé 2026.docx',
  };
  for (const [input, want] of Object.entries(cases)) {
    const got = APP.safeFileName(input === 'undefined' ? undefined : input);
    assert.equal(got, want, JSON.stringify(input));
    assert.doesNotMatch(got, /[/\\]/); assert.notEqual(got, '..');
  }
  assert.equal(APP.safeFileName('x'.repeat(500)).length, 120);
});

test('base64 for the bridge matches the standard encoding at every size (chunk joins included)', () => {
  for (const n of [0, 1, 2, 3, 4, 0x6000 - 1, 0x6000, 0x6000 + 1, 0x6000 * 3 + 2, 200_000]) {
    const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 131 + 7) & 255;
    assert.equal(APP.toBase64(b), Buffer.from(b).toString('base64'), `size ${n}`);
  }
});

test('app: saving a file writes ONE private cache copy (safe name, own folder) and shares it', async () => {
  const calls = fakeBridge();
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 255]);
  await APP.shareFileNative(bytes, '../evil.murmur');
  const [[p1, m1, w], [p2, m2, s]] = calls;
  assert.deepEqual([p1, m1, p2, m2], ['Filesystem', 'writeFile', 'Share', 'share']);
  assert.match(w.path, /^murmur-share\/[0-9a-f]{16}\/_evil\.murmur$/);
  assert.equal(w.directory, 'CACHE', 'app-private cache: no storage permission, shareable by default');
  assert.equal(w.encoding, undefined, 'binary goes as base64, so no text encoding');
  assert.deepEqual(new Uint8Array(Buffer.from(w.data, 'base64')), bytes, 'exact bytes');
  assert.deepEqual(s.files, [`file:///data/user/0/app/cache/${w.path}`]);
  // A Blob works too (received photos and documents are Blobs), and each save gets a new folder.
  await APP.shareFileNative(new Blob([bytes]), 'photo.jpg');
  assert.notEqual(calls[2][2].path.split('/')[1], w.path.split('/')[1]);
  assert.deepEqual(new Uint8Array(Buffer.from(calls[2][2].data, 'base64')), bytes);
  noBridge();
});

test('app: closing the share sheet after saving is an AbortError (not a "failed" message)', async () => {
  fakeBridge({ cancelShare: true });
  await assert.rejects(APP.shareFileNative(new Uint8Array([1]), 'a.txt'), (e) => e.name === 'AbortError');
  noBridge();
});

test('app: clearing temporary copies removes only the share folder and never throws', async () => {
  const calls = fakeBridge(); // rmdir fails with "does not exist" — must be swallowed
  await APP.clearShareCache();
  assert.deepEqual(calls, [['Filesystem', 'rmdir', { path: 'murmur-share', directory: 'CACHE', recursive: true }]]);
  noBridge();
  await APP.clearShareCache(); // website / no bridge: a no-op
  await assert.rejects(APP.shareFileNative(new Uint8Array([1]), 'a'), /Not running in the Murmur app/);
});

test('status-bar icons follow the theme in the app (DARK = light icons), and never break anything', async () => {
  let calls = fakeBridge();
  APP.setSystemBarsLight(false); APP.setSystemBarsLight(true);
  assert.deepEqual(calls, [['SystemBars', 'setStyle', { style: 'DARK' }], ['SystemBars', 'setStyle', { style: 'LIGHT' }]]);
  globalThis.Capacitor.Plugins.SystemBars.setStyle = () => Promise.reject(new Error('not available'));
  APP.setSystemBarsLight(true); await new Promise((r) => setTimeout(r, 0)); // a rejection is swallowed
  delete globalThis.Capacitor.Plugins.SystemBars; APP.setSystemBarsLight(true); // missing plugin: no-op
  calls = fakeBridge(); WEB.setSystemBarsLight(true); // the website: no-op even with a Capacitor global
  assert.deepEqual(calls, []);
  noBridge();
});
