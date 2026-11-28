// tools/android-prepare.mjs on a copy of Capacitor's template manifest: backups off, the permissions
// Murmur's features need, idempotent, and it refuses (changing nothing) when the project looks different.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATE = readFileSync(join(root, 'test/fixtures/capacitor-AndroidManifest.xml'), 'utf8');
// Byte-for-byte the MainActivity.java that `npx cap add android` (Capacitor 8) generated for Murmur.
const ACTIVITY = readFileSync(join(root, 'test/fixtures/capacitor-MainActivity.java'), 'utf8');
const ACT = 'app/src/main/java/com/princeisgenius/murmur/MainActivity.java';
function project(manifest = TEMPLATE, activity = ACTIVITY) {
  const dir = mkdtempSync(join(tmpdir(), 'murmur-android-'));
  mkdirSync(join(dir, 'app/src/main/java/com/princeisgenius/murmur'), { recursive: true });
  writeFileSync(join(dir, 'app/src/main/AndroidManifest.xml'), manifest);
  if (activity !== null) writeFileSync(join(dir, ACT), activity);
  return dir;
}
const activityOf = (dir) => readFileSync(join(dir, ACT), 'utf8');
const run = (dir) => spawnSync(process.execPath, [join(root, 'tools/android-prepare.mjs'), '--dir', dir], { encoding: 'utf8' });
const manifestOf = (dir) => readFileSync(join(dir, 'app/src/main/AndroidManifest.xml'), 'utf8');
const rulesOf = (dir) => readFileSync(join(dir, 'app/src/main/res/xml/data_extraction_rules.xml'), 'utf8');

test('turns Android backup and phone-to-phone copying off', () => {
  const d = project(); const r = run(d);
  assert.equal(r.status, 0, r.stderr);
  const m = manifestOf(d);
  assert.match(m, /android:allowBackup="false"/); assert.doesNotMatch(m, /allowBackup="true"/);
  assert.match(m, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  const rules = rulesOf(d);
  for (const part of ['cloud-backup', 'device-transfer']) {
    const block = rules.slice(rules.indexOf(`<${part}>`), rules.indexOf(`</${part}>`));
    for (const dom of ['root', 'file', 'database', 'sharedpref', 'external']) assert.match(block, new RegExp(`<exclude domain="${dom}" path="\\." />`), `${part} excludes ${dom}`);
    assert.doesNotMatch(block, /<include/);
  }
});

test('adds exactly the permissions the existing features need, camera optional', () => {
  const d = project(); run(d); const m = manifestOf(d);
  for (const p of ['INTERNET', 'CAMERA', 'RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS', 'ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION'])
    assert.equal(m.split(`android:name="android.permission.${p}"`).length, 2, `${p} exactly once`);
  assert.match(m, /<uses-feature android:name="android.hardware.camera" android:required="false" \/>/);
  // Nothing beyond that: no storage, contacts, SMS, phone, background location or notification permissions yet.
  assert.doesNotMatch(m, /STORAGE|CONTACTS|SMS|READ_PHONE|CALL_PHONE|BACKGROUND_LOCATION|POST_NOTIFICATIONS|FOREGROUND_SERVICE|MANAGE_OWN_CALLS|USE_FULL_SCREEN_INTENT/);
  assert.ok(m.indexOf('RECORD_AUDIO') < m.indexOf('</manifest>'));
  assert.ok(m.includes('android:name=".MainActivity"') && m.includes('androidx.core.content.FileProvider'), 'the rest of the template is untouched');
});

test('running it again changes nothing', () => {
  const d = project(); run(d);
  const m1 = manifestOf(d), x1 = rulesOf(d), a1 = activityOf(d);
  const r = run(d);
  assert.equal(r.status, 0); assert.match(r.stdout, /already prepared/);
  assert.equal(manifestOf(d), m1); assert.equal(rulesOf(d), x1); assert.equal(activityOf(d), a1);
});

test('edge-to-edge: the bare MainActivity gains EdgeToEdge.enable after super.onCreate, package kept', () => {
  const d = project(); const r = run(d);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /MainActivity: edge-to-edge/);
  const a = activityOf(d);
  assert.match(a, /^package com\.princeisgenius\.murmur;/);
  assert.match(a, /import androidx\.activity\.EdgeToEdge;/);
  assert.match(a, /public class MainActivity extends BridgeActivity \{/);
  assert.ok(a.indexOf('super.onCreate(savedInstanceState);') < a.indexOf('EdgeToEdge.enable(this);'), 'after the bridge is set up');
  assert.equal(a.split('EdgeToEdge.enable(this)').length, 2, 'exactly once');
});

test('refuses — and changes nothing — when the project is not what it expects', () => {
  const cases = {
    'no project': null,
    'two application tags': TEMPLATE.replace('</manifest>', '<application></application>\n</manifest>'),
    'someone else\'s extraction rules': TEMPLATE.replace('android:allowBackup="true"', 'android:allowBackup="true"\n        android:dataExtractionRules="@xml/theirs"'),
    'a backup-content file': TEMPLATE.replace('android:allowBackup="true"', 'android:allowBackup="true"\n        android:fullBackupContent="@xml/backup"'),
    'camera required': TEMPLATE.replace('</manifest>', '<uses-feature android:name="android.hardware.camera" android:required="true" />\n</manifest>'),
    'no FileProvider': TEMPLATE.replace('androidx.core.content.FileProvider', 'com.example.Other'),
    'a customised MainActivity': [TEMPLATE, ACTIVITY.replace('{}', '{ /* my code */ }')],
    'no MainActivity at all': [TEMPLATE, null],
  };
  for (const [name, c] of Object.entries(cases)) {
    const [manifest, activity] = Array.isArray(c) ? c : [c, ACTIVITY];
    const d = manifest === null ? mkdtempSync(join(tmpdir(), 'murmur-empty-')) : project(manifest, activity);
    const r = run(d);
    assert.equal(r.status, 1, name); assert.match(r.stderr, /android-prepare:/, name);
    if (manifest !== null) {
      assert.equal(manifestOf(d), manifest, `${name}: manifest untouched`);
      if (activity !== null) assert.equal(activityOf(d), activity, `${name}: MainActivity untouched`);
      assert.ok(!existsSync(join(d, 'app/src/main/res/xml/data_extraction_rules.xml')), `${name}: no rules file written`);
    }
  }
});

test('an existing rules file with other content is never overwritten', () => {
  const d = project();
  mkdirSync(join(d, 'app/src/main/res/xml'), { recursive: true });
  writeFileSync(join(d, 'app/src/main/res/xml/data_extraction_rules.xml'), '<data-extraction-rules/>');
  const r = run(d);
  assert.equal(r.status, 1); assert.match(r.stderr, /exists with other content/);
  assert.equal(rulesOf(d), '<data-extraction-rules/>');
  assert.equal(manifestOf(d), TEMPLATE, 'and the manifest is left as it was');
});
