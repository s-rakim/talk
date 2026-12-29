import { concatInt16, encodeWav, peaksOf, toFloat, toInt16 } from './pcm.js';

let context;
export function audioContext() {
  if (!context) {
    context = new AudioContext();
    // Without this an iPhone on silent mutes the translation.
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  }
  return context;
}

// Browsers only allow sound after a tap, so this runs inside click handlers.
export async function unlock() {
  const ctx = audioContext();
  if (ctx.state !== 'running') await ctx.resume().catch(() => {});
}

export const canPlayNow = () => context?.state === 'running';

const TYPES = {
  ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', mp3: 'audio/mp3', mpeg: 'audio/mp3', mpga: 'audio/mp3',
  wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac', m4a: 'audio/m4a', mp4: 'audio/m4a', webm: 'audio/webm',
};
const PLAIN = ['audio/ogg', 'audio/mp3', 'audio/wav', 'audio/flac', 'audio/aac'];

export function audioType(file) {
  const ext = file.name?.split('.').pop().toLowerCase();
  if (TYPES[ext]) return TYPES[ext];
  const sub = file.type.split(';')[0].split('/')[1]?.replace(/^x-/, '');
  return TYPES[sub] ?? null;
}

export async function decode(blob, rate = 16000) {
  const decoder = new OfflineAudioContext(1, 1, 44100);
  const full = await decoder.decodeAudioData(await blob.arrayBuffer());
  const mix = new OfflineAudioContext(1, Math.max(1, Math.ceil(full.duration * rate)), rate);
  const src = mix.createBufferSource();
  src.buffer = full;
  src.connect(mix.destination);
  src.start();
  const samples = (await mix.startRendering()).getChannelData(0);
  return { samples, rate, duration: full.duration, peaks: peaksOf(samples) };
}

// WhatsApp notes go up untouched because they are tiny. Containers Gemini can be
// fussy about are turned into 16 kHz WAV first.
export async function forUpload(blob, type, decoded) {
  if (PLAIN.includes(type) || !decoded) return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: type };
  return { bytes: encodeWav(toInt16(decoded.samples), decoded.rate), mime: 'audio/wav' };
}

export class Recorder {
  async start(onLevel) {
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const ctx = audioContext();
    this.meter = meter(ctx, ctx.createMediaStreamSource(this.stream), onLevel);
    this.recorder = new MediaRecorder(this.stream);
    this.parts = [];
    this.recorder.ondataavailable = (e) => e.data.size && this.parts.push(e.data);
    this.recorder.start(250);
    this.began = performance.now();
  }

  get seconds() {
    return (performance.now() - this.began) / 1000;
  }

  async stop() {
    const done = new Promise((resolve) => (this.recorder.onstop = resolve));
    this.recorder.stop();
    await done;
    this.release();
    return new Blob(this.parts, { type: this.recorder.mimeType });
  }

  release() {
    this.meter?.();
    this.stream?.getTracks().forEach((t) => t.stop());
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  }
}

// Reports loudness from 0 to 1 every frame. Returns a function that stops it.
export function meter(ctx, node, onLevel) {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  node.connect(analyser);
  const data = new Float32Array(analyser.fftSize);
  let frame = requestAnimationFrame(function tick() {
    analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (const s of data) sum += s * s;
    onLevel(Math.min(1, Math.sqrt(sum / data.length) * 5));
    frame = requestAnimationFrame(tick);
  });
  return () => {
    cancelAnimationFrame(frame);
    analyser.disconnect();
    onLevel(0);
  };
}

// Plays PCM as it arrives and keeps a copy so it can be replayed and shared.
export class StreamPlayer {
  // `eager` starts sooner and speeds up slightly when it falls behind, for live
  // speech where being late is worse than being a touch quick.
  constructor({ rate = 24000, sound = true, eager = false, onLevel, onEnd } = {}) {
    this.ctx = audioContext();
    this.rate = rate;
    this.sound = sound;
    this.eager = eager;
    this.onEnd = onEnd;
    this.chunks = [];
    this.out = this.ctx.createGain();
    this.out.connect(this.ctx.destination);
    this.unmeter = sound && onLevel ? meter(this.ctx, this.out, onLevel) : null;
    this.next = 0;
    this.live = new Set();
  }

  push(int16) {
    this.chunks.push(int16);
    if (!this.sound) return;
    const buffer = this.ctx.createBuffer(1, int16.length, this.rate);
    buffer.copyToChannel(toFloat(int16), 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.out);
    const now = this.ctx.currentTime;
    const pace = this.eager && this.next - now > 1.2 ? 1.07 : 1;
    src.playbackRate.value = pace;
    this.next = Math.max(this.next, now + (this.eager ? 0.06 : 0.12));
    src.start(this.next);
    this.next += buffer.duration / pace;
    this.live.add(src);
    src.onended = () => {
      this.live.delete(src);
      this.settle();
    };
  }

  end() {
    this.finished = true;
    this.settle();
  }

  settle() {
    if (!this.finished || this.live.size || this.closed) return;
    this.close();
    this.onEnd?.();
  }

  // Silences what is queued. Chunks still coming in are kept for the replay.
  mute() {
    this.sound = false;
    for (const src of this.live) {
      src.onended = null;
      src.stop();
    }
    this.live.clear();
    this.close();
  }

  close() {
    this.closed = true;
    this.unmeter?.();
    this.out.disconnect();
  }

  get playing() {
    return this.next > this.ctx.currentTime;
  }

  samples() {
    return concatInt16(this.chunks);
  }
}

let lame;
function loadLame() {
  lame ??= new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = new URL('../vendor/lame.js', import.meta.url).href;
    tag.onload = () => resolve(window.lamejs);
    tag.onerror = reject;
    document.head.append(tag);
  });
  return lame;
}

// WhatsApp shows an MP3 as playable audio, and every browser can make one here.
export async function toMp3(int16, rate) {
  const { Mp3Encoder } = await loadLame();
  const encoder = new Mp3Encoder(1, rate, 64);
  const parts = [];
  for (let i = 0; i < int16.length; i += 1152) {
    parts.push(new Uint8Array(encoder.encodeBuffer(int16.subarray(i, i + 1152))));
    if (i % (1152 * 200) === 0) await new Promise((r) => setTimeout(r));
  }
  parts.push(new Uint8Array(encoder.flush()));
  return new Blob(parts, { type: 'audio/mpeg' });
}

export async function packVoice(int16, rate = 24000) {
  return {
    blob: await toMp3(int16, rate),
    duration: int16.length / rate,
    peaks: peaksOf(toFloat(int16)),
  };
}
