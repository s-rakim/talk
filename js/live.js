import { audioContext, StreamPlayer } from './audio.js';
import { base64ToBytes, bytesToBase64, pcmReader } from './pcm.js';
import { TurnLog } from './turns.js';

const MODEL = 'models/gemini-4-live-translate';
const URL_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const HINT =
  'You are interpreting a relaxed chat between two close friends. ' +
  'Keep it casual and natural, match their slang, and keep names and numbers exact.';

const SLICE = 640; // 40 ms at 16 kHz
const MOST_QUEUED = 250; // 10 seconds

// One translation session, always into a single target language. Sound sent
// while it's still connecting is held and goes out the moment it's ready.
export class Link {
  // Without a `voice` Gemini copies whoever is speaking.
  // `tail` is how many seconds of quiet to keep after someone speaks.
  constructor({ key, target, voice, echo = false, tail = 0.3, onInput, onOutput, onAudio, onDrop }) {
    Object.assign(this, { key, target, voice, echo, tail, onInput, onOutput, onAudio, onDrop });
    this.read = pcmReader();
    this.held = [];
    this.silence = Infinity;
    this.inputs = this.outputs = 0;
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = (this.ws = new WebSocket(`${URL_BASE}?key=${encodeURIComponent(this.key)}`));
      const late = setTimeout(() => ws.close(), 8000);
      ws.onopen = () => ws.send(JSON.stringify({
        setup: {
          model: MODEL,
          systemInstruction: { parts: [{ text: HINT }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          generationConfig: {
            responseModalities: ['AUDIO'],
            ...(this.voice && { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voice } } } }),
            translationConfig: { targetLanguageCode: this.target, echoTargetLanguage: this.echo },
          },
        },
      }));
      ws.onmessage = async ({ data }) => {
        const msg = JSON.parse(typeof data === 'string' ? data : await data.text());
        if (msg.setupComplete) {
          clearTimeout(late);
          this.ready = true;
          for (const slice of this.held.splice(0)) this.send(slice);
          resolve(this);
        }
        const c = msg.serverContent;
        if (c?.inputTranscription?.text) this.inputs++;
        if (c?.outputTranscription?.text) this.outputs++;
        if (c?.inputTranscription?.text) this.onInput?.(c.inputTranscription.text, c.inputTranscription.languageCode);
        if (c?.outputTranscription?.text) this.onOutput?.(c.outputTranscription.text);
        for (const part of c?.modelTurn?.parts ?? []) {
          if (!part.inlineData?.data) continue;
          const samples = this.read(base64ToBytes(part.inlineData.data));
          if (samples.length) this.sound(samples);
        }
        if (c?.turnComplete) this.complete = true;
      };
      ws.onclose = ({ code, reason }) => {
        clearTimeout(late);
        const err = this.closed ? new Error('Stopped') : liveError(code, reason);
        if (!this.ready) reject(err);
        else if (!this.closed) this.onDrop?.(err);
        this.ready = false;
      };
    });
  }

  // Gemini streams audio without ever pausing, silence included. Only speech and
  // short pauses are passed on, or it would seem to be talking all the time.
  sound(samples) {
    if (samples.some((v) => v > 250 || v < -250)) {
      this.silence = 0;
      this.spokeAt = performance.now();
    } else this.silence += samples.length;
    if (this.silence <= this.tail * 24000) this.onAudio?.(samples);
  }

  // Whether the last of the translation has arrived after finish(). There's no
  // signal for it: every stretch heard gets one translated, then it goes quiet.
  get drained() {
    const now = performance.now();
    const since = now - this.finishedAt;
    if (this.complete && this.spokeAt) return true;
    if (!this.spokeAt) return since > 7000;
    if (since > 15000) return true;
    return since > 2500 && this.outputs >= this.inputs && now - this.spokeAt > 1200;
  }

  send(int16) {
    if (!this.ready) {
      if (!this.closed && this.held.length < MOST_QUEUED) this.held.push(int16);
      return;
    }
    if (this.ws.readyState !== WebSocket.OPEN) return;
    const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
    this.ws.send(JSON.stringify({
      realtimeInput: { audio: { data: bytesToBase64(bytes), mimeType: 'audio/pcm;rate=16000' } },
    }));
  }

  finish() {
    this.finishedAt = performance.now();
    this.complete = false;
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

const micStream = () => {
  if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
};

// Returns the sources to listen to: `mic`, `system` or both. System sound is a
// browser tab on the web and everything that's playing in the Windows app.
export async function openSources(kind) {
  if (kind === 'mic') return { mic: await micStream() };
  const system = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { suppressLocalAudioPlayback: false } });
  if (!system.getAudioTracks().length) {
    system.getTracks().forEach((t) => t.stop());
    throw new Error('That share has no sound. Pick a browser tab and tick “Share tab audio”.');
  }
  if (kind === 'system') return { system };
  // Without a microphone it can still translate what's playing.
  const mic = await micStream().catch(() => null);
  return mic ? { system, mic } : { system };
}

export function closeSources(sources) {
  for (const s of Object.values(sources)) {
    if (s.listen) s.stop();
    else s.getTracks().forEach((t) => t.stop());
  }
}

// Calls back with 40 ms slices of 16 kHz sound. Resolves to a function that
// stops listening.
export async function listenTo(source, onSlice, onGone) {
  if (source.listen) {
    source.listen(onSlice);
    return () => source.stop();
  }
  const ctx = audioContext();
  await ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
  const node = new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 0 });
  node.port.onmessage = ({ data }) => onSlice(data);
  const [track] = source.getAudioTracks();
  const src = ctx.createMediaStreamSource(new MediaStream([track]));
  src.connect(node);
  track.onended = () => onGone?.();
  return () => {
    node.port.onmessage = null;
    src.disconnect();
    source.getTracks().forEach((t) => t.stop());
  };
}

export const loudness = (slice) => {
  let sum = 0;
  for (const s of slice) sum += s * s;
  return Math.sqrt(sum / slice.length) / 0x8000;
};

const SILENCE = new Int16Array(SLICE);

export class Interpreter {
  // `oneWay` skips the session that translates your own speech, for audio that
  // only ever carries the other side.
  // `voiceIn` and `voiceOut` name fixed voices for each direction. Left out, the
  // translation sounds like the person who said it.
  // `takeover` means other apps are muted, so speech that needs no translation is
  // repeated instead of skipped. `makeVoice` says where translations are played.
  constructor({ key, mine, theirs, oneWay, aloud, takeover, makeVoice, voiceIn, voiceOut, onTurns, onLevel, onEnd }) {
    Object.assign(this, { key, aloud, takeover, onTurns, onLevel, onEnd });
    this.makeVoice = makeVoice ?? (() => new StreamPlayer({ eager: true }));
    this.sides = oneWay ? [mine] : [mine, theirs];
    this.across = { [mine]: theirs, [theirs]: mine };
    this.speakers = { [mine]: voiceIn, [theirs]: voiceOut };
    this.log = new TurnLog(mine, theirs);
    this.links = {};
    this.voices = {};
    this.drops = 0;
  }

  // Takes { mic, system }, either or both. Each is a MediaStream, or anything with
  // listen(callback) and stop() that delivers 40 ms slices of 16 kHz audio. Listening starts before the connection
  // is up, so the first words aren't lost.
  async start(sources) {
    this.sources = sources;
    for (const to of this.sides) this.voices[to] = this.makeVoice();
    this.timer = setInterval(() => this.log.settle(performance.now()), 400);
    const listening = Object.entries(sources).map(([from, source]) =>
      listenTo(source, (slice) => this.feed(slice, from), () => this.stop()));
    try {
      await Promise.all([...listening, ...this.sides.map((to) => this.connect(to))]);
    } catch (err) {
      this.stop();
      throw err;
    } finally {
      this.unlisten = (await Promise.allSettled(listening)).map((r) => r.value);
      if (this.stopped) this.unlisten.forEach((off) => off?.());
    }
  }

  // Tells Gemini the speaker has finished, so the last words come out now.
  flush() {
    Object.values(this.links).forEach((l) => l.finish());
  }

  get speaking() {
    return Object.values(this.voices).some((v) => v.playing);
  }

  async connect(to) {
    const link = new Link({
      key: this.key,
      target: to,
      voice: this.speakers[to],
      echo: !!this.takeover && this.sides.length === 1,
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

  // What's playing on the device goes to the session that translates into your
  // language, and your microphone goes to the one that translates into theirs.
  // When nothing is playing the microphone feeds both, for people in the room.
  feed(slice, from) {
    const [mine, theirs] = this.sides;
    const now = performance.now();
    const loud = loudness(slice);
    this.onLevel(Math.min(1, loud * 5), from);
    if (from === 'system') {
      if (loud > 0.003) this.playingAt = now;
      if (this.playing(now) || !this.sources.mic) this.give(mine, slice);
      return;
    }
    // The microphone also picks up the speaker, so it waits while sound plays.
    const playing = this.playing(now);
    if (!playing) this.give(mine, slice);
    if (theirs) this.give(theirs, playing ? SILENCE : slice);
  }

  playing(now) {
    return now - (this.playingAt ?? -1e9) < 300;
  }

  // While a translation is being spoken, the other session would hear it and
  // translate it straight back. It gets silence until the speaker is done.
  give(to, slice) {
    const voice = this.voices[this.across[to]];
    const echo = this.aloud && voice && voice.left > -0.25;
    this.links[to]?.send(echo ? SILENCE : slice);
  }

  setAloud(on) {
    this.aloud = on;
    if (on) return;
    for (const to of this.sides) {
      this.voices[to].mute();
      this.voices[to] = this.makeVoice();
    }
  }

  stop(err) {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    this.unlisten?.forEach((off) => off?.());
    closeSources(this.sources ?? {});
    this.onLevel(0);
    Object.values(this.links).forEach((l) => l.close());
    Object.values(this.voices).forEach((v) => v.mute());
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    this.onEnd(this.log.pairs(), err);
  }
}

// Retells a finished recording in the speaker's own voice, starting within a
// couple of seconds however long the note is. It is fed at normal speed, so the
// translation keeps pace with the original.
export async function retell({ key, samples, target, onChunk, onText, signal }) {
  let dropped;
  let voiced = 0;
  const text = { heard: '', said: '', lang: null };
  const link = new Link({
    key,
    target,
    tail: 0.7,
    onAudio: onChunk,
    onInput: (more, lang) => {
      text.heard += more;
      text.lang = lang ?? text.lang;
    },
    onOutput: (more) => {
      text.said += more;
      onText?.(text);
    },
    onDrop: (err) => (dropped = err),
  });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const check = () => {
    if (dropped) throw dropped;
    signal?.throwIfAborted();
    if (!link.spokeAt && voiced && performance.now() - voiced > 9000) throw new Error('The live voice didn’t answer.');
  };
  const opening = link.open();
  opening.catch((err) => (dropped = err));
  try {
    const began = performance.now();
    for (let i = 0; i < samples.length; i += SLICE) {
      check();
      const slice = samples.slice(i, i + SLICE);
      if (!voiced && slice.some((v) => Math.abs(v) > 600)) voiced = performance.now();
      link.send(slice);
      await wait(began + (i / SLICE + 1) * 40 - performance.now());
    }
    await opening;
    link.finish();
    while (!link.drained) {
      check();
      await wait(80);
    }
    if (!link.spokeAt) throw new Error('The live voice didn’t answer.');
    return { heard: text.heard.trim(), said: text.said.trim(), lang: text.lang };
  } finally {
    link.close();
  }
}
