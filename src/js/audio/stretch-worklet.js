// 1.8.5 Audio Stretch realtime player: the Stretcher (dsp/stretch.js) in an AudioWorklet — speed and pitch change live,
// seek and A/B loop are sample-accurate. Loaded with ctx.audioWorklet.addModule(new URL('./stretch-worklet.js', …)).
// Messages in: {source: Float32Array[]} {params: {speed, semis}} {seek: seconds} {loop: [a, b] | null} {playing: bool}
// Messages out (~20 Hz while playing): {pos: seconds, ended: bool}
import { Stretcher } from '../dsp/stretch.js';

class StretchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.st = new Stretcher(sampleRate, { channels: 2 }); this.playing = false; this.tick = 0;
    this.port.onmessage = ({ data: d }) => {
      if (!d) return;
      if (d.source) { const s = d.source.length ? d.source : [new Float32Array(1)]; this.st = new Stretcher(sampleRate, { channels: Math.min(2, s.length) }); this.st.setSource(s); }
      if (d.params) this.st.setParams(d.params);
      if ('loop' in d) { if (d.loop) this.st.setLoop(d.loop[0] * sampleRate, d.loop[1] * sampleRate); else this.st.setLoop(null, null); }
      if (d.seek != null) this.st.seek(Math.max(0, d.seek * sampleRate));
      if (d.playing != null) this.playing = !!d.playing;
      this.report();
    };
  }
  report() { this.port.postMessage({ pos: this.st.position / sampleRate, ended: this.st.ended }); }
  process(_in, outputs) {
    const out = outputs[0];
    if (!out?.length) return true;
    if (!this.playing) { for (const o of out) o.fill(0); return true; }
    this.st.render(out, out[0].length);
    if (this.st.ended) { this.playing = false; this.report(); }
    else if (++this.tick >= 18) { this.tick = 0; this.report(); }
    return true;
  }
}
registerProcessor('luma-stretch', StretchProcessor);
