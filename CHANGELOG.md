# Changelog

## 1.3.0 — 2026-12-23

LumaLab Studio 1.3.0 — new logo, responsive phone/tablet/desktop studio, more real-time vocal effects and presets, loop/speed/key, keyboard + MIDI, version history, FLAC export, optional accounts/cloud/AI.

### Added
- New LumaLab logo everywhere (favicon, PWA + maskable icons, Android launcher incl. adaptive/round icons, splash) and red-on-black accent.
- Phone: 5-item bottom bar with a red Create (+) sheet; studio tool row (Input, +Fx, AutoPitch chip, Styles, Monitor). Tablet landscape / desktop: docked, resizable inspector (Track · Mixer with vertical faders and meters · Master tiles).
- Effects: AutoPitch (renamed AutoTune), Pitch Correction, Studio / Hall / Plate reverb (distinct impulse characters), Tape Echo, 8-band Graphic EQ, Limiter (look-ahead 20:1 + safety clipper), Vocal Enhancer; chain Blend (latency-aligned wet/dry, live and in export).
- Presets Natural, Clean, Studio, Pop, R&B, Rap, Deep Voice, Bright Voice, Soft Voice, Wide Vocal, Vintage; custom presets can be previewed (Keep/Revert), renamed, described, coloured, updated from a track and deleted.
- Seamless loop playback with ruler region; playback speed 50–150 % (varispeed); live key shift ±12 st with "keep key"; tap tempo.
- Virtual keyboard (touch, computer keys, Web MIDI) playing synth/bass tracks live and recording notes into the piano roll.
- Version history per project (on save + every 5 min of autosave, up to 30; restore or open as copy).
- Export FLAC (lossless, 16/24-bit, mid/side), mono downmix, 96 kHz; per-stem progress. Import FLAC/OGG/Opus where the platform decodes them; drag-and-drop audio onto the timeline.
- Automatic mastering (tonal balance + crest-factor analysis picks the preset) and Light/Normal/Heavy.
- Optional Supabase accounts: email sign-up + verification, sign-in, Google, password reset, profile/username/avatar, cloud projects, sharing & collaboration invites (RLS schema), sign out (device / all). AI music assistant via Edge Function with real configuration status. Local mode when not configured.
- Themes AMOLED / Dark / Light, font size, reduced motion, studio density, docked-panel toggle, language (English, partial Filipino), audio output device selection (setSinkId) where supported.
- Tests: v1.3 unit tests (effects/builders/presets/reverb characters/FLAC via ffmpeg/version), e2e suites for v1.3 features, cloud UI (fake client) and responsive screenshots with overflow checks; CI runs them all.

### Fixed
- The audio engine now starts with the saved sample-rate/buffer settings (it used to start with defaults on first tap).
- Version snapshots capture the project at the moment of saving.
- Account form no longer re-renders while you type (stale async render guard).

## 1.2.0 — 2026-12-23

### Added
- **Vocal styles**: one-tap vocal sounds grouped as Essentials (Classic, Natural, Duet, Big Harmony, Third), Hip Hop (Trap Tune, Ad-Libs, Rap Punch), Hyperpop (Glitch Pop, Angel) and Sci-Fi (Robot, Alien), with a large **Intensity** knob that scales tuning strength, harmony blend and effect amounts live. Off button. Applying a style over a hand-built chain asks first (undo available).
- **Harmony** effect: up to 8 voices (octave, fifth, fourth, third up; third, fourth, fifth, octave down) plus lead level, blend and stereo width. **In key** mode snaps each voice to the project key/scale, so a third is major or minor depending on the note (diatonic harmony). Works live and in export/mastering.
- **My presets**: save any track chain as a named preset from the effects panel; apply it from the preset menu or the Effects page; delete it there.
- **Recently used** row on the Effects page (effects, presets, styles), and Vocal styles / My presets sections with search.

### Changed
- Editing, reordering, adding or removing an effect detaches the vocal style (the chain becomes Custom) so the knob never overwrites manual edits.

## 1.0.0 — 2026-12-23

First release of LUMALAB — RECORD. MIX. MASTER.

### Added
- Multitrack studio: coloured voice/audio, drum, synth and bass tracks; clips with move (across tracks), trim, split, duplicate, delete and gain; snap and zoom; full undo/redo.
- Recording: input device selection (incl. USB mics), input gain, live waveform and level meter with clip indicator, timer, count-in, pause/resume, overdub, sample-accurate AudioWorklet capture, latency compensation, monitoring through track effects, disconnect/reconnect handling.
- BPM, time signature, key/scale, metronome.
- 16 effects with per-track and master chains (reverb, delay/echo, chorus, flanger, phaser, distortion, saturation, compressor, 3-band EQ, de-esser, noise gate, high-pass, low-pass, stereo widener, pitch shift, AutoTune) and 10 chain presets.
- AutoTune AudioWorklet (YIN + TD-PSOLA) with key/scale, strength, retune speed, formant, transpose and 6 presets.
- Mixer with volume, pan, mute, solo, stereo peak meters and clip indicators, master FX, plugin latency compensation.
- Offline mastering with 9 presets, LUFS normalisation (BS.1770/R128), true-peak limiter, before/after readouts and A/B preview.
- Drum machine (8 synthesized voices, accents, swing, up to 4 bars) and piano roll with 7 synth/bass sounds.
- Projects in IndexedDB: new/save/autosave/open/rename/duplicate/delete, folders, audio import, crash recovery, `.lumalab` export/import.
- Export WAV 16/24/32-bit, MP3 (local lamejs), 44.1/48 kHz, mix/stems/single track, optional mastering, share sheet / Web Share / download.
- Pure-black liquid-glass UI with custom accent and backgrounds, low-end-device light mode.
- Android app (Capacitor 8, minSdk 26, targetSdk 36) with native Kotlin `LumaAudio` plugin (AudioManager input listing with USB flag, connect/disconnect events, RECORD_AUDIO permission with rationale, audio info).
- CI: Android (tests, debug/release APK, AAB, optional signing), Web (tests, build, browser smoke test, Pages deploy), Release on `v*` tags.

### Planned
- Track automation lanes and mixer presets
- MIDI file import/export and external MIDI controllers
- Loop recording / comping, sample browser
- Native low-latency audio path (Oboe/AAudio) and background recording service
- AAC/M4A export
