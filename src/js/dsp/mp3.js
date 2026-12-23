// MP3 encoding through the locally vendored lamejs (LGPL, src/vendor/lame.min.js). No network, no paid API.

/**
 * @param {object} lamejs  the lamejs namespace (window.lamejs in the browser, require('lamejs') in Node)
 * @param {Float32Array[]} chans 1 or 2 channels
 * @param {number} sampleRate 32000 | 44100 | 48000
 * @param {number} kbps
 * @returns {Uint8Array}
 */
export function encodeMp3(lamejs, chans, sampleRate, kbps = 192, onProgress) {
  const ch = Math.min(2, chans.length);
  const enc = new lamejs.Mp3Encoder(ch, sampleRate, kbps);
  const n = chans[0].length, block = 1152;
  const toI16 = (src, start, len) => {
    const out = new Int16Array(len);
    for (let i = 0; i < len; i++) { let s = src[start + i] * 32767; out[i] = s > 32767 ? 32767 : s < -32768 ? -32768 : s; }
    return out;
  };
  const parts = []; let total = 0;
  for (let i = 0; i < n; i += block) {
    const len = Math.min(block, n - i);
    const l = toI16(chans[0], i, len);
    const out = ch === 2 ? enc.encodeBuffer(l, toI16(chans[1], i, len)) : enc.encodeBuffer(l);
    if (out.length) { parts.push(new Uint8Array(out)); total += out.length; }
    if (onProgress && (i / block) % 200 === 0) onProgress(i / n);
  }
  const end = enc.flush();
  if (end.length) { parts.push(new Uint8Array(end)); total += end.length; }
  const res = new Uint8Array(total); let o = 0;
  for (const p of parts) { res.set(p, o); o += p.length; }
  return res;
}
