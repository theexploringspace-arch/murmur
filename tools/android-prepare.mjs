#!/usr/bin/env node
// android-prepare.mjs — run ONCE after `npx cap add android` (re-running changes nothing).
// Adjusts the generated Android project for Murmur's privacy rules and features:
//
//  1. No Android backup of Murmur's data. By default Android copies an app's data to the
//     person's Google Drive and onto a new phone during setup. Murmur promises nothing is
//     stored in anyone's cloud (the vault is encrypted, but the promise is "nothing").
//       • allowBackup="false"                 → no cloud backup / adb backup (Android 11 and older)
//       • dataExtractionRules (excludes all)  → no cloud backup AND no device-to-device copy (Android 12+)
//     Moving to a new phone stays Murmur's own job: backup file, online login or Move to phone.
//  2. The permissions the existing web features need inside the app: camera (QR scanning, video
//     calls), microphone (voice notes, calls), audio routing (calls), location (share location).
//     Android asks the person the first time each is used; nothing is granted silently.
//  3. Camera NOT required, so Google Play doesn't hide Murmur from phones without one.
//
// It refuses to guess: if the manifest doesn't look like Capacitor's template, or already says
// something different, it stops and explains instead of overwriting.
//
//   node tools/android-prepare.mjs              (the android/ folder next to package.json)
//   node tools/android-prepare.mjs --dir PATH   (tests)

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dirArg = process.argv.indexOf('--dir');
const android = dirArg > 0 ? process.argv[dirArg + 1] : join(root, 'android');
const main = join(android, 'app', 'src', 'main');
const manifestPath = join(main, 'AndroidManifest.xml');
const rulesPath = join(main, 'res', 'xml', 'data_extraction_rules.xml');

const PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
];
const DOMAINS = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref'];
const excludes = (pad) => DOMAINS.map((d) => `${pad}<exclude domain="${d}" path="." />`).join('\n');
const RULES = `<?xml version="1.0" encoding="utf-8"?>
<!-- Murmur: nothing leaves this phone through Android backup or phone-to-phone setup.
     Written by tools/android-prepare.mjs. Moving to a new phone is done inside Murmur. -->
<data-extraction-rules>
  <cloud-backup>
${excludes('    ')}
  </cloud-backup>
  <device-transfer>
${excludes('    ')}
  </device-transfer>
</data-extraction-rules>
`;

const fail = (msg) => { console.error(`android-prepare: ${msg}`); process.exit(1); };
if (!existsSync(manifestPath)) fail(`no ${manifestPath}\n  Run "npx cap add android" first (from the murmur folder).`);

let xml = readFileSync(manifestPath, 'utf8');
const before = xml;
const changes = [];

// ---- the <application> tag
const apps = xml.match(/<application\b[^>]*>/g) || [];
if (apps.length !== 1) fail(`expected exactly one <application> tag, found ${apps.length}. Not Capacitor's template — edit by hand (see docs/ANDROID.md).`);
let app = apps[0];
const attr = (name) => app.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const setAttr = (name, value) => {
  const cur = attr(name);
  if (cur === value) return;
  if (cur === undefined) app = app.replace(/<application\b/, `<application\n        ${name}="${value}"`);
  else app = app.replace(`${name}="${cur}"`, `${name}="${value}"`);
  changes.push(`${name}: ${cur ?? '(unset)'} → ${value}`);
};
if (attr('android:allowBackup') !== undefined && !['true', 'false'].includes(attr('android:allowBackup'))) fail(`android:allowBackup is "${attr('android:allowBackup')}" — expected true or false.`);
setAttr('android:allowBackup', 'false');
const dx = attr('android:dataExtractionRules');
if (dx !== undefined && dx !== '@xml/data_extraction_rules') fail(`android:dataExtractionRules already points at ${dx}. Merge Murmur's rules into it by hand (docs/ANDROID.md).`);
setAttr('android:dataExtractionRules', '@xml/data_extraction_rules');
const fb = attr('android:fullBackupContent');
if (fb !== undefined && fb !== 'false') fail(`android:fullBackupContent is set to ${fb}; Murmur needs no backup. Remove it or set it to "false".`);
xml = xml.replace(apps[0], app);

// ---- permissions and features: added just before </manifest>
if ((xml.match(/<\/manifest>/g) || []).length !== 1) fail('expected exactly one </manifest>.');
const has = (p) => new RegExp(`<uses-permission\\s+android:name="${p.replace(/\./g, '\\.')}"`).test(xml);
const add = [];
for (const p of PERMISSIONS) if (!has(p)) { add.push(`    <uses-permission android:name="${p}" />`); changes.push(`permission ${p.split('.').pop()}`); }
const cam = xml.match(/<uses-feature\s+android:name="android\.hardware\.camera"[^>]*>/);
if (cam && !/android:required="false"/.test(cam[0])) fail('android.hardware.camera is declared as required; Murmur works without a camera. Set android:required="false".');
if (!cam) { add.push('    <uses-feature android:name="android.hardware.camera" android:required="false" />'); changes.push('camera not required'); }
if (add.length) xml = xml.replace('</manifest>', `    <!-- Murmur (tools/android-prepare.mjs): asked the first time each feature is used -->\n${add.join('\n')}\n</manifest>`);

// The share sheet needs Capacitor's FileProvider (part of the template) to hand files to other apps.
if (!/androidx\.core\.content\.FileProvider/.test(xml)) fail('no androidx.core.content.FileProvider in the manifest — saving and sharing files would not work. Was the template changed?');

// ---- the extraction rules file
if (existsSync(rulesPath)) {
  if (readFileSync(rulesPath, 'utf8') !== RULES) fail(`${rulesPath} exists with other content. Compare it with RULES in tools/android-prepare.mjs and merge by hand.`);
} else {
  mkdirSync(dirname(rulesPath), { recursive: true });
  writeFileSync(rulesPath, RULES);
  changes.push('res/xml/data_extraction_rules.xml (exclude everything)');
}

if (xml !== before) writeFileSync(manifestPath, xml);
console.log(changes.length ? `android-prepare: changed\n  - ${changes.join('\n  - ')}` : 'android-prepare: already prepared — nothing to change');
