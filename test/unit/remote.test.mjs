// Two phones talking through the REAL relay code (Node shim), with real vaults.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startRelay } from '../../relay/node/server.mjs';
import { Remote } from '../../src/js/core/remote.js';
import { Vault } from '../../src/js/core/vault.js';
import { MemoryStore } from '../../src/js/core/storage.js';
import { contactId } from '../../src/js/core/identity.js';

const ORIGIN = 'http://app.test';
const relay = await startRelay({ port: 0, origins: [ORIGIN] });
after(() => relay.server.close());

async function phone(name, store = new MemoryStore()) {
  const vault = (await Vault.exists(store)) ? await Vault.unlock(store, 'correct horse battery') : await Vault.create(store, 'correct horse battery', { iterations: 1000 });
  const r = new Remote({ vault, identity: vault.identity, relayUrl: relay.url, origin: ORIGIN, getName: () => name,
    wsFactory: (u) => new WebSocket(u, { headers: { Origin: ORIGIN } }),
    fetchImpl: (u, o) => fetch(u, { ...o, headers: { ...o.headers, Origin: ORIGIN } }) });
  await r.load();
  const inbox = []; const waiters = [];
  r.on('message', (cid, m) => { inbox.push({ cid, m }); for (const w of waiters.splice(0)) w(); });
  r.on('joined', (j) => { r.lastJoin = j; for (const w of waiters.splice(0)) w(); });
  r.next = (pred) => new Promise((res) => { const chk = () => (pred() ? res() : waiters.push(chk)); chk(); });
  r.inbox = inbox; r.store = store; r.name = name;
  return r;
}
const online = (r) => new Promise((res) => { if (r.online) res(); else r.on('status', (v) => v && res()); });

test('remote invite → join → chat both ways, with one side OFFLINE while the other writes', async () => {
  const alice = await phone('Alice'), bob = await phone('Bob');
  alice.start(); await online(alice);
  const inv = await alice.createInvite('https://murmur.example');
  // Bob is offline (never started) — he joins and writes; it all queues encrypted.
  const { inv: parsed, name } = await bob.inspectInvite(inv.link);
  assert.equal(name, 'Alice');
  const aliceCid = await bob.acceptInvite(parsed, { t: 'hello', name: 'Bob' });
  await bob.send(aliceCid, { t: 'msg', id: 'm1', text: 'written while offline' });
  assert.equal(bob.outbox.length, 3, 'join + hello + msg parked in the encrypted outbox');
  bob.start(); await online(bob);
  await alice.next(() => alice.inbox.length >= 2);
  const bobCid = await contactId(bob.identity.publicRaw);
  assert.equal(alice.lastJoin.cid, bobCid); assert.equal(alice.lastJoin.name, 'Bob');
  assert.deepEqual(alice.inbox.map((x) => x.m.t), ['hello', 'msg']);
  assert.equal(alice.inbox[1].m.text, 'written while offline');
  assert.equal(bob.outbox.length, 0);
  // Alice goes offline; Bob keeps writing; Alice comes back and gets everything.
  alice.stop();
  await bob.send(aliceCid, { t: 'msg', id: 'm2', text: 'are you there?' });
  await alice.send(bobCid, { t: 'msg', id: 'a1', text: 'queued reply' }); // Alice offline: queued
  alice.start(); await online(alice);
  await alice.next(() => alice.inbox.length >= 3);
  await bob.next(() => bob.inbox.length >= 1);
  assert.equal(alice.inbox[2].m.text, 'are you there?');
  assert.equal(bob.inbox[0].m.text, 'queued reply');
  alice.stop(); bob.stop();
});

test('state survives lock/unlock (ratchets + inbox persist in the vault); used invite cannot be reused', async () => {
  const alice = await phone('Alice'), bob = await phone('Bob'), eve = await phone('Eve');
  alice.start(); await online(alice);
  const inv = await alice.createInvite('https://m.example');
  const parsed = (await bob.inspectInvite(inv.text)).inv;
  const aliceCid = await bob.acceptInvite(parsed, { t: 'hello', name: 'Bob' });
  bob.start(); await online(bob);
  await alice.next(() => alice.lastJoin);
  // Eve got hold of the same (already used) invite link:
  const eveP = (await eve.inspectInvite(inv.text)).inv;
  const warned = new Promise((res) => alice.on('warning', res));
  await eve.acceptInvite(eveP, { t: 'hello', name: 'Eve' }); eve.start();
  assert.match(await warned, /unknown or already-used invite/);
  // "Lock" Alice: rebuild from the same encrypted store.
  alice.stop();
  const alice2 = await phone('Alice', alice.store);
  assert.equal(alice2.address, alice.address);
  alice2.start(); await online(alice2);
  await bob.send(aliceCid, { t: 'msg', id: 'x', text: 'after relock' });
  await alice2.next(() => alice2.inbox.some((x) => x.m.text === 'after relock'));
  alice2.stop(); bob.stop(); eve.stop();
});

test('in-person bootstrap (over an already-authenticated channel) yields a working internet link', async () => {
  const alice = await phone('Alice'), bob = await phone('Bob');
  const offer = await alice.liveOffer();
  const { join, first } = await bob.liveAnswer(offer, alice.identity.publicRaw, { t: 'hello', name: 'Bob' });
  const bobCid = await alice.liveFinish(join, first, bob.identity.publicRaw);
  assert.equal(bobCid, await contactId(bob.identity.publicRaw));
  await assert.rejects(alice.liveFinish(join, first, bob.identity.publicRaw), /unknown internet setup/);
  const mallory = await phone('Mallory');
  await assert.rejects(mallory.liveAnswer(await alice.liveOffer(), bob.identity.publicRaw, {}), /different identity/);
  alice.start(); bob.start(); await online(alice); await online(bob);
  await alice.send(bobCid, { t: 'msg', id: 'z', text: 'internet now' });
  await bob.next(() => bob.inbox.length >= 1);
  assert.equal(bob.inbox[0].m.text, 'internet now');
  alice.stop(); bob.stop();
});

test('the relay never sees names, identity keys or plaintext', async () => {
  const alice = await phone('Alice Secretname'), bob = await phone('Bob Hiddenname');
  alice.start(); await online(alice);
  const inv = await alice.createInvite('https://m.example');
  const aliceCid = await bob.acceptInvite((await bob.inspectInvite(inv.text)).inv, { t: 'hello', name: 'Bob Hiddenname' });
  bob.stop(); // keep everything in Alice's relay mailbox: don't let it be delivered+deleted
  alice.stop();
  await bob.send(aliceCid, { t: 'msg', id: 'q', text: 'TOP SECRET PLAN' });
  await bob.flush();
  const st = relay.env.INBOX.instance(alice.address);
  const blobs = st.storage.sql.exec('SELECT data FROM m').toArray().map((r) => Buffer.from(r.data));
  assert.ok(blobs.length >= 3);
  const all = Buffer.concat(blobs);
  for (const needle of ['TOP SECRET', 'Hiddenname', 'Secretname', 'hello']) assert.equal(all.indexOf(needle), -1, needle);
  assert.equal(all.indexOf(Buffer.from(bob.identity.publicRaw.slice(1, 24))), -1, 'Bob identity key not visible');
});

// A store that counts how many bytes the vault writes (stand-in for the phone's IndexedDB + AES work).
class CountingStore extends MemoryStore {
  written = 0;
  async put(k, v) { this.written += v?.ct?.length || 0; return super.put(k, v); }
}

test('big files queue in LINEAR time: each chunk is written once, not the whole queue again (voice-clip slowness)', async () => {
  const alice = await phone('Alice'), bob = await phone('Bob', new CountingStore());
  alice.start(); await online(alice);
  const inv = await alice.createInvite('https://m.example');
  const aliceCid = await bob.acceptInvite((await bob.inspectInvite(inv.text)).inv, { t: 'hello', name: 'Bob' });
  // Bob is offline: a 2-minute voice clip's worth (15 × 192 KB) piles up in his outbox.
  const CHUNK = 'x'.repeat(256 * 1024); // ≈ one base64 chunk
  bob.store.written = 0;
  for (let i = 0; i < 15; i++) await bob.send(aliceCid, { t: 'chunk', id: 'f', i, d: CHUNK });
  const payload = 15 * CHUNK.length;
  // Old design rewrote the full queue per send: ~8× payload here (and quadratic). Now ≈ 1.4× (base64 envelope + ratchet state).
  assert.ok(bob.store.written < 2 * payload, `queued ${payload} bytes but wrote ${bob.store.written}`);
  bob.store.written = 0;
  bob.start(); await online(bob);
  await alice.next(() => alice.inbox.filter((x) => x.m.t === 'chunk').length === 15);
  await bob.idle();
  assert.equal(bob.outbox.length, 0);
  assert.ok(bob.store.written < 0.1 * payload, `sending must not rewrite the queued bytes (wrote ${bob.store.written})`);
  assert.deepEqual(alice.inbox.filter((x) => x.m.t === 'chunk').map((x) => x.m.i), [...Array(15).keys()], 'in order, none lost');
  assert.deepEqual((await bob.store.keys()).filter((k) => k.includes('remote/ob/')), [], 'no envelope left behind');
  alice.stop(); bob.stop();
});

test('an outbox written by an older build (one big record) is migrated and still delivered', async () => {
  const alice = await phone('Alice'), bob = await phone('Bob');
  alice.start(); await online(alice);
  const inv = await alice.createInvite('https://m.example');
  const aliceCid = await bob.acceptInvite((await bob.inspectInvite(inv.text)).inv, { t: 'hello', name: 'Bob' });
  await bob.send(aliceCid, { t: 'msg', id: 'old', text: 'queued by the old version' });
  // Rewrite Bob's queue the way older builds stored it, then "update" the app (reload from the store).
  const v = bob.vault;
  const legacy = [];
  for (const o of bob.outbox) { legacy.push({ cid: o.cid, to: o.to, mid: o.mid, wire: await v.getRecord(`remote/ob/${o.seq}`) }); await v.deleteRecord(`remote/ob/${o.seq}`); }
  await v.deleteRecord('remote/outbox2');
  await v.putRecord('remote/outbox', legacy);
  const bob2 = new Remote({ vault: v, identity: v.identity, relayUrl: relay.url, origin: ORIGIN, getName: () => 'Bob',
    wsFactory: (u) => new WebSocket(u, { headers: { Origin: ORIGIN } }), fetchImpl: (u, o) => fetch(u, { ...o, headers: { ...o.headers, Origin: ORIGIN } }) });
  await bob2.load();
  assert.equal(bob2.outbox.length, 3, 'join + hello + msg migrated');
  assert.equal(await v.getRecord('remote/outbox', null), null, 'old record removed');
  bob2.start(); await online(bob2);
  await alice.next(() => alice.inbox.some((x) => x.m.text === 'queued by the old version'));
  alice.stop(); bob2.stop();
});

// ---- recovering the relay connection (found on a real Android phone: after a network change or the
// app being frozen in the background, it said "server unreachable" for minutes with no error at all).
const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timed out: ${what}`)), ms))]);
/** A socket that never gets anywhere: never opens, never errors, never closes by itself. */
const hung = (readyState) => ({ readyState, binaryType: '', send() {}, close() { this.readyState = 3; } });

test('a relay connection that hangs while connecting is abandoned and retried', async () => {
  const r = await phone('Hang'); const real = r.wsFactory; let made = 0;
  r.connectTimeout = 300;
  r.wsFactory = (u) => (++made === 1 ? hung(0) : real(u));
  r.start();
  await within(online(r), 5000, 'online after the hung attempt');
  assert.ok(made >= 2, 'a second attempt replaced the hung one');
  r.stop();
});

test('a socket that opens but never hears "synced" from the relay is replaced too', async () => {
  const r = await phone('Silent'); const real = r.wsFactory; let made = 0;
  r.connectTimeout = 300;
  r.wsFactory = (u) => (++made === 1 ? hung(1) : real(u));
  r.start();
  await within(online(r), 5000, 'online after the silent socket');
  assert.ok(made >= 2);
  r.stop();
});

test('coming back to the app: an "online" socket that no longer answers is replaced at once', async () => {
  const r = await phone('Frozen'); const real = r.wsFactory; const made = [];
  r.probeTimeout = 200;
  // Each socket can be "frozen": what we send is lost, as when the relay dropped us while Android had
  // the app frozen and the phone still thinks the connection is open.
  r.wsFactory = (u) => { const ws = real(u); const send = ws.send.bind(ws); ws.send = (d) => { if (!ws.frozen) send(d); }; made.push(ws); return ws; };
  r.start(); await online(r);
  made.at(-1).frozen = true;
  const wentOffline = new Promise((res) => r.on('status', (v) => !v && res()));
  r.kick(); // what visibilitychange / 'online' call
  await within(wentOffline, 2000, 'the frozen socket is noticed (not after the 30 s ping cycle)');
  await within(online(r), 5000, 'online again on a fresh socket');
  assert.equal(made.length, 2);
  r.stop();
});

test('kick() on a healthy connection keeps it (answers the ping, nothing reconnects)', async () => {
  const r = await phone('Healthy'); const real = r.wsFactory; let made = 0;
  r.probeTimeout = 300;
  r.wsFactory = (u) => { made++; return real(u); };
  r.start(); await online(r);
  let dropped = false; r.on('status', (v) => { if (!v) dropped = true; });
  r.kick(); await new Promise((res) => setTimeout(res, 600));
  assert.equal(dropped, false); assert.equal(made, 1); assert.equal(r.online, true);
  r.stop();
});
