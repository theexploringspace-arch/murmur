// Nearby re-link (docs/NEARBY-RELINK.md): the rules that decide what may be sent, accepted and when.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readNear, isLocalAddress, localCandidatesOnly, shouldOffer, shouldAnswer, keepOwnOffer, RelinkGate,
  OFFER_TTL_MS, CLOCK_SKEW_MS, RECENT_NEARBY_MS, RETRY_MS,
} from '../../src/js/core/relink.js';
import { compactSdp, expandSdp } from '../../src/js/core/sdp.js';
import { toB64u } from '../../src/js/core/bytes.js';

const NOW = 1_800_000_000_000;
const ID = '0123456789abcdef';
const FP = Array.from({ length: 32 }, (_, i) => (i * 7).toString(16).padStart(2, '0').toUpperCase()).join(':');
const sdpWith = (...addrs) => [
  'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
  ...addrs.map((a, i) => `a=candidate:${i + 1} 1 udp ${2122260223 - i} ${a} ${50000 + i} typ host generation 0`),
  'a=ice-ufrag:abcd', 'a=ice-pwd:0123456789abcdefghijklmn', `a=fingerprint:sha-256 ${FP}`, 'a=setup:actpass', 'a=mid:0', '',
].join('\r\n');
const goodSdp = toB64u(compactSdp(sdpWith('192.168.1.20')));

test('readNear: accepts well-formed offer, answer and decline', () => {
  const o = readNear({ t: 'near', id: ID, k: 'offer', sdp: goodSdp, exp: NOW + OFFER_TTL_MS }, NOW);
  assert.equal(o.k, 'offer'); assert.equal(o.exp, NOW + OFFER_TTL_MS); assert.ok(o.sdp instanceof Uint8Array);
  assert.match(expandSdp(o.sdp, 'offer').sdp, /192\.168\.1\.20/);
  assert.equal(readNear({ t: 'near', id: ID, k: 'answer', sdp: goodSdp }, NOW).k, 'answer');
  assert.deepEqual(readNear({ t: 'near', id: ID, k: 'decline' }, NOW), { id: ID, k: 'decline' });
});

test('readNear: rejects anything malformed', () => {
  const base = { t: 'near', id: ID, k: 'offer', sdp: goodSdp, exp: NOW + 1000 };
  for (const bad of [
    null, {}, { ...base, t: 'call' }, { ...base, id: 'short' }, { ...base, id: 'X'.repeat(16) }, { ...base, id: 7 },
    { ...base, k: 'ring' }, { ...base, sdp: undefined }, { ...base, sdp: '' }, { ...base, sdp: 'not base64!' },
    { ...base, sdp: 'A'.repeat(2000) }, { ...base, sdp: 'A' }, { ...base, exp: undefined }, { ...base, exp: 'soon' }, { ...base, exp: NaN },
    { t: 'near', id: ID, k: 'answer' },
  ]) assert.equal(readNear(bad, NOW), null, JSON.stringify(bad));
});

test('readNear: stale offers are ignored, allowing for clocks that differ', () => {
  const at = (exp) => readNear({ t: 'near', id: ID, k: 'offer', sdp: goodSdp, exp }, NOW);
  assert.ok(at(NOW - CLOCK_SKEW_MS + 1), 'just within the clock allowance');
  assert.equal(at(NOW - CLOCK_SKEW_MS - 1), null, 'expired');
  assert.equal(at(NOW - 3 * 24 * 3600 * 1000), null, 'held by the relay for days');
  assert.ok(at(NOW + OFFER_TTL_MS + CLOCK_SKEW_MS), 'sender clock ahead, within allowance');
  assert.equal(at(NOW + OFFER_TTL_MS + CLOCK_SKEW_MS + 1), null, 'absurdly in the future');
});

test('isLocalAddress: only addresses reachable on the local network pass', () => {
  for (const a of ['10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.43.1', '169.254.10.10',
    'fe80::1c2b:3cff:fe4d:5e6f', 'FE80::1%wlan0', 'fd12:3456:789a::1', 'fc00::1', 'febf::1',
    'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d.local']) assert.equal(isLocalAddress(a), true, a);
  for (const a of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.0.1', '100.64.0.1', '100.127.255.1', '127.0.0.1',
    '0.0.0.0', '255.255.255.255', '300.1.1.1', '2001:db8::1', '2a00:1450:4009::200e', '::1', 'fec0::1', 'ff02::1',
    'example.com', 'phone.local', '', undefined, null]) assert.equal(isLocalAddress(a), false, String(a));
});

test('localCandidatesOnly: strips public addresses, keeps the rest of the SDP intact', () => {
  const r = localCandidatesOnly(sdpWith('192.168.1.20', '2a00:1450:4009::200e', '100.64.3.3', 'fe80::1', '8.8.8.8'));
  assert.equal(r.kept, 2); assert.equal(r.dropped, 3);
  assert.doesNotMatch(r.sdp, /2a00:|100\.64|8\.8\.8\.8/);
  assert.match(r.sdp, /192\.168\.1\.20/); assert.match(r.sdp, /fe80::1/);
  assert.match(r.sdp, /a=fingerprint:sha-256/); assert.match(r.sdp, /a=ice-pwd:/);
  assert.ok(compactSdp(r.sdp).length > 0, 'still a valid SDP for the compact codec');
  const none = localCandidatesOnly(sdpWith('2a00:1450:4009::200e', '100.64.3.3'));
  assert.equal(none.kept, 0);
  assert.throws(() => compactSdp(none.sdp), /No host candidates/, 'nothing local → nothing to offer');
});

test('shouldOffer: only to accepted contacts with an internet link, recently nearby, setting on', () => {
  const c = { id: 'b', lastNearbyAt: NOW - 1000 };
  const ok = { now: NOW, hasRemote: true, linked: false, enabled: true };
  assert.equal(shouldOffer(c, ok), true);
  assert.equal(shouldOffer(null, ok), 'unknown contact');
  assert.equal(shouldOffer({ ...c, request: true }, ok), 'pending request');
  assert.equal(shouldOffer(c, { ...ok, hasRemote: false }), 'no internet link');
  assert.equal(shouldOffer(c, { ...ok, linked: true }), 'already nearby');
  assert.equal(shouldOffer(c, { ...ok, enabled: false }), 'turned off');
  assert.equal(shouldOffer({ ...c, lastNearbyAt: NOW - RECENT_NEARBY_MS - 1 }, ok), 'not nearby recently');
  assert.equal(shouldOffer({ id: 'b' }, ok), 'not nearby recently', 'never nearby');
  assert.equal(shouldOffer({ ...c, lastNearbyAt: NOW - RECENT_NEARBY_MS }, ok), true, 'exactly 12 h');
  // The "Reconnect nearby" button: ignores the setting and recency, never the safety rules.
  const manual = { ...ok, manual: true };
  assert.equal(shouldOffer({ id: 'b' }, { ...manual, enabled: false }), true);
  assert.equal(shouldOffer({ id: 'b', request: true }, manual), 'pending request');
  assert.equal(shouldOffer({ id: 'b' }, { ...manual, hasRemote: false }), 'no internet link');
});

test('shouldAnswer: same safety rules, no recency rule', () => {
  const ok = { hasRemote: true, linked: false, enabled: true };
  assert.equal(shouldAnswer({ id: 'a' }, ok), true);
  assert.equal(shouldAnswer({ id: 'a', request: true }, ok), 'pending request');
  assert.equal(shouldAnswer(undefined, ok), 'unknown contact');
  assert.equal(shouldAnswer({ id: 'a' }, { ...ok, enabled: false }), 'turned off');
  assert.equal(shouldAnswer({ id: 'a' }, { ...ok, linked: true }), 'already nearby');
});

test('keepOwnOffer: both phones agree on exactly one winner', () => {
  const a = 'a3f0', b = 'b711';
  assert.equal(keepOwnOffer(a, b), true); assert.equal(keepOwnOffer(b, a), false);
  assert.notEqual(keepOwnOffer(a, b), keepOwnOffer(b, a));
});

test('RelinkGate: one in flight per contact; failed automatic tries spaced out, success resets; the button bypasses spacing only', () => {
  const g = new RelinkGate();
  assert.equal(g.canStart('x', { now: NOW }), true);
  g.start('x', NOW);
  assert.equal(g.canStart('x', { now: NOW + 1 }), false, 'in flight');
  assert.equal(g.canStart('x', { now: NOW + 1, manual: true }), false, 'not even by hand while one runs');
  assert.equal(g.canStart('y', { now: NOW }), true, 'other contacts unaffected');
  g.done('x');
  assert.equal(g.canStart('x', { now: NOW + RETRY_MS - 1 }), false, 'too soon');
  assert.equal(g.canStart('x', { now: NOW + RETRY_MS - 1, manual: true }), true, 'the button');
  assert.equal(g.canStart('x', { now: NOW + RETRY_MS }), true);
  // A success resets the spacing: the next drop (a minute later on a freezing phone) retries at once.
  g.start('x', NOW + RETRY_MS); g.done('x', { ok: true });
  assert.equal(g.canStart('x', { now: NOW + RETRY_MS + 1 }), true, 'after a success');
  g.start('x', NOW + RETRY_MS + 1); g.done('x', { ok: false });
  assert.equal(g.canStart('x', { now: NOW + RETRY_MS + 2 }), false, 'after a failure');
});
