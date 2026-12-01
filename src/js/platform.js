// platform.js — the ONE place that knows whether Murmur runs as the website or inside the
// Android app (Capacitor). Everything else asks this module; nothing else touches Capacitor.
//
// Two facts decide it:
//   TARGET   — written into config.js by the build: 'web' (the website) or 'app' (`--target app`).
//   Capacitor — the native bridge object Android injects into the page before our code runs
//              (see docs/ANDROID.md). Only trusted when TARGET is 'app', so the website never
//              changes behaviour because some page script defined a global called "Capacitor".
//
// The web paths below are exactly what Murmur did before this file existed. They stay
// synchronous up to the browser call: navigator.share() and window.open() need the tap's
// "user activation", and an await before them can lose it on some browsers.

import { TARGET, PUBLIC_URL } from './config.js';
import { random } from './core/bytes.js';

export const IS_APP = TARGET === 'app';

/** The native bridge, only inside the real app. */
function bridge() {
  const c = IS_APP ? globalThis.Capacitor : null;
  return c && typeof c.isNativePlatform === 'function' && c.isNativePlatform() ? c : null;
}
/** A native plugin by name (Share, Filesystem, Browser), or null outside the app. */
export function plugin(name) { return bridge()?.Plugins?.[name] || null; }
/** True when the native share sheet is used instead of the browser's. */
export const nativeShare = () => !!plugin('Share');

/** Whether the service worker (offline install + verified updates) applies. The app ships its
 *  files inside the APK and updates through Google Play, so it has no service worker. */
export const USE_SERVICE_WORKER = !IS_APP;

/**
 * Base address for links OTHER people open (invite links). The website uses its own address;
 * inside the app our address is https://app.murmur.princeisgenius.com/ (capacitor.config.json), which
 * exists only inside the app and means nothing on a friend's phone.
 */
export function publicBase(loc = globalThis.location) {
  return IS_APP ? PUBLIC_URL : new URL('./', loc.href).href;
}

// A dismissed native share sheet rejects with a plain Error ("Share canceled"); callers treat
// a dismissal as AbortError, like the browser's share sheet.
function asAbort(e) {
  if (e?.name !== 'AbortError' && /cancel/i.test(String(e?.message || e))) {
    const a = new Error('Share canceled'); a.name = 'AbortError'; return a;
  }
  return e;
}

/**
 * Android app: Murmur draws behind the status/navigation bars (MainActivity enables edge-to-edge), so
 * their icons must contrast with Murmur's theme. Capacitor's SystemBars: 'DARK' = light icons for a dark
 * background, 'LIGHT' = dark icons for a light one. No-op on the website; never throws.
 */
export function setSystemBarsLight(isLight) {
  const B = plugin('SystemBars');
  if (B?.setStyle) Promise.resolve(B.setStyle({ style: isLight ? 'LIGHT' : 'DARK' })).catch(() => {});
}

/** Whether a "Share" button for text/links makes sense here. */
export const canShareText = () => nativeShare() || !!globalThis.navigator?.share;

/** Share text and/or a link through the system share sheet. Rejects with name 'AbortError' when dismissed. */
export function shareText(o) {
  const S = plugin('Share');
  if (!S) return navigator.share(o);
  return S.share({ title: o.title, text: o.text, url: o.url, dialogTitle: o.title }).catch((e) => { throw asAbort(e); });
}

/** Open a web link outside Murmur: the website opens a new tab, the app opens a Custom Tab. */
export function openExternal(url) {
  const B = plugin('Browser');
  if (!B) { window.open(url, '_blank', 'noopener,noreferrer'); return Promise.resolve(); }
  if (!/^https?:\/\//i.test(url)) return Promise.reject(new Error('Only web links can be opened'));
  return B.open({ url });
}

// ---- files: the app writes a temporary copy into its private cache, then hands it to the share
// sheet ("Save to Files", Drive, another app). No storage permission is needed for the cache, and
// it's the only folder Capacitor's share plugin may share from by default.
const SHARE_DIR = 'murmur-share';

/**
 * A file name that is safe to use as ONE path segment. Names come from other people's messages,
 * so "../../databases/x" must not escape the share folder.
 */
export function safeFileName(name) {
  const clean = String(name ?? '').normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_') // control chars, separators, characters Windows/Android reject
    .replace(/^[.\s]+/, '').replace(/[.\s]+$/, '')     // no leading dots (hidden, "..") and no trailing dots/spaces
    .slice(0, 120);
  return clean || 'file';
}

/** Standard base64 (what the Filesystem plugin expects for binary data), in chunks so big files don't overflow the stack. */
export function toBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x6000) out += btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x6000)));
  return out; // 0x6000 is a multiple of 3, so the chunks join without padding in the middle
}

/**
 * App only: share a file (backup, received photo/document) through the native share sheet.
 * Each file gets its own random sub-folder, so two files with the same name never collide.
 * Rejects with name 'AbortError' if the person closes the sheet.
 */
export async function shareFileNative(data, name) {
  const F = plugin('Filesystem'), S = plugin('Share');
  if (!F || !S) throw new Error('Not running in the Murmur app');
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
  const path = `${SHARE_DIR}/${[...random(8)].map((b) => b.toString(16).padStart(2, '0')).join('')}/${safeFileName(name)}`;
  // No `encoding`: binary data goes over the bridge as base64.
  const { uri } = await F.writeFile({ path, data: toBase64(bytes), directory: 'CACHE', recursive: true });
  try { await S.share({ title: safeFileName(name), files: [uri], dialogTitle: 'Save or send' }); }
  catch (e) { throw asAbort(e); }
  // Not deleted here: the app that received it may still be reading it. clearShareCache() runs
  // at the next start and on lock. (The cache is private to Murmur; Android may also clear it.)
}

/** App only: remove temporary shared copies. Safe to call any time; never throws. */
export async function clearShareCache() {
  const F = plugin('Filesystem'); if (!F) return;
  await F.rmdir({ path: SHARE_DIR, directory: 'CACHE', recursive: true }).catch(() => {}); // missing folder = nothing to do
}
