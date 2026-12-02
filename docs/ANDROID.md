# Murmur for Android (Capacitor) — Milestone 1

The Android app is **the same Murmur**: the same files the website serves, inside an Android
WebView, plus three official Capacitor plugins for what a WebView can't do. No rewrite, no
framework, no bundler; the encryption, vault and protocol are untouched.

## How it fits together

```
 src/  ──build.mjs──►  dist/       the website (service worker, _headers)
       └─--target app─► dist-app/  the app's files  ──npx cap sync──►  android/ (APK)
```

| Piece | What it does |
|---|---|
| `src/js/config.js` | `TARGET = 'web'`; `--target app` rewrites it to `'app'`. `PUBLIC_URL` = the website address. |
| `src/js/platform.js` | The only code that knows about the app. Everything else asks it. |
| `tools/build.mjs --target app` | Same files and same CSP as the website; no service worker, no `_headers`. |
| `capacitor.config.json` | App id, app name, `webDir: dist-app`, plugin-call logging off. |
| `tools/android-prepare.mjs` | Run once after `npx cap add android`: backups off, permissions on. |

### Why each change was needed

* **Sharing** — Android's WebView has no `navigator.share`, so the Share buttons would vanish.
  The app uses the **Share** plugin.
* **Saving files** (backups, received photos/documents) — a WebView ignores `<a download>`.
  The app writes a temporary copy into its **private cache** (**Filesystem** plugin, no storage
  permission) and opens the share sheet ("Save to Files", Drive…). Those copies are deleted at
  the next start and on lock. File names come from other people, so `safeFileName()` makes
  sure a name like `../../databases/x` can't escape the share folder (tested).
* **Links** — `window.open` in a WebView goes nowhere useful. The app opens web links in a
  Custom Tab (**Browser** plugin) after Murmur's usual link check; non-web schemes
  (`javascript:`, `intent:`, `file:`) are refused.
* **Invite links** — they were built from the page's own address. In the app that is
  `https://app.murmur.princeisgenius.com/`, which means nothing on a friend's phone; the app uses `PUBLIC_URL`.
* **No service worker** — the app's files are inside the APK and updates come through the
  store, so the web update machinery is switched off (Settings → Help says so).

### How the plugins are reached without a bundler

On Android, Capacitor installs its bridge (`window.Capacitor`) into the page **before** our code
runs, using `WebViewCompat.addDocumentStartJavaScript` when the WebView supports it (current
Android System WebView does). Installed plugins appear on `Capacitor.Plugins` in native builds.
`platform.js` only trusts that object when `TARGET` is `'app'`, so a script on the website can't
switch the website into "app mode".

*Known limit:* on a very old WebView without that feature, Capacitor falls back to splicing an
**inline** script into `index.html`, which Murmur's CSP (`script-src 'self'`) blocks — plugins
would then be missing. We keep the strict CSP; device check 1 below confirms the bridge loads.

### Security choices in `capacitor.config.json`

* No `server.url` — the app never loads its code from a website (whoever controls that site
  would control every native plugin).
* No `allowNavigation` — no other origin gets the bridge.
* `loggingBehavior: "none"` — Capacitor's call logging can include call arguments (file
  names, base64 backup data) in logcat. Turn it on locally only while debugging.
* `webContentsDebuggingEnabled` unset — Capacitor allows `chrome://inspect` in debug builds only.

### What `android-prepare.mjs` changes, and why

* `android:allowBackup="false"` and `data_extraction_rules.xml` excluding everything: by
  default Android copies app data to Google Drive and onto a new phone during setup. Murmur's
  promise is that nothing is stored in anyone's cloud. Moving phones stays Murmur's own job
  (backup file, online login, Move to phone).
* Permissions for existing features, each asked the first time it's used: camera (QR, video
  calls), microphone (voice notes, calls), audio settings (calls), location (share location).
* Camera **not required**, so Google Play doesn't hide Murmur from phones without one.
* It refuses — changing nothing — if the project doesn't look like Capacitor's template.

* `MainActivity` calls `EdgeToEdge.enable(this)`: Murmur draws behind the status and navigation bars
  on every Android version, so they show Murmur's own background in both themes (Android 15+ forces
  this anyway; on 14 and older the system would paint its own grey strip). The status-bar icons follow
  the theme through Capacitor's `SystemBars.setStyle` (`platform.js`).

**Safe areas — lesson learned on the device.** The layout uses only `env(safe-area-inset-*)`.
Capacitor's injected `--safe-area-inset-*` variables report the bar sizes *whether or not* the page
is behind the bars, so adding them double-counts the bar (a large gap under the status bar on the
Tecno). The e2e test now fails if that ever comes back.

Not added yet (later milestones, each needs its own review): notifications, foreground services,
`MANAGE_OWN_CALLS`, `USE_FULL_SCREEN_INTENT`, Firebase.

## The app's own address (origin), and the relay

Inside the app, Murmur's pages live at **`https://app.murmur.princeisgenius.com`**
(`capacitor.config.json` → `server.hostname`, `androidScheme: https`). Decided 1 Dec 2026, before
the first Play Store release, because it is **permanent**: the vault is stored per origin, so
changing it later would leave every user's data behind.

- Why not Capacitor's default `https://localhost`: every Capacitor app in the world has that origin,
  so a relay accepting it accepts all of them. With its own name, the relay's allow-list
  (`ALLOWED_ORIGINS`) names the website and Murmur's app only.
- The name is never served on the internet. The app intercepts it and serves its own files, so it
  must never be a host the app fetches from (website, relay) — a test checks this.
- `https` makes it a secure context (Web Crypto, camera, location) under any name.
- What the origin check protects, honestly: it stops **other websites** from using the relay from a
  visitor's browser (e.g. burning TURN credentials). A native program can send any `Origin` header,
  so it was never what protects messages — end-to-end encryption and mailbox keys do.

`relay/wrangler.jsonc` (production) and `relay/wrangler.staging.jsonc` both list this origin;
`test/unit/relay-config.test.mjs` reads it from `capacitor.config.json` so they can't drift apart.
Changing it again would wipe test installs (the Tecno's test account must be moved or restored once
after this change).

## Staging relay (testing internet features in the app)

`relay/wrangler.staging.jsonc` deploys the SAME relay code as a separate Worker,
`murmur-relay-staging`, at `https://murmur-relay-staging.<your-subdomain>.workers.dev`. It has its own
mailboxes (Durable Objects), no custom domain, no extra version URLs and no TURN secrets (calls fall back
to direct connections only). It accepts `https://app.murmur.princeisgenius.com` (the app) and `http://localhost:8080` (the
website built for staging and served on your PC). Production is untouched; `relay-config.test.mjs` checks
that the two configs share nothing and that production's is unchanged.

Testing pairs: the app built with `--relay <staging URL>` talks to the website built with the same
`--relay` and served by `npm run serve`. The live website uses the live relay, so it can't exchange
internet messages with a staging app. Invite LINKS open the live website, so use **Open an invite** (paste).

## Known limit: nearby chats when Murmur is in the background

Murmur sends no heartbeat of its own; a nearby link closes only when WebRTC's connectivity checks get no
answer for about 30 seconds. Likely cause on the Tecno: Android freezes a backgrounded app, so the phone
stops answering. To be confirmed on the device (background for 10 s vs 60 s). Keeping the link alive needs
a foreground service, which has Google Play policy implications and needs its own review. Until then the
relay is the fallback: with internet mode working, nothing waits forever.

The relay connection itself recovers quickly too (`remote.js`): an attempt that isn't fully up within
10 s is abandoned and retried (on the Tecno one hung for minutes, with no error at all, after a network
change), and coming back to the app proves an "online" socket with a ping (5 s) before trusting it.

## Building on your PC (Windows, PowerShell)

Once, after installing Node 22+, Git and Android Studio (SDK 36), in the `murmur` folder:

```powershell
npm install
npm test
npm run build:app
npx cap add android
npm run android:prepare
npx cap sync android
npx cap open android
```

After changing anything in `src/`: `npm run android:sync`, then press Run in Android Studio.

`npm install` creates `package-lock.json` — commit it (it pins the exact plugin versions).
Commit `android/` too, **except** what `.gitignore` excludes (build output, `local.properties`,
keys, `google-services.json`).

`com.princeisgenius.murmur` becomes permanent the moment an app is uploaded to Google Play.

### "Android resource linking failed … resource drawable/… not found"

Seen once, right after the Play-readiness update moved the icon picture from `res/drawable-v24/`
to `res/drawable/`. The code was fine: Gradle's incremental cache (`android\app\build`) recorded the
old file as deleted and never compiled the new one with the same name. A fresh checkout builds cleanly.
Fix: press ■ Stop in Android Studio, then

```powershell
Remove-Item -Recurse -Force C:\Users\princ\Projects\murmur\android\app\build
```

and Run again (if a file is "being used by another process", close Android Studio first). The folder
holds only build output, which Gradle recreates.

## On-device checks (Tecno, debug build)

Open `chrome://inspect` on the PC with the phone connected to watch the app's console.

1. App opens to the welcome screen; console shows **no** CSP errors and
   `Capacitor.isNativePlatform()` is `true`.
2. Create an account; lock and unlock.
3. Pair with the website on another device by code, on the same Wi-Fi; chat both ways.
4. QR scan: the camera permission prompt appears; scanning works.
5. Voice note: the microphone permission prompt appears; it records and plays.
6. Settings → Backups → backup file: the share sheet opens; save it to Files; restore it in
   the browser on another device.
7. A received photo: Save → share sheet → saves.
8. A link in a chat: Murmur's link check, then a Custom Tab.
9. Share your location: the location prompt appears.
10. Backup is off (`adb` is in the Android SDK `platform-tools` folder): `adb shell dumpsys package com.princeisgenius.murmur | Select-String ALLOW_BACKUP`
    prints **nothing**.
11. Copy invite/code buttons copy to the clipboard.
12. Internet mode — only after the relay decision above.

## Tests

* `test/unit/platform.test.mjs` — website unchanged; app paths on the real `--target app` build
  with a stand-in bridge; file-name escape; base64; cache cleanup.
* `test/unit/app-build.test.mjs` — the app build is the website minus `sw.js`/`_headers`, same
  CSP; `capacitor.config.json` safety settings.
* `test/unit/android-prepare.test.mjs` — on a copy of the template manifest; idempotent; refuses safely.
* e2e "Android app build" — the app's files in Chromium with a stand-in bridge: no service worker,
  website-address invite links, native share/save/links, chats with a website user.
* e2e "devices" — after another device (e.g. the app) takes over, the browser copy comes back
  with the same contacts, chat history and safety number.
