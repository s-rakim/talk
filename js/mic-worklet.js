// Resamples whatever rate the device runs at to 16 kHz and posts 100 ms slices.
class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.sum = 0;
    this.count = 0;
    this.at = 0;
    this.slice = new Int16Array(1600);
    this.fill = 0;
  }

  process([input]) {
    if (!input.length) return true;
    for (let i = 0; i < input[0].length; i++) {
      let s = 0;
      for (const channel of input) s += channel[i];
      this.sum += s / input.length;
      this.count++;
      if (++this.at >= this.step) {
        this.at -= this.step;
        const v = Math.max(-1, Math.min(1, this.sum / this.count));
        this.slice[this.fill++] = v * 0x7fff;
        this.sum = this.count = 0;
        if (this.fill === this.slice.length) {
          this.port.postMessage(this.slice.slice());
          this.fill = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('mic', Mic);
