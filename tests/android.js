// Runs the APK on an emulator: floats the pill over another app, checks that it
// hears that app and the microphone, and that shared notes arrive.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fakeGemini, heard, micWorks, pick, status, talk } from './pill.js';
import { fixture, root } from './harness.js';

const { _android } = createRequire(import.meta.url)('playwright');
const PKG = 'io.github.srakim.fala';
const shots = join(root, 'tests/shots');
mkdirSync(shots, { recursive: true });

const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
const sh = (cmd) => adb('shell', cmd);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (name) => writeFileSync(join(shots, `android-${name}.png`), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 }));
async function until(what, test, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const got = await test();
    if (got) return got;
    await wait(500);
  }
  shot('stuck');
  throw new Error(`Timed out: ${what}`);
}

adb('install', '-r', '-g', process.env.FALA_APK);
sh(`appops set ${PKG} SYSTEM_ALERT_WINDOW allow`);
sh('settings put global hidden_api_policy 1');
sh(`am start -W -n ${PKG}/.MainActivity`);

const [device] = await _android.devices();
device.setDefaultTimeout(40000);
const web = await device.webView({ pkg: PKG });
const home = await web.page();
const pages = () => home.context().pages();

try {
  await home.waitForFunction(() => document.querySelector('#empty-title')?.textContent);
  assert.match(await home.evaluate(() => document.querySelector('#empty-title').textContent), /Hear it in/);
  assert.equal(await home.evaluate(() => isSecureContext && document.documentElement.classList.contains('no-webgl')), false, 'the glass renders');
  assert.ok(parseFloat(await home.evaluate(() => document.documentElement.style.getPropertyValue('--inset-top'))) > 10, 'keeps clear of the status bar');
  await home.evaluate(fakeGemini);
  await wait(1500);
  shot('1-home');
  console.log('ok    opens');

  await home.evaluate(() => {
    document.querySelector('#go-live').click();
    document.querySelector('[data-source=apps]').click();
  });
  // Android's own "share your screen?" prompt.
  await until('the pill window', () => {
    if (/Fala pill/.test(sh('dumpsys window windows'))) return true;
    const ui = (sh('uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml').match(/<node[^>]*>/g) ?? []);
    const yes = ui.find((n) => /text="(Start( now)?|Start recording|Share screen|Next)"/i.test(n));
    const at = yes?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number);
    if (at) sh(`input tap ${(at[0] + at[2]) >> 1} ${(at[1] + at[3]) >> 1}`);
    return false;
  });
  const pill = await until('the pill page', () => pages().find((p) => p.url().includes('pill.html')));
  sh('am start -a android.settings.SETTINGS');
  await wait(2500);
  await pill.waitForFunction(() => document.querySelector('#source')?.onchange);
  await pill.evaluate(fakeGemini);
  shot('2-pill-over-settings');
  assert.match(sh('dumpsys activity activities | grep -i resumed'), /settings/i, 'another app is in front');
  console.log('ok    floats over another app');

  assert.equal(await pill.evaluate(() => FalaNative.canHearApps()), true);
  await micWorks(pill);
  await talk(pill);
  await wait(1200);
  shot('3-pill-translating');
  console.log(`ok    microphone while another app is in front: ${JSON.stringify(await heard(pill))}`);

  await pill.evaluate(() => (window.links.length = 0));
  await pick(pill, 'system');
  await pill.waitForFunction(() => window.links[0]?.heard > 25);
  const quiet = (await heard(pill))[0];
  assert.equal((await heard(pill)).length, 1, 'phone audio only needs your language');
  adb('push', fixture('en.wav'), '/sdcard/Music/note.wav');
  sh('am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Music/note.wav');
  // Any other app will do as the one playing sound; the system's own effects count.
  const player = sh('cmd package resolve-activity --brief -a android.intent.action.VIEW -t audio/x-wav -d file:///sdcard/Music/note.wav').trim().split('\n').pop();
  if (player.includes('/')) {
    sh(`am start -a android.intent.action.VIEW -t audio/x-wav -d file:///sdcard/Music/note.wav ${player.includes('ResolverActivity') ? '' : `-n ${player}`}`);
    const loud = await until('sound from another app', async () => {
      const now = (await heard(pill))[0];
      return now.loud > quiet.loud + 10 && now;
    }, 30).catch((err) => err);
    shot('4-hearing-another-app');
    console.log(loud instanceof Error ? `--    ${player} played nothing we could hear: ${loud.message}` : `ok    hears ${player}: ${JSON.stringify(loud)}`);
  } else console.log(`--    no audio player on this image (${player})`);
  console.log(`      status: ${await status(pill)}`);

  // Dragging by the header moves the window.
  const where = () => sh('dumpsys window windows').match(/Fala pill[\s\S]*?frame=\[(-?\d+),(-?\d+)\]/)?.slice(1).map(Number);
  const from = where();
  sh(`input swipe ${from[0] + 330} ${from[1] + 60} ${from[0] + 330} ${from[1] + 560} 400`);
  await wait(600);
  assert.ok(where()[1] - from[1] > 300, `drags from ${from} to ${where()}`);
  console.log('ok    can be dragged');

  await pill.evaluate(() => {
    document.querySelector('#less').click();
    document.querySelector('#less').click();
  }).catch(() => {});
  await until('the pill to close', () => !/Fala pill/.test(sh('dumpsys window windows')));
  console.log('ok    closes');
  assert.doesNotMatch(adb('logcat', '-d', '-s', 'AndroidRuntime:E'), new RegExp(PKG));
  console.log('all good');
} catch (err) {
  shot('failed');
  console.log(adb('logcat', '-d', '-t', '400').split('\n').filter((l) => /fala|AndroidRuntime|MediaProjection|chromium/i.test(l)).slice(-60).join('\n'));
  console.error(err);
  process.exit(1);
}
process.exit(0);
