// Plain sample maths. No browser audio APIs in here, so it runs under node too.

export function toInt16(float) {
  const out = new Int16Array(float.length);
  for (let i = 0; i < float.length; i++) {
    const s = Math.max(-1, Math.min(1, float[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export function toFloat(int16) {
  const out = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) out[i] = int16[i] / 0x8000;
  return out;
}

export function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// PCM arrives in arbitrary slices and a sample can be cut in half between two
// of them, so the odd byte is carried into the next call.
export function pcmReader() {
  let spare = null;
  return (bytes) => {
    if (spare !== null) {
      const joined = new Uint8Array(bytes.length + 1);
      joined[0] = spare;
      joined.set(bytes, 1);
      bytes = joined;
      spare = null;
    }
    if (bytes.length % 2) {
      spare = bytes[bytes.length - 1];
      bytes = bytes.subarray(0, -1);
    }
    return new Int16Array(bytes.slice().buffer);
  };
}

export function concatInt16(chunks) {
  const out = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export function encodeWav(int16, rate) {
  const buf = new ArrayBuffer(44 + int16.length * 2);
  const v = new DataView(buf);
  const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  v.setUint32(4, 36 + int16.length * 2, true);
  text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, 'data');
  v.setUint32(40, int16.length * 2, true);
  new Int16Array(buf, 44).set(int16);
  return new Uint8Array(buf);
}

export function peaksOf(float, bars = 56) {
  const size = Math.max(1, Math.floor(float.length / bars));
  const out = [];
  for (let b = 0; b < bars; b++) {
    let sum = 0;
    let n = 0;
    for (let i = b * size; i < Math.min(float.length, (b + 1) * size); i += 4) {
      sum += float[i] * float[i];
      n++;
    }
    out.push(n ? Math.sqrt(sum / n) : 0);
  }
  const top = Math.max(...out, 0.001);
  return out.map((v) => Math.round((v / top) * 100) / 100);
}
