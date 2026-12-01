# Publishing Murmur on Google Play

Status (1 Dec 2026): the app is ready for an **internal testing** release. This file is the
checklist and the answers for Play Console. Facts about Google's rules were checked against Google's
help pages on that date; Google changes them, so re-read the linked pages when you do each step.

## 0. What is already done in the code

| | Where |
|---|---|
| App id `com.princeisgenius.murmur` (permanent once uploaded) | `capacitor.config.json`, `android/app/build.gradle` |
| The app's own origin `https://app.murmur.princeisgenius.com` (permanent: the vault lives there) | `capacitor.config.json` → docs/ANDROID.md |
| Murmur's icon (adaptive + themed + Android 7) and launch screen | `tools/android-icons.py` |
| Version 1.0.0, upload number (`versionCode`) 1 | `android/app/build.gradle` |
| Release builds not debuggable; web debugging off; no Android backup; no cleartext | tests: `android-release`, `app-build`, `android-prepare` |
| No signing key or password in the repository (`.gitignore`, test) | `test/unit/android-release.test.mjs` |
| Privacy policy at **https://murmur.princeisgenius.com/privacy/** — checked against the code | `src/privacy/index.html`, `test/unit/privacy-page.test.mjs` |

## 1. The developer account (your decision, before paying)

- One-time **$25** registration.
- **Personal** account (created after 13 Nov 2023): before a *public* release you must run a
  **closed test with at least 12 testers, opted in for 14 days in a row**. Internal testing does not
  count towards it.
- **Organization** account: exempt from that rule, but needs a registered business (and a D-U-N-S
  number).
- **Privacy of your name:** Google verifies your identity, and some details can be shown on the
  store page depending on account type and whether the app earns money. You keep your real name
  private — read Google's "developer information shown on Google Play" page **before** registering,
  and choose the account type with that in mind. The *developer name* shown can be "Prince Is Genius".
- You also need a **contact email** for the store listing (the privacy policy points people to it).

## 2. The upload key (once, on your PC)

Google signs the app for users ("Play App Signing"); you sign each upload with your **upload key**.
If the upload key is ever lost, Google can reset it — the app id survives — but keep it safe anyway.

1. Android Studio → **Build → Generate Signed App Bundle or APK → Android App Bundle → Next**.
2. **Key store path → Create new…**
   - Path: `C:\Users\princ\Keys\murmur-upload.jks` — **outside** the project folder (and outside any
     synced folder you share).
   - A strong password (store it in your password manager), alias `upload`, validity 25+ years.
   - Name fields: "Prince Is Genius" is enough; you don't have to use your real name.
3. Back up the `.jks` file and its passwords somewhere offline (e.g. an encrypted USB stick).

Never put the `.jks`, its passwords or a `keystore.properties` in the project: `.gitignore` excludes
them and `test/unit/android-release.test.mjs` fails if one is tracked.

## 3. Build the release bundle

The relay must already accept the app's origin (the release that adds
`https://app.murmur.princeisgenius.com` to `relay/wrangler.jsonc` must be live), otherwise internet
mode in the store app gets "403 origin not allowed".

```powershell
cd C:\Users\princ\Projects\murmur
node tools/build.mjs --target app        # production relay — NO --relay flag for a store build
npx cap sync android
```
Then Android Studio → **Build → Generate Signed App Bundle** → your key → **release** → Create.
The wizard shows where it saved the bundle (by default under `android\app\release\`, named
`app-release.aab`); it is never committed (`.gitignore`).

Every later upload: raise `versionCode` in `android/app/build.gradle` by 1 (2, 3, …); raise
`versionName` and `package.json` "version" together when the visible version changes (a test checks
they match).

## 4. Internal testing (first install from the Play Store)

1. Play Console → **Create app**: name *Murmur*, language English, **App**, **Free**; accept the
   declarations.
2. **Test and release → Testing → Internal testing → Create new release** → upload the `.aab`.
   Release name `1.0.0 (1)`; notes: "First internal test".
3. **Testers** tab → create a list with your own Google account → copy the **opt-in link**.
4. On the Tecno, open the opt-in link, accept, install Murmur from the Play Store.
   - The store app has a different signature from the Android Studio build: uninstall the Android
     Studio build first. Your test vault there will be gone — the origin changed anyway (move it
     with *Move to another phone* or restore a backup first if you want to keep it).
5. Check: icon and launch screen, unlock, nearby chat, internet mode (relay), a call, Help & about
   (version 1.0.0; Privacy policy opens the website page).

Internal-test apps don't need the Data safety form yet (Google exempts internal-only apps), but
filling it now saves time later.

## 5. Store listing (draft)

- **Short description** (≤ 80): `Private messages, end-to-end encrypted. Works nearby with no internet.`
- **Full description:**

  > Murmur is a private messenger that keeps your conversations on your phone.
  >
  > • Nearby, no internet needed: on the same Wi-Fi or hotspot, phones talk directly — mobile data can be off. If the link drops, Murmur reconnects by itself.
  > • Far away, through a sealed relay: messages are encrypted on your phone; the relay can't read them and deletes them once delivered (30 days at most).
  > • No phone number, no email: just a username you choose.
  > • Voice and video calls, voice messages, photos and files, location sharing and SOS to your own contacts — all end-to-end encrypted.
  > • Safety numbers to verify contacts in person; warnings for lookalike names and scam-style requests.
  > • Optional encrypted backup, locked with your passphrase and a PIN.
  > • No ads, no analytics, no trackers.
- **Graphics:** the 512 × 512 icon is `src/icons/icon-512.png`; Google also needs a 1024 × 500
  feature graphic and at least 2 phone screenshots (take them on the Tecno).
- **Category:** Communication. **Contact email:** yours (see §1). **Privacy policy:**
  `https://murmur.princeisgenius.com/privacy/`.

## 6. Data safety form (recommended answers — you are responsible for them)

Google's rule: *"User data that is sent off device, but that is unreadable by you or anyone other than
the sender and recipient as a result of end-to-end encryption does not need to be disclosed."*

| Question | Answer | Why |
|---|---|---|
| Does your app collect or share any of the required user data types? | **No** | Messages, files, photos, voice, location and profile only ever leave the phone end-to-end encrypted. Online backup and the device list are encrypted with keys only the user holds. No analytics/SDKs (the website's CSP allows connections only to itself and the relay) |
| Privacy policy | `https://murmur.princeisgenius.com/privacy/` | Required even when nothing is collected |

Things to keep in mind if the app changes: adding push notifications (Firebase), crash reporting,
analytics or any non-encrypted upload would change this answer — update the form and the policy
(the policy test lists the permissions it explains and fails on a new one).

## 7. Other Play Console declarations

- **App access:** no login from us — reviewers create their own passphrase on first start. Say so.
- **Ads:** No.
- **Content rating questionnaire:** a communication app; users can exchange messages and media with
  each other, and can share their location with chosen contacts. No user-generated content is
  public. Answer truthfully; Google assigns the rating from your answers.
- **Target audience:** your decision (Murmur is not designed for young children; choosing 13+ or
  18+ affects other requirements — read Google's Families policy if you consider younger users).
- **Permissions:** camera, microphone, location (only while in use), internet — no sensitive
  declarations needed (no SMS, call log, background location, or foreground service).

## 8. After internal testing

1. **Closed testing** with ≥ 12 testers for 14 continuous days (personal accounts).
2. Apply for **production access** in Play Console; answer its questions about the test.
3. Production release (staged rollout, e.g. 20 %).
