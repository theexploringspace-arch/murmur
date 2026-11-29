#!/usr/bin/env node
// build.mjs — src/ → dist/ with integrity manifest + build fingerprint.
// No bundler, no minifier, no dependencies: what you read in src/ is exactly
// what runs, so anyone can audit the deployed files against this repository.
//
//   node tools/build.mjs               → dist/      the website
//   node tools/build.mjs --out DIR     → DIR/
//   node tools/build.mjs --target app  → dist-app/  the Android app's files (Capacitor webDir):
//       config.js says TARGET = 'app', and there is no service worker and no host `_headers`
//       (the files ship inside the APK; updates come through the app store). Everything else —
//       including the CSP — is byte-for-byte the website's. See docs/ANDROID.md.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync, statSync, copyFileSync } from 'node:fs';
import { join, relative, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const targetArg = process.argv.indexOf('--target');
const target = targetArg > 0 ? process.argv[targetArg + 1] : 'web';
if (!['web', 'app'].includes(target)) { console.error(`--target must be web or app, not ${target}`); process.exit(2); }
const APP = target === 'app';
const outArg = process.argv.indexOf('--out');
const out = outArg > 0 ? process.argv[outArg + 1] : join(root, APP ? 'dist-app' : 'dist');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const rel = (f) => './' + relative(src, f).split(sep).join('/');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// --relay URL (tests/local dev only): point the app at another relay. Rewrites the
// relay origin in config.js and in index.html's CSP before hashing, so the
// integrity manifest still matches exactly what is served.
const PROD_RELAY = 'https://relay.princeisgenius.com';
const relayArg = process.argv.indexOf('--relay');
const relay = relayArg > 0 ? String(process.argv[relayArg + 1] ?? '').replace(/\/$/, '') : null;
// A mistyped relay address would build an app that silently never connects: accept only a bare origin.
if (relay !== null) {
  let u = null; try { u = new URL(relay); } catch { /* reported below */ }
  if (!u || !['https:', 'http:'].includes(u.protocol) || u.origin !== relay) {
    console.error(`--relay must be just an address like https://murmur-relay-staging.NAME.workers.dev (no path), not: ${relay || '(nothing)'}`);
    process.exit(2);
  }
}
const WEB_TARGET = "export const TARGET = 'web';";
const retarget = (r, buf) => {
  let text = buf.toString('utf8');
  if (APP && r === './js/config.js') {
    // Fail loudly rather than ship an "app" that still thinks it is the website.
    if (text.split(WEB_TARGET).length !== 2) throw new Error(`config.js must contain exactly one: ${WEB_TARGET}`);
    text = text.replace(WEB_TARGET, "export const TARGET = 'app';");
  }
  if (relay && ['./index.html', './js/config.js', './_headers'].includes(r)) {
    const ws = relay.replace(/^http/, 'ws');
    text = text.replaceAll(PROD_RELAY, relay).replaceAll(PROD_RELAY.replace(/^https/, 'wss'), ws);
  }
  return text === buf.toString('utf8') ? buf : Buffer.from(text);
};
const files = {};
for (const f of walk(src).sort()) {
  const r = rel(f);
  if (r === './sw.template.js' || /(^|\/)\./.test(r.slice(2))) continue; // skip dotfiles
  if (APP && r === './_headers') continue; // host config for Cloudflare/Netlify; meaningless inside an APK
  mkdirSync(dirname(join(out, r)), { recursive: true });
  const content = retarget(r, readFileSync(f));
  writeFileSync(join(out, r), content);
  files[r] = sha(content);
}

// Host config files (Netlify/Cloudflare `_headers`) are consumed by the host and
// may not be served publicly; precaching one would make the service worker's
// install fail and silently disable offline mode. Copy them, never precache them.
const HOST_CONFIG = new Set(['./_headers', './_redirects']);
const precacheList = Object.keys(files).filter((p) => !HOST_CONFIG.has(p)).sort();
const swTemplate = readFileSync(join(src, 'sw.template.js'), 'utf8');

// Fingerprint = SHA-256 over the sorted "hash  path" list (like sha256sum output),
// PLUS the service-worker template and its precache list — so any change to the
// offline engine changes the fingerprint too (sw.js itself embeds the fingerprint,
// so it can't be hashed directly without a cycle).
// (The app has no service worker, so its fingerprint covers exactly the files it ships.)
const listing = Object.keys(files).sort().map((p) => `${files[p]}  ${p}`).join('\n') + '\n'
  + (APP ? '' : `${sha(swTemplate)}  sw.template.js\n`
  + `${sha(precacheList.join('\n'))}  sw-precache-list\n`);
const fp = sha(listing);
const fingerprint = fp.slice(0, 32).match(/.{4}/g).join('-');
const info = { name: pkg.name, version: pkg.version, target, fingerprint, sha256: fp, files };
const infoJson = JSON.stringify(info, null, 2) + '\n';
writeFileSync(join(out, 'build-info.json'), infoJson);
writeFileSync(join(out, 'SHA256SUMS'), listing);

const precache = Object.fromEntries(precacheList.map((p) => [p, files[p]]));
precache['./build-info.json'] = sha(infoJson);
const sw = swTemplate
  .replace("'__VERSION__'", JSON.stringify(`${pkg.version}-${fp.slice(0, 12)}`))
  .replace('__PRECACHE__', JSON.stringify(precache, null, 2));
if (!APP) writeFileSync(join(out, 'sw.js'), sw);

console.log(`Built ${Object.keys(files).length} files (${target}) → ${relative(process.cwd(), out) || '.'}`);
console.log(`Build fingerprint: ${fingerprint}`);
