// Runs the APK on an emulator: floats the pill over another app, checks that it
// hears that app and the microphone, and that shared notes arrive.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fakeGemini, heard, listen, micWorks, speakUp, start, status, stop, talk } from './pill.js';
import { fixture, root } from './harness.js';

const { _android } = createRequire(import.meta.url)('playwright');
const PKG = 'io.github.srakim.fala';
const shots = join(root, 'tests/shots');
mkdirSync(shots, { recursive: true });

const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
const sh = (cmd) => adb('shell', cmd);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Pictures are for people to look at, so a failed one doesn't fail the run.
const shot = (name) => {
  try {
    sh('screencap -p /sdcard/shot.png');
    adb('pull', '/sdcard/shot.png', join(shots, `android-${name}.png`));
  } catch (err) {
    console.log(`--    no picture of ${name}: ${err.message.split('\n')[0]}`);
  }
};
// What a person would actually see at a point of the pill, given in dp from the
// top left of its window.
const density = () => Number(sh('wm density').match(/(\d+)\s*$/)[1]) / 160;
const frame = () => sh('dumpsys window windows').match(/Fala pill[\s\S]*? frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/)?.slice(1).map(Number);
function seen(x, y) {
  sh('screencap /sdcard/shot.raw');
  const file = join(shots, 'raw');
  adb('pull', '/sdcard/shot.raw', file);
  const raw = readFileSync(file);
  const [width, height] = [raw.readUInt32LE(0), raw.readUInt32LE(4)];
  const head = raw.length - width * height * 4;
  const [left, top] = frame();
  const d = density();
  const at = head + ((top + Math.round(y * d)) * width + left + Math.round(x * d)) * 4;
  return [...raw.subarray(at, at + 3)];
}
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 45);
const YELLOW = [255, 192, 46];
const RED = [194, 55, 31];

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
// The emulator is slow enough for other apps to be reported as frozen, and that
// popup covers and dims everything.
sh('settings put global hide_error_dialogs 1');
sh(`am start -W -n ${PKG}/.MainActivity`);

const [device] = await _android.devices();
device.setDefaultTimeout(40000);
const web = await device.webView({ pkg: PKG });
const home = await web.page();
const pages = () => home.context().pages();

try {
  await home.waitForFunction(() => document.querySelector('#empty-title')?.textContent);
  assert.match(await home.evaluate(() => document.querySelector('#empty-title').textContent), /Get it in/);
  assert.equal(await home.evaluate(() => isSecureContext && document.documentElement.classList.contains('no-webgl')), false, 'the glass renders');
  assert.ok(parseFloat(await home.evaluate(() => document.documentElement.style.getPropertyValue('--inset-top'))) > 10, 'keeps clear of the status bar');
  await home.evaluate(fakeGemini);
  await wait(1500);
  shot('1-home');
  console.log('ok    opens');

  await home.evaluate(() => document.querySelector('#go-live').click());
  // Android's own "share your screen?" prompt.
  await until('the pill window', () => {
    if (/Fala pill/.test(sh('dumpsys window windows'))) return true;
    const ui = (sh('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml 2>/dev/null; true').match(/<node[^>]*>/g) ?? []);
    const yes = ui.find((n) => /text="(Start( now)?|Start recording|Share screen|Next)"/i.test(n));
    const at = yes?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number);
    if (at) console.log(`      tapping ${yes.match(/text="([^"]*)"/)[1]}`);
    if (at) sh(`input tap ${(at[0] + at[2]) >> 1} ${(at[1] + at[3]) >> 1}`);
    return false;
  });
  const pill = await until('the pill page', () => pages().find((p) => p.url().includes('pill.html')));
  // Not Settings: Android hides every floating window there.
  sh('am start -a android.intent.action.VIEW -d content://contacts/people');
  await wait(2500);
  await pill.waitForFunction(() => document.querySelector('#go')?.onclick);
  await pill.evaluate(fakeGemini);
  shot('2-pill-over-contacts');
  assert.match(sh('dumpsys activity activities | grep -i resumed'), /contacts/i, 'another app is in front');
  const button = seen(22, 14);
  assert.ok(near(button, YELLOW), `the Start button is really on screen (${button})`);
  console.log('ok    floats over another app');

  assert.equal(await pill.evaluate(() => FalaNative.canHearApps()), true);
  await micWorks(pill);
  await talk(pill);
  await wait(1200);
  shot('3-pill-translating');
  assert.ok(near(seen(22, 14), RED), `and turned into Stop (${seen(22, 14)})`);
  console.log(`ok    microphone while another app is in front: ${JSON.stringify(await heard(pill))}`);

  await start(pill, 'system');
  await wait(2500);
  assert.equal((await heard(pill)).length, 0, 'waits while the phone is quiet');
  adb('push', fixture('en.wav'), '/sdcard/Music/note.wav');
  sh('am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Music/note.wav');
  const uri = sh('content query --uri content://media/external/audio/media --projection _id:_display_name').match(/_id=(\d+), _display_name=note\.wav/)?.[1];
  const data = uri ? `content://media/external/audio/media/${uri}` : 'file:///sdcard/Music/note.wav';
  const player = sh(`cmd package query-activities --brief -a android.intent.action.VIEW -t audio/x-wav -d ${data}`).split('\n').map((l) => l.trim()).find((l) => /^[\w.]+\/[\w.$]+$/.test(l) && !l.startsWith(PKG));
  assert.ok(player, 'this image has an app that plays audio');
  const play = () => sh(`am start -a android.intent.action.VIEW -t audio/x-wav -d ${data} -n ${player} --grant-read-uri-permission`);
  const hears = (what) => until(what, async () => (await heard(pill)).find((l) => l.loud > 20), 40);
  play();
  const loud = await hears('sound from another app').catch(async (err) => {
    throw new Error(`${err.message} (${player}) ${JSON.stringify([await heard(pill), await status(pill)])}`);
  });
  await talk(pill);
  await wait(900);
  shot('4-hearing-another-app');
  console.log(`ok    hears ${player}: ${JSON.stringify(loud)}`);

  // Listening with the original muted: Fala has to hear an app nobody else can.
  const volume = () => Number(sh('cmd media_session volume --stream 3 --get').match(/volume is (\d+)/)[1]);
  const normal = volume();
  assert.ok(normal > 0);
  await stop(pill);
  sh('input keyevent KEYCODE_BACK'); // closes the player, so it starts afresh
  await wait(2500);
  await listen(pill);
  await start(pill, 'system');
  await until('the original to be muted', () => volume() === 0);
  play();
  const muted = await hears('a muted app');
  console.log(`ok    still hears it with the speaker muted: ${JSON.stringify(muted)}`);
  await speakUp(pill);
  const voice = await until('Fala to speak on its own channel', () =>
    sh('dumpsys audio').split('\n').find((l) => /USAGE_ALARM/.test(l) && /state:started/.test(l)), 20);
  assert.equal(volume(), 0, 'and only Fala is audible');
  console.log(`ok    speaks over it: ${voice.trim().slice(0, 150)}`);
  await stop(pill);
  await until('the volume to come back', () => volume() === normal);
  console.log(`ok    gives the speaker back (volume ${normal})`);

  await pill.evaluate(() => document.querySelector('#less').click());
  await wait(1200);
  shot('5-small');
  const [l, t, right, bottom] = frame();
  const d = density();
  assert.ok(Math.abs((right - l) / d - 60) < 2 && Math.abs((bottom - t) / d - 60) < 2, `shrinks to a button (${frame()})`);
  // Yellow all the way around its middle, so it's the whole button and not a slice.
  for (const [x, y] of [[30, 12], [12, 30], [48, 30], [30, 48]]) assert.ok(near(seen(x, y), YELLOW), `drawn whole (${x},${y}: ${seen(x, y)})`);
  console.log('ok    shrinks to a round button');
  await pill.evaluate(() => document.querySelector('#orb').click());
  await wait(800);

  // Dragging by the header moves the window.
  const from = frame();
  sh(`input swipe ${from[0] + Math.round(128 * d)} ${from[1] + Math.round(30 * d)} ${from[0] + Math.round(128 * d)} ${from[1] + Math.round(230 * d)} 400`);
  await until('the pill to follow the finger', () => Math.abs(frame()[1] - from[1] - 200 * d) < 12 * d, 20).catch((err) => {
    throw new Error(`${err.message}: from ${from} to ${frame()}`);
  });
  console.log('ok    can be dragged');

  await pill.evaluate(() => document.querySelector('#close').click()).catch(() => {});
  await until('the pill to close', () => !/Fala pill/.test(sh('dumpsys window windows')));
  console.log('ok    closes');
  assert.doesNotMatch(adb('logcat', '-d', '-s', 'AndroidRuntime:E'), new RegExp(PKG));
  console.log('all good');
} catch (err) {
  shot('failed');
  const log = adb('logcat', '-d', '-b', 'all');
  writeFileSync(join(shots, 'android-log.txt'), log);
  console.log('Crashes:\n' + adb('logcat', '-d', '-b', 'crash').split('\n').slice(0, 80).join('\n'));
  console.log('Fala:\n' + log.split('\n').filter((l) => /srakim|\bFala\b|has died|surfaceflinger.*(abort|crash)/i.test(l)).slice(-60).join('\n'));
  console.error(err);
  process.exit(1);
}
process.exit(0);
