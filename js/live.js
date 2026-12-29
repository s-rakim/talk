import { audioContext, meter, StreamPlayer } from './audio.js';
import { base64ToBytes, bytesToBase64, pcmReader } from './pcm.js';
import { TurnLog } from './turns.js';

const MODEL = 'models/gemini-4-live-translate';
const URL_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const HINT =
  'You are interpreting a relaxed chat between two close friends. ' +
  'Keep it casual and natural, match their slang, and keep names and numbers exact.';

// One translation session, always into a single target language.
class Link {
  constructor({ key, target, onInput, onOutput, onAudio, onDrop }) {
    Object.assign(this, { key, target, onInput, onOutput, onAudio, onDrop });
    this.read = pcmReader();
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = (this.ws = new WebSocket(`${URL_BASE}?key=${encodeURIComponent(this.key)}`));
      const late = setTimeout(() => ws.close(), 12000);
      ws.onopen = () => ws.send(JSON.stringify({
        setup: {
          model: MODEL,
          systemInstruction: { parts: [{ text: HINT }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          generationConfig: {
            responseModalities: ['AUDIO'],
            translationConfig: { targetLanguageCode: this.target, echoTargetLanguage: false },
          },
        },
      }));
      ws.onmessage = async ({ data }) => {
        const msg = JSON.parse(typeof data === 'string' ? data : await data.text());
        if (msg.setupComplete) {
          clearTimeout(late);
          this.ready = true;
          resolve(this);
        }
        const c = msg.serverContent;
        if (c?.inputTranscription?.text) this.onInput?.(c.inputTranscription.text, c.inputTranscription.languageCode);
        if (c?.outputTranscription?.text) this.onOutput?.(c.outputTranscription.text);
        for (const part of c?.modelTurn?.parts ?? []) {
          if (!part.inlineData?.data) continue;
          const samples = this.read(base64ToBytes(part.inlineData.data));
          if (samples.length) this.onAudio?.(samples);
        }
      };
      ws.onclose = ({ code, reason }) => {
        clearTimeout(late);
        const err = liveError(code, reason);
        if (!this.ready) reject(err);
        else if (!this.closed) this.onDrop?.(err);
        this.ready = false;
      };
    });
  }

  send(int16) {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.ready) return;
    const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
    this.ws.send(JSON.stringify({
      realtimeInput: { audio: { data: bytesToBase64(bytes), mimeType: 'audio/pcm;rate=16000' } },
    }));
  }

  finish() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    }
  }

  close() {
    this.closed = true;
    this.ws?.close(1000);
  }
}

function liveError(code, reason = '') {
  console.warn('Live closed', code, reason);
  if (/api key|permission|credential/i.test(reason)) return new Error('Google rejected your Gemini key. Check it in Settings.');
  if (/quota|exhaust|billing/i.test(reason)) return new Error('Your Gemini allowance is used up for now. Try again later.');
  return new Error('The live connection dropped. Check your internet and start again.');
}

export async function openSource(kind) {
  if (kind === 'tab') {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { suppressLocalAudioPlayback: false } });
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('That share has no sound. Pick a browser tab and tick “Share tab audio”.');
    }
    return stream;
  }
  if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
}

const SILENCE = new Int16Array(1600);

export class Interpreter {
  constructor({ key, mine, theirs, aloud, onTurns, onLevel, onEnd }) {
    Object.assign(this, { key, aloud, onTurns, onLevel, onEnd });
    this.sides = [mine, theirs];
    this.log = new TurnLog(mine, theirs);
    this.links = {};
    this.voices = {};
    this.drops = 0;
  }

  async start(stream) {
    this.stream = stream;
    const ctx = audioContext();
    for (const to of this.sides) this.voices[to] = new StreamPlayer();
    try {
      await Promise.all([
        ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url)),
        ...this.sides.map((to) => this.connect(to)),
      ]);
    } catch (err) {
      this.stop();
      throw err;
    }
    if (this.stopped) return;

    const src = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    this.mic = new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 0 });
    this.mic.port.onmessage = ({ data }) => this.feed(data);
    src.connect(this.mic);
    this.unmeter = meter(ctx, src, this.onLevel);
    this.timer = setInterval(() => this.log.settle(performance.now()), 400);
    stream.getAudioTracks()[0].onended = () => this.stop();
  }

  async connect(to) {
    const link = new Link({
      key: this.key,
      target: to,
      onInput: (text, lang) => {
        this.log.input(to, text, lang);
        this.onTurns(this.log.pairs());
      },
      onOutput: (text) => {
        this.log.output(to, text, performance.now());
        this.onTurns(this.log.pairs());
      },
      onAudio: (samples) => {
        if (!this.aloud) return;
        const voice = this.voices[to];
        voice.push(samples);
        voice.chunks.length = 0;
      },
      onDrop: (err) => this.reconnect(to, err),
    });
    this.links[to] = link;
    await link.open();
    if (this.stopped) link.close();
  }

  async reconnect(to, err) {
    if (this.stopped) return;
    if (++this.drops > 4) return this.stop(err);
    try {
      await this.connect(to);
    } catch (again) {
      this.stop(again);
    }
  }

  // While a translation plays through the speaker, the other session would hear
  // it and translate it straight back. It gets silence until the speaker is done.
  feed(slice) {
    const [mine, theirs] = this.sides;
    for (const [to, other] of [[mine, theirs], [theirs, mine]]) {
      const voice = this.voices[other];
      const echo = this.aloud && voice.next + 0.25 > voice.ctx.currentTime;
      this.links[to].send(echo ? SILENCE : slice);
    }
  }

  setAloud(on) {
    this.aloud = on;
    if (on) return;
    for (const to of this.sides) {
      this.voices[to].mute();
      this.voices[to] = new StreamPlayer();
    }
  }

  stop(err) {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    this.unmeter?.();
    this.mic?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    Object.values(this.links).forEach((l) => l.close());
    Object.values(this.voices).forEach((v) => v.mute());
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    this.onEnd(this.log.pairs(), err);
  }
}

// Retells a finished recording in the speaker's own voice. It is fed at normal
// speed, so the translation keeps pace with the original.
export async function retell({ key, samples, target, onChunk, signal }) {
  let last = 0;
  let dropped;
  const link = new Link({
    key,
    target,
    onAudio: (chunk) => {
      last = performance.now();
      onChunk(chunk);
    },
    onDrop: (err) => (dropped = err),
  });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await link.open();
  try {
    const began = performance.now();
    for (let i = 0; i < samples.length && !dropped && !signal?.aborted; i += 1600) {
      link.send(samples.slice(i, i + 1600));
      await wait(began + (i / 1600 + 1) * 100 - performance.now());
    }
    link.finish();
    const ended = performance.now();
    while (!dropped && !signal?.aborted && performance.now() - Math.max(last, ended) < 3500) await wait(200);
    if (!last) throw dropped ?? new Error('Nothing came back.');
  } finally {
    link.close();
  }
}
