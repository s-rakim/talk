// What the Android app adds: sharing, and hearing other apps. Null in a browser.
import { base64ToBytes } from './pcm.js';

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
