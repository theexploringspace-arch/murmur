// Murmur's Android icon and launch screen (tools/android-icons.py): Murmur's own art everywhere,
// none of Capacitor's placeholders left to override it, and resources Android's compiler accepts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const res = join(root, 'android', 'app', 'src', 'main', 'res');
const read = (p) => readFileSync(join(res, p), 'utf8');
const svg = readFileSync(join(root, 'src', 'icons', 'icon.svg'), 'utf8');
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)).map((x) => join(f, x)) : [f]));

test('the adaptive icon is Murmur\'s vector shield, with a themed (monochrome) version', () => {
  for (const name of ['ic_launcher', 'ic_launcher_round']) {
    const x = read(`mipmap-anydpi-v26/${name}.xml`);
    assert.match(x, /<foreground android:drawable="@drawable\/ic_launcher_foreground"\/>/);
    assert.match(x, /<monochrome android:drawable="@drawable\/ic_launcher_monochrome"\/>/);
    assert.match(x, /<background android:drawable="@color\/ic_launcher_background"\/>/);
  }
  const fg = read('drawable/ic_launcher_foreground.xml');
  for (const d of svg.matchAll(/<path d="([^"]+)"/g)) assert.ok(fg.includes(`android:pathData="${d[1]}"`), `icon.svg path in the vector: ${d[1]}`);
  const teal = svg.match(/stroke="(#[0-9a-f]{6})"/i)[1].toUpperCase();
  assert.ok(fg.includes(`android:strokeColor="${teal}"`), 'same teal as icon.svg');
  assert.match(read('values/ic_launcher_background.xml'), new RegExp(svg.match(/<rect[^>]*fill="(#[0-9a-f]{6})"/i)[1], 'i'));
});

test('the shield fits Android\'s safe zone (launchers may crop the icon to a 66dp circle)', () => {
  const fg = read('drawable/ic_launcher_foreground.xml');
  const s = Number(fg.match(/scaleX="([\d.]+)"/)[1]), t = Number(fg.match(/translateX="([\d.]+)"/)[1]);
  // The stroked shield spans 101..411 × 61..451 in icon.svg's 512 space; its widest corners included.
  const pts = [[101, 113], [411, 113], [256, 61], [256, 451], [101, 238], [411, 238]];
  for (const [x, y] of pts) {
    const dx = x * s + t - 54, dy = y * s + t - 54;
    assert.ok(Math.hypot(dx, dy) <= 33, `point ${x},${y} is ${Math.hypot(dx, dy).toFixed(1)}dp from the centre`);
  }
});

test('none of Capacitor\'s placeholder art is left to override Murmur\'s', () => {
  // drawable-v24 would win over drawable/ on every phone Murmur supports (API 24+).
  assert.equal(existsSync(join(res, 'drawable-v24', 'ic_launcher_foreground.xml')), false);
  const files = walk(res);
  assert.deepEqual(files.filter((f) => /splash\.png$/.test(f)), [], 'a splash.png would replace splash.xml at its density');
  assert.deepEqual(files.filter((f) => /ic_launcher_foreground\.png$/.test(f)), []);
  for (const d of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) for (const n of ['ic_launcher', 'ic_launcher_round']) {
    assert.ok(existsSync(join(res, `mipmap-${d}`, `${n}.png`)), `Android 7 icon ${d}/${n}`);
  }
});

test('launch screen: Murmur\'s background and shield on every Android version', () => {
  const styles = read('values/styles.xml');
  const launch = styles.slice(styles.indexOf('name="AppTheme.NoActionBarLaunch"'));
  assert.match(launch, /windowSplashScreenBackground">@color\/splash_background</);
  assert.match(launch, /windowSplashScreenAnimatedIcon">@drawable\/ic_launcher_foreground</);
  assert.match(launch, /postSplashScreenTheme">@style\/AppTheme.NoActionBar</);
  assert.match(launch, /android:background">@drawable\/splash</);
  assert.match(read('drawable/splash.xml'), /@color\/splash_background[\s\S]*@drawable\/ic_launcher_foreground/);
  const bg = readFileSync(join(root, 'src', 'css', 'app.css'), 'utf8').match(/--bg:\s*(#[0-9a-f]{6})/i)[1];
  assert.match(read('values/murmur_colors.xml'), new RegExp(`"splash_background">${bg}<`, 'i'), 'the app\'s own background');
});

test('every resource XML is something Android\'s compiler accepts (no "--" inside comments)', () => {
  // A "--" inside <!-- --> is invalid XML, and aapt2 fails the whole build on it.
  for (const f of walk(res).filter((x) => x.endsWith('.xml'))) {
    for (const c of read(f).matchAll(/<!--([\s\S]*?)-->/g)) assert.ok(!c[1].includes('--'), `${f}: "--" in a comment`);
  }
});
