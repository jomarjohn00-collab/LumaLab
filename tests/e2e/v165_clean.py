"""LumaLab 1.6.5 studio-clean effects + Custom FX, through the real Web Audio engine (MixGraph + effect builders +
AudioWorklets) in headless Chromium, rendered offline with suspend() points so changes land at exact times:
  * bypass toggles (effect on/off, add, remove, reorder) crossfade: no click (max sample-to-sample delta around the
    change stays within 1.5x of the steady signal), and with crossfading off the same toggle does click (sanity check);
  * a removed reverb keeps ringing (its tail is not cut);
  * parameter sweeps on drive, filter, EQ, dynamics, delay, reverb, modulation and lo-fi effects produce no clicks;
  * every drive effect stays within 3 dB of the dry level across its drive range (auto gain-match);
  * Custom FX racks (serial and parallel, macros) build, render finite audio, follow macro changes, and Mix 0 is dry.
Run: npm run build && python3 tests/e2e/v165_clean.py"""
import asyncio, http.server, threading, functools, os, json
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8774

JS = r"""
async () => {
  const { ensureWorklets } = await import('./js/audio/effects.js');
  const { MixGraph } = await import('./js/audio/graph.js');
  const { createProject, createTrack } = await import('./js/model/project.js');
  const { newFx } = await import('./js/model/effects-def.js');
  const { newCustomFx, newSlot } = await import('./js/model/custom-fx.js');
  const sr = 48000, out = {};
  const tone = (ctx, secs, amp = 0.3) => { const b = ctx.createBuffer(2, Math.round(sr * secs), sr); for (let c = 0; c < 2; c++) { const x = b.getChannelData(c); for (let i = 0; i < x.length; i++) { const t = i / sr; x[i] = amp * (0.8 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 660 * t + c)); } } return b; };
  /** render a one-track project; events = [[time, (project) => void]] applied via graph.sync at exact times */
  async function render(fx, events = [], { secs = 3, smooth = true, amp = 0.3, input } = {}) {
    const ctx = new OfflineAudioContext(2, Math.round(sr * secs), sr); await ensureWorklets(ctx);
    const p = createProject({ name: 't' }); p.tracks = []; const t = createTrack(p, 'audio', 'T'); t.fx = fx; t.volume = 1; t.pan = 0; p.master.volume = 1;
    const g = new MixGraph(ctx, { meters: false, smooth }); g.sync(p);
    const src = ctx.createBufferSource(); src.buffer = input ? input(ctx) : tone(ctx, secs, amp); src.connect(g.strip(t.id).input); src.start(0);
    for (const [at, fn] of events) ctx.suspend(at).then(() => { fn(p, t); g.sync(p); ctx.resume(); });
    const buf = await ctx.startRendering(); g.dispose(); return buf.getChannelData(0);
  }
  const maxD = (x, a, b) => { let m = 0; for (let i = Math.max(1, a); i < Math.min(b, x.length); i++) { const d = Math.abs(x[i] - x[i - 1]); if (d > m) m = d; } return m; };
  const rms = (x, a, b) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };
  const S = t => Math.round(t * sr);
  /** click score around each event time: delta within ±30 ms vs the larger steady delta before/after */
  const clickScore = (x, times) => Math.max(...times.map(t => { const ev = maxD(x, S(t) - S(0.002), S(t) + S(0.03)), pre = maxD(x, S(t) - S(0.25), S(t) - S(0.05)), post = maxD(x, S(t) + S(0.1), S(t) + S(0.3)); return ev / Math.max(pre, post, 1e-6); }));

  // 1) bypass / add / remove / reorder crossfades
  const togg = [];
  const dist = () => newFx('distortion', { drive: 0.7, type: 'hard', mix: 1 });
  {
    // a +12 dB low shelf makes the on/off jump obvious when it is not crossfaded
    const run = smooth => render([newFx('eq3', { low: 12, lowFreq: 500, mid: 0, high: 0 }), dist()], [[1.0, (p, t) => { t.fx[0].enabled = false; }], [1.6, (p, t) => { t.fx[0].enabled = true; }], [2.2, (p, t) => { t.fx.reverse(); }]], { smooth, amp: 0.1 });
    const a = await run(true), b = await run(false);
    out.bypass = { smooth: clickScore(a, [1.0, 1.6, 2.2]), hard: clickScore(b, [1.0, 1.6, 2.2]) };
  }
  {
    const a = await render([], [[1.0, (p, t) => { t.fx.push(newFx('saturation', { drive: 0.9, mix: 1 })); }], [2.0, (p, t) => { t.fx = []; }]]);
    out.addRemove = clickScore(a, [1.0, 2.0]);
  }
  // 2) a removed reverb rings out: short burst, reverb removed right after the burst, tail energy must remain
  {
    const burst = ctx => { const b = ctx.createBuffer(2, sr * 3, sr); for (let c = 0; c < 2; c++) { const x = b.getChannelData(c); for (let i = 0; i < S(0.3); i++) x[i] = 0.4 * Math.sin(2 * Math.PI * 440 * i / sr); } return b; };
    const keep = await render([newFx('hallReverb', { mix: 1, decay: 2.5 })], [], { input: burst });
    const cut = await render([newFx('hallReverb', { mix: 1, decay: 2.5 })], [[0.5, (p, t) => { t.fx[0].enabled = false; }]], { input: burst });
    const hard = await render([newFx('hallReverb', { mix: 1, decay: 2.5 })], [[0.5, (p, t) => { t.fx[0].enabled = false; }]], { input: burst, smooth: false });
    out.tail = { keep: rms(keep, S(0.8), S(1.6)), removed: rms(cut, S(0.8), S(1.6)), hardCut: rms(hard, S(0.8), S(1.6)), click: clickScore(cut, [0.5]) };
  }
  // 3) parameter sweeps (10 changes per second for 2 s)
  const sweeps = {
    distortion: (f, k) => { f.params.drive = k % 2 ? 0.9 : 0.1; },
    overdrive: (f, k) => { f.params.drive = k % 2 ? 0.95 : 0.05; },
    fuzz: (f, k) => { f.params.fuzz = k % 2 ? 1 : 0.2; },
    saturation: (f, k) => { f.params.drive = k % 2 ? 1 : 0; },
    lowpass: (f, k) => { f.params.frequency = k % 2 ? 300 : 12000; },
    eq3: (f, k) => { f.params.low = k % 2 ? 12 : -12; f.params.high = k % 2 ? -12 : 12; },
    compressor: (f, k) => { f.params.threshold = k % 2 ? -30 : -10; f.params.makeup = k % 2 ? 6 : 0; },
    delay: (f, k) => { f.params.feedback = k % 2 ? 0.8 : 0.1; f.params.mix = k % 2 ? 0.6 : 0.1; },
    reverb: (f, k) => { f.params.decay = k % 2 ? 4 : 0.6; f.params.mix = k % 2 ? 0.5 : 0.1; },
    chorus: (f, k) => { f.params.depth = k % 2 ? 1 : 0.1; f.params.mix = k % 2 ? 0.8 : 0.2; },
    tremolo: (f, k) => { f.params.depth = k % 2 ? 1 : 0; },
    echo: (f, k) => { f.params.drive = k % 2 ? 1 : 0; },
    lofi: (f, k) => { f.params.tone = k % 2 ? 1500 : 9000; },
    telephone: (f, k) => { f.params.drive = k % 2 ? 1 : 0; },
    bitcrusher: (f, k) => { f.params.mix = k % 2 ? 1 : 0.3; },
    widener: (f, k) => { f.params.width = k % 2 ? 2 : 0.5; },
  };
  out.sweeps = {};
  for (const [type, fn] of Object.entries(sweeps)) {
    const f = newFx(type, {}), times = Array.from({ length: 20 }, (_, i) => 0.6 + i * 0.1);
    const x = await render([f], times.map((t, k) => [t, (p, tr) => fn(tr.fx[0], k)]), { secs: 3 });
    // steady reference: the effect at both extremes, no changes
    const fa = newFx(type, {}), fb = newFx(type, {}); fn(fa, 0); fn(fb, 1);
    const ra = await render([fa], [], { secs: 3 }), rb = await render([fb], [], { secs: 3 }); // 3 s so delay repeats have built up
    const steady = Math.max(maxD(ra, S(0.3), S(3)), maxD(rb, S(0.3), S(3)));
    let worst = 0; for (const t of times) worst = Math.max(worst, maxD(x, S(t) - S(0.001), S(t) + S(0.05)));
    let finite = true; for (const v of x) if (!Number.isFinite(v)) { finite = false; break; }
    out.sweeps[type] = { ratio: worst / Math.max(steady, 1e-6), finite };
  }
  // 4) auto gain-match: drive effects across their drive range stay near the dry level
  const dry = await render([], [], { secs: 1 }), dryR = rms(dry, S(0.3), S(1));
  // phone/radio voices are band-passed around 0.3–3.8 kHz, so they are measured with an in-band 1 kHz tone
  const tone1k = ctx => { const b = ctx.createBuffer(2, sr, sr); for (let c = 0; c < 2; c++) { const x = b.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] = 0.3 * Math.sin(2 * Math.PI * 1000 * i / sr); } return b; };
  out.gain = {};
  for (const [type, key] of [['distortion', 'drive'], ['overdrive', 'drive'], ['fuzz', 'fuzz'], ['saturation', 'drive'], ['telephone', 'drive'], ['radio', 'drive']]) {
    const band = type === 'telephone' || type === 'radio', ref = band ? rms(await render([], [], { secs: 1, input: tone1k }), S(0.3), S(1)) : dryR;
    const lv = []; for (const d of [0.1, 0.5, 0.9]) { const x = await render([newFx(type, { [key]: d, mix: 1, ...(type === 'radio' ? { noise: 0 } : {}) })], [], { secs: 1, ...(band ? { input: tone1k } : {}) }); lv.push(20 * Math.log10(rms(x, S(0.3), S(1)) / ref)); }
    out.gain[type] = { spread: Math.max(...lv) - Math.min(...lv), levels: lv.map(v => +v.toFixed(1)) };
  }
  // 5) Custom FX racks
  const def = { name: 'Rack', routing: 'serial', slots: [newSlot('highpass', { frequency: 120 }), newSlot('distortion', { drive: 0.5 }), newSlot('plateReverb', { mix: 0.3 })], macros: [{ name: 'Space', value: 0, targets: [{ slot: 2, param: 'mix', min: 0, max: 1 }] }] };
  const serial = await render([newCustomFx(def)], [[1.0, (p, t) => { t.fx[0].params.m0 = 1; }]], { secs: 2 });
  const par = await render([newCustomFx({ ...def, routing: 'parallel' })], [], { secs: 1.5 });
  const mix0 = await render([Object.assign(newCustomFx(def), { params: { ...newCustomFx(def).params, mix: 0 } })], [], { secs: 1 });
  const fin = x => x.every(Number.isFinite);
  out.custom = { serialFinite: fin(serial), parallelFinite: fin(par), parallelDb: 20 * Math.log10(rms(par, S(0.5), S(1.4)) / dryR), mix0Db: 20 * Math.log10(rms(mix0, S(0.3), S(1)) / dryR), macroChange: rms(serial, S(1.3), S(1.9)) / rms(serial, S(0.4), S(0.95)), macroClick: clickScore(serial, [1.0]) };
  return out;
}
"""

async def main():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST); http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    threading.Thread(target=lambda: http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h).serve_forever(), daemon=True).start()
    async with async_playwright() as p:
        b = await p.chromium.launch(); page = await b.new_page(); errs = []
        page.on('pageerror', lambda e: errs.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        r = await page.evaluate(JS)
        await b.close()
    print(json.dumps(r, indent=1))
    bad = []
    if r['bypass']['smooth'] > 1.5: bad.append(f"bypass toggle clicks ({r['bypass']['smooth']:.2f})")
    if r['bypass']['hard'] <= r['bypass']['smooth']: bad.append('sanity: hard switching should click more than the crossfade')
    if r['addRemove'] > 1.5: bad.append(f"add/remove clicks ({r['addRemove']:.2f})")
    if r['tail']['removed'] < r['tail']['keep'] * 0.5: bad.append('removed reverb tail was cut')
    if r['tail']['hardCut'] > r['tail']['keep'] * 0.1: bad.append('sanity: hard switching should cut the tail')
    if r['tail']['click'] > 1.5: bad.append('removing the reverb clicked')
    for t, s in r['sweeps'].items():
        if not s['finite'] or s['ratio'] > 1.5: bad.append(f"{t} sweep clicks ({s['ratio']:.2f})")
    for t, g in r['gain'].items():
        if g['spread'] > 3: bad.append(f"{t} level jumps {g['spread']:.1f} dB across its drive range {g['levels']}")
    c = r['custom']
    if not (c['serialFinite'] and c['parallelFinite']): bad.append('custom fx not finite')
    if abs(c['mix0Db']) > 0.5: bad.append(f"custom mix 0 not dry ({c['mix0Db']:.2f} dB)")
    if abs(20 * __import__('math').log10(c['macroChange'])) < 1: bad.append('custom macro had no effect')
    if c['macroClick'] > 1.5: bad.append('custom macro change clicked')
    if c['parallelDb'] < -12 or c['parallelDb'] > 6: bad.append(f"custom parallel level off ({c['parallelDb']:.1f} dB)")
    assert not errs, errs
    assert not bad, bad
    print('CLEAN OK: bypass/add/remove crossfade, tails ring out, %d sweeps click-free, drive levels matched, custom FX racks render' % len(r['sweeps']))

asyncio.run(main())
