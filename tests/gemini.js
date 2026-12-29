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

const wire = async (page) => report(`Wire: ${JSON.stringify(await page.evaluate(() => window.wire))}`);

async function open(settings = {}, path = '', init) {
  const tab = await newPage(browser);
  const said = [];
  tab.page.on('console', (m) => ['warning', 'error'].includes(m.type()) && !/GL Driver/.test(m.text()) && said.push(m.text().replaceAll(key, '***')));
  await tab.page.addInitScript((all) => {
    for (const [k, v] of Object.entries(all)) localStorage.setItem(`fala.${k}`, JSON.stringify(v));
  }, { key, ...settings });
  // Notes the shape of what comes back, never the contents or the address.
  await tab.page.addInitScript(() => {
    const wire = (window.wire = {});
    const count = (what, n = 1) => (wire[what] = (wire[what] ?? 0) + n);
    const Real = window.WebSocket;
    window.WebSocket = class extends Real {
      constructor(...args) {
        super(...args);
        count('sockets');
        this.addEventListener('close', (e) => count(`closed ${e.code} ${e.reason.slice(0, 120)}`));
        this.addEventListener('message', async ({ data }) => {
          const msg = JSON.parse(typeof data === 'string' ? data : await data.text());
          if (this.ended) {
            const late = Math.round(performance.now() - this.ended);
            if (msg.serverContent?.outputTranscription) wire['last words, ms after stopping'] = late;
            for (const p of msg.serverContent?.modelTurn?.parts ?? []) {
              const raw = atob(p.inlineData?.data ?? '');
              for (let i = 1; i < raw.length; i += 2) {
                const high = raw.charCodeAt(i);
                if (high > 1 && high < 254) { wire['last sound, ms after stopping'] = late; break; }
              }
            }
          }
          for (const [k, v] of Object.entries(msg)) {
            if (k !== 'serverContent') { count(k); continue; }
            for (const [name, part] of Object.entries(v)) {
              count(name);
              if (part?.languageCode) count(`${name} in ${part.languageCode}`);
              for (const p of part?.parts ?? []) count(p.inlineData ? `audio bytes ${p.inlineData.mimeType}` : `part ${Object.keys(p)}`, p.inlineData ? Math.round(p.inlineData.data.length * 0.75) : 1);
            }
          }
        });
      }
      send(raw) {
        if (raw.includes('audioStreamEnd')) this.ended = performance.now();
        super.send(raw);
      }
    };
    const get = window.fetch;
    window.fetch = async (...args) => {
      const res = await get(...args);
      const url = String(args[0]?.url ?? args[0]);
      if (url.includes('googleapis')) count(`${url.split('/').pop().split('?')[0]} ${res.status}`);
      return res;
    };
  });
  if (init) await tab.page.addInitScript(init);
  await tab.page.goto(site.home + path);
  tab.page.setDefaultTimeout(60000);
  return { ...tab, said };
}

// Waits until there's a voice, or an explanation of why there isn't.
const settled = (page) => page.evaluate(async () => {
  const { loadNotes } = await import('./js/store.js');
  for (let i = 0; i < 300; i++) {
    const note = (await loadNotes()).at(-1);
    if (note?.voice) return 'voice';
    const error = document.querySelector('.status.bad:not([hidden])');
    if (error) return error.textContent;
    await new Promise((r) => setTimeout(r, 200));
  }
  return 'nothing after a minute';
});

// Typical pitch of the speaker and of the translated voice, in hertz. Two voices
// that sound alike sit close together.
const pitches = (page) => page.evaluate(async () => {
  const { loadNotes } = await import('./js/store.js');
  const { decode } = await import('./js/audio.js');
  let note;
  note = (await loadNotes()).at(-1);
  const typical = async (blob) => {
    const { samples, rate } = await decode(blob);
    const found = [];
    for (let at = 0; at + 1024 < samples.length; at += 512) {
      const part = samples.subarray(at, at + 1024);
      const energy = part.reduce((sum, v) => sum + v * v, 0);
      if (energy < 1) continue;
      let best = 0;
      let lag = 0;
      for (let l = Math.round(rate / 350); l <= Math.round(rate / 70); l++) {
        let sum = 0;
        for (let i = 0; i + l < part.length; i++) sum += part[i] * part[i + l];
        if (sum > best) [best, lag] = [sum, l];
      }
      if (best / energy > 0.45) found.push(rate / lag);
    }
    return Math.round(found.sort((a, b) => a - b)[found.length >> 1] ?? 0);
  };
  return { speaker: await typical(note.original.blob), translation: await typical(note.voice.blob), remark: note.remark ?? '' };
});
const alike = ({ speaker, translation, remark }) => {
  report(`Voice: the speaker is around ${speaker} Hz, the translation around ${translation} Hz. ${remark}`);
  assert.equal(remark, '', 'it is the speaker’s own voice');
  assert.ok(Math.abs(Math.log2(translation / speaker)) < 0.5, `${speaker} Hz became ${translation} Hz`);
};

await runAll({
  async 'Portuguese note to English text and speech'() {
    const { page, said, context } = await open({ voiceIn: 'Orus' });
    const began = Date.now();
    await page.setInputFiles('#file', fixture('pt.ogg'));
    await page.getByText('Portuguese to English').or(page.locator('.status.bad')).waitFor();
    const text = await page.locator('.said').textContent();
    const first = Date.now() - began;
    assert.equal(await settled(page), 'voice', said.join('\n'));
    report(`Note: “${await page.locator('.said').textContent()}” (text started after ${first} ms, voice ready after ${Date.now() - began} ms)`);
    assert.match(await page.locator('.said').textContent(), /tomorrow/i, text);
    await context.close();
  },

  async 'English reply to a Portuguese voice note, in your own voice'() {
    const { page, said, context } = await open();
    await page.getByRole('button', { name: 'Record a message' }).click();
    await page.waitForTimeout(6500);
    await page.getByRole('button', { name: 'Translate' }).click();
    await page.getByText('English to Portuguese').or(page.locator('.status.bad')).waitFor();
    const stopped = Date.now();
    assert.equal(await settled(page), 'voice', said.join('\n'));
    report(`Reply: ready ${Date.now() - stopped} ms after stopping.  “${await page.locator('.said').textContent()}”`);
    await wire(page);
    alike(await pitches(page));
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

  // The pill on a table between two people, reading translations aloud. Each has
  // to be heard even though the other's translation has just been playing.
  async 'two people taking turns'() {
    const { page, said, context } = await open({ source: 'mic', pillMode: 'listen' }, 'pill.html', () => {
      window.FalaNative = {
        canHearApps: () => true, blurs: () => false, where: () => 'left high', shape() {}, openApp() {}, close() {}, share() {},
        listen() {}, hush() {},
      };
    });
    await page.evaluate(async () => {
      const { decode } = await import('./js/audio.js');
      const { toInt16, bytesToBase64 } = await import('./js/pcm.js');
      const clip = async (name) => toInt16((await decode(await (await fetch(`tests/fixtures/${name}`)).blob())).samples);
      const [en, pt] = [await clip('en.wav'), await clip('pt.ogg')];
      document.querySelector('#go').click();
      await new Promise((r) => setTimeout(r, 1500));
      const began = performance.now();
      let sent = 0;
      for (const part of [en, 6, pt, 6, en.slice(0, 48000), 6]) {
        const pcm = typeof part === 'number' ? new Int16Array(part * 16000) : part;
        for (let i = 0; i + 640 <= pcm.length; i += 640) {
          window.falaPcm('mic', bytesToBase64(new Uint8Array(pcm.slice(i, i + 640).buffer)));
          sent++;
          const ahead = began + sent * 40 - performance.now();
          if (ahead > 0) await new Promise((r) => setTimeout(r, ahead));
        }
      }
    });
    await page.evaluate(() => document.querySelector('[name=mode][value=read]').click());
    await wire(page);
    const got = await page.evaluate(() => window.wire);
    assert.ok(got['outputTranscription in pt-BR'] || got['outputTranscription in pt'], `English was translated ${said.join('\n')}`);
    assert.ok(got['outputTranscription in en'], `and so was the Portuguese ${said.join('\n')}`);
    await context.close();
  },

  async 'note retold in the speaker’s own voice'() {
    const { page, said, context } = await open({ voiceIn: 'own' });
    await page.setInputFiles('#file', fixture('pt.ogg'));
    assert.equal(await settled(page), 'voice', said.join('\n'));
    await wire(page);
    alike(await pitches(page));
    await context.close();
  },
}, 1);

await browser.close();
site.close();
