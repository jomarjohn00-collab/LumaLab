"""LumaLab 1.6.5: renders EVERY effect in the catalogue through the real Web Audio engine (OfflineAudioContext +
AudioWorklets, the same builders used live and for export) in headless Chromium, and checks that each one
  * builds without errors, outputs finite audio that is not silent,
  * actually changes the signal at its default settings (except pure utility cases noted below),
  * at Mix 0 % returns the dry signal (energy within 1.5 dB), and every preset builds and renders.
Run: npm run build && python3 tests/e2e/v165_effects.py"""
import asyncio, http.server, threading, functools, os, json
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8773

JS = r"""
async () => {
  const { buildChain, ensureWorklets, disposeChain } = await import('./js/audio/effects.js');
  const { EFFECTS, FX_PRESETS, newFx } = await import('./js/model/effects-def.js');
  const sr = 48000, secs = 2.5, out = {};
  const makeInput = ctx => { const b = ctx.createBuffer(2, sr * secs, sr); for (let c = 0; c < 2; c++) { const x = b.getChannelData(c); let s = 7 + c;
      for (let i = 0; i < x.length; i++) { s = (s * 16807) % 2147483647; const t = i / sr, env = (t % 0.5) < 0.3 ? 1 : 0.05;
        x[i] = env * (0.25 * Math.sin(2 * Math.PI * 220 * t) + 0.15 * Math.sin(2 * Math.PI * 1760 * t * (1 + c * 0.01)) + 0.08 * ((s / 2147483647) * 2 - 1)); } } return b; };
  const render = async (fxList) => {
    const ctx = new OfflineAudioContext(2, sr * secs, sr); await ensureWorklets(ctx);
    const src = ctx.createBufferSource(); src.buffer = makeInput(ctx);
    const inp = ctx.createGain(), outG = ctx.createGain(); src.connect(inp);
    const chain = buildChain(ctx, fxList, inp, outG); outG.connect(ctx.destination); src.start();
    const buf = await ctx.startRendering(); disposeChain(chain);
    return { buf, built: chain.instances.length };
  };
  const stats = (buf, ref) => { let e = 0, d = 0, er = 0, finite = true; for (let c = 0; c < 2; c++) { const x = buf.getChannelData(c), r = ref.getChannelData(c);
      for (let i = 0; i < x.length; i++) { if (!Number.isFinite(x[i])) finite = false; e += x[i] * x[i]; er += r[i] * r[i]; const q = x[i] - r[i]; d += q * q; } }
    return { finite, db: 10 * Math.log10(e / er + 1e-12), diffDb: 10 * Math.log10(d / er + 1e-12) }; };
  const dry = (await render([])).buf;
  for (const type of Object.keys(EFFECTS)) {
    const r = { };
    try {
      const params = type === 'tapestop' ? { every: 1 } : {};   // 1 bar at 120 BPM = 2 s, so the stop lands inside the 2.5 s render
      const a = await render([newFx(type, params)]); r.built = a.built; Object.assign(r, stats(a.buf, dry));
      const first = Object.values(FX_PRESETS[type] || {})[0]; if (first) r.presetDiffDb = stats((await render([newFx(type, { ...params, ...first })])).buf, dry).diffDb;
      const m0 = await render([newFx(type, { mix: 0 })]); r.mix0Db = stats(m0.buf, dry).db;
      r.presets = 0; for (const [n, p] of Object.entries(FX_PRESETS[type] || {})) { const pr = await render([newFx(type, p)]); const st = stats(pr.buf, dry); if (!st.finite || pr.built !== 1) throw new Error('preset ' + n + ' failed'); r.presets++; }
    } catch (e) { r.error = String(e && e.message || e); }
    out[type] = r;
  }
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
        res = await page.evaluate(JS)
        await b.close()
    bad = []
    # effects that legitimately pass a steady test tone almost unchanged at default settings:
    # sidechain (no key track chosen), notch at 60 Hz, breath control (signal is loud), expander/dynamic EQ (signal above threshold)
    # (their DSP is unit-tested in Node with signals that trigger them: tests/v165.test.mjs). Flat-by-default EQs must
    # change the sound with their first preset instead.
    SUBTLE = {'sidechain', 'notch', 'breath', 'expander', 'gate'}
    FLAT_DEFAULT = {'eq3', 'geq', 'eq5', 'eq8'}
    for t, r in res.items():
        line = f"{t:15s} " + (f"ERROR {r['error']}" if 'error' in r else f"level {r['db']:+6.1f} dB  change {r['diffDb']:+6.1f} dB  mix0 {r['mix0Db']:+5.1f} dB  presets {r['presets']}")
        print(line)
        if 'error' in r: bad.append(t); continue
        if not r['finite'] or r['built'] != 1 or r['db'] < -40: bad.append(t + ' (silent/invalid)')
        if t in FLAT_DEFAULT and r.get('presetDiffDb', -99) < -25: bad.append(t + ' (preset makes no audible change)')
        if t not in SUBTLE and t not in FLAT_DEFAULT and r['diffDb'] < -25: bad.append(t + ' (no audible change)')
        if abs(r['mix0Db']) > 1.5: bad.append(t + ' (mix 0 is not dry)')
    assert not errs, errs
    assert not bad, bad
    print(f'EFFECTS OK: {len(res)} effects, {sum(r["presets"] for r in res.values())} presets rendered')

asyncio.run(main())
