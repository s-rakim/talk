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

const fakes = ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fixture('en.wav')}`];
const app = await _electron.launch({
  executablePath: exe ?? require(join(root, 'desktop/node_modules/electron')),
  args: [...(exe ? [] : [join(root, 'desktop')]), ...fakes, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
});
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

  if (process.platform === 'win32') {
    await start(pill, 'system');
    await pill.waitForTimeout(1500);
    const before = await heard(pill);
    const sound = fixture('en.wav').replaceAll("'", "''");
    spawn('powershell', ['-NoProfile', '-Command', `(New-Object Media.SoundPlayer '${sound}').PlaySync()`], { stdio: 'inherit' });
    await pill.waitForFunction(() => window.links.some((l) => l.loud > 25), null, { timeout: 15000 }).catch(() => {});
    const after = await heard(pill);
    console.log(`      ${JSON.stringify({ before, after, ...(await status(pill)) })} ${log.slice(-3).join(' | ')}`);
    assert.equal(before.length, 0, 'waits while the computer is quiet');
    assert.ok(after[0]?.loud > 25, 'hears another program');
    assert.equal(after.length, 1);
    console.log('ok    hears another program and starts by itself');
  }
  console.log('all good');
} finally {
  await app.close();
}
