// Runs the app against the real Gemini API: a note in, a reply out, a live
// conversation, and a note retold in the speaker's own voice.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { fixture, launch, newPage, runAll, serve } from './harness.js';

const key = process.env.GEMINI_API_KEY;
const report = (line) => {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
};

if (!key) {
  report('Skipped: add a GEMINI_API_KEY secret to test against the real service.');
  process.exit(0);
}

const site = await serve();
const browser = await launch();

async function open(settings = {}) {
  const tab = await newPage(browser);
  const said = [];
  tab.page.on('console', (m) => ['warning', 'error'].includes(m.type()) && !/GL Driver/.test(m.text()) && said.push(m.text().replaceAll(key, '***')));
  await tab.page.addInitScript((all) => {
    for (const [k, v] of Object.entries(all)) localStorage.setItem(`fala.${k}`, JSON.stringify(v));
  }, { key, ...settings });
  await tab.page.goto(site.home);
  tab.page.setDefaultTimeout(60000);
  return { ...tab, said };
}

const settled = (page) => page.waitForFunction(() => {
  const error = document.querySelector('.status.bad:not([hidden])');
  return error?.textContent || (document.querySelector('.wave input')?.disabled === false && 'voice');
}).then((h) => h.jsonValue());

await runAll({
  async 'Portuguese note to English text and speech'() {
    const { page, said, context } = await open({ voiceIn: 'Orus' });
    const began = Date.now();
    await page.setInputFiles('#file', fixture('pt.ogg'));
    await page.getByText('Portuguese to English').waitFor();
    const text = await page.locator('.said').textContent();
    const first = Date.now() - began;
    assert.equal(await settled(page), 'voice', said.join('\n'));
    report(`Note: “${await page.locator('.said').textContent()}” (text started after ${first} ms, voice ready after ${Date.now() - began} ms)`);
    assert.match(await page.locator('.said').textContent(), /tomorrow/i, text);
    await context.close();
  },

  async 'English reply to a Portuguese voice note'() {
    const { page, said, context } = await open();
    await page.getByRole('button', { name: 'Record a message' }).click();
    await page.waitForTimeout(6500);
    await page.getByRole('button', { name: 'Translate' }).click();
    await page.getByText('English to Portuguese').waitFor();
    const stopped = Date.now();
    assert.equal(await settled(page), 'voice', said.join('\n'));
    report(`Reply: ready ${Date.now() - stopped} ms after stopping.  “${await page.locator('.said').textContent()}”`);
    await context.close();
  },

  async 'live conversation'() {
    const { page, said, context } = await open();
    await page.locator('#go-live').click();
    const mic = page.locator('#source[open]').getByRole('button', { name: /Microphone/ });
    if (await mic.waitFor({ timeout: 2000 }).then(() => true, () => false)) await mic.click();
    await page.getByText('Listening for English and Portuguese').waitFor({ timeout: 20000 }).catch(() => assert.fail(said.join('\n') || 'never connected'));
    const began = Date.now();
    await page.locator('.live .turn').first().waitFor({ timeout: 30000 }).catch(() => assert.fail(`no captions\n${said.join('\n')}`));
    const first = Date.now() - began;
    await page.waitForTimeout(8000);
    const turns = await page.locator('.live .turn').allInnerTexts();
    report(`Live: first words after ${first} ms. ${turns.map((t) => t.replace(/\n+/g, ' / ')).join(' || ')}`);
    assert.ok(turns.every((t) => t.startsWith('English to Portuguese')), 'only the Portuguese side answers English speech');
    await context.close();
  },

  async 'note retold in the speaker’s own voice'() {
    const { page, said, context } = await open({ voiceIn: 'own' });
    await page.setInputFiles('#file', fixture('pt.ogg'));
    assert.equal(await settled(page), 'voice', said.join('\n'));
    assert.ok(!said.some((s) => s.includes('Own voice unavailable')), said.join('\n'));
    report('Own voice: works');
    await context.close();
  },
}, 1);

await browser.close();
site.close();
