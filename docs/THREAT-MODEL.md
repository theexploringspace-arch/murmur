# Threat model

Honest about both halves: what Murmur defends, and where it can't.

## Assets

1. Message and file contents
2. Identity private keys (impersonation if stolen)
3. Who talks to whom (contact list, metadata)
4. Stored history (if the user enables it)

## Adversaries and outcomes

| # | Adversary | Can they… | Why / why not |
|---|---|---|---|
| A1 | Anyone on the same Wi-Fi (passive) | read messages? **No** | DTLS + Murmur AES-256-GCM. They **can** see that two devices exchanged traffic, roughly how much and when |
| A2 | Active attacker on the Wi-Fi (MITM) | intercept or impersonate? **No** | Endpoints are learned by scanning screens in person; codes are signed; the handshake binds identity keys **and** both DTLS fingerprints |
| A3 | Someone who relays/edits a *pasted* code | swap in their own connection? **No** — they can only offer *their own* identity | Edits break the signature. A whole substitute code carries a different key → a new contact, flagged if the name matches an existing one. Verify safety numbers when codes travel over other channels |
| A4 | Thief with the phone, app locked | read data? **Only by guessing the passphrase** | All data (history, photos, files included) is AES-GCM under a key derived with PBKDF2 (600k). On the phone, wrong tries 5+ force growing waits (30 s … 1 h; the duress code is blocked during a wait too). Erase-after-N is opt-in, because by default it would let anyone holding the phone destroy your data. Neither helps if the attacker copies the browser storage and guesses offline — a **strong passphrase** is the real protection |
| A5 | Thief with the phone, app **unlocked** | read what's on screen and in memory? **Yes** | Mitigations: auto-lock (default 5 min, also when backgrounded), history off by default, disappearing messages, panic wipe |
| A5b | Someone **forcing you** to unlock ("open it and show me") | see your real chats? **No, if you use the duress passcode** | It opens a decoy vault (slot B) that looks like a normal Murmur. See "Duress passcode" below for exactly what it does and doesn't hide |
| A6 | Later compromise of a device | decrypt earlier recorded traffic? **No** | Ephemeral ECDH per session + per-message hash ratchet; old keys are erased. Re-key every 100 msgs / 5 min limits exposure inside a long session |
| A7 | Malicious message content | run code in the app? **Designed out** | No `innerHTML`; Trusted Types (Chromium) makes HTML/script sinks throw; strict CSP; `href`/`src` restricted to `blob:`; strict JSON field validation; size limits |
| A8 | Malicious peer (valid contact) | crash/exhaust the app? **Bounded** | Frame ≤ 64 KiB, text ≤ 8000 chars, files ≤ 25 MiB, ≤ 4 concurrent incoming files, chunk order/size/hash enforced |
| A9 | Whoever hosts the web app | ship a backdoored version? **Yes — the core weakness of web apps** | See below |
| A10 | Compromised OS, browser or extension | anything? **Yes** | Out of scope for any app. Use a clean browser profile without extensions |
| A11 | Browser vendor background services | learn Murmur content? **No**, but the *browser* itself may contact its vendor when internet exists | Murmur makes zero requests after install (tested). For maximum privacy keep mobile data off — the app doesn't need it |

## The web-delivery problem (A9), stated plainly

A native app is signed once and reviewed by a store; a web app is re-downloadable by design.
Whoever controls the origin that served Murmur could publish modified JavaScript. Mitigations:

- **Self-host.** Deploy from your own GitHub repo; you control what's published.
- **Service worker pinning.** After install, the cached copy is used. A new build installs only as a
  new cache and activates after all Murmur tabs close.
- **Integrity at install.** The service worker verifies each file's SHA-256 against the build manifest
  and refuses to install on mismatch (protects against corrupted/partial CDN responses — not against
  an attacker who also changes `sw.js`).
- **Build fingerprint.** Settings shows a fingerprint of all files. Two people comparing fingerprints
  confirm they run identical code; it changes on any update.
- **Host injection is refused, loudly.** Some hosts rewrite HTML (Netlify's free-plan badge adds a
  same-origin `<script>` — which `script-src 'self'` and our Trusted Types policy *cannot* tell apart
  from Murmur's own code). The integrity check catches the altered `index.html`, the install fails, and
  the service worker posts `murmur-offline-error` so the app shows "Offline mode is OFF: the website
  hosting Murmur altered ./index.html". Tested in `test/e2e/run.mjs` via `serve.mjs --imitate-host-injection`.
  Residual risk: while *online and uninstalled*, the injected script still runs. Use a host that
  serves files byte-for-byte (GitHub Pages, Cloudflare Pages).
- **Updates are announced, never silent.** A new build downloads in the background and must pass the
  same per-file integrity check before it can even wait. Murmur then shows "Restart to update" with the
  *new* fingerprint; the running code changes only when the person taps it (or closes every Murmur
  window). Before this existed, phones kept running an old build for days with no hint — which is how a
  stale copy with an outdated CSP made the relay look "unreachable". The tap does not add trust (whoever
  controls the host still controls `sw.js`); it adds *visibility*: you can compare the new fingerprint
  with a friend's before restarting. Tested in `test/e2e/run.mjs` ("updates: …").
- **No dependencies, no build step** — the deployed files equal the audited source.

If your adversary can compromise your hosting, a native app (or a pinned, locally-sideloaded copy)
is the better choice.


## Internet mode (relay) — added threats

| Adversary | Can | Cannot |
|---|---|---|
| **Relay operator / Cloudflare** | See IP addresses, when you're online, your inbox address, envelope sizes (padded) and timing. Drop, delay or reorder envelopes. Refuse service. | Read messages, names or files. Forge or inject messages (AES-GCM, with the AD bound to both identities). Replay them (ratchet counters and single-use skipped keys). Read a mailbox without its secret. |
| **Network attacker** (no internet mode) | Everything the relay operator can, if TLS is broken | Same as the relay operator |
| **Whoever relays the invite link** (SMS, WhatsApp…) | Swap the invite for their own and become "Alice" to Bob | Stay hidden if Bob compares safety numbers on a call. Remote contacts are labelled **not verified** until he does. |
| **Someone who gets hold of a used invite** | Nothing. The prekey was deleted on first use, and Alice's app drops the join. | — |
| **Someone who gets hold of an unused invite** (posted publicly) | Join first | Send links or files that open without Alice's approval. They arrive as a **request**, with links and files locked until she taps Accept. |
| **Stolen, unlocked phone later** | Read messages in the vault (if history is on) | Decrypt past relay traffic captured earlier (forward secrecy) |

Metadata is the honest limit. A relay can't hide **that** two devices exchange
messages, or when. Rotating routing tags and padding reduce what can be
inferred, but only a mix network or Tor could hide it. That isn't available
to a web app.

## Scam protection (safety.js) — scope and limits
- **Catches:**
  - links that run code (`javascript:` and similar)
  - lookalike letters from other alphabets and digit swaps (`paypa1`)
  - brand names on domains that don't belong to the brand
  - `user@host` tricks, raw IP addresses, shorteners, `.zip`/`.mov` domains
  - programs disguised as photos (checked by content, not name), double extensions, hidden right-to-left characters in file names
  - Office files with macros
  - names that imitate an existing contact
- **Doesn't catch:** a brand-new phishing site with an ordinary name, or social engineering in plain text. That's why links are **never one-tap**: the real destination is always shown first, with a reminder never to type passwords after following a link.
- **No cloud lookups (e.g. Safe Browsing).** They would tell a third party what people share.

## Location, SOS, groups and media — added threats

- **Photos leaking where you live.** This is handled: EXIF GPS, camera serials and comments are stripped from JPEG/PNG/WebP, and video metadata is zeroed. It's tested on real files, and the image data stays byte-identical. What it **doesn't** cover: what's *visible* in the picture (street signs, landmarks), and file types other than JPEG/PNG/WebP/MP4/MOV/HEIC, which are sent unchanged. HEIC is converted on the device: this path is implemented but hasn't been verified on a real iPhone. iPhones usually hand Safari a JPEG anyway.
- **Location messages** are as private as any message: end-to-end encrypted. Live sharing stops on its own and stops on lock. The "Map" button warns first, because opening a map app tells that map company where the person is.
- **SOS** reaches only your Murmur contacts, and only when a path exists: nearby, or relay plus internet. Otherwise it's queued. **It can't contact emergency services and must not be relied on as the only lifeline.** The app says so on the SOS screen. A "request" contact (a stranger who used your invite) can't trigger alarms.
- **Groups.** Each member's copy is protected by their own 1:1 link, so there's no group key to steal.
  - The creator is trusted for: the member list, and the names of members you don't know.
  - Forwarded messages (labelled "(via group)") are only as authentic as the creator is honest. A malicious creator could make up such a message. Messages from people who are your own verified contacts can't be faked.
  - Removing a member stops *future* messages to them. It can't erase what they already received.
- **Host/CDN rewriting pages.** Cloudflare Web Analytics, or a free-plan badge, can be injected at the edge. Defences:
  1. Strict CSP blocks the injected script from running.
  2. The service worker refuses an altered copy, so offline mode stays off and the user is warned.
  3. `Cache-Control: no-transform` asks the CDN not to rewrite pages.
  4. `tools/site-check.mjs` proves the live site matches the build byte for byte.

## Duress passcode — what it hides and what it can't

**How it works.** Storage holds two vault slots on every install. Slot A is your real vault.
Slot B is either your decoy or, if you never set one up, a placeholder locked with a random
passphrase that was thrown away. Unlocking always derives both keys (equal work for real,
duress and wrong passphrases). Real passphrase → slot A; duress passcode → slot B; anything
else → one wrong attempt (shared counter; past the limit both slots are erased). Using the
duress passcode never counts as a wrong attempt.

**Hidden from someone looking at the screen:** which passcode you typed (same screens, same
name, same timing); that a duress passcode exists (the decoy's own Settings shows it *off*);
that the real chats were erased, if you chose that option (no message, no toast).

**Hidden from someone inspecting raw storage:** whether a decoy is set up, and whether the
erase option is on. Both cases produce the same record names (names are plaintext, so the
erase flag lives *inside* the decoy's encrypted settings; a test found and fixed an earlier
version that leaked it as a record name). Tested in `test/unit/duress.test.mjs`.

**Not hidden:**
- That Murmur *has* this feature. Every install has two slots, and this document says so.
  Someone who knows can demand "the other passcode". Only the erase option defeats that,
  because after one use there is nothing left to reveal.
- A copy of the storage taken *before* you unlock. If the erase option is off, the real vault
  is still in that copy, protected only by your passphrase's strength.
- Contacts and the relay. Your real contacts' messages keep arriving at your real relay inbox,
  where they wait unread. If the erase option is on, they expire there after 30 days.
- Size. A real vault full of history is larger than a fresh decoy. Fill the decoy with ordinary
  chats so it looks lived in.

**Safety rails:** only the real vault can set or replace the duress passcode. Inside the decoy
the same screen appears and "succeeds", but it can't touch slot A. The duress passcode must
differ from the real passphrase, and changing either passphrase to match the other is refused.

## Status, chat looks, theme — added threats

| Threat | Outcome | Why |
|---|---|---|
| The relay (or anyone) collects everyone's statuses | **No** | A status is sent end-to-end encrypted to each person in your audience, like a message. There is no status server; the relay carries only padded ciphertext |
| Someone outside your audience sees your status | **No** | It is never sent to them — not hidden in the app, absent from their phone. Proven in the e2e test (*only Bob* → Carol's phone has nothing) |
| A status stays forever | **Not on any honest phone** | Every phone deletes it 24 h after posting and refuses one dated in the future. A recipient can still screenshot it — no app can stop that |
| A contact floods you with statuses | **Capped** | 30 live statuses per person; strangers (unaccepted) can't send any |
| "Seen by" reveals that you looked | **Only if your read receipts are on** for them — and then you see theirs too (reciprocal) |
| Re-sending reveals more to the relay | **A little** | An unconfirmed status is re-sent at most every 5 minutes, only while your Murmur is open and only until it's confirmed or 24 h pass. The relay sees a few more padded ciphertext envelopes — never which is a status. Confirmations (`status-got`) are ordinary encrypted messages |
| A booby-trapped "photo" status | **Dropped** | The bytes must be a real image (content check), or the status is discarded |
| Your wallpaper photo leaks | **No** | Downscaled and re-drawn (no location/camera data), stored encrypted in the vault, shown via a local blob: URL, never sent |
| The theme reveals the duress (decoy) vault | **No** | The theme is stored per device, not per vault, on purpose: the lock screen looks the same whichever vault was used last |

## Replies, forwards, read receipts — added threats

| Threat | Outcome | Why |
|---|---|---|
| A contact fakes a quote of *your* message ("you said: I owe you $500") | **No** | If your phone has the quoted message, the quote is built from **your** copy, not their preview. They can only quote an id you don't have, which shows their text — the same as them simply typing it |
| A quote reveals who wrote the original to someone new | **No new information** | A reply goes to the same chat the original was in, whose members already saw it |
| A forward leaks who it originally came from | **No** | A forwarded message is a fresh message with only `fw` (a hop count) — no sender, no original id, no quote |
| Read receipts tell people when you're active | **Yes, if on** — that is what they are | Off globally or per contact. Reciprocal (off = you don't see theirs either). A message read with receipts off stays "read-sent" locally, so switching them on later doesn't reveal past reading. The relay sees one more small padded envelope |
| A stranger (unaccepted invite-link contact) learns you read their message | **No** | Receipts are never sent to an unaccepted contact |

## Calls, profiles, edits — added threats

| Threat | Outcome | Why |
|---|---|---|
| Relay or TURN operator listens to a call | **No** | Media is DTLS-SRTP between the phones; the DTLS fingerprints travel inside the ratchet-authenticated chat, so a middlebox can't substitute its own keys. TURN only forwards encrypted packets |
| The person you call learns your IP address | **Not with "Hide my IP"** (default) | Internet calls use `iceTransportPolicy: 'relay'`: both phones talk only to Cloudflare TURN. If TURN is unavailable, Murmur asks first. Nearby calls are direct by design (same Wi-Fi) |
| Cloudflare (TURN/STUN) learns who calls whom | **Partly** | It sees both phones' IP addresses, call times and data volume — not content, not names. Same trust boundary as the relay mailbox (A11-style metadata) |
| A stranger rings you repeatedly | **No** | Calls from unaccepted invite-link contacts, blocked contacts, or disabled kinds are refused **by your phone** whatever their app shows |
| Someone abuses our TURN endpoint to get free bandwidth | **Limited** | Origin allow-list, 1-hour credentials, 20 requests/min/IP; the long-term key stays a Worker secret. A determined attacker can still script requests from many IPs — watch Cloudflare's Realtime usage page |
| A contact rewrites or deletes *your* messages on your phone | **No** | Edits/deletes are accepted only for messages *you received from that author*, only inside the time windows (15 min / 1 h + 5 min skew); a group admin can't change other members' messages |
| "Delete for everyone" really erases | **Only on phones that follow the protocol** | A modified app, a screenshot, or a phone that was offline past the window keeps it. Same as every messenger |
| Profile photo carries location | **No** | Re-drawn to 256×256 on a canvas (no metadata survives); receivers accept only small real JPEGs |
| Username as a secret | **It isn't one** | It's shown to contacts and only adds a typing step. It is stored as a salted hash (or in clear if you tick "remember"). The passphrase is the protection |

**Calls can't ring a closed app.** Without a push service (which would mean Apple/Google learn
who contacts you), an incoming call only rings while Murmur is open on that phone.

## Backups, online login and moving phones

| Threat | Outcome | Why |
|---|---|---|
| Someone gets your **backup file** | Needs your passphrase | Sealed with AES-256-GCM under PBKDF2(passphrase, 600k); inside are the vault's records, themselves still encrypted. Not even record names are visible. Guessing is offline — a strong passphrase is the protection |
| The relay (or whoever breaks into it) and your **online backup** | Needs your username, passphrase **and** security PIN | The mailbox address derives from PBKDF2(passphrase, salt = H(username)); the key also mixes in a token from your PIN. The relay can't tell whose it is and stores only a hash of the PIN token. Murmur still refuses a passphrase scoring under 65 bits, and keeps online backup **opt-in** (it bends the "nothing in the cloud" rule). It expires 30 days after the last refresh (daily while you use Murmur) |
| Someone learns your username **and** passphrase (phishing, shoulder-surfing) | **Still can't get your backup** | The relay asks for your security PIN before sending a single byte, and counts wrong PINs per backup: 4 tries, then waits of 1 min → 24 h (≈ 1,370 years on average for a 6-digit PIN). It never wipes — so they can't destroy your backup by guessing either. They do learn that a backup exists. Change your passphrase |
| Someone uses the relay to guess passphrases fast | **Slowed** | Each guess costs 600k PBKDF2 rounds on *their* machine, and the relay limits mailbox opens per IP (300/min) |
| Someone pretends to be a friend (same name, similar **@username**, or renames themselves later) | **Flagged until you verify** | Usernames aren't unique and names prove nothing — only the safety number does. Unverified contacts carry a banner saying so; names and @usernames that imitate an existing contact are flagged — rechecked whenever their profile changes; and a message from an unverified contact that asks for money, gift cards, crypto, bank details, a code or a password gets a "check first" note under it |
| Someone types your **username** and wrong passwords on *their* device | Nothing happens to you | There is no server login. Username + password unlock the vault stored *on that phone*; on any other device there is no vault, so nothing to lock out or erase. The lockout timer and the optional erase only count attempts on the phone that holds your vault. The online backup's address is derived from username **and** passphrase, so a wrong guess finds nothing (not even that a backup exists), and every guess costs 600k PBKDF2 rounds against a ≥ 65-bit passphrase. Only the PIN step has a lockout — on the relay, per backup |
| Someone sees your **move code** | Still needs your passphrase | The code opens the sealed package; the vault inside still needs the passphrase. The code is single-use and the old phone erases itself once the new one confirms |
| A restored phone uses an **old** ratchet state | Handled | After a file/online restore, every contact gets a renewal invite signed by your identity key; their phone accepts it only from that key (never creates contacts, refuses replays) and the link is re-keyed. Messages you write meanwhile wait, encrypted at rest. Messages that reached the old phone after the backup aren't in it |
| Someone renews a link pretending to be your contact | **No** | Renewal invites must be signed by the identity key already stored for that contact (tested with a forged one) |
| The duress decoy leaks via a backup | **No** | A backup contains only the vault that is open; the other slot is never included |
| A nearby link dies silently (phone walks away) | Messages still arrive | Anything sent nearby and not confirmed within 5 s is re-sent via the relay; duplicates are dropped by id (one SOS alarm, not two) |

| Someone logs in to your account on another phone (knows username + passphrase, online backup on) | **You see it** | Settings → *Devices* lists every phone that used the account in 30 days. The newest log-in becomes the active phone; yours stops receiving and shows *"active on another phone"* with that phone's name and when — instead of silently losing messages. Take it back, sign it out, change your passphrase |
| An old copy of your account deletes the new phone's messages | **No** | Before discarding a message it can't decrypt, a copy checks the device list (fresh, started after the message arrived) and leaves the message on the relay if the account moved |
| A phone with a wrong clock takes over the account | **No** | Device rows are ordered by the relay's arrival order, not phone clocks |
| The relay learns your devices | **No** | The device list is a separate sealed mailbox (AES-256-GCM, key derived from your inbox secret): the relay sees sizes and timing, not names or ids, and can't link it to your inbox |

## Nearby re-link (no codes) — added threats

| Threat | Outcome | Why |
|---|---|---|
| A stranger on the same Wi-Fi learns who is there | **No** | Nothing is announced on the network. The offer travels end-to-end encrypted through the relay; ICE checks go only to the addresses inside it |
| A far-away contact learns your public IP address | **No** | Only local-network candidates are sent, and only local ones are accepted (`isLocalAddress`). This matters because Chrome exposes real addresses — including a phone's public IPv6 — once camera permission is granted, which Murmur has for QR scanning |
| The relay (or its operator) forges or swaps an offer | **No** | Offers ride the Double Ratchet. A swapped SDP would still fail the §4 handshake, which signs both identity keys and both DTLS fingerprints |
| An old offer is replayed later | **No effect** | `exp` (60 s + 2 min clock allowance), ratchet replay protection, and a stale offer's ICE checks find nobody |
| Re-link is used to look "verified" | **No** | Only pairing by codes in person sets `verified`; re-link leaves it as it was |
| Re-link attempts drain the battery or spam the relay | **Bounded** | Only contacts nearby in the last 12 h, one try in flight, ≥ 2 min after a failure, one follow-up at most; nothing runs while Murmur is off-screen |
| The contact learns your local Wi-Fi address | **Yes, by design** | The same address they see whenever you chat nearby. It reveals nothing beyond your local network |

## Known limitations (by design)

- **Sign-out is honoured by Murmur, not enforced by a server.** A copy of your account made with your passphrase holds your identity key; a modified app could ignore a sign-out. You still *see* every take-over in Devices. Truly locking such a copy out would need a new identity key (and contacts re-verifying) — not built.
- **Scam detection is a nudge, not a filter.** The money/code check uses word patterns (English, ₦/$/£/€); a scammer can phrase around it. The real protection is verifying safety numbers.
- **A security PIN you forget** can be changed on any device where you're still signed in. If you've lost every device *and* forgotten the PIN, the online backup can't be opened — by design.
- **One active phone at a time.** Murmur has no linked-devices protocol (each device with its own keys, messages encrypted to all of them). Logging in elsewhere moves the account.
- **Proximity required**: both devices on the same LAN at the same time. No store-and-forward, no mesh.
- **Networks with client isolation** (hotels, many cafés) block device-to-device traffic.
- **mDNS dependence**: browsers hide local IPs behind random `*.local` names; a network that blocks
  multicast DNS prevents those from resolving.
- **No group chats**: 1:1 sessions only (several can be open at once).
- **PBKDF2 isn't memory-hard**: it's what every browser offers natively. Prefer passphrases of 4+ random words.
- **No independent audit**. The primitives are standard; the composition (PROTOCOL.md) is ours.

## STRIDE summary

| | Threat | Primary control |
|---|---|---|
| **S**poofing | fake contact | identity keys from in-person QR, pinning, same-name warning, safety numbers |
| **T**ampering | altered codes/frames | ECDSA on codes, AES-GCM with header AAD, transcript signatures |
| **R**epudiation | — | messages are authenticated with shared symmetric keys, not signed, so a transcript doesn't prove who wrote a given message. (The handshake signatures *do* prove two identities held a session.) |
| **I**nformation disclosure | traffic, storage | DTLS + E2E, padding, encrypted vault, history off by default |
| **D**enial of service | flood, oversize | size limits, strict sequencing, session kill on anomaly |
| **E**levation of privilege | script injection | CSP `default-src 'none'`, Trusted Types, no HTML string APIs |
