# Nearby chats that reconnect without codes — design

Status: **approved and built** (1 Dec 2026) with the recommended answers to §7: on by default,
allowed with "Hide my IP", 12-hour window. Code: `src/js/core/relink.js`, `Conversation.startRelink /
answerRelink / finishRelink`, wiring in `app.js`. Protocol: PROTOCOL.md §11. Threats: THREAT-MODEL.md.
Decision record for the problem: `docs/BACKGROUND.md`.

## 1. The problem, in one paragraph

A nearby chat is a direct WebRTC link between two phones on the same Wi-Fi. It drops whenever one
phone stops answering for ~30 s. On the TECNO test phone that happens every time Murmur leaves the
screen: HiOS's own freezer stops the app ~40 s later, foreground service or not, and no app code can
prevent it (BACKGROUND.md, Findings). Today the only way back is to **scan codes again**, in person.
People will switch apps; the link will drop. So the fix is not "never drop" — it is **"come back by
itself, in seconds, as soon as both phones have Murmur open"**.

## 2. Goals and non-goals

Goals
- Two contacts who chatted nearby, both with Murmur open on the same Wi-Fi again, are back on
  `nearby · connected` within seconds — **no codes, no taps**.
- No change to Murmur's encryption, its handshake or its vault format.
- Nothing announced on the local network. No new permissions. Works on the website and in the app.
- A contact far away must not be able to use this to learn your public IP address.

Non-goals (this round)
- Reconnecting when **neither phone has internet** (hotspot with mobile data off). That still needs
  codes; see §8, option B.
- Keeping the link alive while Murmur is frozen. Impossible on HiOS (BACKGROUND.md).

## 3. Options compared

| | A. Re-link through the relay (recommended) | B. Find each other on the Wi-Fi | C. Keep codes, make them quicker |
|---|---|---|---|
| How | Exchange the WebRTC offer/answer as end-to-end-encrypted messages through the relay — exactly how calls already work — then connect directly over the Wi-Fi | Each phone announces itself on the local network (mDNS/NSD), recognises its contacts, connects | A "Reconnect" button that opens the code screens faster |
| Needs internet at reconnect time | Yes (a few hundred bytes) | No | No |
| New native code | None | Yes (Android NSD plugin; iOS Bonjour later) | None |
| Works on the website | Yes | **No** (browsers can't announce or discover) | Yes |
| Visible to strangers on the Wi-Fi | **Nothing** | An announcement on every network you join | Nothing |
| New attack surface | One new encrypted message type | A network-facing listener + discovery protocol | None |
| Effort | Small: reuses `deliver()`, PeerLink, SecureSession | Large; own design and security review | Small, but still codes |

**Recommendation: build A now.** It fixes the common case (both phones on Wi-Fi with internet),
adds no native code, works for every Murmur (web and app) and exposes nothing on the network.
Keep B as a separate, later decision for the fully-offline case.

## 4. Design (option A)

### 4.1 One new application message

Sent with `S.remote.send()` → relay → Double Ratchet (PROTOCOL §8.3/8.6), like `call` signals. Always
through the relay: by definition there is no live nearby link to carry it.

```
{ t: 'near', id: <16–32 hex>, k: 'offer' | 'answer' | 'decline', sdp?: <base64url compact SDP>, exp?: <unix ms> }
```
- `sdp` is the existing **compact SDP** (`sdp.js`, ≤ 8 host candidates, the DTLS fingerprint kept
  bit-for-bit), base64url. No new SDP format.
- `exp` = sender's clock + 60 s on offers. The receiver ignores offers past `exp`, allowing 2 min of
  clock difference between phones (the relay keeps messages for days; a stale offer must not trigger
  anything — and if one slips through, its ICE checks find nobody and it closes silently).
- Strict validation like `readSignal()` in `call.js`; anything malformed is dropped.
- Older Murmur versions ignore unknown message types (checked: relay messages fall through to
  `onAppMessage`, whose `switch` ends in `default: break`), so the offer just times out on the sender's
  side. Fully backwards compatible.

### 4.2 Flow

```
A (opens Murmur)                         relay                          B (Murmur open)
 │ relay link up ("status": online)       │                               │
 │ B eligible? (§4.3)                      │                               │
 │ PeerLink (host-only) → offer SDP        │                               │
 │ filter candidates to LAN-only (§4.5)    │                               │
 │──── near/offer (E2E encrypted) ───────▶│──────────────────────────────▶│ validate, eligible?
 │                                         │                               │ PeerLink.acceptOffer
 │                                         │                               │ filter candidates
 │◀────────────────────────────────────────│◀── near/answer (E2E) ─────────│
 │ acceptAnswer ────────── direct ICE checks on the shared Wi-Fi ──────────│
 │ ◀═══════ DTLS ═══════▶  SecureSession handshake (identity keys + both DTLS fingerprints) ═▶│
 │ adopt as the nearby conversation (NOT "verified", §4.6)                 │
 │ header: nearby · connected                                              │ header: nearby · connected
```
If the direct link doesn't open within 15 s (not on the same network, or Wi-Fi blocks phones from
talking to each other), both sides close it **silently**. The chat simply stays `via internet`.

### 4.3 When to try (eligibility)

A phone sends an offer to a contact only if **all** hold:
1. The contact is accepted (not a pending request) and has an internet link.
2. There is no live nearby link with them.
3. They were **nearby within the last 12 h** (`lastNearbyAt`, a new field in the encrypted vault's
   contact record — local only, never sent). Stops pointless offers to people you never meet.
4. The setting **"Reconnect nearby chats automatically"** is on (default: on; Settings → Internet mode,
   since it works through the relay).
5. Rate limit: one attempt in flight per contact, and after a **failed** automatic attempt the next is
   at least 2 minutes later. A success resets this — on a phone that freezes Murmur, the next drop can
   come a minute later and must come back just as fast (found by the end-to-end test).

Triggers (cheap, all already exist): the relay link comes online (`status` → true — this is exactly
what happens when a frozen Murmur thaws and its WebSocket reconnects), the page becomes visible, and a
nearby link closing while Murmur is on screen (retry once after 10 s). Plus a manual **"Reconnect
nearby"** chip in the chat's Nearby bar, which ignores rule 3 and the rate limit.

The receiver answers only if rules 1, 2 and 4 hold on **its** side. Rule 3 is not required for
answering (the sender already applied it).

### 4.3b Late answers and the one follow-up (found while designing for frozen phones)

A frozen phone receives an offer only when it thaws — possibly after the sender gave up. So:
an **answer to an offer that is no longer pending is answered with `decline`** at once, and a phone
whose answer fails or is declined **offers once itself**, marked `fu: true`. A `fu` offer never gets a
follow-up of its own, so two phones on different networks can't ping-pong.

### 4.4 Glare (both phones open at the same time)

Both may send offers within the same second. Same rule as calls: the side with the **smaller contact
id keeps its own offer**; the other abandons its attempt and answers. Deterministic, no extra round
trip.

### 4.5 Never leak a public IP — LAN-only candidates

Chrome hides host addresses behind random `.local` names **unless** the page has camera/microphone
permission — and Murmur has camera permission (QR scanning). Then real addresses appear, including a
phone's **public IPv6** on many networks. With codes that was harmless (you were standing together).
Through the relay, a contact anywhere could receive them. So both sides strip every candidate that
isn't local, on what they send **and** what they accept:

- keep: `*.local` (mDNS names only resolve on the same link), IPv4 `10/8`, `172.16/12`, `192.168/16`,
  `169.254/16`, IPv6 `fe80::/10` (link-local) and `fc00::/7` (unique local)
- drop: everything else, including CGNAT `100.64/10` (that's the mobile carrier, not your Wi-Fi)
- no local candidate left → don't send an offer at all

Result: re-link can only ever connect across a shared local network, and a far-away contact learns
no more than "they're not on my Wi-Fi". The "Hide my IP" call setting is unaffected (§7).

### 4.6 Trust: this is NOT "verified in person"

Today, pairing by codes marks a contact verified ("scanning face to face IS verification").
A relay re-link proves nothing about who is holding the phone, so it must **not** set `verified` or
clear a lookalike warning. `adoptConversation()` gets an `{ inPerson }` option; re-link passes
`false`. The identity is still cryptographically enforced: the SecureSession handshake signs both
identity keys and both DTLS fingerprints, so only the real contact's phone can complete it — the
same key the relay messages are already bound to.

### 4.7 What changes in the code

| File | Change |
|---|---|
| `core/relink.js` (new, UI-free, unit-tested) | `readNear()` validation, `localCandidatesOnly()`, eligibility + rate limiter, glare rule |
| `core/conversation.js` | `startRelink()` / `answerRelink(sdp)`: same PeerLink + `#secure()` path as pairing, with the contact's key as `expectKey`, no pairing codes |
| `core/sdp.js` | export the candidate list so the filter can run before compacting |
| `app.js` | route `t:'near'` (relay only); triggers; `lastNearbyAt`; `adoptConversation(conv, { inPerson })`; setting; "Reconnect" chip in the chat's Nearby bar; one toast "Back on the same Wi-Fi as Ada — nearby again"; redraw the open chat after a background re-link |
| `css/app.css` | notices (toasts) let taps through: they sat over the Nearby bar and swallowed the Reconnect tap for up to 6 s (found by the end-to-end test; true app-wide) |
| `docs/PROTOCOL.md` | new §11.x "Nearby re-link" next to calls |
| `docs/THREAT-MODEL.md` | the IP-leak threat and the LAN-only rule |

No relay change. No Android change. No new permission or dependency.

## 5. Security and privacy review

| Threat | Mitigation |
|---|---|
| Stranger on the café Wi-Fi learns who's there | Nothing is broadcast. ICE checks go only to the addresses inside the encrypted offer. |
| Far-away contact learns my public IP | LAN-only candidates, filtered on send **and** receive (§4.5) |
| Relay (or someone controlling it) injects a fake offer | Offers ride the Double Ratchet: unforgeable without the contact's keys. Even a swapped SDP fails the SecureSession handshake, which signs both DTLS fingerprints. |
| Replay of an old offer | `exp` 60 s, unique `id`, ratchet replay protection |
| Offer spam / battery drain | eligibility (§4.3), 2-min rate limit, ≤ 1 in flight, offers only to accepted contacts; an answerer never has more than one re-link in flight per contact |
| Re-link used to fake "verified" | Re-link never sets `verified` (§4.6) |
| Relay learns more metadata | One extra small message between two mailboxes that already talk. Timing ≈ "both opened Murmur" — the relay already sees the WebSockets connect. |

## 6. Tests

Unit (`test/unit/relink.test.mjs`)
- `readNear`: accepts valid offer/answer/decline; rejects wrong `k`, bad id, oversize/garbage SDP,
  expired `exp`, missing fields.
- `localCandidatesOnly`: keeps every private range + `.local`; drops public v4/v6, CGNAT, malformed;
  empty → "don't offer".
- eligibility: pending-request/no-relay/live-link/stale-`lastNearbyAt`/setting-off all refuse; rate
  limit; manual bypass.
- glare: deterministic winner for both orderings.

End-to-end (`test/e2e/run.mjs`, "nearby re-link…": real Chrome, real relay, camera/mic permission
granted like the phone app, so Chrome offers ALL addresses and the LAN-only filter is exercised)
1. Alice locks Murmur → Bob falls back to `via internet`; Alice unlocks → both `nearby · connected`,
   no codes; the next message goes over the direct link.
2. Both phones come back at the same instant (both offer) → one link, a message arrives once.
3. Bob turns the setting off → Alice stays `via internet`; her Reconnect is declined with a clear
   message; Bob turns it back on → Reconnect works at once.
4. A contact met only by invite link, re-linked with the button on the same Wi-Fi → nearby, and both
   still show **Not verified**.
Not as browser tests, and why: "only public candidates / expired offer is ignored" is decided by
`readNear` + `localCandidatesOnly`, covered by the unit tests (mutation-checked); "older build on the
other side" relies on unknown relay messages falling through to `default: break` in `onAppMessage`,
checked in the code (an older build can't be loaded in this harness).

Result on the device — **PASS** (1 Dec 2026). TECNO Spark 30 Pro (KL7, Android 14, HiOS) running the
app (fingerprint `c5cb-66bf-b14c-0eb0-2b6a-93f3-1c4f-2bf6`) and a laptop running the website
(`2933-3690-4388-c1b2-4177-0182-b3f8-d68e`), same Wi-Fi, staging relay:
- Reconnect button: `via internet` → `nearby · connected` on both, "nearby again" shown.
- With HiOS "Power Saving Management For Apps" **on** (the freezer active): Home for 2 minutes —
  the laptop fell back to `via internet` — then reopening Murmur brought both back to
  `nearby · connected` with no taps.

On the TECNO (the real test)
- Nearby chat → Home 2 min (Murmur frozen) → reopen: `nearby · connected` within ~10 s, no codes.
- Laptop on the same Wi-Fi, phone on mobile data only: stays `via internet` (LAN-only rule).
- Check via DevTools that the offer's candidates are local only.

## 7. Open questions for you

1. **Default on?** Recommended: on. It only ever reveals local Wi-Fi addresses to contacts you already
   chat with, and only when you're on the same network.
2. **"Hide my IP" users**: re-link reveals your *local* address to the contact — the same thing they
   see whenever you chat nearby. Recommended: allow it; say so in the setting's help text.
3. **12-hour window** for automatic attempts — fine, or longer (e.g. 7 days for flatmates/office)?

## 8. Later: option B (fully offline)

Only if people actually need reconnecting with **no internet at all**. Sketch, not a plan: Android
NSD advertising a rotating token `HMAC(pairwise key, 10-minute epoch)` that only the contact can
recognise, carrying nothing else. Needs its own threat model (a network-facing listener; linkability
of announcements over time), works only app ↔ app, and a decision about iOS.
