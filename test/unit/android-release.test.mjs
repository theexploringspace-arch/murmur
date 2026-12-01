// The Play Store build: right version, nothing debuggable, no key or password anywhere in the repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const gradle = read('android/app/build.gradle');
const pkg = JSON.parse(read('package.json'));

test('version: what people see matches Murmur\'s own version; the upload number is a positive integer', () => {
  assert.equal(gradle.match(/versionName "([^"]+)"/)[1], pkg.version, 'Help & about and the Play Store show the same version');
  const code = Number(gradle.match(/versionCode (\d+)/)[1]);
  assert.ok(Number.isInteger(code) && code >= 1);
});

test('release builds are not debuggable, and the app never forces web debugging on', () => {
  // A debuggable release would let anyone with a USB cable read the vault's memory via DevTools.
  assert.doesNotMatch(gradle, /debuggable\s*(=\s*)?true/);
  assert.doesNotMatch(read('android/app/src/main/AndroidManifest.xml'), /android:debuggable="true"/);
  const cap = JSON.parse(read('capacitor.config.json'));
  assert.notEqual(cap.android?.webContentsDebuggingEnabled, true, 'Capacitor turns it on for debug builds only');
  assert.doesNotMatch(read('android/app/src/main/AndroidManifest.xml'), /usesCleartextTraffic="true"/);
});

test('no signing key or password lives in the project', () => {
  for (const f of ['android/app/build.gradle', 'android/build.gradle', 'android/gradle.properties', 'android/variables.gradle']) {
    let s = ''; try { s = read(f); } catch { continue; }
    assert.doesNotMatch(s, /storePassword|keyPassword|signingConfigs\s*\{[\s\S]*storeFile/, `${f}: signing belongs in Android Studio's wizard, not in files`);
  }
  const ignore = read('.gitignore');
  for (const pat of ['*.jks', '*.keystore', '*.p12', '*.aab', '*.apk', 'keystore.properties']) assert.ok(ignore.split('\n').includes(pat), `.gitignore: ${pat}`);
  // And none is tracked (only when this is a git checkout).
  let tracked = '';
  try { tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return; }
  assert.deepEqual(tracked.split('\n').filter((f) => /\.(jks|keystore|p12|aab|apk)$|keystore\.properties$/.test(f)), []);
});
