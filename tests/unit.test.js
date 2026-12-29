import assert from 'node:assert/strict';
import test from 'node:test';
import { joinSentences, LANGUAGES, matchLanguage, shortName } from '../js/languages.js';
import { parseNote, readEvents } from '../js/parse.js';
import { base64ToBytes, bytesToBase64, encodeWav, pcmReader, peaksOf, toFloat, toInt16 } from '../js/pcm.js';
import { TurnLog } from '../js/turns.js';

const joinText = (pairs, side) => joinSentences(pairs.map((p) => p[side]), 'en');
const REPLY = `L|pt
O|E aí, mano, beleza?
T|Hey man, how's it going?
O|O busão quebrou.
T|The bus broke down.
N|busão|slang for bus`;

test('reads a finished reply', () => {
  const note = parseNote(REPLY);
  assert.equal(note.lang, 'pt');
  assert.equal(joinText(note.pairs, 't'), "Hey man, how's it going? The bus broke down.");
  assert.equal(joinText(note.pairs, 'o'), 'E aí, mano, beleza? O busão quebrou.');
  assert.deepEqual(note.slang, [{ term: 'busão', means: 'slang for bus' }]);
});

test('never breaks on a reply cut off at any point', () => {
  let longest = 0;
  for (let i = 0; i <= REPLY.length; i++) {
    const text = joinText(parseNote(REPLY.slice(0, i)).pairs, 't');
    assert.ok(text.length >= longest, 'text already on screen should not vanish');
    longest = text.length;
  }
});

test('takes any language, and knows silence when it sees it', () => {
  assert.equal(parseNote('L|es').lang, 'es');
  assert.equal(parseNote('L|pt-BR').lang, 'pt-BR');
  assert.equal(parseNote('L|none').lang, 'none');
  assert.equal(parseNote('L|I am not sure').lang, null);
  assert.equal(parseNote('').lang, null);
});

test('language codes from models and browsers land on the listed ones', () => {
  const want = { pt: 'pt-BR', 'pt-pt': 'pt-PT', 'en-GB': 'en', zh: 'zh-Hans', 'zh-TW': 'zh-Hans', no: 'nb', tl: 'fil', 'es-419': 'es', xx: null, '': null };
  for (const [from, to] of Object.entries(want)) assert.equal(matchLanguage(from), to, from);
  assert.equal(new Set(LANGUAGES.map((l) => l.name)).size, LANGUAGES.length, 'every language has its own name');
  assert.ok(LANGUAGES.every((l) => !/^[a-z]{2,3}$/.test(l.name)), 'no raw codes in the list');
  assert.equal(shortName('pt-BR'), 'Portuguese');
});

test('sentences are joined the way each script expects', () => {
  assert.equal(joinSentences(['Oi.', '', 'Tudo bem?'], 'pt-BR'), 'Oi. Tudo bem?');
  assert.equal(joinSentences(['元気？', '明日来る？'], 'ja'), '元気？明日来る？');
});

test('puts events back together when the network splits them', async () => {
  const bytes = new TextEncoder().encode('event: x\ndata: {"a":"é"}\r\n\r\ndata: {"a":2}\n\ndata: [DONE]\n\ndata: {"a":3}');
  for (const size of [1, 3, 7, 500]) {
    const body = new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
        c.close();
      },
    });
    const got = [];
    for await (const e of readEvents(body)) got.push(e.a);
    assert.deepEqual(got, ['é', 2, 3]);
  }
});

test('keeps samples aligned when a chunk ends mid-sample', () => {
  const want = Int16Array.from([1, -2, 300, -32768, 32767]);
  const bytes = new Uint8Array(want.buffer);
  for (let cut = 0; cut <= bytes.length; cut++) {
    const read = pcmReader();
    assert.deepEqual([...read(bytes.slice(0, cut)), ...read(bytes.slice(cut))], [...want]);
  }
});

test('audio conversions round-trip', () => {
  const samples = Int16Array.from({ length: 5000 }, (_, i) => Math.sin(i / 9) * 20000);
  const wav = encodeWav(samples, 16000);
  assert.equal(wav.length, 44 + samples.length * 2);
  assert.equal(new DataView(wav.buffer).getUint32(24, true), 16000);
  assert.deepEqual(base64ToBytes(bytesToBase64(wav)), wav);
  const back = toInt16(toFloat(samples));
  assert.ok(back.every((v, i) => Math.abs(v - samples[i]) <= 1));
  const peaks = peaksOf(toFloat(samples));
  assert.equal(peaks.length, 56);
  assert.equal(Math.max(...peaks), 1);
});

test('live: each side of the chat lands in its own turn', () => {
  const log = new TurnLog('en', 'pt-BR');
  // Both sessions transcribe the same Portuguese; only the English one answers.
  log.input('en', 'Você vem ', 'pt');
  log.input('pt-BR', 'Você vem ', 'pt');
  log.output('en', 'Are you ', 100);
  log.input('en', 'amanhã?', 'pt');
  log.output('en', 'coming tomorrow?', 600);
  log.input('en', 'Yeah, at three.', 'en');
  log.input('pt-BR', 'Yeah, at three.', 'en');
  log.output('pt-BR', 'Sim, às três.', 1200);
  assert.deepEqual(log.pairs(), [
    { from: 'pt-BR', to: 'en', o: 'Você vem amanhã?', t: 'Are you coming tomorrow?' },
    { from: 'en', to: 'pt-BR', o: 'Yeah, at three.', t: 'Sim, às três.' },
  ]);
});

test('live: works when the service leaves out language codes', () => {
  const log = new TurnLog('en', 'pt-BR');
  for (const to of ['en', 'pt-BR']) log.input(to, 'Oi, tudo bem?');
  log.output('en', 'Hey, how are you?', 0);
  for (const to of ['en', 'pt-BR']) log.input(to, 'All good.');
  log.output('pt-BR', 'Tudo certo.', 900);
  assert.equal(log.pairs()[1].o, 'All good.');
});

test('live: a pause starts a new turn', () => {
  const log = new TurnLog('en', 'pt-BR');
  log.output('en', 'One.', 0);
  log.settle(5000);
  log.input('en', 'Dois.', 'pt');
  log.output('en', 'Two.', 6000);
  assert.deepEqual(log.pairs().map((p) => [p.o, p.t]), [['', 'One.'], ['Dois.', 'Two.']]);
});
