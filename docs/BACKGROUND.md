# Nearby chats while Murmur is in the background — options and decision record

Status: **proposal, awaiting decision** (no code yet). Written 2026-11-29 after testing on a
TECNO KL7 (Android 14).

## What happens today

A nearby chat is a direct WebRTC link between two phones. Murmur sends no heartbeat of its own; the link
closes only when WebRTC's consent checks (RFC 7675) get no answer for about 30 seconds.

Android 14 **freezes** an app shortly after it leaves the screen: processes in the cached state are
frozen 10 seconds after entering it (source.android.com, "Cached apps freezer"). A frozen Murmur can't
answer those checks, so the link drops ~40 s after you switch away (open a link, answer a text…).
Seen on the Tecno: the link dropped after opening a link in a Custom Tab. (The 10 s / 60 s comparison
was not run yet; the `adb` check below confirms or rules out freezing directly.)

Since 2026-11-29 the damage is limited: with internet mode, messages fall back to the relay ("via
internet") and the relay connection recovers within seconds. **Without internet** (Murmur's core
promise), a dropped nearby link needs a fresh code exchange.

Confirm the cause on a device (read-only):

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" shell dumpsys activity | Select-String -Pattern "Apps frozen:" -Context 0,20
```
Run it with Murmur in the background for ~30 s: `com.princeisgenius.murmur` should be listed.

## The only real fix: a foreground service while a nearby chat is open

A foreground service (FGS) keeps the app out of the cached state, so it isn't frozen. It always shows a
notification. Since Android 14 every FGS needs a declared **type**, and Google Play requires a
declaration in Play Console (description, user impact, and a **video** showing how the user triggers it).

| Type | Fits Murmur? | Requirements | Risk |
|---|---|---|---|
| `shortService` | **Yes, for short absences** — "quickly finish critical work that cannot be interrupted" | No type permission; runs **about 3 minutes**; can be extended while visible | Lowest. Covers the common case (open a link, reply to someone, come back) |
| `connectedDevice` | Arguable — "interactions with external devices that require … network connection" | `FOREGROUND_SERVICE_CONNECTED_DEVICE` + e.g. `CHANGE_NETWORK_STATE` | Medium: reviewers expect accessories (Bluetooth/USB), not another phone |
| `remoteMessaging` | Weak — meant for continuity "when they switch devices" | `FOREGROUND_SERVICE_REMOTE_MESSAGING` | Medium: wrong purpose, likely rejected |
| `specialUse` | Possible — free-form justification reviewed by Google | `FOREGROUND_SERVICE_SPECIAL_USE` + a manifest explanation | Medium–high: case-by-case review |
| `dataSync` | No — data upload/download, backups | — | Wrong purpose |

## Unknown to settle with a prototype BEFORE building

The WebRTC link lives in the **WebView's renderer process**, not in Murmur's own process. Chromium can
lower a hidden WebView's renderer priority, so an FGS on Murmur's process may **not** keep the renderer
from being frozen. A 1-day prototype must prove it: FGS on, Home for 2 minutes, link still up?
If not, the WebView's renderer priority policy must be set too, and tested again.

## Prototype (built and measured — NOT in `main`)

The code lives only on a local experiment branch, delivered as `murmur-keepalive-proto.patch`;
it was kept out of the release because it does not help on the phone it was built for (see Findings).

What it adds, all marked `PROTOTYPE` in the code:

| Piece | File | Job |
|---|---|---|
| State + decisions | `android/.../KeepAlive.java` | Mode (`off` default / `fgs` / `fgs+renderer`), "is a nearby chat open", a 60-entry event log (event names + times only — never names or content). Plain Java, unit-tested. |
| Page ↔ native | `android/.../NearbyKeepAlivePlugin.java` | `Capacitor.Plugins.NearbyKeepAlive`: `setActive`, `configure`, `status` |
| The service | `android/.../NearbyKeepAliveService.java` | `shortService` FGS, content-free notification "Keeping your nearby chat connected", own 3-minute limit for Android < 14, stops on `onTimeout` |
| Start/stop | `MainActivity.java` | Starts the service in `onPause` (still visible → Android allows it; from the background Android 12+ refuses), stops it in `onResume`; in `fgs+renderer` raises the WebView renderer to `IMPORTANT` and restores the previous policy on return |
| JS hook | `src/js/platform.js` `setNearbyActive`, `src/js/app.js` | Reports nearby chat opened / all closed |
| Manifest | `AndroidManifest.xml` | `FOREGROUND_SERVICE`, `POST_NOTIFICATIONS` (asked only when an experiment mode is switched on), the service (`exported=false`) |

With mode `off` the app behaves exactly as before: nothing starts, nothing is asked.
The mode lives in memory only — if Android kills Murmur, it is back to `off`.

### Protocol

Setup: phone runs this build; laptop runs the web app at `http://localhost:8080`; both on the same Wi-Fi;
pair them nearby. The chat header must read **`nearby · connected`**. Open DevTools for the phone
(`chrome://inspect` → Murmur → inspect) and keep the Console visible.

For each arm, in order `off`, `fgs`, `fgs+renderer`:

1. Console: `await Capacitor.Plugins.NearbyKeepAlive.configure({mode:'off'})` (then `'fgs'`, then
   `'fgs+renderer'`). The first non-off arm asks for notification permission: **Allow**.
2. Confirm the header still reads `nearby · connected`.
3. Press **Home** on the phone (don't swipe Murmur away). Start a 90-second timer.
   - Non-off arms: the "Keeping your nearby chat connected" notification should appear.
   - At ~60 s, on the laptop send `test <arm>`.
4. At 90 s reopen Murmur. Record:
   - header label **immediately** on return: `nearby · connected` = PASS; `via internet`,
     `not connected` or anything else = FAIL;
   - did `test <arm>` arrive, and over which path (if the header said `via internet`, it came by relay);
   - Console: `(await Capacitor.Plugins.NearbyKeepAlive.status()).events` — copy the list.
5. If the link failed, re-pair before the next arm.

The decisive check for *why* (laptop PowerShell, phone on USB). Take one snapshot with Murmur on screen
and one ~40 s after Home, then compare Murmur's lines:

```powershell
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb shell dumpsys activity > "$HOME\Downloads\murmur-deliveries\adb-background.txt"
```
What to look for in the file:
- `use_freezer=` / `Apps frozen:` — Android's own (AOSP) freezer.
- `Proc # …com.princeisgenius.murmur… (fg-service-short)` — the keep-alive service is running.
- Transsion phones (TECNO, Infinix, itel): a `frozenMap:` list from HiOS's own freezer
  (`TranHiber` / `FastFreezer`); `pkgName=com.princeisgenius.murmur type=third frozen=true` means frozen.
The file is UTF-16 (Windows PowerShell 5.1); search it in an editor, or convert it first.

### Results — TECNO Spark 30 Pro (KL7), Android 14, HiOS — 29 Nov & 1 Dec 2026

The link is judged by the phone's header on return (`nearby · connected` = PASS) and by the event log:
on a PASS no `nearby: none` comes before `app: back on screen`.

| # | HiOS "Power Saving Management For Apps" | Android battery | Mode | Murmur frozen at ~40 s (adb) | Result |
|---|---|---|---|---|---|
| 1 | on (factory) | default | off | not measured | FAIL — `via internet` |
| 2 | on | default | fgs | **yes**, while `fg-service-short` ran | FAIL |
| 3 | on | default | fgs+renderer | not measured | FAIL |
| 4 | on | Unrestricted | fgs | **yes**, while `fg-service-short` ran | FAIL |
| 5 | **off** | Unrestricted | fgs | no | **PASS** (98 s away) |
| 6 | **off** | Unrestricted | off | no (`previous`, 46 s in background) | **PASS** (~90 s away) |

### Findings

1. **Android's own freezer is off on this phone** (`use_freezer=false`, `Apps frozen: 0`). The
   Android-14-freezer hypothesis above was wrong for this device.
2. **HiOS ships its own freezer** (`FEATURE_FAST_FREEZER_SUPPORTED=true`, `mFastFreezerEnabled=true`). It
   froze Murmur about 40 s into the background **while Android itself listed Murmur as a running
   foreground service**. A foreground service does not protect an app from it, and neither does the
   standard "Unrestricted" battery setting. A built-in list (`f-white-default`: WhatsApp, Telegram,
   Snapchat, Instagram…) is exempt, which is why those apps keep working.
3. **Frozen → the link drops.** A frozen process can't answer WebRTC's consent checks, so the other side
   gives up; the page only notices when it is thawed (`nearby: none` logged 2–4 s before
   `app: back on screen` in rounds 2 and 3).
4. **The renderer arm changed nothing.** The WebView was already `RENDERER_PRIORITY_IMPORTANT`, not
   waived when hidden (Android's default), so rounds 2 and 3 were the same experiment.
5. **The only switch that worked is global**: HiOS Settings → "Other Power Saving Settings" →
   "Power Saving Management For Apps" → off. This HiOS version has no per-app exemption on that screen.
   With it off, the link survived **with or without** the foreground service (rounds 5 and 6).
6. **Unexplained, separate:** in round 5 the link dropped ~80 s *after* Murmur came back on screen,
   with the phone in the foreground. Not the freezer. Next time, watch the laptop's console too (the
   laptop's Murmur tab was in the background; Edge may have slept it).

### What this means

- **No code inside Murmur can stop HiOS's freezer**, and the foreground service is useless on this
  phone. On stock Android it is still untested, so it is not evidence either way there.
- Exempting Murmur costs the user a **global** battery setting, which is too much to ask as a default.
- So the robust fix is option 4: **nearby chats that reconnect by themselves when both phones are
  awake and on the same network**, with no codes to scan again. That works whatever the phone maker does.
  **Built** as a relay-arranged re-link (no network discovery) — see `docs/NEARBY-RELINK.md` —
  and **confirmed on this TECNO with its freezer on** (1 Dec 2026).
- The prototype (`KeepAlive*`, `NearbyKeepAlive*`, the manifest service and permissions) is **not** in
  `main`, so the app ships without an unused service or notification permission.

## Options

1. **Accept and document.** Relay fallback + fast reconnect (done). Offline-only users re-pair after a
   long absence. Zero policy risk; worst offline experience.
2. **`shortService` while a nearby chat is open and Murmur leaves the screen** — "Keeping your nearby
   chat connected" notification, stops when you return or after ~3 minutes. *(Recommended first step.)*
3. **Long-running FGS (`connectedDevice` or `specialUse`)** for as long as the person keeps a nearby chat
   open. Best experience; battery cost; real Play review risk; needs a clear on/off control.
4. **Reconnect nearby without codes** (phones find each other again on the same Wi-Fi via Android's
   network service discovery). Fixes the root annoyance for offline use, but is new native code and a new
   attack surface (discovery is visible to everyone on the network). Long-term.

## Recommendation (before the prototype — superseded by "What this means" above)

Prototype the renderer question first (it decides whether *any* FGS works). If it passes, ship option 2:
smallest policy footprint, covers the common case, and needs no new dangerous permissions. Re-evaluate
option 3 only with evidence that people stay away longer than 3 minutes during nearby chats.

Sources: developer.android.com — Foreground service types; source.android.com — Cached apps freezer;
Google Play Console Help — Foreground service requirements for Android 14.
