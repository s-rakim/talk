// Drives the Windows app. FALA_EXE points it at the packaged one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fakeGemini, heard, micWorks, start, status, stop, talk } from './pill.js';
import { fixture, root } from './harness.js';

const require = createRequire(import.meta.url);
const { _electron } = require('playwright');
const exe = process.env.FALA_EXE;
const shots = join(root, 'tests/shots');
mkdirSync(shots, { recursive: true });

// The fake microphone fakes system sound as well, so real sound gets its own run.
const fakes = ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fixture('en.wav')}`];
const launch = (...args) => _electron.launch({
  executablePath: exe ?? require(join(root, 'desktop/node_modules/electron')),
  args: [...(exe ? [] : [join(root, 'desktop')]), ...args, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
});
const app = await launch(...fakes);
try {
  const home = await app.firstWindow();
  home.setDefaultTimeout(20000);
  await home.getByText('Get it in English').waitFor();
  assert.equal(await home.evaluate(() => isSecureContext), true);
  await home.evaluate(fakeGemini);
  await home.screenshot({ path: join(shots, 'windows-home.png') });

  const opening = app.waitForEvent('window');
  await home.getByRole('button', { name: 'Float', exact: true }).click();
  const pill = await opening;
  pill.setDefaultTimeout(20000);
  const log = [];
  pill.on('console', (m) => log.push(m.text()));
  await pill.waitForFunction(() => document.querySelector('#go')?.onclick);
  const box = () => app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('pill'));
    return { ...w.getBounds(), top: w.isAlwaysOnTop() };
  });
  await pill.waitForTimeout(500);
  const idle = await box();
  assert.ok(idle.top, 'stays above other windows');
  assert.ok(idle.width === 340 && idle.height > 120, `fits its options (${JSON.stringify(idle)})`);
  await pill.evaluate(fakeGemini);
  console.log('ok    the pill opens on top');

  await micWorks(pill);
  await talk(pill);
  await pill.waitForTimeout(500);
  await pill.screenshot({ path: join(shots, 'windows-pill.png'), omitBackground: true });
  console.log('ok    microphone, translated both ways');

  await stop(pill);
  await pill.evaluate(() => document.querySelector('#less').click());
  await pill.waitForTimeout(500);
  const orb = await box();
  assert.ok(orb.width === 60 && orb.height === 60, `shrinks (${JSON.stringify(orb)})`);
  assert.ok(Math.abs(orb.x + orb.width - idle.x - idle.width) < 3, 'towards the edge it sits on');
  console.log('ok    shrinks out of the way');

} finally {
  await app.close();
}

if (process.platform === 'win32') {
  const real = await launch();
  try {
    const home = await real.firstWindow();
    await home.getByRole('button', { name: 'Float', exact: true }).waitFor();
    await home.evaluate(fakeGemini);
    const opening = real.waitForEvent('window');
    await home.getByRole('button', { name: 'Float', exact: true }).click();
    const pill = await opening;
    const log = [];
    pill.on('console', (m) => log.push(m.text()));
    await pill.waitForFunction(() => document.querySelector('#go')?.onclick);
    await pill.evaluate(fakeGemini);
    const cards = await pill.evaluate(async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput').length);
    await start(pill, 'system');
    await pill.waitForTimeout(2000);
    const early = await heard(pill);
    console.log(`      sound cards: ${cards}, before playing anything: ${JSON.stringify(early)}`);
    assert.equal(early.length, 0, 'waits while the computer is quiet');
    const sound = fixture('en.wav').replaceAll("'", "''");
    spawn('powershell', ['-NoProfile', '-Command', `(New-Object Media.SoundPlayer '${sound}').PlaySync()`], { stdio: 'inherit' });
    const got = await pill.waitForFunction(() => window.links.some((l) => l.loud > 25), null, { timeout: 15000 }).then(() => true, () => false);
    if (got) console.log(`ok    hears another program and starts by itself: ${JSON.stringify(await heard(pill))}`);
    else {
      assert.equal(cards, 0, `heard nothing: ${JSON.stringify(await status(pill))} ${log.join(' | ')}`);
      console.log('NOT TESTED: hearing other programs. This machine has no sound card to play through.');
    }
  } finally {
    await real.close();
  }
}
console.log('all good');
