// What the Android app adds: sharing, and hearing other apps. Null in a browser.
import { base64ToBytes, bytesToBase64 } from './pcm.js';

export const native = window.FalaNative ?? null;

const ears = {};
window.falaPcm = (from, data) => ears[from]?.(new Int16Array(base64ToBytes(data).buffer));

const ear = (from) => ({
  listen(onSlice) {
    ears[from] = onSlice;
    native.listen(from);
  },
  stop() {
    delete ears[from];
    native.hush(from);
  },
});

// The phone's own recorders, in the shape live.js expects.
export const phoneSources = (kind) => ({
  ...(kind !== 'mic' && { system: ear('system') }),
  ...(kind !== 'system' && { mic: ear('mic') }),
});

// Speaks through the phone's own channel while other apps are muted. Stands in
// for StreamPlayer.
export class PhoneVoice {
  chunks = [];
  until = 0;

  push(int16) {
    native.say(bytesToBase64(new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength)));
    this.until = Math.max(this.until, performance.now() + 60) + int16.length / 24;
  }

  get left() {
    return (this.until - performance.now()) / 1000;
  }

  get playing() {
    return this.left > 0;
  }

  mute() {
    native.hushVoice();
    this.until = 0;
  }
}
