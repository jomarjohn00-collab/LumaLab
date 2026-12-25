// LumaLab Splitter worker (module worker): BPM/key analysis + stem separation off the UI thread, chunk by chunk with
// progress. Cancel = the page terminates this worker.
//   AI split   : Spleeter 2-stems (Deezer, MIT) as fp32 ONNX (sherpa-onnx conversion), run with onnxruntime-web (MIT,
//                WASM). 1.6.7: fp32 instead of fp16 (the fp16 graph casts every layer and ran ~1.2-1.6x slower), and the
//                page runs SEVERAL of these workers in parallel, each on its own chunks of the song (see ui/splitter.js);
//                when the page is cross-origin isolated each worker may also use WASM threads. "Fast" mode runs only the
//                vocals model (accompaniment = mix magnitude - vocals): half the work and half the download.
//                Model files + the ORT .wasm are downloaded once, checked against SHA-256 and kept in the Cache Storage
//                ("lumalab-splitter-v1"); nothing is bundled in the APK.
//   Quick split: centre-channel extraction (no download, karaoke-style, lower quality).
import { maskSeparate, spleeterInput, spleeterMasks, centerMasks, stereoWidth, fastAccompaniment } from '../dsp/splitter.js';
import { detectTempo, detectKey } from '../dsp/analysis.js';

const HF = 'https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems/resolve/7001ba316a615cacddb3f9ef3ec416661a277e26/';
export const SPLITTER_FILES = {
  vocals: { url: HF + 'vocals.onnx', sha256: 'bdc16ab6bf6117ddd4842c19e80e40e2be188fc555295064d424616b0224ac97', bytes: 39318336 },
  accompaniment: { url: HF + 'accompaniment.onnx', sha256: '671ace17acd3720674a2bc14de32ac6292453dec20d9eb0ba4255d4ad8e3d8c0', bytes: 39318343 },
  wasm: { url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.wasm', sha256: '71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4', bytes: 11210254 },
};
/** files a mode needs */
export const filesFor = fast => (fast ? ['wasm', 'vocals'] : ['wasm', 'vocals', 'accompaniment']);
const CACHE = 'lumalab-splitter-v1';
const post = (m, t) => self.postMessage(m, t || []);
const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');

async function openCache() { try { return typeof caches !== 'undefined' ? await caches.open(CACHE) : null; } catch { return null; } }

/** download (or read from cache) one file with progress, verify its SHA-256 */
async function getFile(name, onProgress) {
  const f = SPLITTER_FILES[name], cache = await openCache();
  const hit = cache && (await cache.match(f.url));
  if (hit) { const b = await hit.arrayBuffer(); if (b.byteLength === f.bytes) { onProgress?.(1); return b; } }
  const res = await fetch(f.url, { mode: 'cors' });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${name}`);
  const total = Number(res.headers.get('content-length')) || f.bytes, reader = res.body?.getReader();
  let buf;
  if (reader) {
    const parts = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress?.(Math.min(1, got / total)); }
    const u = new Uint8Array(got); let o = 0; for (const p of parts) { u.set(p, o); o += p.length; } buf = u.buffer;
  } else buf = await res.arrayBuffer();
  const digest = hex(await crypto.subtle.digest('SHA-256', buf));
  if (digest !== f.sha256) throw new Error(`Checksum mismatch for ${name} — download corrupted, try again`);
  if (cache) { try { await cache.put(f.url, new Response(buf.slice(0), { headers: { 'content-type': 'application/octet-stream' } })); } catch { /* storage full: still works this time */ } }
  return buf;
}

async function modelStatus(fast = false) {
  const cache = await openCache(); if (!cache) return { cached: false, bytes: 0, cacheAvailable: false };
  let bytes = 0, cached = true;
  for (const n of Object.keys(SPLITTER_FILES)) { const r = await cache.match(SPLITTER_FILES[n].url); if (r) bytes += SPLITTER_FILES[n].bytes; else if (filesFor(fast).includes(n)) cached = false; }
  return { cached, bytes, cacheAvailable: true, total: filesFor(fast).reduce((a, n) => a + SPLITTER_FILES[n].bytes, 0) };
}

/** drop files of older model versions (1.6.5/1.6.6 fp16) from the cache */
async function purgeOld() {
  const cache = await openCache(); if (!cache) return;
  const keep = new Set(Object.values(SPLITTER_FILES).map(f => f.url));
  try { for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req); } catch { /* */ }
}

let sessions = null, sessionsFast = null;
async function loadModel(progress, { fast = false, threads = 1 } = {}) {
  if (sessions) return sessions;
  if (fast && sessionsFast) return sessionsFast;
  await purgeOld();
  const names = filesFor(fast), weights = names.map(n => SPLITTER_FILES[n].bytes), sum = weights.reduce((a, b) => a + b, 0);
  const bufs = {}; let done = 0;
  for (let i = 0; i < names.length; i++) {
    bufs[names[i]] = await getFile(names[i], p => progress('download', (done + p * weights[i]) / sum));
    done += weights[i];
  }
  progress('model', 0);
  const ort = await import('../../vendor/ort/ort.wasm.min.mjs');
  // WASM threads need SharedArrayBuffer = a cross-origin isolated page; otherwise one thread per worker (the page
  // already runs several workers in parallel)
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, threads | 0)) : 1; ort.env.wasm.proxy = false; ort.env.wasm.wasmBinary = bufs.wasm;
  const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const v = await ort.InferenceSession.create(new Uint8Array(bufs.vocals), opt);
  const a = fast ? null : await ort.InferenceSession.create(new Uint8Array(bufs.accompaniment), opt);
  progress('model', 1);
  const s = { ort, v, a, threads: ort.env.wasm.numThreads };
  if (fast) sessionsFast = s; else sessions = s;
  return s;
}

/** mask callback for a mode (AI full / AI fast / quick) */
function masker(method, sess, sampleRate) {
  if (method !== 'ai') return ch => centerMasks(ch, { sampleRate });
  const { ort, v, a } = sess;
  return async ch => {
    const x = spleeterInput(ch), T = new ort.Tensor('float32', x, [2, 1, ch.capacity, 1024]);
    const vo = (await v.run({ x: T })).y.data, ao = a ? (await a.run({ x: T })).y.data : fastAccompaniment(x, vo);
    spleeterMasks(ch, vo, ao);
  };
}

self.onmessage = async e => {
  const d = e.data || {};
  try {
    if (d.cmd === 'status') return post({ id: d.id, status: await modelStatus(!!d.fast) });
    if (d.cmd === 'delete') { try { await caches.delete(CACHE); } catch { /* */ } sessions = sessionsFast = null; return post({ id: d.id, status: await modelStatus(!!d.fast) }); }
    if (d.cmd === 'analyze') {
      const t0 = Date.now(), tempo = detectTempo([d.L, d.R], d.sampleRate), key = detectKey([d.L, d.R], d.sampleRate);
      return post({ id: d.id, analysis: { tempo, key: { key: key.key, mode: key.mode, name: key.name, confidence: key.confidence, confident: key.confident } }, width: stereoWidth(d.L, d.R), ms: Date.now() - t0 });
    }
    if (d.cmd === 'prepare') { // pool worker: download (first worker) or read the cached model, create the sessions
      const t0 = Date.now(), progress = (stage, p) => post({ id: d.id, progress: { stage, p } });
      const s = d.method === 'ai' ? await loadModel(progress, { fast: !!d.fast, threads: d.threads }) : null;
      return post({ id: d.id, ready: true, threads: s?.threads || 1, ms: Date.now() - t0 });
    }
    if (d.cmd === 'chunk') { // pool worker: separate the chunks in d.range of a song slice starting at sample d.base
      const t0 = Date.now(), sess = d.method === 'ai' ? await loadModel(() => { }, { fast: !!d.fast, threads: d.threads }) : null;
      const r = await maskSeparate(d.L, d.R, masker(d.method, sess, d.sampleRate), { range: d.range, base: d.base, total: d.total });
      return post({ id: d.id, done: true, offset: r.offset, vocals: r.vocals, others: r.others, ms: Date.now() - t0 }, [...r.vocals, ...r.others].map(x => x.buffer));
    }
    if (d.cmd !== 'split') return;
    // single-worker split (fallback when the pool cannot start)
    const { L, R, sampleRate, method } = d, t0 = Date.now(), progress = (stage, p) => post({ id: d.id, progress: { stage, p } });
    progress('analyze', 0);
    const tempo = detectTempo([L, R], sampleRate), key = detectKey([L, R], sampleRate);
    const width = stereoWidth(L, R);
    progress('analyze', 1);
    let res, used = method, loadMs = 0;
    if (method === 'ai') {
      const tl = Date.now();
      const sess = await loadModel(progress, { fast: !!d.fast }); loadMs = Date.now() - tl;
      res = await maskSeparate(L, R, masker('ai', sess, sampleRate), { onProgress: p => progress('split', p) });
    } else {
      used = 'quick';
      res = await maskSeparate(L, R, masker('quick', null, sampleRate), { onProgress: p => progress('split', p) });
    }
    const out = [...res.vocals, ...res.others];
    post({ id: d.id, done: true, method: used, vocals: res.vocals, others: res.others, sampleRate, width,
      analysis: { tempo, key: { key: key.key, mode: key.mode, name: key.name, confidence: key.confidence, confident: key.confident } },
      ms: Date.now() - t0, loadMs }, out.map(x => x.buffer));
  } catch (err) {
    post({ id: d.id, error: err?.message || String(err), code: err?.code || '' });
  }
};
