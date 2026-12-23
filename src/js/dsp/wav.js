// WAV (RIFF) encoder/decoder: 16-bit PCM (TPDF dither), 24-bit PCM, 32-bit float.

/** @param {Float32Array[]} chans @param {number} sampleRate @param {16|24|32} bitDepth */
export function encodeWav(chans, sampleRate, bitDepth = 16, { dither = true, seed = 22222 } = {}) {
  const ch = chans.length, n = chans[0].length;
  const float = bitDepth === 32, bps = bitDepth / 8;
  const dataLen = n * ch * bps;
  const buf = new ArrayBuffer(44 + dataLen), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, float ? 3 : 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * ch * bps, true); v.setUint16(32, ch * bps, true); v.setUint16(34, bitDepth, true);
  str(36, 'data'); v.setUint32(40, dataLen, true);
  let o = 44, rng = seed >>> 0;
  const rand = () => { rng = (rng * 1664525 + 1013904223) >>> 0; return rng / 4294967296; };
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      let s = chans[c][i];
      if (float) { v.setFloat32(o, s, true); o += 4; continue; }
      if (bitDepth === 16) {
        let x = s * 32767 + (dither ? (rand() - rand()) : 0);
        x = Math.round(x); if (x > 32767) x = 32767; else if (x < -32768) x = -32768;
        v.setInt16(o, x, true); o += 2;
      } else {
        let x = Math.round(s * 8388607); if (x > 8388607) x = 8388607; else if (x < -8388608) x = -8388608;
        v.setUint8(o, x & 255); v.setUint8(o + 1, (x >> 8) & 255); v.setUint8(o + 2, (x >> 16) & 255); o += 3;
      }
    }
  }
  return buf;
}

/** Minimal decoder for PCM16/24/float32 WAV. Returns {sampleRate, channels: Float32Array[]} */
export function decodeWav(arrayBuffer) {
  const v = new DataView(arrayBuffer);
  const tag = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let o = 12, fmt = null;
  while (o + 8 <= v.byteLength) {
    const id = tag(o), len = v.getUint32(o + 4, true), body = o + 8;
    if (id === 'fmt ') fmt = { format: v.getUint16(body, true), ch: v.getUint16(body + 2, true), sr: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true) };
    if (id === 'data' && fmt) {
      const bps = fmt.bits / 8, n = Math.floor(len / (bps * fmt.ch));
      const chans = Array.from({ length: fmt.ch }, () => new Float32Array(n));
      let p = body;
      for (let i = 0; i < n; i++) for (let c = 0; c < fmt.ch; c++) {
        let s;
        if (fmt.format === 3) s = v.getFloat32(p, true);
        else if (fmt.bits === 16) s = v.getInt16(p, true) / 32768;
        else if (fmt.bits === 24) { let x = v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getUint8(p + 2) << 16); if (x & 0x800000) x |= ~0xffffff; s = x / 8388608; }
        else throw new Error('Unsupported WAV bit depth ' + fmt.bits);
        chans[c][i] = s; p += bps;
      }
      return { sampleRate: fmt.sr, channels: chans };
    }
    o = body + len + (len & 1);
  }
  throw new Error('WAV data chunk not found');
}
