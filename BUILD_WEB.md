# Building and deploying the web app

The web app is plain HTML/CSS and native ES modules (plus AudioWorklet and Web Worker modules) — no bundler is needed. `npm run build` copies `src/` to `dist/`, checks that every relative import resolves (a broken path fails the build), writes `version.json` and the service-worker asset list.

```bash
npm ci
npm test           # node --test "tests/*.test.mjs"
npm run build      # -> dist/
npm run serve      # build + serve dist/ on http://localhost:8080
```

Any static host works (GitHub Pages, Netlify, Cloudflare Pages, nginx). Requirements:
- Serve over **HTTPS** (microphone, AudioWorklet and service worker need a secure context; `localhost` is fine for development).
- `.js` files must be served as `text/javascript` (default on all common hosts).

## Browser end-to-end smoke test

`tests/e2e/smoke.py` drives the built app in headless Chromium with a fake microphone: records a take with count-in, pauses/resumes, splits, undoes/redoes, applies an AutoTune vocal chain, builds a drum pattern and a synth line, plays the mix, exports WAV and MP3, masters it and checks the project survives a reload.

```bash
pip install playwright && python3 -m playwright install --with-deps chromium
npm run build && python3 tests/e2e/smoke.py      # screenshots in tests/e2e/shots/
```

## GitHub Pages

`.github/workflows/web.yml` runs on every push to `main`: unit tests → build → browser smoke test → deploy `dist/` with `actions/deploy-pages`.

**One-time setup:** in the repository, open **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**. Until that is done the *Deploy to GitHub Pages* job checks the Pages API, finds it disabled, skips the deploy and shows a warning in the run summary (tests, build and the smoke test still run). After enabling it, re-run the workflow (Actions → Web → Re-run all jobs).

The site is published at `https://jomarjohn00-collab.github.io/LumaLab/`.

## Runtime config (1.3.0)

`src/config.js` ships empty (Local mode). `npm run build` writes `dist/config.js` from `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `AI_FUNCTION`, `PUBLIC_URL` when set (CI reads them from repository **variables**). See README → Cloud accounts.

## Browser test suites

```bash
npm run build
python3 tests/e2e/smoke.py      # record, edit, effects, export WAV/MP3, mastering, persistence, every effect renders
python3 tests/e2e/v130.py       # loop, speed/key, tap tempo, keyboard, blend, presets, FLAC, version history, inspector, auto-master
python3 tests/e2e/cloud.py      # Local mode + account/cloud UI against a fake Supabase client
SHOTS=shots python3 tests/e2e/shots.py   # phone / tablet portrait / tablet landscape / desktop screenshots + overflow check
```
