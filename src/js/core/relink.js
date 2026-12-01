// relink.js — nearby chats that reconnect without codes (docs/NEARBY-RELINK.md).
//
// When a nearby link drops (on some phones the system freezes Murmur seconds after you switch
// apps), the two phones swap a fresh WebRTC offer/answer as an end-to-end-encrypted message
// through the relay — the way calls already do — and then connect DIRECTLY over the shared Wi-Fi.
// Nothing is announced on the network, and nothing here touches the encryption: the link that
// opens runs the normal SecureSession handshake, which signs both identity keys and both DTLS
// fingerprints, so only the real contact's phone can complete it.
//
// UI-free and Node-testable. The app (app.js) does the wiring; Conversation does the WebRTC part.
//
// Message (inside the Double Ratchet, PROTOCOL.md §11.4):
//   { t: 'near', id, k: 'offer' | 'answer' | 'decline', sdp?: base64url(compact SDP), exp?: unix ms }

import { fromB64u } from './bytes.js';

export const NEAR_KINDS = new Set(['offer', 'answer', 'decline']);
/** An offer is good for a minute: the relay can hold messages for days, and a stale offer must not
 *  start anything. Phones' clocks may differ, hence the allowance. */
export const OFFER_TTL_MS = 60_000;
export const CLOCK_SKEW_MS = 120_000;
/** Try automatically only with contacts you were nearby with recently (approved default: 12 h). */
export const RECENT_NEARBY_MS = 12 * 60 * 60 * 1000;
/** At most one automatic attempt per contact per this long. */
export const RETRY_MS = 2 * 60 * 1000;
/** A re-link that hasn't opened by then gives up silently (not on the same network). */
export const LINK_TIMEOUT_MS = 15_000;
const ID_RE = /^[0-9a-f]{16,32}$/;
const MAX_SDP_B64 = 1024; // a compact SDP with 8 candidates is ~300 bytes

/** Strict validation of an incoming 'near' message. → { id, k, sdp?: Uint8Array, exp? } or null. */
export function readNear(m, now = Date.now()) {
  if (!m || m.t !== 'near' || typeof m.id !== 'string' || !ID_RE.test(m.id) || !NEAR_KINDS.has(m.k)) return null;
  const out = { id: m.id, k: m.k };
  if (m.k === 'offer' || m.k === 'answer') {
    if (typeof m.sdp !== 'string' || !m.sdp || m.sdp.length > MAX_SDP_B64 || !/^[A-Za-z0-9_-]+$/.test(m.sdp)) return null;
    try { out.sdp = fromB64u(m.sdp); } catch { return null; }
  }
  if (m.k === 'offer') {
    if (!Number.isFinite(m.exp)) return null;
    if (now > m.exp + CLOCK_SKEW_MS) return null;                        // stale
    if (m.exp > now + OFFER_TTL_MS + CLOCK_SKEW_MS) return null;         // absurdly far in the future
    out.exp = m.exp;
  }
  return out;
}

// ---------------------------------------------------------------- LAN-only candidates
const UUID_LOCAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.local$/i;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * Is this ICE host address only reachable on the local network?
 * Chrome hides host addresses behind random ".local" names — UNLESS the page has camera/microphone
 * permission, which Murmur has (QR scanning). Then real addresses appear, including a phone's
 * public IPv6. Through the relay those would reach a contact anywhere, so only local ones may pass.
 */
export function isLocalAddress(a) {
  if (typeof a !== 'string') return false;
  if (UUID_LOCAL.test(a)) return true; // mDNS names resolve only on the same link
  const m = IPV4.exec(a);
  if (m) {
    const o = m.slice(1).map(Number);
    if (o.some((x) => x > 255)) return false;
    return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168) || (o[0] === 169 && o[1] === 254);
    // not 100.64/10 (carrier-grade NAT = the mobile network, not your Wi-Fi), not 127/8, not public
  }
  if (a.includes(':')) {
    const first = a.split('%')[0].split(':')[0].toLowerCase();
    if (!/^[0-9a-f]{1,4}$/.test(first)) return false;
    const v = parseInt(first, 16);
    return (v & 0xffc0) === 0xfe80 /* fe80::/10 link-local */ || (v & 0xfe00) === 0xfc00 /* fc00::/7 unique local */;
  }
  return false;
}

/**
 * Remove every ICE candidate whose address isn't local from an SDP text.
 * → { sdp, kept, dropped }. kept === 0 means: nothing usable for a nearby link — don't offer.
 */
export function localCandidatesOnly(sdp) {
  let kept = 0, dropped = 0;
  const lines = String(sdp).split(/\r\n|\n/).filter((l) => {
    if (!l.startsWith('a=candidate:')) return true;
    const t = l.slice(12).trim().split(/\s+/);
    if (t.length >= 8 && isLocalAddress(t[4])) { kept++; return true; }
    dropped++; return false;
  });
  return { sdp: lines.join('\r\n'), kept, dropped };
}

// ---------------------------------------------------------------- when to try
/**
 * Should WE start a re-link with this contact now? → true, or the reason not to (for tests/logs).
 * @param {object} c contact record  @param {{now, hasRemote, linked, enabled, manual}} o
 */
export function shouldOffer(c, { now = Date.now(), hasRemote, linked, enabled, manual = false } = {}) {
  if (!c) return 'unknown contact';
  if (c.request) return 'pending request';
  if (!hasRemote) return 'no internet link';
  if (linked) return 'already nearby';
  if (!enabled && !manual) return 'turned off';
  if (!manual && !(now - (c.lastNearbyAt || 0) <= RECENT_NEARBY_MS)) return 'not nearby recently';
  return true;
}

/** Should we ANSWER their offer? The sender already applied its own recency rule. */
export function shouldAnswer(c, { hasRemote, linked, enabled } = {}) {
  if (!c) return 'unknown contact';
  if (c.request) return 'pending request';
  if (!hasRemote) return 'no internet link';
  if (linked) return 'already nearby';
  if (!enabled) return 'turned off';
  return true;
}

/** Both phones offered at the same moment: the smaller contact id keeps its own offer. */
export const keepOwnOffer = (myCid, theirCid) => String(myCid) < String(theirCid);

/**
 * Per-contact rate limit: one attempt in flight, and after a FAILED attempt, automatic tries at most
 * every RETRY_MS (stops phones on different networks retrying all day). A success resets it: on phones
 * that freeze Murmur, the next drop can be a minute later and should come back just as fast.
 */
export class RelinkGate {
  constructor() { this.last = new Map(); this.flight = new Set(); }
  canStart(cid, { now = Date.now(), manual = false } = {}) {
    if (this.flight.has(cid)) return false;
    if (manual) return true;
    return !(now - (this.last.get(cid) ?? -Infinity) < RETRY_MS);
  }
  start(cid, now = Date.now()) { this.flight.add(cid); this.last.set(cid, now); }
  done(cid, { ok = false } = {}) { this.flight.delete(cid); if (ok) this.last.delete(cid); }
  inFlight(cid) { return this.flight.has(cid); }
}
