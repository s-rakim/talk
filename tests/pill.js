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
        if (/[^A=]/.test(msg.realtimeInput.audio.data)) this.loud++;
      }
    }
    close() {}
  };
  localStorage.setItem('fala.key', '"test"');
};

export const heard = (pill) => pill.evaluate(() => window.links.map(({ to, heard, loud }) => ({ to, heard, loud })));

export async function talk(pill) {
  await pill.evaluate(() => {
    const en = window.links.filter((l) => l.to === 'en').pop();
    en.say({ serverContent: { inputTranscription: { text: 'E aí, mano! Sábado o churrasco é lá em casa, umas três da tarde.', languageCode: 'pt-BR' } } });
    en.say({ serverContent: { outputTranscription: { text: 'Hey man! Saturday the barbecue’s at my place, around three.' } } });
  });
  await pill.waitForFunction(() => document.querySelector('#captions').innerText.includes('barbecue'));
}

export const pick = (pill, kind) => pill.evaluate((k) => {
  const radio = document.querySelector(`[name=source][value=${k}]`);
  radio.checked = true;
  radio.dispatchEvent(new Event('change', { bubbles: true }));
}, kind);

export const status = (pill) => pill.evaluate(() => document.querySelector('#status').textContent);

export async function micWorks(pill) {
  await pill.evaluate(() => (window.links.length = 0));
  await pick(pill, 'mic');
  if (!(await pill.evaluate(() => document.querySelector('.live')))) await pill.evaluate(() => document.querySelector('#go').click());
  await pill.waitForFunction(() => window.links.length === 2 && window.links.every((l) => l.heard > 10));
  const links = await heard(pill);
  assert.deepEqual(links.map((l) => l.to).sort(), ['en', 'pt-BR'], 'the microphone is translated both ways');
  return links;
}
