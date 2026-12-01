# Murmur Protocol v1

Byte-level specification. Integers are big-endian. `‖` is concatenation. `H(label, a, b, …)` is
`SHA-256(utf8(label) ‖ 0x00 ‖ a ‖ b ‖ …)`. All primitives are executed by the platform's WebCrypto.

| Primitive | Use |
|---|---|
| ECDSA P-256 / SHA-256, IEEE-P1363 signatures (64 B) | identity keys; signing codes and handshake |
| ECDH P-256 (raw 65-byte uncompressed points) | ephemeral key agreement |
| HKDF-SHA-256, HMAC-SHA-256 | key derivation, hash ratchet |
| AES-256-GCM, 96-bit IV, 128-bit tag | messages, vault records, key wrapping |
| PBKDF2-HMAC-SHA-256, 600 000 iterations | passphrase → key-encryption key |

## 1. Identity

Each device generates one ECDSA P-256 key pair at setup. The **public key (65 bytes) is the
identity**; display names are unauthenticated labels.

- `contactId = hex(H("murmur/fp", pub)[0..16])`
- `safetyNumber(a, b)`: sort the two public keys bytewise; for each, `h = H("murmur/safety/v1", pub)`;
  six 5-byte chunks → `uint40 mod 100000` → 5 digits each → 30 digits. Concatenate → 60 digits,
  shown in 12 groups. Identical on both phones.

## 2. Compact SDP (inside pairing codes)

Only the fields a data channel needs. `lp8` = 1-byte length + bytes.

```
u8   codec version = 1
lp8  ice-ufrag (UTF-8, no whitespace)
lp8  ice-pwd   (UTF-8, no whitespace)
32B  DTLS certificate fingerprint (SHA-256)          ← security-critical
u8   setup role: 0 actpass | 1 active | 2 passive
u8   N candidates (1..8), each:
       u8  flags: bit0 = TCP (else UDP), bit1 = tcptype so (else passive)
       u32 priority
       u8  address kind: 0 IPv4(4B) | 1 IPv6(16B) | 2 mDNS UUID(16B, "<uuid>.local") | 3 lp8 string
       ..  address
       u16 port
```

Only `typ host`, component 1 candidates are kept (there are no servers, so nothing else exists);
TCP `active` candidates are dropped (no listening port). The receiver rebuilds a canonical
data-channel SDP (`m=application 9 UDP/DTLS/SCTP webrtc-datachannel`, `a=mid:0`,
`a=sctp-port:5000`). Fields containing whitespace/newlines are rejected (SDP injection).

## 3. Pairing codes

```
u8   version = 1
u8   kind: 1 offer (invite) | 2 answer (reply)
u32  created, unix seconds
65B  identity public key
lp8  display name (UTF-8, ≤ 40 bytes, control chars stripped)
lp16 compact SDP (§2)
8B   [answer only] SHA-256(offer code bytes)[0..8]     ← binds a reply to one invite
64B  ECDSA signature over utf8("murmur/pair/v1") ‖ all preceding bytes
```

Verification order: structure → key is a valid curve point → signature → expected kind →
age ≤ 15 min and ≤ 5 min in the future → (answer) offer hash matches → SDP expands.

Text encodings: QR `"MUR1:" ‖ base45(bytes)` (RFC 9285; QR alphanumeric mode),
paste `"mur1." ‖ base64url(bytes)`. A typical invite is 232 bytes → 353 QR chars → QR version 11-M.

**What the signature does and doesn't do.** It proves the code was produced by the holder of
the enclosed key and wasn't altered. It does *not* prove who that key belongs to — that comes
from scanning the code off the person's own screen, in person (and optionally the safety number).
Contacts are keyed by public key; a known name with a new key triggers an explicit warning.

## 4. Session handshake

Runs inside the WebRTC data channel (`negotiated: true, id: 0, ordered, reliable`), after DTLS.

```
Both sides, immediately:   HELLO = 0x01 ‖ 0x01(version) ‖ eph_pub(65) ‖ nonce(32)

T = H("murmur/hs/v1",
      id_offerer, id_answerer,
      dtls_fp_offerer, dtls_fp_answerer,      ← from the two SDPs exchanged by QR
      eph_offerer, eph_answerer,
      nonce_offerer, nonce_answerer)

On receiving peer HELLO:   AUTH  = 0x02 ‖ Sign(id_priv, "murmur/auth/v1" ‖ role ‖ T)
                           role = 0x01 offerer | 0x02 answerer

On receiving peer AUTH:    verify with the identity key from the peer's pairing code
                           ss  = ECDH(eph_priv, eph_peer)          (eph_priv then discarded)
                           okm = HKDF(ikm=ss, salt=T, info="murmur/keys/v1", L=96)
                           root = okm[0..32]
                           ck_o→a = okm[32..64], ck_a→o = okm[64..96]
```

Properties:
- **Mutual authentication**: each side signs a transcript containing both fresh ephemerals and nonces.
- **Channel binding**: both DTLS fingerprints are in `T`. A relay that terminates DTLS with its own
  certificate produces a different `T` → signature verification fails.
- **Forward secrecy**: ephemeral private keys are non-extractable and dropped after `ss` is derived.
- **Role signing** prevents reflecting a party's own AUTH back to it.
- Ephemeral points are imported through WebCrypto, which rejects off-curve points.

## 5. Data frames and ratchet

```
DATA   = 0x03 ‖ epoch(u8) ‖ seq(u32) ‖ AES-256-GCM(key, iv, pad(utf8(JSON)), aad = first 6 bytes)

KDF_CK(ck):  mk = HMAC(ck, 0x01);  ck' = HMAC(ck, 0x02);  ck is zeroed
msg keys:    okm = HKDF(mk, salt=0³², info="murmur/msg/v1", 44) → key = okm[0..32], iv = okm[32..44]
```

- Each direction has its own chain; `seq` starts at 0 per epoch and must arrive **exactly** in order
  (the channel is ordered and reliable, so any gap, replay or reorder is an attack → session killed).
- `pad`: `u32 length ‖ data ‖ zeros` to the smallest of 256 / 1024 / 4096 / 16384 B, else a multiple of 16384.
- Max frame accepted: 64 KiB.

### Re-key (DH ratchet step)

Initiated **only by the offerer** (removes simultaneous-initiation races), after 100 messages or
5 minutes:

```
offerer:  new eph E_o; send {t:"rekey", eph:E_o} under the current chain; then PAUSE sending
answerer: on rekey → new eph E_a; derive next epoch; switch RECEIVE chain;
          send {t:"rekey-ack", eph:E_a} under the OLD send chain; then switch SEND chain
offerer:  on rekey-ack → derive next epoch; switch both chains; resume sending

epoch' = epoch + 1 (mod 256)
okm    = HKDF(ikm = ECDH(E_mine, E_peer), salt = root, info = "murmur/rekey/v1" ‖ epoch', L = 96)
         → new root ‖ ck_o→a ‖ ck_a→o        (old root zeroed)
```

Ordering argument: the offerer sends nothing between `rekey` and `rekey-ack`, so everything the
answerer receives after `rekey` is new-epoch. The answerer's `rekey-ack` is its last old-epoch
frame, so everything the offerer receives after it is new-epoch. Tested with interleaved
bidirectional bursts (`test/unit/core.test.mjs`, 150-message E2E burst).

## 6. Application messages (JSON inside DATA)

| `t` | fields | notes |
|---|---|---|
| `hello` | `name`, `app` | first message each way |
| `msg` | `id`, `ts`, `text` (≤ 8000), `ttl` (s), [`re`], [`fw`] | receiver replies `ack`. `re`/`fw`: §14 |
| `ack` | `id` | delivery receipt (grey ✓✓) |
| `typing` | `on` | |
| `file` | `id`, `ts`, `name`, `mime`, `size` (≤ 25 MiB), `sha` (b64url SHA-256), `chunks`, `ttl` | then `chunks` × `chunk` |
| `chunk` | `id`, `i`, `d` (b64url, 8 KiB raw) | strictly sequential; size & hash verified |
| `rekey`, `rekey-ack` | `eph` | session-internal (§5) |
| `bye` | | graceful close |

Unknown `t` values are ignored (forward compatibility). `ttl > 0` → both sides delete the message
`ttl` seconds after it was sent/received; such messages are never written to storage.

## 7. Vault (storage at rest)

```
salt(16) random;  KEK = PBKDF2-SHA256(NFKC(passphrase), salt, 600000) → AES-256-GCM, non-extractable
DEK  = random AES-256 key, stored wrapped:  AES-GCM(KEK, iv, raw DEK, aad="murmur/v1/dek")
IDK  = identity private key, stored wrapped: AES-GCM(DEK, iv, PKCS#8, aad="murmur/v1/identity")
record r = AES-GCM(DEK, iv, utf8(JSON), aad="murmur/v1/rec/<name>")     (AAD stops record swapping)
```

Unwrapped DEK and IDK are **non-extractable** `CryptoKey`s. A wrong passphrase is detected by the
GCM tag on the DEK. An optional failure counter wipes the store after N failures (see threat model
for why this is a speed bump, not a wall).

## 8. Internet mode (relay) — `ratchet.js`, `invite.js`, `remote.js`, `relay/`

Live sessions (§4–5) need both phones online at once. Internet mode adds an
**asynchronous** channel through an untrusted relay, so a message can be
written now and read days later.

### 8.1 Mailboxes
- Each phone has a random 32-byte **inbox secret** (vault record `remote`).
- **Address** = `SHA-256("murmur/inbox/v1" ‖ 0x00 ‖ secret)`, sent to contacts.
- Relay API (`relay/src/router.js`):
  - `POST /v1/inbox/<address>`: deposit opaque bytes (≤ 1 MiB). Anyone with the address can do this.
  - `GET /v1/inbox/<address>` (WebSocket): the owner sends `{"t":"auth","secret":…}`. The relay checks it against the address, then streams `id(16) ‖ data` frames and `{"t":"synced"}`. The client sends `{"t":"ack","ids":[…]}`, and the relay **deletes** those rows.
  - `ping`/`pong` text frames are used for liveness.
- Rows unclaimed for **30 days** are deleted by a Durable Object alarm.

### 8.2 Invites (remote first contact)
```
invite = v=1 ‖ kind=3 ‖ created u32 ‖ expires u32 ‖ inviteId[16] ‖ lp8(name)
         ‖ identityPub[65] ‖ prekeyPub[65] ‖ inbox[32] ‖ sig[64]
sig    = ECDSA_identity("murmur/invite/v1" ‖ body)      expires = created + 7 days
link   = <app origin>/#i=<base64url(invite)>             (fragment: never sent to any server)
```
The joiner (Bob) works out the shared key and builds the join message:
```
SK      = HKDF(ECDH(bobEph, alicePrekey), salt=H(invite), "murmur/x3dh/v1", 32)
joinKey = HKDF(…, "murmur/join/key/v1", 44)                  (key ‖ iv, used once)
join    = 1 ‖ 4 ‖ inviteId ‖ bobEphPub ‖ AES-GCM(joinKey, body, AAD = those 83 bytes)
body    = lp8(name) ‖ identityPub ‖ inbox ‖ created ‖ ECDSA_bob("murmur/join/v1" ‖ H(invite) ‖ ephPub ‖ identityPub ‖ inbox ‖ name ‖ 0 ‖ created)
```
- **The prekey is single use.** Alice deletes it after the first valid join, so a replayed or leaked invite gets no answer.
- **Swapping the invite isn't prevented by cryptography.** Someone who replaces the invite in transit gets a different identity key. Safety-number comparison catches this, which is why remote contacts start **unverified**.

### 8.3 Double Ratchet
This follows Signal's specification, using P-256 ECDH, HKDF-SHA-256, HMAC chain keys and AES-256-GCM.
```
KDF_RK(rk, dh) = HKDF(dh, salt=rk, "murmur/dr/rk/v1", 64) → (rk', ck)
KDF_CK(ck)     = (HMAC(ck, 0x02), HMAC(ck, 0x01))         → (ck', mk)
key ‖ iv       = HKDF(mk, 0³², "murmur/dr/mk/v1", 44)
header         = 1 ‖ dhPub[65] ‖ pn u32 ‖ n u32
wire           = header ‖ AES-GCM(key, iv, pad(plaintext), AAD = AD ‖ header)
AD             = "murmur/dr/ad/v1" ‖ inviterIdentity ‖ joinerIdentity
```
- Skipped keys are kept for late or reordered messages: at most 1000 per chain and 2000 in total.
- Decryption is **transactional**: the state only changes if authentication succeeds.
- Ratchet state is stored in the vault (`remote/peers`). It is **saved before the message is posted**, and **acknowledged only after it is saved**.

### 8.4 Envelope
```
envelope = 1 ‖ kind=5 ‖ day u32 ‖ tag[16] ‖ wire
tag      = SHA-256("murmur/route/v1" ‖ 0 ‖ senderIdentity ‖ recipientIdentity ‖ day)[0..16]
```
The tag lets the recipient find the right ratchet without trying each contact. It changes every day, and the relay can't link it to identities it never sees.

### 8.5 Face-to-face bootstrap
When a live session (§4) connects:
- If one side has no internet link yet, the inviter sends `r-invite` (an invite with a 15-minute lifetime) inside the **authenticated live session**. The answerer replies `r-join {join, first ratchet message}`.
- Both sides check the identity in the bundle against the live peer's key, so the result is **verified**.
- If one side lacks the link, it asks with `r-need`.
- An existing link is never re-keyed this way, because that would strand messages already waiting on the relay.

### 8.6 App messages over the relay
These are the same JSON types as §6 (`hello`, `msg`, `ack`, `file`, `chunk`). Over the relay, file chunks are 192 KiB.

## 9. Location, SOS and groups (app messages, live or relay)

These are carried exactly like `msg`. They go over the live session when one is connected, and otherwise over the relay. Unknown types are ignored, for forward compatibility.

| Type | Fields | Receiver checks |
|---|---|---|
| `loc` | `id, ts, lat, lon, acc, [lid, until], [gid], [fwd]` | finite, \|lat\| ≤ 90, \|lon\| ≤ 180, acc ≥ 0; a live update with a known `lid` replaces the earlier card; acks |
| `sos` | `id, ts, text ≤ 500, [loc]` | ignored from unaccepted ("request") contacts; shows an alarm; acks |
| `ginv` | `gid(32 hex), name, admin, members[{cid,name}] (2–20), v` | sender must be `admin`; the admin can never change; `v` must increase (no replay); a removed member sees "no longer in this group" |
| `gmsg` | `gid, id, ts, text, [fwd]` | sender must be a member. If `fwd` is set, the sender must be the admin and `fwd` a member. The admin forwards non-forwarded messages to the other members |
| `gleave` | `gid, id` | sender must be a member; the admin publishes a new roster |
| `file` meta | `+ gid?, kind?='voice'` | group files must come from members; voice clips are shown as audio only if the content sniffs as audio/video |

Group delivery is **pairwise fan-out**: each copy is encrypted separately over that member's 1:1 link. There is no group key and no group server.

## 10. Media sanitising (`media.js`), applied before sending

| Format | Removed | Kept |
|---|---|---|
| JPEG | APP1 (EXIF and XMP), APP2 except ICC, APP3–APP15 (incl. APP13 IPTC), COM | JFIF, Adobe APP14, ICC, all image data (byte-identical); a minimal EXIF with **only Orientation** is re-added |
| PNG | tEXt, iTXt, zTXt, eXIf, tIME | everything else |
| WebP | EXIF, XMP chunks; their VP8X flags are cleared; RIFF size is fixed | everything else |
| MP4/MOV | `moov/udta`, `moov/meta`, `trak/udta`, `trak/meta` → zero-filled `free` boxes (same size, so all offsets stay valid) | all media |
| HEIC (in the browser) | re-drawn to JPEG, which drops everything | pixels |

A damaged file throws `MediaError` and isn't sent: it's never half-cleaned.

## 11. Edits, profiles and calls (app messages, live or relay)

Same transport as §9. Unknown fields are ignored.

| Type | Fields | Receiver checks (`edits.js`, `profile.js`, `call.js`) |
|---|---|---|
| `edit` | `ref, text ≤ 8000, ts, [gid], [fwd]` | `ref` is a message **we received** from that sender (in groups: from the real author, never the forwarder). Text messages only; not deleted; age ≤ 15 min + 5 min clock grace. Shown "edited" |
| `del` | `ref, ts, [gid], [fwd]` | same author rule; age ≤ 60 min + 5 min grace. Content wiped (files' blob URLs revoked); "This message was deleted" remains |
| `profile` | `v, name ≤ 60, [user], [pic], calls{voice,video}` | `v` must not go backwards; `user` matches `^[a-z0-9][a-z0-9_.]{2,19}$`; `pic` is base64url of a **JPEG** (magic bytes checked) ≤ 36 KB (fits one 64 KiB nearby frame); bidi-override characters stripped from `name`. Each contact gets its own version (`calls` is false for a blocked contact); re-sent when it changes or when the contact becomes reachable; never sent to unaccepted invite-link contacts |
| `call` | `id(16–32 hex), k ∈ {offer, answer, end, decline, busy, unavailable}, [sdp], [video]` | `sdp` starts with `v=0`, ≤ 40 000 chars. An `offer` rings only if `callDecision()` says so (receiver's settings + per-contact block + not a stranger + not busy); otherwise answered `unavailable`/`busy` |
| `near` | `id(16–32 hex), k ∈ {offer, answer, decline}, [sdp], [exp], [fu]` — **relay only** | `relink.js` `readNear()`: `sdp` is base64url of a §2 compact SDP (≤ 1024 chars); offers need `exp` (sender ms + 60 s) and are dropped once `now > exp + 2 min` or if `exp` is > 3 min ahead. Never accepted over a nearby link (not in `APP_TYPES`) |

**Calls.** Non-trickle ICE: each side gathers for ≤ 3 s, then sends one SDP. The SDP's DTLS
fingerprint is authenticated by the ratchet, so the media (DTLS-SRTP) is end-to-end between the
two phones even through TURN. ICE servers come from `GET /v1/turn` on the relay
(`{ iceServers, turn }`): Cloudflare STUN always, TURN credentials (TTL 1 h, port-53 URLs removed)
when the relay holds a TURN key. "Hide my IP" sets `iceTransportPolicy: 'relay'` on internet
calls (never nearby). If TURN is unavailable the person is asked before a direct call. Glare (both
call at once): the phone with the smaller contact id keeps its call. Ring timeout 45 s; a dropped
connection gets 10 s to recover.

**Nearby re-link (`near`, `relink.js`, docs/NEARBY-RELINK.md).** Brings back a dropped nearby
link without codes. The offerer creates the same host-only PeerLink as pairing, keeps **only
local-network candidates** (`*.local`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`,
`fe80::/10`, `fc00::/7` — not CGNAT `100.64/10`, not public) and sends `{k:'offer', sdp, exp}`
through the relay (ratchet-authenticated). The answerer applies the same filter to what it
receives and to what it returns, then both run the unchanged §4 handshake with the contact's
stored identity key as the expected peer; the link must open within 15 s or is dropped silently.
Who offers: a contact who is accepted, has a relay link, has no live nearby link and was nearby in
the last 12 h, when the relay comes online, Murmur becomes visible, or a nearby link drops by
itself (+10 s); plus a manual "Reconnect" (ignores the 12 h rule and the setting). After a failed
automatic try, the next is ≥ 2 min later; a success resets that. Glare: the smaller contact id
keeps its offer. An answer to an offer that is no longer pending gets `{k:'decline'}`; an answerer
whose answer fails or is declined makes **one** offer of its own, marked `fu: true`, and never
follows up a `fu` offer (no ping-pong). A re-link never marks the contact verified. Setting:
`settings.nearbyAuto` (default on).

**Relay chunks** are now 512 KiB of file bytes per message (≈ 700 KB envelope, under the relay's
1 MiB limit); receivers still accept 192 KiB chunks from older senders.

## 12. Local login and the second vault slot

`login` (shared store key, outside both vault slots): `{ salt, h = SHA-256(salt ‖ username) , [user] }`.
`user` (plain) exists only if "remember my username" is on. A wrong username counts as one wrong
attempt on the shared counter, exactly like a wrong passphrase. Slot B (`b:` keys) is the duress
decoy or an unopenable placeholder — see THREAT-MODEL "Duress passcode".

Vault records added: `vault/until` (lockout end, plaintext like `vault/fails`; present in every
vault and placeholder so all slots look alike), `media/<contact>/<message>` (`{ name, mime, kind, b }`,
encrypted like every record).

## 13. Backups and moving (`backup.js`, `relaybox.js`)

Package (JSON, before sealing): `{ app:'murmur', v:1, created, exact, media, login, entries:[[storeKey, storedValue]…] }`
— the open slot's raw store entries (records stay vault-encrypted), Uint8Arrays as `{ $b: base64url }`.

Sealed: `"MURMURBK" ‖ 01 ‖ mode ‖ …`
- mode 1 (file): `u32 iterations ‖ salt16 ‖ iv12 ‖ AES-GCM(PBKDF2(pass, salt, it), json, aad="MURMURBK"‖01‖01)`
- mode 2 (key): `iv12 ‖ AES-GCM(key32, json, aad="MURMURBK"‖01‖02)`

Online keys: `root = PBKDF2(pass, SHA-256("murmur/online-backup/v1\0"‖lower(username))[0..16], 600k)`;
`box = HKDF(root, 0³², "…/box")`, `key = HKDF(root ‖ pinToken, 0³², "…/key")` (just `root` for backups
made before security PINs). The PIN never changes the mailbox, only the key — see §17. Move: `code` = 32 random bytes →
`box`, `key`, `ack` by HKDF with labels `murmur/move/{box,key,ack}`. QR/text: `murmur-move:` ‖ base64url(code).

Relay chunks: `"MBK1" ‖ id8 ‖ u32 created ‖ u16 i ‖ u16 n ‖ ≤ 900 KiB` in an ordinary mailbox (box secret
= mailbox secret). The newest complete set wins; uploads replace (ack-delete) the previous set.

Renewal (envelope kind 6): `[01, 06] ‖ invite` (the usual signed invite) to each contact's inbox; the
contact answers with a normal join + hello. Accepted only if `invite.identityPub` equals the stored key
for that contact, `created ≥ last renewal` and the invite id is new. **No chat notice on either side**: the safety number
doesn't change, so telling the contact only leaks that you changed devices (the owner sees it in
*Devices*; older builds' notices are hidden on load).

## 14. Replies, forwards and read receipts (`meta.js`)

Optional tags on `msg`, `file` (and so voice), `gmsg` and `loc`. Validated by `msgMeta()` on every
receive path (nearby, relay, groups); anything malformed is dropped silently, never an error.

| Tag | Shape | Meaning |
|---|---|---|
| `re` | `{ id: 8–32 hex, by: 32-hex contact id, k ∈ text·photo·video·voice·file·loc·sos, t ≤ 120 chars }` | This message **replies** to message `id`, written by `by`. `k`/`t` are a preview for phones that don't have the original |
| `fw` | integer 1–99 | **Forwarded**, this many hops (≥ 5 → "Forwarded many times"). Not to be confused with `fwd`, the group creator relaying a member's message (§9) |

`by` is an absolute contact id (the SHA-256-derived id of §1), so "who wrote it" means the same on
every phone — "You" when it is your own id, the contact's or member's name otherwise.

**Quotes are drawn from the receiver's own copy.** If the receiving phone has message `id`, the quote
shows *its* text/kind — the sender's preview `t` is used only when the original isn't on this phone.
A contact therefore can't make a quote put words in your mouth.

| `t` | fields | notes |
|---|---|---|
| `read` | `ids` (≤ 200 message ids) | "I have seen these" → blue ✓✓. 1:1 chats only (groups: delivery only) |

A phone sends `read` only while the chat is on screen and the app is visible, batched after 400 ms;
each incoming message is marked `rs` locally once seen (even with receipts off), so turning them on
later never sends a burst of old receipts. **Reciprocal:** with receipts off for a contact (per
contact `on`/`off` overrides the global switch), a phone neither sends `read` nor shows the
contact's. Status only moves forward — `queued → sent → delivered → read` — and `failed` can't
replace a message the other phone already confirmed (`statusAfter()`).

**Forwarding** sends a brand-new message (new `id`, encrypted for each recipient as usual) carrying
`fw`, with no `re` and nothing about the original sender. At most 5 chats per forward.

## 15. Status updates (`status.js`)

A status is **not posted anywhere**. The author's phone sends it, end-to-end encrypted like any
message, to each contact in their audience (`audience()`: all accepted contacts, all except some,
or only some — a pending stranger never). Contacts who were offline get it when next reachable
(`syncStatuses`, triggered with profile sync). Each phone deletes it 24 h after `ts`.

| `t` | fields | notes |
|---|---|---|
| `status` | `id`, `ts`, `kind:'text'`, `text` (≤ 700), `bg` ∈ 8 names, `font` ∈ 4 names | unknown `bg`/`font` → defaults; only known CSS classes are ever applied |
| file + `st: { id, ts, cap ≤ 200 }` | a photo status | must pass the image content check (`inspectFile` → `inline`); otherwise dropped |
| `status-del` | `id` | the author deleted it → removed everywhere it was sent |
| `status-got` | `id` | "I have it" — sent for every valid status received, **duplicates included** (an earlier confirmation may have been lost). The author stops re-sending to that person |
| `status-seen` | `id` | the viewer looked at it (also counts as received). Sent only if the viewer's read receipts are on for the author, and counted only if the author's are on for the viewer (reciprocal, like §14) and it was really sent to them |

**Delivery is confirmed, not assumed.** The author re-sends a status to every audience member who
hasn't confirmed it (`needsSend`: never sent, or sent ≥ `RESEND_MS` = 5 min ago without a `status-got`)
whenever that contact comes online, when the relay reconnects, and every 5 minutes while Murmur is
open — until it expires. Receivers ignore duplicate ids. This covers a phone that was closed (the
relay also holds messages), offline, or running an older Murmur that silently dropped the type.

Validation (`readStatus` / `statusTag`): a `ts` more than 5 minutes in the future is refused (it
would outlive 24 h), as is anything already expired. A contact can have at most 30 live statuses on
your phone; requests (unaccepted invite-link contacts) can't send any. Replying to a status sends an
ordinary message with `re: { k: 'status', … }` (§14), so it lands in your chat with them.

## 16. Devices — one active phone per account (`devices.js`)

There is no account server, so "logging in on another phone" (online backup, backup file) copies the
vault: same identity key, same relay inbox. The relay sends every inbox message to **every** connected
copy and deletes it on the first `ack` — so two live copies fight over messages, and after a restore
re-keys the contacts (§13) the old copy can't decrypt what it grabs. Rule: **the phone that most
recently took the account over is active**; other copies stop using the inbox and say so.

**Devices box.** A relay mailbox with secret `labeledHash('murmur/devices/box/v1', inboxSecret)` —
only copies of this account can derive it; the relay can't link it to the inbox. Rows are
`'MDV1' ‖ iv(12) ‖ AES-256-GCM(key, JSON, aad='MDV1')`, key = `labeledHash('murmur/devices/key/v1', inboxSecret)`:

| Row | Fields | Written |
|---|---|---|
| `take` | `id, name, at, via` (`new` · `online` · `file` · `move` · `back` · `existing`) | account created / restored / moved here, "Use Murmur on this phone", or the box is empty |
| `here` | `id, name, at` | heartbeat, at most every 30 min while open (`HEARTBEAT_MS`) |
| `out` | `id, to, at` | the active phone signs phone `to` out |

`id` is a random per-browser id in `localStorage` (deliberately **not** in the vault, so a backup
doesn't carry it to another phone). Phones read the box on unlock, on return to the foreground and
every 2 min while open (`CHECK_MS`); reads add nothing.

**Folding** (`deviceState`): rows in **relay order** (the mailbox returns them oldest-first) — never
phone clocks, so a wrong clock can't win. The last `take` is the active phone. An `out` counts only
if written by the phone that was active at that point in the log (a stale copy can't sign out the
active one), and a later `take` by the signed-out phone clears it.

**Reactions.** Superseded → stop the relay connection, close nearby links, store
`device/replaced` in the vault and show *"Your account is active on another phone"* (take back /
erase / lock). Signed out → erase this phone. A take-over marker (`device/take` in the outer store) is
cleared only after the `take` row is on the relay, so an offline first start can't make the new phone
look replaced. A restoring phone writes its `take` **before** sending renewal invites.

**No lost messages.** Before acking an envelope it can't decrypt, `Remote` calls `beforeDrop`, which
waits for a devices check that **started after** the envelope arrived (a burst shares one). If the
account moved, the envelope is left on the relay for the active phone. A contact that receives a
renewal from a new phone (§13) closes any nearby link to the old phone.

## 17. Security PIN for online backup (`backup.js`, `relaybox.js`, relay `inbox.js`)

A PIN alone is weak (6 digits = 10⁶ options, ~20 bits). It is only worth having because the **relay
counts wrong tries** on the backup's mailbox, which a passphrase-derived key can't do on its own.

- `pinToken = PBKDF2(PIN, SHA-256("murmur/online-pin/v1\0"‖lower(username))[0..16], 100k)` — 32 bytes,
  different for the same PIN under another username. PIN rules (`pinProblem`): 6–12 digits, not one
  repeated digit, not a ±1 run (123456, 890123, 654321), not a 2- or 3-digit repeating pattern.
- The relay stores `v = base64url(SHA-256(pinToken))` per mailbox ("gate"): never the PIN or the token.
- Auth on a gated mailbox: `{ t:'auth', secret, pin: base64url(pinToken) }`. Before ANY row is sent the
  relay checks it and on failure sends `{ t:'pin', state }` and closes with 4003:
  `required` (no PIN; not counted) · `wrong` (+ `left`, `until`) · `locked` (+ `until`; not counted).
- Wrong tries in a row: 1–3 no wait; after the 4th wait 1 min, then 10 min, 1 h, 6 h, and 24 h from then
  on (`pinWait`). A correct PIN resets the count. The relay **never wipes** on wrong PINs (that would let
  anyone who knows your passphrase destroy your backup).
- Authenticated (so already past the PIN): `{ t:'gate', v }` sets/replaces it, `{ t:'ungate' }` removes
  it; the relay answers `{ t:'gated', on }`. Order when turning backup on: gate first, then upload, so the
  copy is never on the relay without its PIN. A phone that's signed in stores `pinToken` in its vault
  (inside the `cloud` record), so it can refresh and **change the PIN without the old one** — confirmed
  with the passphrase.
- Turning backup on finds an existing gate (an older backup with the same username + passphrase): the
  new PIN is tried as the current one; same PIN → continues, different → a plain explanation.
- Rate limit (router): WebSocket opens to any mailbox are limited per IP (`INBOX_LIMIT`, 300/min) — a
  phone needs a handful; it slows a single machine trying passphrases.

Effect: with the PIN, knowing username **and** passphrase lets someone learn that a backup exists (the
relay asks for a PIN instead of "not found") but not download it; at ≤ 1 try/day after the first few,
a random 6-digit PIN takes ~1,370 years on average. The PIN is also mixed into the key, so even
someone who bypassed the relay (or ran it) would still need the passphrase **and** the PIN.

