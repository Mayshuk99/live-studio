/* Program sound for the sound-only recording (WAV / MP3): the mixer's final output, interleaved stereo in 100 ms pieces.
   Nothing here is dropped: a busy window only gets its pieces later. Silence is written as silence, so the file is as long
   as the time that passed. 'end' hands over the last, shorter piece. */
class RecTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.n = Math.round(sampleRate / 10); this.buf = new Float32Array(this.n * 2); this.i = 0; this.done = false;
    this.port.onmessage = e => { if (e.data === 'end' && !this.done) { this.done = true; const b = this.buf.slice(0, this.i * 2); this.port.postMessage({ pcm: b, end: true }, [b.buffer]); } };
  }
  process(inputs, outputs) {
    if (this.done) return false;
    const inp = inputs[0], L = inp && inp[0], R = inp && (inp[1] || inp[0]), N = L ? L.length : outputs[0][0].length;
    for (let k = 0; k < N; k++) {
      this.buf[this.i * 2] = L ? L[k] : 0; this.buf[this.i * 2 + 1] = R ? R[k] : 0;
      if (++this.i === this.n) { this.port.postMessage({ pcm: this.buf }, [this.buf.buffer]); this.buf = new Float32Array(this.n * 2); this.i = 0; }
    }
    return true;
  }
}
registerProcessor('rec-tap', RecTap);
