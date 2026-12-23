// Audio-track extractor for MP4 / MOV / M4V / 3GP (ISO BMFF) files — pure JS, no DOM, unit-tested in Node.
// LumaLab imports the *audio* of a video, never the picture. Instead of loading a 100+ MB video into memory, this
// reads only the container index (moov) and the audio samples, using byte-range reads (File.slice in the browser),
// and rebuilds them as a small stream every Web Audio decoder understands:
//   AAC (mp4a, object type 0x40/0x66-0x68)  -> ADTS (.aac) frames
//   MP3 (mp4a, object type 0x69/0x6B, .mp3)  -> raw MPEG audio frames
// Anything else (Opus/ALAC/PCM in MP4, fragmented MP4 without a sample table) throws a MediaError with a code the
// importer uses to fall back to decoding the whole file / the <video> element path.
//
// reader: { size: number, read(offset, length) => Promise<Uint8Array> }

export class MediaError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

/** iterate the boxes inside a byte array: yields {type, start (payload start), end} */
export function* boxes(b, start = 0, end = b.length) {
  let o = start;
  while (o + 8 <= end) {
    let size = u32(b, o), hdr = 8; const type = fourcc(b, o + 4);
    if (size === 1) { if (o + 16 > end) return; size = u64(b, o + 8); hdr = 16; } else if (size === 0) size = end - o;
    if (size < hdr || o + size > end) return; // truncated / corrupt: stop instead of reading garbage
    yield { type, start: o + hdr, end: o + size };
    o += size;
  }
}
const child = (b, box, type) => { for (const c of boxes(b, box.start, box.end)) if (c.type === type) return c; return null; };
const path = (b, box, ...types) => types.reduce((x, t) => (x ? child(b, x, t) : null), box);

/** find the top-level moov box by reading only box headers (works when moov is at the end, "non-faststart") */
async function readMoov(reader) {
  let o = 0, sawMoof = false, sawMdat = false;
  while (o + 8 <= reader.size) {
    const h = await reader.read(o, Math.min(16, reader.size - o));
    let size = u32(h, 0), hdr = 8; const type = fourcc(h, 4);
    if (size === 1) { size = u64(h, 8); hdr = 16; } else if (size === 0) size = reader.size - o;
    if (size < hdr) break;
    if (o === 0 && !['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'pnot', 'uuid'].includes(type)) throw new MediaError('not-mp4', 'Not an MP4/MOV file');
    if (type === 'moof') sawMoof = true;
    if (type === 'mdat') sawMdat = true;
    if (type === 'moov') {
      if (size > 64 * 1024 * 1024) throw new MediaError('too-big', 'The video index is unusually large');
      return { moov: await reader.read(o, size), sawMoof, sawMdat };
    }
    o += size;
  }
  throw new MediaError(sawMdat || sawMoof ? 'no-index' : 'not-mp4', 'The file has no MP4 index (moov) — it may be incomplete');
}

const SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/** parse an MPEG-4 AudioSpecificConfig (the AAC "codec private" bytes) */
export function parseASC(asc) {
  if (!asc || asc.length < 2) throw new MediaError('unsupported-codec', 'Missing AAC configuration');
  let bit = 0; const rd = n => { let v = 0; for (let i = 0; i < n; i++, bit++) v = (v << 1) | ((asc[bit >> 3] >> (7 - (bit & 7))) & 1); return v; };
  let aot = rd(5); if (aot === 31) aot = 32 + rd(6);
  let sfi = rd(4), rate = sfi === 15 ? rd(24) : SAMPLE_RATES[sfi];
  const channels = rd(4);
  if (aot === 5 || aot === 29) { // explicit HE-AAC (SBR/PS): core config follows; ADTS carries the core and decoders find the SBR
    const ext = rd(4); if (ext === 15) rd(24);
    aot = rd(5); if (aot === 31) aot = 32 + rd(6);
  }
  if (sfi === 15) { sfi = SAMPLE_RATES.indexOf(rate); }
  return { aot, sfi, rate, channels };
}

/** 7-byte ADTS header (no CRC) for one raw AAC frame of `len` payload bytes */
export function adtsHeader(len, { aot, sfi, channels }) {
  const full = len + 7;
  if (full > 8191) throw new MediaError('bad-frame', 'AAC frame too large for ADTS');
  const profile = Math.max(0, Math.min(3, aot - 1));
  return Uint8Array.of(0xff, 0xf1, (profile << 6) | ((sfi & 15) << 2) | ((channels >> 2) & 1), ((channels & 3) << 6) | ((full >> 11) & 3), (full >> 3) & 0xff, ((full & 7) << 5) | 0x1f, 0xfc);
}

function readDescLen(b, o) { let len = 0, n = 0; while (n < 4) { const x = b[o + n++]; len = (len << 7) | (x & 0x7f); if (!(x & 0x80)) break; } return [len, o + n]; }

/** esds payload -> { objectType, asc } */
export function parseEsds(b, start, end) {
  let o = start + 4; // version/flags
  while (o < end) {
    const tag = b[o]; const [len, p] = readDescLen(b, o + 1);
    if (tag === 0x03) { // ES_Descriptor
      let q = p + 2; const fl = b[q++];
      if (fl & 0x80) q += 2; if (fl & 0x40) q += 1 + b[q]; if (fl & 0x20) q += 2;
      o = q; continue; // descend into its sub-descriptors
    }
    if (tag === 0x04) { // DecoderConfigDescriptor
      const objectType = b[p]; let q = p + 13, asc = null;
      while (q < p + len) { const t = b[q]; const [l2, p2] = readDescLen(b, q + 1); if (t === 0x05) { asc = b.slice(p2, p2 + l2); break; } q = p2 + l2; }
      return { objectType, asc };
    }
    o = p + len;
  }
  return null;
}

function findBoxDeep(b, start, end, type, depth = 0) {
  for (const c of boxes(b, start, end)) {
    if (c.type === type) return c;
    if (depth < 3 && ['wave', 'mp4a', 'enca'].includes(c.type)) { const r = findBoxDeep(b, c.start, c.end, type, depth + 1); if (r) return r; }
  }
  return null;
}

/** read the sample description (codec) of an audio track's stsd box */
function parseStsd(b, stsd) {
  const entry = stsd.start + 8; // version/flags + entry_count
  const format = fourcc(b, entry + 4), s = entry + 8; // SampleEntry payload
  const qtVersion = u16(b, s + 8);
  const channels = u16(b, s + 16), rate = u32(b, s + 24) >>> 16;
  const childStart = s + 28 + (qtVersion === 1 ? 16 : qtVersion === 2 ? 36 : 0);
  const end = entry + u32(b, entry);
  let codec = format, objectType = 0, asc = null;
  if (format === 'mp4a') {
    const e = findBoxDeep(b, childStart, end, 'esds');
    if (e) { const d = parseEsds(b, e.start, e.end); if (d) ({ objectType, asc } = d); }
    codec = [0x69, 0x6b].includes(objectType) ? 'mp3' : [0x40, 0x66, 0x67, 0x68].includes(objectType) ? 'aac' : 'mp4a-' + objectType.toString(16);
  } else if (format === '.mp3') codec = 'mp3';
  return { format, codec, channels, rate, asc };
}

/** sample byte ranges from stsz/stz2 + stsc + stco/co64 */
export function sampleTable(b, stbl) {
  const stsz = child(b, stbl, 'stsz'), stz2 = child(b, stbl, 'stz2'), stsc = child(b, stbl, 'stsc'), stco = child(b, stbl, 'stco'), co64 = child(b, stbl, 'co64');
  let sizes;
  if (stsz) {
    const fixed = u32(b, stsz.start + 4), n = u32(b, stsz.start + 8);
    sizes = new Uint32Array(n); for (let i = 0; i < n; i++) sizes[i] = fixed || u32(b, stsz.start + 12 + i * 4);
  } else if (stz2) {
    const fs = b[stz2.start + 7], n = u32(b, stz2.start + 8); sizes = new Uint32Array(n);
    for (let i = 0; i < n; i++) sizes[i] = fs === 16 ? u16(b, stz2.start + 12 + i * 2) : fs === 8 ? b[stz2.start + 12 + i] : (b[stz2.start + 12 + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15;
  } else return null;
  if (!stsc || !(stco || co64)) return null;
  const nChunks = u32(b, (stco || co64).start + 4), chunkOff = new Array(nChunks);
  for (let i = 0; i < nChunks; i++) chunkOff[i] = stco ? u32(b, stco.start + 8 + i * 4) : u64(b, co64.start + 8 + i * 8);
  const nsc = u32(b, stsc.start + 4), sc = [];
  for (let i = 0; i < nsc; i++) sc.push([u32(b, stsc.start + 8 + i * 12), u32(b, stsc.start + 12 + i * 12)]);
  // chunks: [{offset, first sample index, count, bytes}]
  const chunks = []; let si = 0;
  for (let e = 0; e < sc.length && si < sizes.length; e++) {
    const first = sc[e][0], last = e + 1 < sc.length ? sc[e + 1][0] - 1 : nChunks, per = sc[e][1];
    for (let c = first; c <= last && si < sizes.length; c++) {
      const count = Math.min(per, sizes.length - si); let bytes = 0;
      for (let k = 0; k < count; k++) bytes += sizes[si + k];
      chunks.push({ offset: chunkOff[c - 1], first: si, count, bytes }); si += count;
    }
  }
  return { sizes, chunks };
}

/** list the tracks of a parsed moov */
export function tracksOf(moov) {
  const root = { start: 8, end: moov.length }; // skip the moov header itself
  if (fourcc(moov, 4) !== 'moov') throw new MediaError('not-mp4', 'Not an MP4 index');
  if (u32(moov, 0) === 1) root.start = 16;
  const out = [];
  for (const trak of boxes(moov, root.start, root.end)) {
    if (trak.type !== 'trak') continue;
    const mdia = child(moov, trak, 'mdia'); if (!mdia) continue;
    const hdlr = child(moov, mdia, 'hdlr'), mdhd = child(moov, mdia, 'mdhd');
    const handler = hdlr ? fourcc(moov, hdlr.start + 8) : '';
    let timescale = 0, duration = 0;
    if (mdhd) { const v = moov[mdhd.start]; timescale = u32(moov, mdhd.start + (v === 1 ? 20 : 12)); duration = v === 1 ? u64(moov, mdhd.start + 24) : u32(moov, mdhd.start + 16); }
    const stbl = path(moov, mdia, 'minf', 'stbl');
    out.push({ handler, timescale, duration: timescale ? duration / timescale : 0, stbl });
  }
  return out;
}

/** inspect a file: tracks, audio codec, whether the audio can be extracted */
export async function probeMp4(reader) {
  const { moov, sawMoof } = await readMoov(reader);
  const tracks = tracksOf(moov);
  const audio = tracks.filter(t => t.handler === 'soun'), video = tracks.filter(t => t.handler === 'vide');
  const info = { hasVideo: video.length > 0, audioTracks: audio.length, duration: Math.max(0, ...tracks.map(t => t.duration)), fragmented: sawMoof, moov };
  if (!audio.length) return info;
  const a = audio[0], stsd = a.stbl && child(moov, a.stbl, 'stsd');
  if (!stsd) throw new MediaError('no-index', 'The audio track has no sample description');
  Object.assign(info, { audio: { ...parseStsd(moov, stsd), duration: a.duration, stbl: a.stbl } });
  return info;
}

/**
 * Extract the first audio track as a decodable byte stream.
 * Returns { bytes: Uint8Array, mime, codec, sampleRate, channels, duration, hasVideo }.
 * onProgress(fraction) is called while reading. signal (AbortSignal) cancels.
 */
export async function extractMp4Audio(reader, { onProgress, signal, maxGap = 64 * 1024, maxWindow = 4 * 1024 * 1024 } = {}) {
  const info = await probeMp4(reader);
  if (!info.audioTracks) throw new MediaError('no-audio', info.hasVideo ? 'This video has no audio track' : 'This file has no audio track');
  const a = info.audio;
  if (a.codec !== 'aac' && a.codec !== 'mp3') throw new MediaError('unsupported-codec', `Audio codec "${a.codec}" can't be extracted directly`);
  const table = sampleTable(info.moov, a.stbl);
  if (!table || !table.sizes.length) throw new MediaError(info.fragmented ? 'fragmented' : 'no-index', 'The audio samples are not indexed (fragmented MP4)');
  let cfg = null;
  if (a.codec === 'aac') { cfg = parseASC(a.asc); if (!cfg.channels || cfg.sfi < 0) throw new MediaError('unsupported-codec', 'This AAC layout needs the full decoder'); }
  const { sizes, chunks } = table;
  const total = chunks.reduce((s, c) => s + c.bytes, 0) + (cfg ? sizes.length * 7 : 0);
  const out = new Uint8Array(total); let w = 0, done = 0;
  // coalesce nearby chunks into windows so a typical file needs a few dozen reads, never the whole video
  for (let i = 0; i < chunks.length;) {
    if (signal?.aborted) throw new MediaError('aborted', 'Import cancelled');
    let j = i, end = chunks[i].offset + chunks[i].bytes;
    while (j + 1 < chunks.length && chunks[j + 1].offset >= end && chunks[j + 1].offset - end <= maxGap && chunks[j + 1].offset + chunks[j + 1].bytes - chunks[i].offset <= maxWindow) { j++; end = chunks[j].offset + chunks[j].bytes; }
    const start = chunks[i].offset;
    if (end > reader.size) throw new MediaError('truncated', 'The video file is incomplete');
    const buf = await reader.read(start, end - start);
    for (let k = i; k <= j; k++) {
      let o = chunks[k].offset - start;
      for (let s = chunks[k].first; s < chunks[k].first + chunks[k].count; s++) {
        const n = sizes[s];
        if (cfg) { out.set(adtsHeader(n, cfg), w); w += 7; }
        out.set(buf.subarray(o, o + n), w); w += n; o += n;
      }
      done += chunks[k].bytes;
    }
    onProgress?.(done / Math.max(1, total));
    i = j + 1;
  }
  return { bytes: out.subarray(0, w), mime: a.codec === 'aac' ? 'audio/aac' : 'audio/mpeg', codec: a.codec, sampleRate: cfg?.rate || a.rate, channels: cfg?.channels || a.channels, duration: a.duration || info.duration, hasVideo: info.hasVideo };
}

/** reader over a browser File/Blob */
export const blobReader = blob => ({ size: blob.size, read: async (o, n) => new Uint8Array(await blob.slice(o, o + n).arrayBuffer()) });
