"use strict";
/* How the main page lends its sound to the sound room, another page. This one file plays three parts:
     "lend"   an audio worklet in the main page: collects the sound in small packets
     a worker in the main page: posts the packets, so a busy page cannot make the music stutter
     "take"   an audio worklet in the sound room: lines the packets up again and plays them out */
const PACKET = 512, CUSHION = 2304, MOST = 9600, SIZE = 1 << 15;   // in samples; 48 of them are one millisecond

if (globalThis.registerProcessor) {
  registerProcessor("lend", class extends AudioWorkletProcessor {
    constructor() { super(); this.at = 0; this.pack = new Float32Array(PACKET * 2); this.port.onmessage = e => { this.out = e.data; }; }
    process([input]) {
      const [left, right = left] = input, n = left ? left.length : 128;
      for (let i = 0; i < n; i++) {
        this.pack[this.at] = left ? left[i] : 0; this.pack[this.at + PACKET] = left ? right[i] : 0;
        if (++this.at === PACKET) { this.out?.postMessage(this.pack, [this.pack.buffer]); this.pack = new Float32Array(PACKET * 2); this.at = 0; }
      }
      return true;
    }
  });
  registerProcessor("take", class extends AudioWorkletProcessor {
    constructor() {
      super(); this.left = new Float32Array(SIZE); this.right = new Float32Array(SIZE); this.put = this.got = this.gaps = this.least = this.seen = 0; this.flowing = false;
      this.port.onmessage = ({ data }) => {
        if (data === "gaps") return this.port.postMessage({ gaps: this.gaps, waiting: this.put - this.got });
        for (let i = 0; i < PACKET; i++) { const at = (this.put + i) & (SIZE - 1); this.left[at] = data[i]; this.right[at] = data[i + PACKET]; }
        this.put += PACKET;
        if (this.put - this.got > MOST) this.got = this.put - CUSHION;   // fell behind, for example after the computer slept
      };
    }
    process(_, [[left, right]]) {
      if (!this.flowing && this.put - this.got >= CUSHION) this.flowing = true;
      if (this.flowing && this.put - this.got < left.length) { this.flowing = false; this.gaps++; }
      if (!this.flowing) return true;
      /* When more has been waiting for a second than is needed, skip ahead, with a short crossfade nobody hears. */
      const here = this.put - this.got; this.least = this.seen ? Math.min(this.least, here) : here; this.seen += left.length;
      let skip = 0;
      if (this.seen >= 48000) { this.seen = 0; if (this.least > CUSHION * 1.6) skip = Math.round(this.least - CUSHION); }
      for (let i = 0; i < left.length; i++) {
        const at = (this.got + i) & (SIZE - 1), to = (this.got + skip + i) & (SIZE - 1), k = skip ? (i + 1) / left.length : 0;
        left[i] = this.left[at] * (1 - k) + this.left[to] * k; right[i] = this.right[at] * (1 - k) + this.right[to] * k;
      }
      this.got += left.length + skip;
      return true;
    }
  });
} else {
  const room = new BroadcastChannel("moresic-sound");
  onmessage = ({ data }) => { data.onmessage = e => room.postMessage(e.data); };
}
