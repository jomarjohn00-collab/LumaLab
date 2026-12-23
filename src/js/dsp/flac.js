// FLAC encoder (lossless): STREAMINFO + fixed-predictor subframes (order 0-4, best per block) with partitioned Rice
// coding (RICE2 parameters). 16-bit (TPDF dithered) or 24-bit, mono or stereo (independent or mid/side per frame).
// Pure JS, runs in the DSP worker. Output is standard FLAC readable by every player.

const CRC8 = new Uint8Array(256), CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i; for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff; CRC8[i] = c;
  let d = i << 8; for (let k = 0; k < 8; k++) d = d & 0x8000 ? ((d << 1) ^ 0x8005) & 0xffff : (d << 1) & 0xffff; CRC16[i] = d;
}

class BitWriter {
  constructor(size = 1 << 16) { this.buf = new Uint8Array(size); this.pos = 0; this.acc = 0; this.n = 0; }
  _grow(extra) { if (this.pos + extra < this.buf.length) return; const b = new Uint8Array(Math.max(this.buf.length * 2, this.pos + extra + 1024)); b.set(this.buf); this.buf = b; }
  /** write the low `bits` bits of value (bits <= 24 per call keeps everything in safe 32-bit integer math) */
  write(value, bits) {
    if (bits > 24) { this.write(Math.floor(value / 16777216) & ((1 << (bits - 24)) - 1), bits - 24); value = value % 16777216; bits = 24; if (value < 0) value += 16777216; }
    this.acc = (this.acc << bits) | (value & ((1 << bits) - 1)); this.n += bits;
    this._grow(4);
    while (this.n >= 8) { this.n -= 8; this.buf[this.pos++] = (this.acc >>> this.n) & 0xff; }
    this.acc &= (1 << this.n) - 1;
  }
  unary(q) { while (q >= 24) { this.write(0, 24); q -= 24; } this.write(1, q + 1); } // q zeros then a one
  align() { if (this.n) this.write(0, 8 - this.n); }
  bytes() { return this.buf.subarray(0, this.pos); }
}

const zig = r => (r >= 0 ? r * 2 : -r * 2 - 1);

function residuals(x, order) {
  const n = x.length, r = new Int32Array(n - order);
  for (let i = order; i < n; i++) {
    let p = 0;
    if (order === 1) p = x[i - 1];
    else if (order === 2) p = 2 * x[i - 1] - x[i - 2];
    else if (order === 3) p = 3 * x[i - 1] - 3 * x[i - 2] + x[i - 3];
    else if (order === 4) p = 4 * x[i - 1] - 6 * x[i - 2] + 4 * x[i - 3] - x[i - 4];
    r[i - order] = x[i] - p;
  }
  return r;
}

/** best Rice parameter and its cost in bits for a partition */
function riceParam(r, a, b) {
  let sum = 0; for (let i = a; i < b; i++) sum += zig(r[i]);
  const n = b - a, mean = n ? sum / n : 0;
  let k = mean > 1 ? Math.min(30, Math.max(0, Math.floor(Math.log2(mean)))) : 0;
  const cost = kk => { let c = 0; for (let i = a; i < b; i++) c += Math.floor(zig(r[i]) / (1 << kk)) + 1 + kk; return c; };
  let best = cost(k); for (const kk of [k - 1, k + 1]) if (kk >= 0 && kk <= 30) { const c = cost(kk); if (c < best) { best = c; k = kk; } }
  return { k, bits: best };
}

/** choose the partition order (0..4) for a residual block; returns {order, params, bits} */
function partitionPlan(r, blockSize, predOrder) {
  let best = null;
  for (let po = 0; po <= 4; po++) {
    const parts = 1 << po, ps = blockSize >> po; if (blockSize % parts || ps <= predOrder) break;
    const params = []; let bits = 6;
    for (let p = 0; p < parts; p++) { const a = p === 0 ? 0 : p * ps - predOrder, b = (p + 1) * ps - predOrder; const rp = riceParam(r, a, b); params.push(rp.k); bits += 5 + rp.bits; }
    if (!best || bits < best.bits) best = { po, params, bits };
  }
  return best;
}

function writeSubframe(w, x, bps) {
  const n = x.length;
  let allSame = true; for (let i = 1; i < n; i++) if (x[i] !== x[0]) { allSame = false; break; }
  if (allSame) { w.write(0, 1); w.write(0, 6); w.write(0, 1); w.write(x[0] < 0 ? x[0] + 2 ** bps : x[0], bps); return; }
  let best = null;
  for (let order = 0; order <= Math.min(4, n - 1); order++) {
    const r = residuals(x, order), plan = partitionPlan(r, n, order); if (!plan) continue;
    const bits = order * bps + plan.bits;
    if (!best || bits < best.bits) best = { order, r, plan, bits };
  }
  if (!best || best.bits >= n * bps) { // verbatim is smaller
    w.write(0, 1); w.write(1, 6); w.write(0, 1); for (let i = 0; i < n; i++) w.write(x[i] < 0 ? x[i] + 2 ** bps : x[i], bps); return;
  }
  const { order, r, plan } = best;
  w.write(0, 1); w.write(8 | order, 6); w.write(0, 1);
  for (let i = 0; i < order; i++) w.write(x[i] < 0 ? x[i] + 2 ** bps : x[i], bps);
  w.write(1, 2); w.write(plan.po, 4); // RICE2, partition order
  const parts = 1 << plan.po, ps = n >> plan.po;
  for (let p = 0; p < parts; p++) {
    const k = plan.params[p], a = p === 0 ? 0 : p * ps - order, b = (p + 1) * ps - order; w.write(k, 5);
    const div = 2 ** k;
    for (let i = a; i < b; i++) { const u = zig(r[i]); w.unary(Math.floor(u / div)); if (k) w.write(u % div, k); }
  }
}

function utf8Num(v) { // frame number, "UTF-8" coded
  if (v < 0x80) return [v];
  const out = []; let len = v < 0x800 ? 2 : v < 0x10000 ? 3 : v < 0x200000 ? 4 : v < 0x4000000 ? 5 : 6;
  for (let i = len - 1; i > 0; i--) { out.unshift(0x80 | (v & 0x3f)); v = Math.floor(v / 64); }
  out.unshift(((0xff00 >> len) & 0xff) | v); return out;
}

/**
 * @param {Float32Array[]} chans 1 or 2 channels  @param {number} sampleRate  @param {16|24} bitDepth
 * @returns {Uint8Array} .flac file bytes
 */
export function encodeFlac(chans, sampleRate, bitDepth = 16, { blockSize = 4096, seed = 4242, onProgress } = {}) {
  const ch = chans.length, n = chans[0].length, bps = bitDepth === 24 ? 24 : 16, max = 2 ** (bps - 1) - 1;
  if (ch < 1 || ch > 2) throw new Error('FLAC export supports mono or stereo');
  let rng = seed >>> 0; const rand = () => { rng = (rng * 1664525 + 1013904223) >>> 0; return rng / 4294967296; };
  const ints = chans.map(c => { const o = new Int32Array(n); for (let i = 0; i < n; i++) { let v = c[i] * max + (bps === 16 ? rand() - rand() : 0); v = Math.round(v); o[i] = v > max ? max : v < -max - 1 ? -max - 1 : v; } return o; });
  const w = new BitWriter(Math.max(1 << 16, n * ch * 2));
  // header + STREAMINFO
  [0x66, 0x4c, 0x61, 0x43].forEach(b => w.write(b, 8));
  w.write(1, 1); w.write(0, 7); w.write(34, 24);
  w.write(blockSize, 16); w.write(blockSize, 16); w.write(0, 24); w.write(0, 24);
  w.write(sampleRate, 20); w.write(ch - 1, 3); w.write(bps - 1, 5); w.write(Math.floor(n / 2 ** 32), 4); w.write(n >>> 0, 32);
  for (let i = 0; i < 16; i++) w.write(0, 8); // MD5 not computed (allowed: all zero = unknown)
  const ssCode = bps === 24 ? 6 : 4;
  for (let f = 0, start = 0; start < n; f++, start += blockSize) {
    const len = Math.min(blockSize, n - start), frameStart = w.pos;
    const seg = ints.map(c => c.subarray(start, start + len));
    // stereo: try mid/side (side needs one extra bit) against independent with a cheap estimate
    let assign = ch === 2 ? 1 : 0, subs = seg, subBps = [bps, bps];
    if (ch === 2) {
      let a = 0, b = 0; const L = seg[0], R = seg[1];
      for (let i = 1; i < len; i++) { a += Math.abs(L[i] - L[i - 1]) + Math.abs(R[i] - R[i - 1]); b += Math.abs(((L[i] + R[i]) >> 1) - ((L[i - 1] + R[i - 1]) >> 1)) + Math.abs((L[i] - R[i]) - (L[i - 1] - R[i - 1])); }
      if (b < a * 0.9) { const M = new Int32Array(len), S = new Int32Array(len); for (let i = 0; i < len; i++) { M[i] = (L[i] + R[i]) >> 1; S[i] = L[i] - R[i]; } subs = [M, S]; subBps = [bps, bps + 1]; assign = 10; }
    }
    const hdr = [0xff, 0xf8, (7 << 4) | 0, (assign << 4) | (ssCode << 1), ...utf8Num(f), ((len - 1) >> 8) & 0xff, (len - 1) & 0xff];
    let c8 = 0; for (const b of hdr) c8 = CRC8[c8 ^ b];
    for (const b of hdr) w.write(b, 8); w.write(c8, 8);
    for (let c = 0; c < ch; c++) writeSubframe(w, subs[c], subBps[c]);
    w.align();
    let c16 = 0; for (let i = frameStart; i < w.pos; i++) c16 = ((c16 << 8) & 0xffff) ^ CRC16[(c16 >> 8) ^ w.buf[i]];
    w.write(c16, 16);
    if (onProgress && f % 64 === 0) onProgress(start / n);
  }
  return w.bytes().slice();
}
