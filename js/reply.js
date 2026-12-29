// Translates a message while it's being spoken, in the speaker's own voice, so
// the voice note is ready moments after they stop.
import { closeSources, Link, listenTo, loudness } from './live.js';
import { concatInt16 } from './pcm.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export class Reply {
  // Without `theirs` it only records.
  constructor({ key, theirs, sources, onLevel, onText }) {
    Object.assign(this, { sources, onLevel, onText, heard: '', said: '', slices: [], voice: [] });
    if (!theirs) return;
    this.link = new Link({
      key,
      target: theirs,
      onInput: (text) => (this.heard += text),
      onOutput: (text) => {
        this.said += text;
        this.onText?.(this.said);
      },
      onAudio: (chunk) => {
        this.last = performance.now();
        this.voice.push(chunk);
      },
      onTurnEnd: () => (this.complete = true),
      onDrop: () => (this.broken = true),
    });
  }

  async start() {
    this.opening = this.link?.open().catch(() => (this.broken = true));
    this.unlisten = await listenTo(this.sources.mic, (slice) => {
      this.slices.push(slice);
      this.link?.send(slice);
      this.onLevel?.(Math.min(1, loudness(slice) * 5));
    });
  }

  get seconds() {
    return this.slices.length * 0.04;
  }

  release() {
    this.unlisten?.();
    closeSources(this.sources);
    this.onLevel?.(0);
  }

  cancel() {
    this.release();
    this.link?.close();
  }

  // `voice` is null when the live translation didn't work out. The recording is
  // always there to fall back on.
  async finish() {
    this.release();
    const recording = concatInt16(this.slices);
    if (this.link) {
      await Promise.race([this.opening, wait(4000)]);
      this.complete = false;
      this.link.finish();
      const ended = performance.now();
      const quiet = () => performance.now() - Math.max(this.last ?? 0, ended);
      while (!this.broken && !(this.complete && this.voice.length) && quiet() < (this.voice.length ? 1600 : 5000)) await wait(60);
      this.link.close();
    }
    const good = this.voice.length > 0 && this.said.trim();
    return { recording, heard: this.heard.trim(), said: this.said.trim(), voice: good ? concatInt16(this.voice) : null };
  }
}
