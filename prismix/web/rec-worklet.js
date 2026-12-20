// Runs on the audio thread: hands the microphone's samples to the page in blocks, each stamped with the audio clock time of its
// first sample. The page lays the take on the song's timeline from the first stamp.
const BLOCK = 4096;

class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(BLOCK);
    this.n = 0;
    this.t = 0;
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      if (this.n === 0) this.t = currentTime + i / sampleRate;
      this.buf[this.n++] = ch[i];
      if (this.n === BLOCK) {
        this.port.postMessage({ t: this.t, data: this.buf.slice() });
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('rec-tap', Tap);
