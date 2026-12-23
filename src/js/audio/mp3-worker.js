// Classic worker: MP3 encoding with the locally vendored lamejs (no network).
/* global lamejs */
importScripts('../../vendor/lame.min.js');
self.onmessage = e => {
  const { id, chans, sr, kbps } = e.data;
  try {
    const ch = Math.min(2, chans.length), enc = new lamejs.Mp3Encoder(ch, sr, kbps), n = chans[0].length, block = 1152;
    const parts = [];
    const toI16 = (src, s, len) => { const o = new Int16Array(len); for (let i = 0; i < len; i++) { const v = src[s + i] * 32767; o[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v; } return o; };
    for (let i = 0; i < n; i += block) {
      const len = Math.min(block, n - i);
      const out = ch === 2 ? enc.encodeBuffer(toI16(chans[0], i, len), toI16(chans[1], i, len)) : enc.encodeBuffer(toI16(chans[0], i, len));
      if (out.length) parts.push(new Uint8Array(out));
      if ((i / block) % 400 === 0) self.postMessage({ id, progress: i / n });
    }
    const end = enc.flush(); if (end.length) parts.push(new Uint8Array(end));
    const blob = new Blob(parts, { type: 'audio/mpeg' });
    self.postMessage({ id, result: blob });
  } catch (err) { self.postMessage({ id, error: String(err?.message || err) }); }
};
