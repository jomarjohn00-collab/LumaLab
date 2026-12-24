// LumaLab Splitter worker (module worker): BPM/key analysis + stem separation off the UI thread, chunk by chunk with
// progress. Cancel = the page terminates this worker.
//   AI split   : Spleeter 2-stems (Deezer, MIT) as fp16 ONNX (sherpa-onnx conversion), run with onnxruntime-web (MIT,
//                single-threaded WASM). Model files + the ORT .wasm are downloaded once, checked against SHA-256 and
//                kept in the Cache Storage ("lumalab-splitter-v1"); nothing is bundled in the APK.
//   Quick split: centre-channel extraction (no download, karaoke-style, lower quality).
import { maskSeparate, spleeterInput, spleeterMasks, centerMasks, stereoWidth } from '../dsp/splitter.js';
import { detectTempo, detectKey } from '../dsp/analysis.js';

const HF = 'https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems-fp16/resolve/93ba771920ade509f8cbd6825b1a90856c797e08/';
export const SPLITTER_FILES = {
  vocals: { url: HF + 'vocals.fp16.onnx', sha256: '24cef84aedcd1fe87c0b743ef3370ad34dc1fabf6c9014d6128a75a538c7b668', bytes: 19681017 },
  accompaniment: { url: HF + 'accompaniment.fp16.onnx', sha256: 'd14cea55793cc531a5875f5f4da08207d1c5ab9292e8e0099a104eecb014fcc0', bytes: 19681024 },
  wasm: { url: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.wasm', sha256: '71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4', bytes: 11210254 },
};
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

async function modelStatus() {
  const cache = await openCache(); if (!cache) return { cached: false, bytes: 0, cacheAvailable: false };
  let bytes = 0, cached = true;
  for (const f of Object.values(SPLITTER_FILES)) { const r = await cache.match(f.url); if (r) bytes += f.bytes; else cached = false; }
  return { cached, bytes, cacheAvailable: true, total: Object.values(SPLITTER_FILES).reduce((a, f) => a + f.bytes, 0) };
}

let sessions = null;
async function loadModel(progress) {
  if (sessions) return sessions;
  const names = ['wasm', 'vocals', 'accompaniment'], weights = names.map(n => SPLITTER_FILES[n].bytes), sum = weights.reduce((a, b) => a + b, 0);
  const bufs = {}; let done = 0;
  for (let i = 0; i < names.length; i++) {
    bufs[names[i]] = await getFile(names[i], p => progress('download', (done + p * weights[i]) / sum));
    done += weights[i];
  }
  progress('model', 0);
  const ort = await import('../../vendor/ort/ort.wasm.min.mjs');
  ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false; ort.env.wasm.wasmBinary = bufs.wasm;
  const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const v = await ort.InferenceSession.create(new Uint8Array(bufs.vocals), opt);
  const a = await ort.InferenceSession.create(new Uint8Array(bufs.accompaniment), opt);
  progress('model', 1);
  sessions = { ort, v, a };
  return sessions;
}

self.onmessage = async e => {
  const d = e.data || {};
  try {
    if (d.cmd === 'status') return post({ id: d.id, status: await modelStatus() });
    if (d.cmd === 'delete') { try { await caches.delete(CACHE); } catch { /* */ } sessions = null; return post({ id: d.id, status: await modelStatus() }); }
    if (d.cmd === 'analyze') {
      const t0 = Date.now(), tempo = detectTempo([d.L, d.R], d.sampleRate), key = detectKey([d.L, d.R], d.sampleRate);
      return post({ id: d.id, analysis: { tempo, key: { key: key.key, mode: key.mode, name: key.name, confidence: key.confidence, confident: key.confident }, ms: Date.now() - t0 } });
    }
    if (d.cmd !== 'split') return;
    const { L, R, sampleRate, method } = d, t0 = Date.now(), progress = (stage, p) => post({ id: d.id, progress: { stage, p } });
    progress('analyze', 0);
    const tempo = detectTempo([L, R], sampleRate), key = detectKey([L, R], sampleRate);
    const width = stereoWidth(L, R);
    progress('analyze', 1);
    let res, used = method, loadMs = 0;
    if (method === 'ai') {
      const tl = Date.now();
      const { ort, v, a } = await loadModel(progress); loadMs = Date.now() - tl;
      res = await maskSeparate(L, R, async ch => {
        const x = spleeterInput(ch), T = new ort.Tensor('float32', x, [2, 1, ch.capacity, 1024]);
        const vo = (await v.run({ x: T })).y.data, ao = (await a.run({ x: T })).y.data;
        spleeterMasks(ch, vo, ao);
      }, { onProgress: p => progress('split', p) });
    } else {
      used = 'quick';
      res = await maskSeparate(L, R, ch => centerMasks(ch, { sampleRate }), { onProgress: p => progress('split', p) });
    }
    const out = [...res.vocals, ...res.others];
    post({ id: d.id, done: true, method: used, vocals: res.vocals, others: res.others, sampleRate, width,
      analysis: { tempo, key: { key: key.key, mode: key.mode, name: key.name, confidence: key.confidence, confident: key.confident } },
      ms: Date.now() - t0, loadMs }, out.map(x => x.buffer));
  } catch (err) {
    post({ id: d.id, error: err?.message || String(err), code: err?.code || '' });
  }
};
