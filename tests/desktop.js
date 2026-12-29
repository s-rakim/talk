// Drives the Windows app. FALA_EXE points it at the packaged one.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fakeGemini, heard, micWorks, pick, status, talk } from './pill.js';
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
  await home.getByText('Hear it in English').waitFor();
  assert.equal(await home.evaluate(() => isSecureContext), true);
  await home.evaluate(fakeGemini);
  await home.screenshot({ path: join(shots, 'windows-home.png') });

  await home.getByRole('button', { name: 'Go live' }).click();
  const opening = app.waitForEvent('window');
  await home.getByRole('button', { name: /Other apps and microphone/ }).click();
  const pill = await opening;
  pill.setDefaultTimeout(20000);
  const log = [];
  pill.on('console', (m) => log.push(m.text()));
  await pill.waitForFunction(() => document.querySelector('#source')?.onchange);
  const box = () => app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('pill'));
    return { ...w.getBounds(), top: w.isAlwaysOnTop() };
  });
  const small = await box();
  assert.ok(small.top, 'stays above other windows');
  assert.equal(small.width, 172);
  await pill.evaluate(fakeGemini);
  console.log('ok    the pill opens on top');

  await micWorks(pill);
  await talk(pill);
  await pill.waitForTimeout(500);
  const large = await box();
  assert.ok(large.width === 340 && large.height > 120, `grows with its captions (${JSON.stringify(large)})`);
  await pill.screenshot({ path: join(shots, 'windows-pill.png'), omitBackground: true });
  console.log('ok    microphone, translated both ways');

  if (process.platform === 'win32') {
    await pill.evaluate(() => (window.links.length = 0));
    await pick(pill, 'system');
    await pill.waitForTimeout(3000);
    const links = await heard(pill);
    // GitHub's Windows machines have no sound card, which counts as "not shared".
    if (links.some((l) => l.heard > 10)) console.log(`ok    system sound: ${JSON.stringify(links)}`);
    else {
      const said = await pill.evaluate(() => document.querySelector('#hint').textContent);
      assert.match(said, /isn’t sharing its sound/, `${await status(pill)} ${log.join('\n')}`);
      console.log(`ok    no sound card here, and the pill says so (${log.at(-1)})`);
    }
  }
  console.log('all good');
} finally {
  await app.close();
}
