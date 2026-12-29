// Checks shared by the Android and Windows pills. The page is the same in both,
// so only the way it's reached differs.
import assert from 'node:assert/strict';

// Replaces the socket inside the page: it answers the setup, counts what it
// hears, and lets the test speak for Gemini.
export const fakeGemini = () => {
  window.links = [];
  window.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      window.links.push(this);
      Object.assign(this, { heard: 0, loud: 0 });
      setTimeout(() => this.onopen());
    }
    say(content) {
      this.onmessage({ data: JSON.stringify(content) });
    }
    send(raw) {
      const msg = JSON.parse(raw);
      if (msg.setup) {
        this.to = msg.setup.generationConfig.translationConfig.targetLanguageCode;
        setTimeout(() => this.say({ setupComplete: {} }), 50);
      }
      if (msg.realtimeInput?.audio) {
        this.heard++;
        const raw = atob(msg.realtimeInput.audio.data);
        const pcm = new Int16Array(Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer);
        const peak = pcm.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
        if (peak > 300) this.loud++;
        this.peak = Math.max(this.peak ?? 0, peak);
      }
    }
    close() {}
  };
  localStorage.setItem('fala.key', '"test"');
};

export const heard = (pill) => pill.evaluate(() => window.links.map(({ to, heard, loud, peak }) => ({ to, heard, loud, peak })));

export async function talk(pill) {
  await pill.evaluate(() => {
    const en = window.links.filter((l) => l.to === 'en').pop();
    en.say({ serverContent: { inputTranscription: { text: 'E aí, mano! Sábado o churrasco é lá em casa, umas três da tarde.', languageCode: 'pt-BR' } } });
    en.say({ serverContent: { outputTranscription: { text: 'Hey man! Saturday the barbecue’s at my place, around three.' } } });
  });
  await pill.waitForFunction(() => document.querySelector('#captions').innerText.includes('barbecue'));
}

const click = (pill, id) => pill.evaluate((i) => document.getElementById(i).click(), id);

export async function start(pill, kind) {
  await pill.evaluate((k) => {
    if (document.body.classList.contains('on')) document.querySelector('#go').click();
    window.links.length = 0;
    const radio = document.querySelector(`[name=source][value=${k}]`);
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  }, kind);
  await click(pill, 'go');
}
export const stop = (pill) => click(pill, 'go');

export const listen = (pill) => pill.evaluate(() => {
  const radio = document.querySelector('[name=mode][value=listen]');
  radio.checked = true;
  radio.dispatchEvent(new Event('change', { bubbles: true }));
});

// Two seconds of a hum, standing in for the translated voice.
export const speakUp = (pill) => pill.evaluate(() => {
  const pcm = new Int16Array(48000).map((_, i) => Math.sin(i / 20) * 6000);
  let raw = '';
  for (const b of new Uint8Array(pcm.buffer)) raw += String.fromCharCode(b);
  window.links.at(-1).say({ serverContent: { modelTurn: { parts: [{ inlineData: { data: btoa(raw) } }] } } });
});

export const status = (pill) => pill.evaluate(() => ({
  on: document.body.classList.contains('on'),
  view: document.querySelector('#panel').hidden ? null : document.querySelector('#panel').dataset.view,
  says: document.querySelector('#message').textContent,
}));

export async function micWorks(pill) {
  await start(pill, 'mic');
  await pill.waitForFunction(() => window.links.length === 2 && window.links.every((l) => l.heard > 25));
  const links = await heard(pill);
  assert.deepEqual(links.map((l) => l.to).sort(), ['en', 'pt-BR'], 'the microphone is translated both ways');
  return links;
}
