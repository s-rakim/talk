// Drives the real app against a stand-in for Gemini that speaks the documented
// wire formats. BROWSER=webkit or firefox picks another engine, and an argument
// runs just the scenarios whose name contains it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { engine, fixture, launch, newPage, runAll, serve } from './harness.js';

const NOTE = fixture('pt.ogg');
const PT = `L|pt\nO|E aí, mano, beleza?\nT|Hey man, how's it going?\nO|Cara, tu não vai acreditar no que aconteceu ontem.\nT|Bro, you won't believe what happened yesterday.\nO|O busão quebrou no meio da Avenida Paulista, um perrengue danado.\nT|The bus broke down right in the middle of Avenida Paulista, total nightmare.\nO|Mas ó, sábado o churrasco é lá em casa, umas 3 da tarde.\nT|But hey, Saturday the barbecue's at my place, around 3.\nN|busão|slang for the bus\nN|perrengue|a stressful mess you have to push through`;
const EN = `L|en\nO|That sounds great, I'll be there at three.\nT|Show, mano! Chego aí às três.\nO|Can I bring my sister?\nT|Posso levar minha irmã?`;
const JA = `L|ja\nO|元気？\nT|How are you?\nO|明日来る？\nT|Coming tomorrow?`;

const tone = (seconds) => {
  const pcm = new Int16Array(24000 * seconds);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(i / 14) * 9000 * Math.abs(Math.sin(i / 5200));
  return Buffer.from(pcm.buffer);
};
const sse = (events) => events.map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join('');

const site = await serve();
const browser = await launch();

async function open({ key = 'good', reply = PT, ownVoice = false, options, path = '', init } = {}) {
  const tab = await newPage(browser, options);
  const { page } = tab;
  const seen = { reads: [], speaks: [], live: [] };
  const plan = { reply, failModels: [], ttsFails: false, keyBad: false };

  await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
    const req = route.request();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const url = req.url();
    const reject = (status, message) => route.fulfill({ status, headers, json: { error: { code: status, message } } });
    if (plan.keyBad) return reject(400, 'API key not valid. Please pass a valid API key.');
    if (url.includes('/models?')) return route.fulfill({ headers, json: { models: [] } });
    const body = req.postDataJSON();
    const events = { ...headers, 'content-type': 'text/event-stream' };
    if (url.includes(':streamGenerateContent')) {
      const model = url.match(/models\/([^:]+)/)[1];
      seen.reads.push({
        model, key: req.headers()['x-goog-api-key'], prompt: body.systemInstruction.parts[0].text,
        ...body.contents[0].parts[0].inlineData,
      });
      if (plan.failModels.includes(model)) return reject(429, 'Quota exceeded');
      if (plan.stall === model) return; // never answers
      await new Promise((r) => setTimeout(r, plan.slowText ?? 0));
      const parts = plan.reply.match(/[\s\S]{1,23}/g).map((text) => ({ candidates: [{ content: { parts: [{ text }] } }] }));
      return route.fulfill({ headers: events, body: sse(parts) });
    }
    if (url.endsWith('/interactions')) {
      seen.speaks.push(body);
      if (plan.ttsFails) return reject(429, 'Quota exceeded');
      const pcm = tone(2);
      const deltas = [];
      for (let i = 0; i < pcm.length; i += 9601) {
        deltas.push({ event_type: 'step.delta', index: 0, delta: { type: 'audio', data: pcm.subarray(i, i + 9601).toString('base64') } });
      }
      return route.fulfill({ headers: events, body: sse([{ event_type: 'interaction.created' }, ...deltas, { event_type: 'interaction.completed' }]) });
    }
    return reject(404, 'nope');
  });

  await page.routeWebSocket(/BidiGenerateContent/, (ws) => {
    const link = { chunks: 0, silent: 0, ws };
    seen.live.push(link);
    ws.onMessage((raw) => {
      const msg = JSON.parse(raw);
      if (msg.setup) {
        link.to = msg.setup.generationConfig.translationConfig.targetLanguageCode;
        link.echo = msg.setup.generationConfig.translationConfig.echoTargetLanguage;
        link.voice = msg.setup.generationConfig.speechConfig?.voiceConfig.prebuiltVoiceConfig.voiceName ?? 'own';
        setTimeout(() => {
          ws.send(JSON.stringify({ setupComplete: {} }));
          // The real one never stops sending sound, even when there's nothing to say.
          const hush = Buffer.alloc(12000).toString('base64');
          const timer = setInterval(() => link.say({ modelTurn: { parts: [{ inlineData: { data: hush, mimeType: 'audio/pcm;rate=24000' } }] } }), 250);
          ws.onClose(() => clearInterval(timer));
        }, plan.slowConnect ?? 0);
      }
      if (msg.realtimeInput?.audioStreamEnd) {
        link.ended = (link.ended ?? 0) + 1;
        plan.onEnd?.(link);
      }
      if (msg.realtimeInput?.audio) {
        const pcm = Buffer.from(msg.realtimeInput.audio.data, 'base64');
        link.badSize ||= pcm.length !== 1280;
        link.chunks++;
        if (plan.talks && link.chunks % 10 === 0) {
          link.say({ modelTurn: { parts: [{ inlineData: { data: tone(0.4).toString('base64'), mimeType: 'audio/pcm;rate=24000' } }] } });
        }
        if (pcm.every((b) => b === 0)) link.silent++;
      }
    });
    link.say = (content) => ws.send(JSON.stringify({ serverContent: content }));
  });

  await page.addInitScript(([k, own]) => {
    if (k) localStorage.setItem('fala.key', JSON.stringify(k));
    localStorage.setItem('fala.voiceIn', own ? '"own"' : '"Orus"');
    localStorage.setItem('fala.voiceOut', own ? '"own"' : '"Puck"');
  }, [key, ownVoice]);
  if (init) await page.addInitScript(init);
  await page.goto(site.home + path);
  if (!path) await page.waitForFunction(() => document.querySelector('#theirs-short').textContent);
  const addNote = () => page.setInputFiles('#file', NOTE);
  const close = async () => {
    assert.deepEqual(tab.errors, []);
    await tab.context.close();
  };
  return { ...tab, seen, plan, addNote, close };
}

// Plays the part of the Android app: the page asks it to listen, and the test
// decides what's heard.
const fakePhone = () => {
  const phone = (window.phone = { listening: [], busy: false, shape: null, shared: null, muted: false, said: 0 });
  phone.play = (volume, seconds, from = 'system') => {
    let left = seconds / 0.04;
    const timer = setInterval(() => {
      const pcm = new Int16Array(640).map((_, i) => Math.sin(i / 6) * 32000 * volume);
      window.falaPcm(from, btoa(String.fromCharCode(...new Uint8Array(pcm.buffer))));
      if (--left <= 0) clearInterval(timer);
    }, 40);
  };
  window.FalaNative = {
    canHearApps: () => true,
    blurs: () => false,
    shape: (json) => (phone.shape = JSON.parse(json)),
    where: () => 'left high',
    playing: () => phone.busy,
    takeSpeaker: (take) => (phone.muted = take),
    say: (data) => (phone.said += atob(data).length),
    hushVoice() {},
    listen: (from) => phone.listening.push(from),
    hush: (from) => (phone.listening = phone.listening.filter((f) => f !== from)),
    share: (name, data) => (phone.shared = { name, size: atob(data).length }),
    openApp() {},
    close() {},
  };
};

const ready = (page) => page.waitForFunction(() => document.querySelector('.tool.main')?.disabled === false);

await runAll({
  async 'first run: rejects a bad key, then translates the note picked before it'() {
    const { page, seen, plan, shot, addNote, close } = await open({ key: '' });
    await page.getByRole('button', { name: 'Connect Gemini' }).waitFor();
    await page.waitForTimeout(600);
    await shot('1-empty');
    await addNote();
    await page.locator('#settings[open]').waitFor();
    plan.keyBad = true;
    await page.getByLabel('Gemini API key').fill('bad');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.getByText('Google didn’t accept that key').waitFor();
    await shot('2-settings');
    plan.keyBad = false;
    plan.failModels = ['gemini-helium'];
    await page.getByLabel('Gemini API key').fill('good');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await page.getByText('total nightmare').waitFor();
    assert.deepEqual(seen.reads.map((r) => r.model), ['gemini-helium', 'gemini-3.8-flash'], 'falls back when a model is out of quota');
    assert.equal(seen.reads[1].key, 'good');
    assert.equal(seen.reads[1].mimeType, 'audio/ogg');
    assert.equal(seen.reads[1].data, readFileSync(NOTE).toString('base64'), 'WhatsApp audio goes up untouched');
    await close();
  },

  async 'a note is read out as it arrives and can be replayed'() {
    const { page, seen, shot, addNote, close } = await open();
    await page.locator('h1').click();
    await page.evaluate(() => document.querySelector('#add').addEventListener('click', (e) => e.preventDefault()));
    const picking = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Add note' }).click();
    await (await picking).setFiles(NOTE);
    await page.locator('.note .play[aria-label=Pause]').waitFor();
    await shot('3-playing');
    assert.equal(seen.speaks[0].store, false);
    assert.match(seen.speaks[0].input[0].content[0].text, /^Hey man/);
    await page.locator('.note .play[aria-label=Play]').waitFor();
    await page.waitForFunction(() => !document.querySelector('.wave input').disabled);
    await page.locator('.note .play').click();
    await page.waitForFunction(() => document.querySelector('#out').currentTime > 0.3);
    await page.locator('.note .play').click();
    await page.getByText('Portuguese transcript').click();
    await page.getByText('slang for the bus').waitFor();
    await addNote();
    await page.waitForFunction(() => document.querySelectorAll('.note').length === 2);
    await close();
  },

  async 'a spoken reply becomes a Portuguese MP3 to send'() {
    const { page, seen, shot, close } = await open({ reply: EN });
    await page.getByRole('button', { name: 'Record a message' }).click();
    await page.waitForTimeout(1500);
    await shot('4-recording');
    await page.getByRole('button', { name: 'Translate' }).click();
    await page.getByText('Chego aí às três').waitFor();
    assert.equal(seen.reads[0].mimeType, 'audio/wav');
    assert.match(seen.reads[0].prompt, /If it is English, translate it into Portuguese \(Brazil\)/);
    await ready(page);
    assert.equal(seen.speaks[0].generation_config.speech_config[0].voice, 'Puck');
    assert.equal(await page.locator('.play[aria-label=Pause]').count(), 0, 'replies are not read out unasked');
    await page.evaluate(() => {
      navigator.canShare = () => true;
      navigator.share = async ({ files }) => {
        const b = new Uint8Array(await files[0].arrayBuffer());
        window.shared = { type: files[0].type, size: b.length, first: b[0] };
      };
    });
    await page.getByRole('button', { name: 'Send' }).click();
    const shared = await (await page.waitForFunction(() => window.shared)).jsonValue();
    assert.equal(shared.type, 'audio/mpeg');
    assert.equal(shared.first, 0xff);
    assert.ok(shared.size > 12000, `mp3 is ${shared.size} bytes`);
    await shot('5-reply');
    await close();
  },

  async 'a reply is translated while you speak, in your own voice'() {
    const { page, seen, plan, close } = await open({ ownVoice: true });
    plan.onEnd = (link) => link.say({ modelTurn: { parts: [{ inlineData: { data: tone(0.5).toString('base64') } }] } });
    await page.getByRole('button', { name: 'Record a message' }).click();
    await page.waitForFunction(() => document.querySelector('#rec-time').textContent !== '0:00');
    const [link] = seen.live;
    assert.equal(link.to, 'pt-BR', 'only the language being sent');
    assert.equal(link.voice, 'own', 'in the voice of whoever is speaking');
    link.say({ inputTranscription: { text: 'I’ll be there at three.', languageCode: 'en' } });
    link.say({ outputTranscription: { text: 'Chego aí às três.' }, modelTurn: { parts: [{ inlineData: { data: tone(1.5).toString('base64') } }] } });
    await page.waitForTimeout(200);
    const began = Date.now();
    await page.getByRole('button', { name: 'Translate' }).click();
    await page.getByText('Chego aí às três.').waitFor();
    await ready(page);
    assert.ok(Date.now() - began < 4000, `ready ${Date.now() - began} ms after stopping`);
    assert.equal(seen.reads.length + seen.speaks.length, 0, 'nothing else had to be asked');
    const length = await page.locator('.mine .clock').textContent();
    assert.equal(length, '0:02', 'the last words are included');
    await close();

    // If the live voice says nothing, the recording still gets translated.
    const again = await open({ ownVoice: true, reply: EN });
    await again.page.getByRole('button', { name: 'Record a message' }).click();
    await again.page.waitForTimeout(1500);
    await again.page.getByRole('button', { name: 'Translate' }).click();
    await again.page.getByText('Chego aí às três').waitFor();
    await ready(again.page);
    assert.equal(again.seen.live.length, 2, 'your own voice gets a second try');
    await again.page.getByText('In Fala’s voice. Yours didn’t come through').waitFor();
    assert.equal(again.seen.reads[0].mimeType, 'audio/wav');
    await again.close();
  },

  async 'any language: detects it, follows it for replies, and swaps'() {
    const { page, seen, plan, shot, addNote, close } = await open({ reply: JA });
    const pill = page.locator('#open-languages');
    assert.equal(await pill.getAttribute('aria-label'), 'Languages: English and Portuguese');
    await addNote();
    await page.getByText('Japanese to English').waitFor();
    await page.getByText('Your replies now go out in Japanese').waitFor();
    assert.equal(await pill.getAttribute('aria-label'), 'Languages: English and Japanese');
    await page.getByText('Japanese transcript').click();
    await page.getByText('元気？明日来る？').waitFor();
    await page.getByRole('button', { name: 'Keep Portuguese' }).click();
    assert.equal(await pill.getAttribute('aria-label'), 'Languages: English and Portuguese');

    await pill.click();
    await page.getByLabel('Your friend speaks').selectOption('ar');
    await page.waitForTimeout(400);
    await shot('6-languages');
    await page.getByRole('button', { name: 'Swap languages' }).click();
    assert.equal(await page.getByLabel('You speak').inputValue(), 'ar');
    await page.getByLabel('You speak').selectOption('en');
    assert.equal(await page.getByLabel('Your friend speaks').inputValue(), 'ar', 'picking the other side’s language swaps them');
    await page.getByRole('button', { name: 'Close languages' }).click();

    plan.reply = 'L|en\nO|See you soon.\nT|أراك قريبا.';
    await addNote();
    await page.getByText('English to Arabic').waitFor();
    assert.match(seen.reads.at(-1).prompt, /If it is English, translate it into Arabic/);
    assert.equal(await page.locator('.mine .said').evaluate((el) => getComputedStyle(el).direction), 'rtl');
    await close();
  },

  async 'live: interprets both ways without echoing itself'() {
    const { page, seen, shot, close } = await open();
    await page.locator('#go-live').click();
    const mic = page.locator('#source[open]').getByRole('button', { name: /Microphone/ });
    if (await mic.waitFor({ timeout: 1500 }).then(() => true, () => false)) await mic.click();
    await page.getByText('Listening for English and Portuguese').waitFor();
    const [en, pt] = ['en', 'pt-BR'].map((to) => seen.live.find((l) => l.to === to));
    await page.waitForTimeout(800);
    assert.ok(en.chunks > 2 && pt.chunks > 2, `both sessions hear the microphone (${en.chunks}, ${pt.chunks})`);
    assert.ok(!en.badSize && !pt.badSize, 'audio goes out in 40 ms slices');
    const before = pt.silent;
    const data = tone(1.5).toString('base64');
    en.say({ inputTranscription: { text: 'Você vem amanhã?', languageCode: 'pt-BR' } });
    en.say({ outputTranscription: { text: 'Are you coming tomorrow?' }, modelTurn: { parts: [{ inlineData: { data, mimeType: 'audio/pcm;rate=24000' } }] } });
    await page.getByText('Are you coming tomorrow?').waitFor();
    await page.waitForTimeout(1100);
    assert.ok(pt.silent - before >= 12, `the other session gets silence while a translation plays (${pt.silent - before})`);
    await page.waitForTimeout(1300);
    const after = pt.silent;
    pt.say({ inputTranscription: { text: 'Yeah, I’ll be there at three.', languageCode: 'en' } });
    pt.say({ outputTranscription: { text: 'Sim, chego às três.' } });
    await page.getByText('Sim, chego às três.').waitFor();
    await page.waitForTimeout(400);
    assert.ok(pt.silent - after <= 1, 'and hears the room again afterwards');
    await shot('7-live');

    const links = seen.live.length;
    await en.ws.close({ code: 1011, reason: 'blip' });
    await page.waitForTimeout(700);
    assert.equal(seen.live.length, links + 1, 'reconnects after a drop');
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.getByText('Live conversation', { exact: true }).waitFor();
    await close();
  },

  async 'a received note starts talking before its text is ready'() {
    const { page, seen, plan, addNote, close } = await open({ ownVoice: true });
    Object.assign(plan, { talks: true, slowText: 2500 });
    await page.evaluate(() => document.querySelector('#add').addEventListener('click', (e) => e.preventDefault()));
    const picking = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Add note' }).click();
    await (await picking).setFiles(NOTE);
    await page.waitForFunction(() => Number(document.body.style.getPropertyValue('--level')) > 0.05);
    assert.equal(await page.locator('.said').isVisible(), false, 'sound comes first');
    await page.getByText('total nightmare').waitFor();
    await page.waitForFunction(() => !document.querySelector('.wave input').disabled);
    assert.equal(seen.speaks.length, 0, 'no second voice was made');
    assert.equal(seen.live[0].to, 'en');

    // Something in your own language is a reply, so the head start is dropped.
    plan.reply = EN;
    await addNote();
    await page.getByText('Chego aí às três').waitFor();
    await ready(page);
    assert.equal(seen.live.at(-1).to, 'pt-BR');
    assert.equal(seen.speaks.length, 0, 'your side is in your own voice too');
    await close();
  },

  async 'live: hears the device and the microphone together'() {
    const { page, seen, close } = await open();
    // Stands in for WhatsApp playing in another tab, with a volume knob.
    await page.evaluate(() => {
      MediaDevices.prototype.getDisplayMedia = async () => {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        window.volume = ctx.createGain();
        volume.gain.value = 0;
        const out = ctx.createMediaStreamDestination();
        osc.connect(volume).connect(out);
        osc.start();
        await ctx.resume();
        return out.stream;
      };
    });
    await page.locator('#go-live').click();
    await page.getByRole('button', { name: /Browser tab and microphone/ }).click();
    await page.getByText('Listening for English and Portuguese').waitFor();
    const [en, pt] = ['en', 'pt-BR'].map((to) => seen.live.find((l) => l.to === to));
    const during = async (run) => {
      await run();
      await page.waitForTimeout(500);
      const from = [en.chunks, en.silent, pt.chunks, pt.silent];
      await page.waitForTimeout(1200);
      const [a, b, c, d] = [en.chunks, en.silent, pt.chunks, pt.silent].map((v, i) => v - from[i]);
      return { en: a, enSilent: b, pt: c, ptSilent: d };
    };
    for (let i = 0; i < 60 && (pt.chunks < 5 || en.chunks < 5); i++) await page.waitForTimeout(200);
    const audio = await page.evaluate(async () => (await import('./js/audio.js')).audioContext().state);
    const quiet = await during(() => {});
    assert.ok(quiet.ptSilent < quiet.pt / 2, `nothing playing: your voice goes out (${JSON.stringify(quiet)}, audio ${audio})`);
    const loud = await during(() => page.evaluate(() => (window.volume.gain.value = 0.5)));
    assert.ok(loud.en > 10 && loud.enSilent < 3, `playing: it goes to the English side (${JSON.stringify(loud)})`);
    assert.ok(loud.ptSilent >= loud.pt * 0.8, `and the microphone waits (${JSON.stringify(loud)})`);
    assert.ok(loud.en < quiet.en * 1.6, 'without sending both at once');
    await page.getByRole('button', { name: 'Stop' }).click();
    await close();
  },

  async 'a slow model is overtaken, and with none left the live words are kept'() {
    const { page, seen, plan, addNote, close } = await open({ ownVoice: true });
    plan.stall = 'gemini-helium';
    const began = Date.now();
    await addNote();
    await page.getByText('total nightmare').waitFor();
    assert.ok(Date.now() - began < 9000, `took ${Date.now() - began} ms`);
    assert.deepEqual(seen.reads.map((r) => r.model), ['gemini-helium', 'gemini-3.8-flash']);

    plan.stall = null;
    plan.talks = true;
    plan.failModels = ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
    await page.waitForFunction(() => document.querySelector('.play[aria-label=Play]'));
    const links = seen.live.length;
    await addNote();
    for (let i = 0; i < 50 && seen.live.length === links; i++) await page.waitForTimeout(50);
    seen.live.at(-1).say({ inputTranscription: { text: 'Você vem amanhã?', languageCode: 'pt-BR' }, outputTranscription: { text: 'Coming tomorrow?' } });
    await page.getByText('Coming tomorrow?').waitFor();
    await page.waitForFunction(async () => document.querySelectorAll('details:not([hidden])').length === 2);
    assert.equal(await page.locator('.status.bad:not([hidden])').count(), 0);
    await close();
  },

  async 'live: words said while connecting are not lost'() {
    const { page, seen, plan, close } = await open();
    plan.slowConnect = 1500;
    await page.locator('#go-live').click();
    const mic = page.locator('#source[open]').getByRole('button', { name: /Microphone/ });
    if (await mic.waitFor({ timeout: 1500 }).then(() => true, () => false)) await mic.click();
    await page.getByText('Listening for English and Portuguese').waitFor();
    await page.waitForTimeout(150);
    assert.ok(seen.live[0].chunks > 15, `sent ${seen.live[0].chunks} slices straight after connecting`);
    await page.getByRole('button', { name: 'Stop' }).click();
    await close();
  },

  async 'pill: waits for sound, then lets the translation flow'() {
    const { page, seen, shot, errors, close } = await open({ path: 'pill.html', init: fakePhone, options: { viewport: { width: 390, height: 520 } } });
    await page.evaluate(() => (document.body.style.margin = '20px')); // room for a picture
    await page.getByRole('button', { name: 'Start' }).waitFor();
    assert.equal(await page.getByLabel('Phone audio').isChecked(), true);
    await page.waitForTimeout(400);
    await shot('p1-options');
    await page.getByRole('button', { name: 'Start' }).click();
    await page.getByRole('button', { name: 'Stop' }).waitFor();
    await page.evaluate(() => phone.play(0, 1.5));
    await page.waitForTimeout(1600);
    assert.equal(seen.live.length, 0, 'silence costs nothing');

    await page.evaluate(() => phone.play(0.3, 2));
    await page.waitForTimeout(700);
    const [en] = seen.live;
    assert.equal(seen.live.length, 1, 'one connection, into your language');
    assert.equal(en.to, 'en');
    assert.ok(en.silent >= 8 && en.silent <= 14, `includes the moment before the sound (${en.silent})`);
    en.say({ inputTranscription: { text: 'E aí, mano! Sábado o churrasco', languageCode: 'pt-BR' }, outputTranscription: { text: 'Hey man! Saturday' } });
    await page.getByText('Hey man! Saturday').waitFor();
    const words = page.locator('#captions p').first();
    en.say({ inputTranscription: { text: ' é lá em casa.', languageCode: 'pt-BR' }, outputTranscription: { text: ' the barbecue’s at my place, around three.' } });
    await page.waitForFunction(() => document.querySelector('#captions p').innerText.endsWith('three.'));
    assert.equal(await words.locator('i').count(), 2, 'new words are added, not redrawn');
    await page.waitForTimeout(600);
    await shot('p2-flowing');
    const shape = await page.evaluate(() => phone.shape);
    assert.ok(shape.panel[1] >= shape.pill[1] + shape.pill[3] && shape.h > 150, JSON.stringify(shape));

    await page.evaluate(() => phone.play(0, 3));
    await page.waitForTimeout(3100);
    assert.equal(en.ended, 1, 'the last words are asked for once the note stops');
    await page.evaluate(() => phone.play(0.3, 0.5));
    await page.waitForTimeout(600);
    assert.equal(seen.live.length, 1, 'the next note reuses the connection');

    // Listening: the original goes quiet and Fala has the speaker.
    await page.getByLabel('Listen', { exact: true }).click();
    await page.waitForFunction(() => phone.muted);
    await page.evaluate(() => phone.play(0.3, 1.5));
    await page.waitForTimeout(500);
    const voice = seen.live.at(-1);
    assert.equal(voice.echo, true, 'nothing goes missing while the original is muted');
    await page.waitForFunction(() => document.querySelector('#panel').hidden);
    const quiet = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--level'));
    voice.say({ modelTurn: { parts: [{ inlineData: { data: tone(1).toString('base64') } }] }, outputTranscription: { text: ' See you.' } });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#panel').isVisible(), false, 'spoken instead of written');
    const said = await page.evaluate(() => phone.said);
    assert.ok(said >= 48000 && said <= 72000, `through the phone’s own channel, without the endless silence (${said})`);
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('button', { name: 'Start' }).waitFor();
    assert.deepEqual(await page.evaluate(() => [phone.listening, phone.muted]), [[], false], 'and the volume comes back');
    assert.ok(quiet !== null);
    await page.getByRole('button', { name: 'Shrink the pill' }).click();
    await page.waitForTimeout(300);
    await shot('p3-orb');
    assert.equal(await page.evaluate(() => phone.shape.w), 60);
    assert.deepEqual(errors, []);
    await close();
  },

  async 'pill: uses the microphone when an app hides its sound'() {
    const { page, seen, close } = await open({ path: 'pill.html', init: fakePhone });
    await page.getByRole('button', { name: 'Start' }).click();
    await page.evaluate(() => {
      phone.busy = true; // WhatsApp is playing, and all we get is silence
      phone.play(0, 4);
    });
    await page.getByText('keeps its sound private').waitFor();
    assert.deepEqual(await page.evaluate(() => phone.listening), ['system', 'mic']);
    await page.evaluate(() => phone.play(0.2, 1, 'mic'));
    await page.waitForTimeout(600);
    assert.equal(seen.live.length, 1);
    assert.ok(seen.live[0].chunks > 5);
    await close();
  },

  async 'pill: records a reply and opens the share sheet'() {
    const { page, seen, plan, shot, close } = await open({ path: 'pill.html', init: fakePhone, ownVoice: true, options: { viewport: { width: 390, height: 520 } } });
    plan.onEnd = (link) => link.say({ modelTurn: { parts: [{ inlineData: { data: tone(0.4).toString('base64') } }] } });
    await page.getByRole('button', { name: 'Record a reply' }).click();
    await page.getByText('Speak English now').waitFor();
    await page.evaluate(() => phone.play(0.3, 1.2, 'mic'));
    await page.waitForTimeout(500);
    seen.live[0].say({ outputTranscription: { text: 'Show, mano! Chego aí às três.' }, modelTurn: { parts: [{ inlineData: { data: tone(1).toString('base64') } }] } });
    await page.getByText('Chego aí às três.').waitFor();
    await page.waitForTimeout(400);
    await shot('p4-reply');
    await page.getByRole('button', { name: 'Send in Portuguese' }).click();
    const shared = await (await page.waitForFunction(() => phone.shared)).jsonValue();
    assert.match(shared.name, /^fala-.*\.mp3$/);
    assert.ok(shared.size > 8000, `${shared.size}`);
    await close();
  },

  async 'pill: hears them in their own voice, and asks before using another for yours'() {
    const { page, seen, close } = await open({ path: 'pill.html', init: fakePhone, ownVoice: true, reply: EN });
    await page.getByLabel('Listen', { exact: true }).check({ force: true });
    await page.getByRole('button', { name: 'Start' }).click();
    await page.evaluate(() => phone.play(0.3, 1));
    await page.waitForTimeout(500);
    assert.equal(seen.live[0].voice, 'own');
    await page.getByRole('button', { name: 'Stop' }).click();

    await page.getByRole('button', { name: 'Record a reply' }).click();
    await page.evaluate(() => phone.play(0.3, 1, 'mic'));
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Send in Portuguese' }).click();
    await page.getByText('Your own voice didn’t come through').waitFor({ timeout: 25000 });
    assert.equal(await page.evaluate(() => phone.shared), null, 'nothing is sent behind your back');
    await page.getByRole('button', { name: 'Send in Fala’s voice' }).click();
    await page.waitForFunction(() => phone.shared);
    await close();
  },

  async 'pill: uses the voice you picked instead, if you picked one'() {
    const { page, seen, close } = await open({ path: 'pill.html', init: fakePhone });
    await page.getByRole('button', { name: 'Start' }).click();
    await page.evaluate(() => phone.play(0.3, 1));
    await page.waitForTimeout(500);
    assert.equal(seen.live[0].voice, 'Orus');
    await close();
  },

  async 'when things go wrong it says so and keeps the text'() {
    const { page, plan, shot, addNote, close } = await open();
    plan.ttsFails = true;
    await page.locator('#empty').click();
    await page.evaluate(() => new AudioContext().resume());
    await addNote();
    await page.getByText('total nightmare').waitFor();
    plan.reply = 'L|none';
    await addNote();
    await page.getByText('No one’s speaking in this recording').waitFor();
    plan.failModels = ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
    await addNote();
    await page.getByText('allowance is used up').waitFor();
    await shot('8-errors');
    plan.failModels = [];
    plan.ttsFails = false;
    plan.reply = EN;
    await page.getByRole('button', { name: 'Try again' }).last().click();
    await page.getByText('Chego aí às três').waitFor();
    await page.setInputFiles('#file', { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('x') });
    await page.getByText('Fala only reads audio').waitFor();
    await close();
  },

  async 'notes survive a reload, and deleting can be undone'() {
    const { page, addNote, close } = await open();
    await addNote();
    await page.getByText('total nightmare').waitFor();
    await page.evaluate(async () => {
      const { loadNotes } = await import('./js/store.js');
      while (!((await loadNotes())[0]?.voice?.blob.size > 1000)) await new Promise((r) => setTimeout(r, 100));
    });
    await page.reload();
    await page.getByText('total nightmare').waitFor();
    assert.equal(await page.locator('.wave input').isDisabled(), false, 'the audio is kept too');
    await page.getByRole('button', { name: 'Delete note' }).click();
    assert.equal(await page.locator('.note').count(), 0);
    await page.getByRole('button', { name: 'Undo' }).click();
    assert.equal(await page.locator('.note').count(), 1);
    await close();
  },

  async 'looks: dark mode and wave colours apply at once and stick'() {
    const { page, close } = await open({ options: { colorScheme: 'light' } });
    const now = () => page.evaluate(() => {
      const { classList, dataset } = document.documentElement;
      const rgb = getComputedStyle(document.body).backgroundColor.match(/\d+/g).map(Number);
      return { dark: classList.contains('dark'), waves: dataset.waves, ground: Math.max(...rgb) };
    });
    assert.deepEqual(await now(), { dark: false, waves: 'green', ground: 236 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.classList.contains('dark')); // auto follows the device
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Light', { exact: true }).check({ force: true });
    assert.equal((await now()).dark, false, 'light wins over a dark device');
    await page.getByLabel('Dark', { exact: true }).check({ force: true });
    await page.getByLabel('Lilac').check({ force: true });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.reload();
    const after = await now();
    assert.ok(after.dark && after.waves === 'lilac' && after.ground < 60, JSON.stringify(after));
    await close();
  },

  async 'fits small and large screens'() {
    for (const [width, height, colorScheme] of [[320, 568, 'dark'], [390, 844, 'dark'], [1280, 800, 'light']]) {
      const { page, shot, addNote, close } = await open({ options: { viewport: { width, height }, colorScheme, deviceScaleFactor: 1 } });
      await addNote();
      await page.getByText('total nightmare').waitFor();
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `no sideways scroll at ${width}`);
      const clipped = await page.evaluate(() => [...document.querySelectorAll('.bar > *, .dock .idle > *')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; }).length);
      assert.equal(clipped, 0, `controls stay on screen at ${width}`);
      await shot(`9-${width}`);
      await close();
    }
  },

  // Playwright can only watch service workers in Chromium.
  ...(engine === 'chromium' && {
    async 'the Android share sheet hands notes over, even offline'() {
      const { context, page } = await newPage(browser, { serviceWorkers: 'allow' });
      await page.goto(site.home);
      await page.evaluate(() => {
        localStorage.setItem('fala.key', '"x"');
        return navigator.serviceWorker.ready;
      });
      await page.reload();
      await context.setOffline(true);
      await page.evaluate((bytes) => {
        const form = document.createElement('form');
        Object.assign(form, { method: 'POST', action: './share', enctype: 'multipart/form-data' });
        const input = Object.assign(document.createElement('input'), { type: 'file', name: 'audio' });
        const bag = new DataTransfer();
        bag.items.add(new File([new Uint8Array(bytes)], 'PTT-20261229-WA0001.opus', { type: 'audio/ogg; codecs=opus' }));
        input.files = bag.files;
        form.append(input);
        document.body.append(form);
        form.submit();
      }, [...readFileSync(NOTE)]);
      await page.waitForURL(site.home);
      await page.locator('.note').waitFor();
      await page.getByText('You’re offline').waitFor();
      await context.close();
    },
  }),
});

await browser.close();
site.close();
