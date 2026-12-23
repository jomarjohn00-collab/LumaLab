# LUMALAB

**RECORD. MIX. MASTER.** — *Your voice deserves a studio.*

LumaLab is a free, private, mobile-first music production studio for **Android** and the **web**. Record vocals with your phone mic or a USB microphone, tune them with AutoTune, stack effects, build beats and bass lines, mix, master to streaming loudness and export WAV/MP3 — all on your device, with no account and no uploads.

Version **1.2.0** · package `com.lumalab.studio` · Android 8.0+ (API 26) · targets Android 16 (API 36)

- Web app: https://jomarjohn00-collab.github.io/LumaLab/ (after GitHub Pages is enabled — see [BUILD_WEB.md](BUILD_WEB.md))
- Android APK/AAB: [GitHub Releases](https://github.com/jomarjohn00-collab/LumaLab/releases) and the artifacts of the **Android** workflow

## Features (v1.2.0)

**New in 1.2.0:** Vocal styles with an Intensity knob (Essentials · Hip Hop · Hyperpop · Sci-Fi), an in-key Harmony effect (up to 8 voices), saved **My presets**, and a Recently used row on the Effects page. See [CHANGELOG.md](CHANGELOG.md).


| Area | What works |
|---|---|
| **Recording** | Mic and USB-mic input selection (MediaDevices `deviceId`), input gain, live oscilloscope + level meter with clip LED, recording timer, 0/1/2-bar count-in, pause/resume, overdub while the project plays, sample-accurate punch-in (AudioWorklet capture), latency compensation, headphone monitoring through the track's effects, mono/stereo, disconnect/reconnect handling, screen kept awake while recording |
| **Timeline** | Multitrack timeline with coloured tracks and clips; move (also across tracks), trim both edges, split at playhead, duplicate, delete, clip gain; snap to grid; zoom; tap the ruler to seek; undo/redo for every edit |
| **Tempo** | BPM (30–300), time signatures (4/4, 3/4, 6/8, 2/4, 5/4, 7/8, 12/8), project key/scale, metronome with accented downbeat |
| **Effects** (per track and master, any order) | Reverb (convolution, generated IR), Delay/Echo (ping-pong), Chorus, Flanger, Phaser, Distortion, Saturation, Compressor, 3-band EQ, De-esser (split-band), Noise gate (AudioWorklet), High-pass, Low-pass, Stereo widener (M/S + Haas), Pitch shift (voice/PSOLA or any-material mode), **AutoTune** |
| **Vocal styles** | Classic, Natural, Duet, Big Harmony, Third, Trap Tune, Ad-Libs, Rap Punch, Glitch Pop, Angel, Robot, Alien; Intensity knob 0–100 % |
| **Harmony** | Octave/fifth/fourth/third up and down voices, lead, blend, width, In-key (diatonic) mode |
| **AutoTune** | AudioWorklet: YIN pitch detection + TD-PSOLA correction toward key/scale (major, minor, chromatic, pentatonics, harmonic minor), strength, retune speed (0 ms = robotic), formant shift, transpose, mix, live pitch readout. Presets: Natural, Pop Polish, Hard Tune, Robot, Chipmunk, Deep Voice |
| **Chain presets** | Clean Vocal, Modern Pop, Club Echo, Full Drip, Hard Tune, Lo-Fi, Telephone, Rap Vocal, Big Room, Guitar Crunch |
| **Mixer** | Volume, pan, mute, solo, stereo peak meters with clip indicators (tap to reset), master volume + master FX, plugin latency compensation for AutoTune/pitch tracks |
| **Mastering** (offline, free) | Presets Universal, Warm, Balanced, Vocal, Hip-Hop, Pop, R&B, Electronic, Acoustic; intensity; EQ → glue compressor → M/S width → ITU-R BS.1770 LUFS normalisation (EBU R128 gating) → look-ahead true-peak limiter; before/after LUFS + true-peak readout; synced A/B preview; export mastered WAV/MP3 |
| **Beat making** | Drum machine: 8-voice synthesized kit, 16-step grid, 1/2/4 bars, accents, swing. Synth & bass piano roll: Glass Lead, Soft Pad, Pluck, Electric Keys, Sub Bass, 808 Bass, Acid Bass; scale highlighting; note lengths 1/16–1 bar |
| **Projects** | IndexedDB storage: new, save, autosave, open, rename, duplicate, delete, folders, audio import (WAV/MP3/M4A/OGG/FLAC — whatever the platform decodes), crash recovery snapshots, export/import `.lumalab` project files (backup / move between devices) |
| **Export** | WAV 16-bit (TPDF dither) / 24-bit / 32-bit float, MP3 128–320 kbps (lamejs vendored locally), 44.1 or 48 kHz, full mix with or without mastering, stems (every track), single track from the track menu; Android share sheet / Web Share / download |
| **UI** | Pure-black liquid-glass design, customizable accent color and background, Home · Studio · Projects · Effects · Mastering · Settings, mobile + desktop layouts, light mode for low-end phones (no blur/animations, 30 fps meters), animations paused while recording |
| **Android** | Capacitor 8 shell + native Kotlin plugin `LumaAudio`: lists inputs via `AudioManager.getDevices()` (USB flagged, sample rates/channels), connect/disconnect events, RECORD_AUDIO permission with explanation and settings shortcut, native audio info (sample rate, buffer, low-latency/pro-audio flags), hardware back button, save on background |

## Browser vs Android limitations

| | Android app | Web browser |
|---|---|---|
| Audio engine | Web Audio + AudioWorklet inside the Android System WebView (Chromium) | Web Audio + AudioWorklet (Chrome/Edge/Firefox/Safari recent versions) |
| USB microphones | Native list from AudioManager with USB flag, plug/unplug toasts; the WebView's `getUserMedia` records from the selected device | Only what `enumerateDevices()` exposes; device names appear after mic permission. Most desktop browsers list USB mics; some mobile browsers expose only "default" |
| Latency | Device dependent (WebView audio path, not AAudio/Oboe). Use **Settings → Latency compensation** | Device/browser dependent; same compensation setting |
| Background | Playback/recording may stop when the app is backgrounded or the screen turns off (WebView is suspended); projects are saved when the app goes to the background | Hidden tabs are throttled; recording should stay in the foreground |
| Export | Share sheet (save to Files/Drive, send to apps) | Download, or Web Share where supported |
| AAC / M4A export | Not available (no built-in encoder in WebView) | Not available |
| Storage | App-private storage (removed on uninstall) | Browser storage; LumaLab requests persistent storage, but clearing site data deletes projects — export `.lumalab` backups |
| Sample rate | Device default, or 44.1/48 kHz from Settings | Same; Firefox requires the device rate when recording |

**Not in v1.0.0** (honest list): track automation lanes, mixer presets, MIDI file import/export and external MIDI controllers, loop recording/comping, sample browser/library, AAC export, native (Oboe/AAudio) low-latency audio path, cloud sync/collaboration. These are documented in [CHANGELOG.md](CHANGELOG.md) under *Planned*.

## Project layout

```
src/                     web app (served as-is: native ES modules, no bundler)
  index.html, css/, icons/, manifest.webmanifest, sw.js
  js/dsp/                pure DSP (unit-tested in Node): YIN, PSOLA, AutoTune core, delay-line shifter,
                         gate + limiter, LUFS/true-peak, WAV, MP3 wrapper, IR/curve generators, music timing
  js/model/              project model + edit ops + undo history, effect & mastering catalogues
  js/audio/              Web Audio engine, effects, mixer graph, instruments, recorder, AudioWorklets,
                         offline render/mastering, workers, Capacitor bridge
  js/ui/                 Studio (timeline, transport, mixer, recording), FX editor, drum machine,
                         piano roll, export sheet, Home/Projects/Effects/Mastering/Settings
  vendor/lame.min.js     lamejs 1.2.1 (LGPL-3.0) for MP3 encoding
android/                 Capacitor Android project (Android Studio compatible)
  app/src/main/java/com/lumalab/studio/  MainActivity.kt, LumaAudioPlugin.kt, AudioTypes.kt
tests/                   node --test unit tests (DSP + model) and tests/e2e/smoke.py (headless Chromium)
scripts/build-web.mjs    copies src → dist, verifies every import, stamps version/service worker
.github/workflows/       android.yml, web.yml, release.yml
```

## Quick start

```bash
git clone https://github.com/jomarjohn00-collab/LumaLab.git
cd LumaLab
npm ci
npm test            # DSP + model unit tests
npm run serve       # build and open http://localhost:8080
```

- Android: see [BUILD_ANDROID.md](BUILD_ANDROID.md) · Web/Pages: [BUILD_WEB.md](BUILD_WEB.md) · Installing: [INSTALLATION.md](INSTALLATION.md) · USB mics: [USB_MICROPHONE.md](USB_MICROPHONE.md)

## Creating a release

1. Make sure the **Android** and **Web** workflows are green on `main`.
2. Bump `version` in `package.json` and `versionName`/`versionCode` in `android/app/build.gradle`, add a CHANGELOG entry.
3. `git tag v1.0.1 && git push origin v1.0.1` — **release.yml** builds the APKs/AAB and attaches them (plus `SHA256SUMS.txt`) to a GitHub Release.

## Privacy

Recordings never leave your device unless you export/share them. No analytics, no account, no API keys. The microphone permission is requested only when you first record.

## Credits

Original LumaLab design, code and icon. MP3 encoding: [lamejs](https://github.com/zhuker/lamejs) (LGPL-3.0, `src/vendor/lamejs-LICENSE.txt`). Android shell: [Capacitor](https://capacitorjs.com) (MIT). Inspired by mobile DAWs such as BandLab and GarageBand; not affiliated with them.
