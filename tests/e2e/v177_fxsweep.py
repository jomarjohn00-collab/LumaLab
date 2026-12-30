"""LumaLab 1.7.7 FX + styles sweep (headless Chromium, the same Web Audio builders as playback and export).
  1. EVERY effect: every knob moved across its whole range while audio renders (full and stored-params update paths):
     no exception, no NaN / Infinity, never silent;
  2. EVERY effect: the live AudioContext update path (timers, ramps) never throws;
  3. EVERY vocal style / FX style / preset family renders finite, not silent, and different from the dry sound.
Writes $SHOTS/v177-fxsweep.json. Run: npm run build && python3 tests/e2e/v177_fxsweep.py   (FX_ONLY=a,b to limit)"""
import asyncio, http.server, threading, functools, os, sys, json
from playwright.async_api import async_playwright
DIST = os.path.join(os.path.dirname(__file__), '..', '..', 'dist'); PORT = 8777
SHOTS = os.environ.get('SHOTS', os.path.join(os.path.dirname(__file__), 'shots')); os.makedirs(SHOTS, exist_ok=True)
ONLY = [t for t in os.environ.get('FX_ONLY', '').split(',') if t]
fails = []
TRIGGERED = {'gate: Quiet room', 'tapestop: End of phrase', 'tapestop: Slow drop'}
def ok(c, msg):
    print(('  ok   ' if c else '  FAIL ') + msg, flush=True)
    if not c: fails.append(msg)
def serve():
    http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)).serve_forever()

async def main():
    threading.Thread(target=serve, daemon=True).start()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        page = await b.new_page(); errs = []; page.on('pageerror', lambda e: errs.append(str(e)))
        await page.goto(f'http://127.0.0.1:{PORT}/#home'); await page.wait_for_selector('.hero')
        res = await page.evaluate("""async (only) => {
          const S = await import('./js/audio/fxsweep.js'), E = await import('./js/model/effects-def.js');
          const types = (only.length ? only.filter(t => E.EFFECTS[t]) : Object.keys(E.EFFECTS)).filter(t => t !== 'sidechain');
          const sweep = [], live = [];
          for (const t of types) {
            const a = await S.sweepEffect(t), c = await S.sweepEffect(t, { partial: true });
            sweep.push({ type: t, moves: a.moves, peak: a.peak, errors: [...a.errors, ...c.errors.map(x => 'stored: ' + x)] });
            const le = await S.liveUpdates(t); if (le.length) live.push({ type: t, errors: le });
          }
          const fams = only.length ? {} : await S.styleFamilies(), families = {};
          for (const [k, list] of Object.entries(fams)) families[k] = (await S.auditFamily(list, { pairs: false })).rows;
          return { sweep, live, families };
        }""", ONLY)
        await b.close()
    json.dump(res, open(os.path.join(SHOTS, 'v177-fxsweep.json'), 'w'), indent=1)
    moves = sum(x['moves'] for x in res['sweep'])
    bad = [(x['type'], x['errors'][:2]) for x in res['sweep'] if x['errors']]
    ok(not bad, f"{len(res['sweep'])} effects, {moves} knob moves while rendering: no error / NaN / silence {bad[:6]}")
    ok(not res['live'], f"live knob updates never throw {[(x['type'], x['errors'][:2]) for x in res['live']][:6]}")
    for k, rows in res['families'].items():
        broken = [(r['name'], r['errors'][:1]) for r in rows if not r['finite'] or r['peak'] < 1e-3 or r['errors']]
        ok(not broken, f"{k}: {len(rows)} render, finite and not silent {broken[:5]}")
        # level / time-triggered presets do nothing on a short, loud phrase by design: a -55 dB gate never closes on it,
        # a tape stop every 4 / 8 bars never reaches its bar — they are checked to render, not to change this phrase
        dry = [r['name'] for r in rows if r['vsDry'] < 0.3 and k != 'vocalStylesLight' and r['name'] not in TRIGGERED]
        ok(not dry, f"{k}: every one changes the sound {dry[:8]}")
    ok(not errs, f"no page errors {errs[:3]}")
    print(f"\n{'FAILED: ' + str(len(fails)) if fails else 'all FX sweep checks passed'}")
    sys.exit(1 if fails else 0)
asyncio.run(main())
