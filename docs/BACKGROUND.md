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

## Recommendation

Prototype the renderer question first (it decides whether *any* FGS works). If it passes, ship option 2:
smallest policy footprint, covers the common case, and needs no new dangerous permissions. Re-evaluate
option 3 only with evidence that people stay away longer than 3 minutes during nearby chats.

Sources: developer.android.com — Foreground service types; source.android.com — Cached apps freezer;
Google Play Console Help — Foreground service requirements for Android 14.
