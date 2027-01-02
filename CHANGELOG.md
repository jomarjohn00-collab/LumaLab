# Changelog

## 1.8.5 — 2027-01-02

LumaLab Studio 1.8.5 — loudness-matched presets, a recording-delay auto-detect, true-peak limiting clip fades and **Share FX presets**. Share FX links / Send / Browse need the 1.8.5 database update (see INSTALLATION.md); everything else needs none.

### Added
- **Fx corner pill + round FX button** on track headers.
- **Auto-detect recording delay** per output device, with a ±100 ms fine-tune; the offset used is kept in each recorded clip.
- **Clip fades:** Fade In / Fade Out in the clip Edit options, with draggable fade handles on the clip's top corners and a curve choice (linear / smooth / exponential). Non-destructive; identical in playback, freeze, mix export and mastering export.
- **Audio Stretch** (Home tile, Create › More, or a track's menu): open a song, the sound of a video or a project track; slow it down or speed it up 0.25×–2× without changing the pitch, or shift the key −12…+12 semitones without changing the tempo (phase vocoder with phase locking, live in an AudioWorklet); piano ruler with the detected note, zoomed waveform under a fixed playhead + overview, markers, A/B loop, skip back/forward; Export WAV or Send to studio as a new track.
- **lumalab://fx links** open an effect preset directly.

### Changed
- **Loudness-matched presets:** Vocal Styles, chain, library and voice presets now land within ±0.5 LU of the dry signal.
- **Stereo before pan:** mono takes are converted to stereo before the pan stage, so mono takes in old projects play 3 dB louder than before (now matching stereo takes).
- **True-peak limiters** on the master and preset chains (+4 samples latency).
- **De-esser** added to the bright Vocal Styles.

### Added — Share FX presets
- **Share FX presets**: on any of My Presets tap ⋯ → **Share** (copy link, copy code, system share), **Send to @username** (they get a notification with **Import**), or tick “Also list it” to put it in **Shared presets** (Browse: Public · Shared by me, Stop sharing). Import from a link or `LL1.` code always shows a preview first and adds to My Presets only on **Save**. Only the preset’s FX settings are shared (name, effect chain, Blend, colour / cover, creator name) — never audio, tracks or projects; every payload is strictly validated (known effects and settings only, clamped, size-limited, never evaluated). The `LL1.` code is self-contained and imports offline; links are `lumalab://fx/<id>` (Android) and `…/LumaLab/#/fx/<id>` (web). Needs `supabase/migrations/20270101120000_v185_shared_fx.sql` for links / send / browse (codes work without it).

## 1.8.4 — 2027-01-01

LumaLab Studio 1.8.4 — fixes the **speed-up and crackle when an effect or AutoPitch / Tune is changed while the song plays**, smooths **AutoPitch on big note jumps**, and makes the phone studio work like the reference: **track headers that fold while you scroll**, a **Track mixer panel** with pan knobs, clip tools that never cover the headers, and an Account page that stays put. No database update.

### Fixed — "it gets sped up and cracks when adding FX or autotune"
Measured on the live engine (a melody of exact notes played through the real mixer at 44.1 and 48 kHz and recorded after the safety limiter, while an effect is added and Tune is switched on, off and on again):
- **Root cause 1 — the chain swap moved the audio in time.** Every clip source fed the track's shared input, and a rebuilt effect chain was crossfaded in at that input. Audio already inside the old chain came out with the old latency and everything after it with the new one: adding Tune (~55 ms) or a look-ahead compressor left a gap of silence followed by a hard restart (a crack); removing one overlapped two song positions (the "sped up" jump). The engine then re-scheduled every track with new sources starting early enough to overlap the old ones — doubled audio (+6 dB) for up to the longest latency. Before: 9 clicks at 48 kHz / 6 at 44.1 kHz in one run, steps up to 0.77 (full scale 1).
- **Fix:** sources now play into the chain they were timed for. On any live chain change only that track is handed over: each old source fades out (6 ms) exactly where its own chain's output reaches the hand-over point, each new source starts exactly its new latency earlier and fades in over the same 6 ms. Both play the same song position at the same output instant, so the crossfade sums to the original level; the song clock is never moved. A master-chain latency change hands over every track the same way. Old chains stay alive until their sources have handed over.
- **Root cause 2 — AutoPitch grain joins.** The pitch shifter switched hard between its grains and the plain input when the grains thinned out (a big note jump, a note that read as unvoiced for a moment, the first grain after Tune went on mid-song), and restarted grains centred on audio it had already sent. **Fix:** the input fills in continuously as the grain window thins, a grain never starts inside audio already sent, the switch to unvoiced glides over 256 samples, and near-unity correction follows the analysis marks (no half-period drift). Offline sweep of a melody with big jumps, Tune switched on at 24 places, 4 scale/algorithm combinations: 52 clicks → 1 (chromatic + major at 44.1 / 48 kHz: 0).
- **Result (live engine, both rates, two scenarios):** 0 clicks; tempo 0.999–1.002 (within 0.5 %); capture length within 0.3 %; untuned notes within 7 cents (0.4 %) and on time within 5 ms; a track that started on its pre-rendered "smooth FX" copy goes live with no click. Pure-strength-0 AutoPitch is still sample-exact.

### Changed — phone studio like the reference
- **Track headers (phones, new default "auto"):** the icon, the track name and **+ FX / FX n** beside each lane at the start of the song; M / S and the volume slider are no longer squeezed into the header. Once the song scrolls away from 0:00 the column folds to the input icon with an **Fx** badge on tracks with effects or Tune. The full 1.8.3 header (M / S / volume in every lane) is still there — Project settings → Track headers → Always full.
- **Track mixer panel:** tap a track header (icon or name) to open every track's controls over the timeline — number, name, **+ FX**, **M / S**, **⋮** menu, **volume** and a **pan knob** (drag; double-tap = centre) with a **value bubble** (100% R · C · 6% L) — plus **AutoMix**, the **Mastering** switch and the **master volume** with a live meter. Tap the timeline to close it. Every button is the same action as on the lane header (undo, Viewer / Contributor rules).
- **Scrubbing on a phone:** the first drag that folds the header column no longer snaps the timeline back to where it was.
- **Clip tools never cover the track headers:** where the pill does not fit beside the headers (every phone) it sits under the lanes, full width. Before, it slid over the first track's name, M / S and volume.

### Fixed — Account
- A long project name in **Upload "…"** is ellipsized; the Account page can no longer be dragged sideways.
- Network failures show "Can't reach LumaLab Cloud right now — check your internet connection, then tap Refresh." instead of **TypeError: Failed to fetch** (Cloud projects, Invitations, account service, upload).

### Tests
- `tests/v184.test.mjs`: version; hand-over wiring; AutoPitch click sweep at 44.1 / 48 kHz (0 clicks); PSOLA transparency; pan knob maths; phone header / Track mixer / clip pill / Account rules.
- `tests/e2e/v184.py` (in CI): the live-engine speed / crackle test above (44.1 + 48 kHz: baseline, FX + Tune changes, pre-rendered track going live) and the 360 px phone UI checks (headers, folding, Track mixer, pan bubble, clip pill, Account width).
- 1.8.0 / 1.8.3 source checks updated for the hand-over and the new header default; `v183.py` pins the Wide header it checks.

## 1.8.3 — 2026-12-31

LumaLab Studio 1.8.3 — a **multitrack view** with a header beside every lane, **Vocal Styles preset cards** with a **Blend** slider, **device bans that survive clearing app data**, new projects that **sync to the cloud right away**, a **LumaLab AI** that changes your project itself, and **Clip AI panels** that fit the phone.

### Added — multitrack view
- Every track lane now has its header beside it on phones too: a colour stripe in the track's colour, the type icon, the name, **M / S** and a **volume slider** (one undo step per drag), with the clips drawn by the existing waveform renderer on a lane tinted in the track colour. "Always compact" (icon + number) is still a choice in Project → Track headers.

### Added — Vocal Styles preset cards + Blend
- Every preset is a **card with its own generated art** (a gradient in its category's colours and a pattern in the category's motif — dots, flames, rays or waves — the same on every device) and its icon.
- **Blend (0–100 %, dry ↔ wet)** for the selected preset: mixes your own voice (latency-matched) with the styled voice. It is separate from Style Intensity (kept as it was), saved per track (`track.tune.blend`) and never adds pitch correction. **Classic stays the only style that auto-tunes** and always plays at 100 %.
- AutoPitch voice presets: every genre preset shows an icon (they showed only their first letter).

### Added — device bans that survive clearing app data (needs the 1.8.3 database update)
- The Android app sends a stable device id with the ban check: **SHA-256 of the phone's ANDROID_ID with an app salt**, made on the phone (the raw id never leaves it). It does not change when the app's data is cleared or the app is reinstalled.
- `supabase/migrations/20261231200000_v183_device_ban.sql` (also in `schema.sql`, re-runnable): `device_links.hw_hash`, `register_device(p_device, p_fingerprint, p_hw)` (the 1.8.2 two-argument form still works), `device_ban_status()` callable signed out, `moderation_settings.device_ban` switch. Any account that signs in on a banned phone is banned for ban evasion (admins / owners excepted); an evasion ban an admin lifted is not re-applied.
- Signed out on a banned device the app shows **"This device is banned"** and refuses sign-in and sign-up; the screen offers **Sign in to appeal**. The web app keeps the install id in localStorage + a cookie.

### Changed
- **New projects sync at once:** when you are signed in, a new project is uploaded right after it is created / first saved (not only after its first take). "Back up new projects" off still keeps new projects on the device.
- **LumaLab AI does it for you:** typed requests such as "set the BPM to 92", "key to F# minor", "apply Ocean to vocals", "add a bass track called Low End", "remove track 2", "rename track 1 to Hook", "mute / solo the drums", "vocals volume 80%", "master it with Warm" or "mastering off" are applied to the project, each as **one undo step** (Undo chip in the reply). Song-starter ideas and the AI answer chain (your key → server → free AI → offline help) follow in the same order as before.

### Fixed
- Vocal Styles: picking a style no longer shows a toast over the style description (the description announces it).
- AutoPitch pill: reads **Style** while a non-Classic style is on (no pitch correction), **On** for Classic, **Off** when off.
- **Clip AI panels on phones** (Voice Cleaner, Voice Changer, Harmonizer, Splitter, Beat Match, Auto vocal chain): the panel used a 300 px box that its non-wrapping buttons pushed wider, so text was cut on both sides. Panels now use the full phone width with padding, sit clear of the clip toolbar, scroll inside the screen, and every line and button wraps.

### Tests
- `tests/v183.test.mjs`: lanes markup / CSS, style art, Blend model + graph wiring, pill states, device id hashing + salt parity, client wiring, migration shape, sync rule, AI action parsing + applying, Clip AI layout rules, version.
- `tests/sql/v183_device_ban.test.sql`: hardware hash kept, signed-out device check, cleared-data survival, new account on a banned phone banned, settings switch, admin decisions stick, unbanning frees the phone.
- `tests/e2e/v183.py` (360 × 780, 390 × 844; Clip AI also 412 × 915): lanes, cards + Blend, pill, preset icons, AI chat actions + undo, device ban screen, and **no element in any Clip AI panel overflows its container or the viewport** (plus Edit pitch / Audio-to-MIDI).

## 1.8.2 — 2026-12-31

LumaLab Studio 1.8.2 — the remaining **crackle** found and fixed at the source, **takes that save instantly** and sync in the background when you are signed in, **moderation** (auto-bans, ban evasion, appeals the owner accepts or declines from Notifications) and **phone layout fixes** for 360–412 px screens.

### Fixed — crackle (root causes found in the engine)
- **Events scheduled in the past (the main one).** The main thread's `currentTime` is only updated once per audio callback, so it can lag the audio thread by a whole output buffer. 1.8.1 made the large 'playback' buffer the default (20–120 ms in Android WebView), but clip starts, click-free stops (8 ms fades), track fades, re-syncs, loop seams and the Bluetooth duck were still scheduled 3–30 ms ahead — already past when they reached the audio thread. A fade that starts in the past is an instant cut (a crack), and a source started late without its offset moved plays out of step (the "speed up" / flam). Everything live is now scheduled `lead = baseLatency + 4 ms` (6–120 ms) ahead (`audio/effects.js lead()`, `engine.lead()`); parameter ramps use the same lead.
- **Delay-time jump on live FX changes.** The FX Blend's dry side shared one latency-matched delay whose `delayTime` was set in one step whenever a chain was rebuilt during playback (effect added / removed / bypassed, style changed) — a jump in a delay line playing audio is a discontinuity. Each chain now carries its own dry delay that crossfades with its gate like the wet side.
- **Recorder gain / monitor ramps** started at `currentTime` (in the past) — turning monitoring on / off or moving input gain could jump; they now start ahead of the buffer.
- **Monitoring through AutoPitch on the smallest buffer.** Auto used the 'interactive' buffer whenever live monitoring was on, even through AutoPitch / a vocal style (PSOLA, compressors, reverb on the audio thread), which underran on mid-range phones — and the context kept that buffer for playback. Auto now uses 'balanced' for heavy monitor chains, and an **underrun watch** (Chrome `playbackStats` / `playoutStats`) marks a phone with repeated dropouts so Auto picks the steadier buffer when playback stops.
- **Android, screen off / app in background.** The WebView renderer (where Web Audio runs) was kept at IMPORTANT priority only while visible; with the screen off Android lowered it mid-take. While audio is active the priority is no longer waived, and the foreground service holds a partial wake lock (released when audio stops, 3 h safety cap).
- Re-checked and kept: one windowed-sinc resample per buffer to the context rate (no speed / pitch change from 16 / 44.1 kHz mics), 6 ms clip-edge fades, smoothed parameter changes, crossfaded chain rebuilds, the −0.3 dBFS master safety limiter, worklet DSP with no per-block allocations (AutoPitch / FX never run on the main thread), no ScriptProcessor.

### Changed — takes save instantly, background cloud sync
- When you stop recording the clip appears at once (played from memory); the take — already backed up chunk by chunk while recording — is written to the device right after the screen updates, and the crash backup is removed only when that write has finished.
- **Signed in:** the project then uploads in the background. The queue is kept on the device (survives closing the app), retries with back-off (2 s … 10 min), waits while offline and resumes when the connection returns, and catches up right after you sign in (every cloud project edited since its last sync). A cloud copy changed on another device is never overwritten automatically — it waits for your choice in Project actions → Save. Status: a dot on the studio's cloud button (green synced, amber waiting / offline, violet syncing, red failed / conflict) and a line in Project actions.

### Added — moderation (needs the 1.8.2 database update)
- `supabase/migrations/20261231180000_v182_moderation.sql` (also in `schema.sql`): tables `bans`, `device_links`, `ban_appeals`, `abuse_events`, `moderation_settings`; notification kinds `ban_appeal`, `auto_ban`, `ban_flag`, `ban_lifted`, `ban_appeal_declined`. RLS on everything: users read their own ban / appeal, administrators read all, nobody writes except through security-definer functions.
- **Automatic bans:** spam bursts (more comments, chat messages, follows, follow requests, likes, reports or releases in a short window than allowed), **3 different people reporting an account within 7 days** (configurable), and **ban evasion** — an account that signs in on an install a banned account used is banned too. A matching device type alone never bans; it only tells the admins. The owner and administrators are never auto-banned. Banned accounts cannot comment, chat, follow, like, report, publish or request follows (enforced in the database).
- **Ban screen + appeal form:** a banned account sees why, sends an appeal (10–1000 characters, optional contact), sees when it is waiting or declined, and can sign out (recording on the device keeps working).
- **Owner / admins:** each appeal arrives in Notifications with **Accept (unban)** and **Decline**; the user is told the result. Notifications → **Moderation** lists waiting appeals and every banned account with **Unban**. Admins are the existing owner account (jomarjohn00@gmail.com) and `app_admins` rows with role 'admin'.

### Fixed — phone layouts (360–412 px)
- Vocal Styles: the category tabs (Essentials / Hip Hop / Hyperpop / Sci-Fi) were drawn over the "No pitch correction" box — the knob block now grows to fit, the knob scales with the screen height and the sheet scrolls on short phones.
- Mixer: a long track name made the mixer wider than the phone, so it scrolled sideways and the track card, AutoMix, Mastering and volume rows were cut on the left — one column that is never wider than the screen, names shorten with …, sideways scroll reset.
- Clip Shift: Earlier / Later share the row equally (Earlier was squeezed into a 60 px column).
- Track ⋯ menu: opens inside the visible screen below the status bar / notch and above the gesture bar, capped to that height and scrolling (it used to run off the top).
- FX AI: the long "Analyze …" button made the sheet scroll sideways and cut text on the left; it wraps now, and no sheet scrolls sideways any more.

### Tests
- `tests/v182.test.mjs`: scheduling lead, per-chain dry delay, recorder ramps, adaptive buffer + underrun thresholds, Android renderer priority / wake lock, take-save order, sync queue (back-off, offline, conflict, status), moderation rules, migration shape, menu placement, layout rules, version.
- `tests/sql/v182_moderation.test.sql` (throwaway Postgres, migration applied 3×): RLS, manual ban / unban, banned writes refused, ban evasion (and fingerprint-only = flag, not ban), appeals → owner's notifications → Accept / Decline, report and spam auto-bans, owner never auto-banned.
- `tests/e2e/v182.py` (360 × 780 and 412 × 915 phones): no overlap / overflow in Vocal Styles, mixer, Shift, track menu and FX AI; take visible and stored right after stop; live lead ≥ the output buffer; offline click suite still 0 clicks; ban screen + appeal validation; sync status.

## 1.8.1 — 2026-12-31

LumaLab Studio 1.8.1 — a **Loop Library** in your song's key and tempo, a redesigned **Vocal Styles** knob with a value bubble and key picker, **AutoPitch Settings** (Harmony Mix, Algorithm), a redesigned **mixer**, more crackle fixes and a **faster** app (about half the startup JavaScript, far smoother pinch-zoom).

### Added — Loop Library
- Studio → **Add track → Loop Library**, or **Track tools → Loop Library**: 17 loops in four packs — Drums (6), Bass (4), Chords (4), Melody (3). Each is made by LumaLab's own instruments in the **project's key, scale and tempo** (nothing is downloaded or time-stretched); drums are 2 bars and work in any key, the others are 4 bars.
- Tap ▶ to **preview** (a seamless loop with a short fade in / out; it stops the song and any other preview). Tap **+** to add it on a **new track at the bar under the centre line as a looping clip** (two repeats to start), coloured like a beat (amber) or a layer (violet) track. One undo step; saved with the project.
- Loops are made seamless: whatever rings past the loop end is folded back onto the start, then the loop is set to a −6 dBFS peak for mix headroom.

### Changed — Vocal Styles, AutoPitch, mixer
- **Vocal Styles:** every style now uses the big ring knob — Classic for its pitch-correction strength, every other style for its 1–100 % Intensity (no pitch correction outside Classic, as in 1.8.0). While the knob turns, a **bubble** above it shows "Style Intensity" or "Pitch Correction Intensity" and the value.
- **Key picker** (tap the key / scale button): a scrolling row of all 12 keys, scales (Custom, Major, Minor, Major Pentatonic, …) and **AutoDetect Key**, which listens to the track and sets its key. Picking a key on a Chromatic track switches it to that key's major.
- **AutoPitch Settings** card at the top of LumaTune: **Harmony Mix** (0–100 %, how loud the harmony voices of Duet, Choir, Third and harmony styles are) and **Algorithm** — Original (as before), Smooth (slower, glidier retune that keeps vibrato) or Hard (instant snap). Both are saved in the track's Tune (`track.tune.harmonyMix`, `track.tune.algorithm`) and never touch its effects; the defaults leave 1.8.0 projects sounding exactly the same.
- **Mixer:** each track is a card in its own colour with number, name, Fx chip, an M | S pill, menu, volume and a pan knob (double-tap to centre); then **AutoMix**, **Mastering** with an on / off switch, and the master volume, meters and loudness.
- Every new control is at least 44 px tall / wide.

### Fixed — crackle
- **Video import** (MP4 / MOV / WebM captured in real time) now records on the **audio thread** with an AudioWorklet instead of a main-thread ScriptProcessor, which dropped blocks and glitched playback whenever the screen was busy. No ScriptProcessor is left anywhere in the app.
- The large, underrun-free **'playback' audio buffer is now the default in browsers too** (it already was in the Android app); live monitoring still uses the small buffer so you hear yourself without an echo.
- Level meters update at about **30 fps** and no longer force a layout every frame to find themselves.
- New **offline click test**: an edited session (clips split at non-zero samples, mid-cycle clip edges, an overlapping take, a looped slice, a mute toggle, a volume ramp) rendered through the real export path with Tune, FX and Master each on and off — **0 clicks in all 8 combinations**, nothing over the −0.3 dBFS ceiling; a control render with a 1.5 ms dropout is caught.

### Faster
- **Startup JavaScript 1071 KB → about 585 KB:** a minified build with `modulepreload`, the studio loaded on demand (and prefetched while idle), Account drawn from its cached profile, and a WebP Home logo.
- **Pinch-zoom:** the timeline previews the zoom with a GPU transform and lays out once at the end, the ruler is positioned by one CSS variable, follow-scroll uses cached sizes and the timeline's layout / paint is contained — janky frames while pinch-zooming during playback went from **35–41 % to about 6 %** (4× CPU throttling, 8 tracks).

### Tests
- `tests/e2e/v181.py` (412 × 915 phone): the 8-combination click suite + control, Loop Library preview and add (looping clip on a new track, undo), Vocal Styles knob + bubble, key picker + AutoDetect Key, AutoPitch Settings saved in `track.tune`, the mixer cards and switches, the centre playhead (0 px drift while playing), no overflow, screenshots.
- `tests/v181.test.mjs`: Loop Library catalogue, key / scale handling and seamless wrap, AutoPitch Settings model, click detector, no ScriptProcessor, speed wiring, reference screens, palette / 44 px rules, version.
- `tests/e2e/perf181.py`: the speed measurement used above.

## 1.8.0 — 2026-12-31

LumaLab Studio 1.8.0 — a **1–100 % Intensity slider** for every vocal style that is not auto-tune, and a sound-quality pass: **no more crackle, "crack" or sped-up jumps** in playback, styles and effects, with every effect measured by offline renders.

### Added — style Intensity (1–100 %)
- Vocal Styles panel: every style except Classic (Modern Rap, Stone, Yummy, Play Card, Ocean, Stacked, Ad-Libs, Natural, Duet, Big Harmony, Third, Hyperpop and Sci-Fi styles) shows an **Intensity slider, 1–100 % (default 70 %)** with the value shown live. It is saved per track in the project (`track.tune.amount`) and used in playback, smooth-FX renders and every export.
- It is a real dry ↔ full-style scale, not just a wet knob: EQ boosts and cuts, the low-cut, compression (ratio, threshold, make-up), saturation drive and mix, de-esser depth, doubler / widener / chorus, reverb and delay wet, harmony voices and formant all move toward neutral as it goes down; at 1 % the voice is practically dry. The −1 dBFS safety limiter is never scaled. Moving it updates the running effects in place with smoothed parameter ramps (no rebuild, no zipper clicks), one undo step per drag.
- **These styles never pitch-correct** — only Classic auto-tunes, with its own correction Strength knob as before.
- **Natural** is now a light, clean polish (gentle EQ, light compression, de-ess, small room); it used to do nothing at all.

### Fixed — crackle, "crack" and speed-up (root causes)
- **Smooth-FX swap glitch (the main one).** Tracks with effects play a pre-rendered copy; when it was swapped in or out *during playback*, the live chain was torn down at once while its sources (started early by the chain latency, 50–110 ms with Tune) were still running — so a burst of raw, un-tuned voice played *ahead of the beat* (a "crack" and a sped-up jump), and in the other direction pre-rendered audio went through the live chain a second time. Now: while the song plays a track never switches from live to pre-rendered; a track you edit while playing fades only its own sources out (10 ms), switches its chain after the fade and restarts at the same song position. Pre-renders run only while stopped (no offline rendering competing with the audio thread), and Play waits up to 1.2 s for a render that is about to finish. Re-syncs now fade each old source at the moment its own audio is heard (no 50–110 ms doubled / flammed overlap).
- **Unreported latency.** The browser compressor has a fixed 6 ms look-ahead and oversampled shapers add 128 / 192 samples; neither was reported, so every chain with a compressor or saturation (all Hip Hop styles) played 4–14 ms late and every Mix / Blend combed against the dry voice (a phasey, hollow sound). Compressor, Vocal Compressor, Pro Compressor, Balancer, Multiband, Enhancer, Maximizer, Punch, Exciter, Saturation, Tape, Distortion, Overdrive, Fuzz, Radio, Telephone and Lo-Fi now report their latency and delay their dry side to match.
- **Octave-down harmony clicks.** The PSOLA shifter's grains were too short for downward shifts (an octave down spaced them two periods apart), so the window sum fell to zero between grains and the output flipped between grain and raw input every period — a click train in Duet, Stone, Futurescape and any octave-down Harmony. Grains are now at least as wide as their spacing.
- Kept from earlier versions and re-verified: every buffer is resampled once (windowed sinc) to the context rate, so a 16 / 44.1 kHz Bluetooth or USB mic never changes speed or pitch; 'balanced' / 'playback' latency hints; the −0.3 dBFS master safety limiter; 6 ms clip-edge fades; denormal flushing in feedback loops.

### Fixed — effects that did nothing
- **Harmony** added from the FX browser or the effect sheet started with every voice at 0 % (silent); it now starts with a third above at 50 %.
- **Natural** (see above).

### Changed — bug reports
- Settings → Report a bug now goes to the bug-report team inbox **lumalabb1@gmail.com** (FormSubmit), with jomarjohn00@gmail.com in CC; the e-mail-app fallback (Android intent with the screenshot attached, share sheet, mailto) addresses the same inbox with the same CC. FormSubmit needs a one-time activation click from the lumalabb1@gmail.com inbox before reports arrive.

### Tests
- `tests/e2e/v180_audio.py` (+ `src/js/audio/qa180.js`): offline renders through the real export path at **44.1 kHz and 48 kHz**, with the source also at 16 / 44.1 / 48 kHz, of a sung-like phrase and a 440 Hz sine — dry, AutoPitch off / on, every vocal style at 100 / 70 / 1 % Intensity, every effect type and every mastering preset. Checks: no NaN / Infinity, no sample above 0 dBFS, right length and a 440 Hz sine (no speed change), no discontinuity spikes, no unreported latency (time alignment), and an audible change versus dry; 100 % and 1 % must differ, with 1 % closer to dry.
- `tests/e2e/v180.py` (412 × 915 phone): the Intensity slider (1–100 %, 70 % default, live value, saved per track, chain updated in place, ≥ 44 px touch target, no overflow, screenshot), Classic keeps its knob, no live → pre-rendered swap while playing, bug-report routing.
- `tests/v180.test.mjs`: Intensity model and scaling, no correction outside Classic, Natural chain, latency reporting, smooth-FX rules, bug-report inbox / CC, version.

## 1.7.9 — 2026-12-31

LumaLab Studio 1.7.9 — **Hip Hop vocals rebuilt**, **auto-tune only in Classic**, reference-style **clip waveforms**, a **Clip AI** tool menu and a **LumaLab AI** chat that act on your project, a rebuilt **Library**, and a **one-screen badge application**.

### Changed — auto-tune only in Classic
- Pitch correction (auto-tune) now runs **only in Classic**. Every other Tune mode (Natural, Duet, Choir, Third), every Vocal Style (Hip Hop, Hyperpop, Sci-Fi) and every voice preset plays with **no pitch correction** — just its own chain. Duet / Choir / Third keep their harmony voices; a style that moves the octave or formant (Ultrashift, Gorgon …) uses a plain Pitch Shift, never a correction.
- The **Intensity / Pitch Correction Intensity / Strength** knob is shown only when Classic is selected (Vocal Styles, Voice presets and LumaTune); other styles show a short "No pitch correction" note instead.

### Changed — Hip Hop vocal styles
- **Modern Rap · Stone · Yummy · Play Card · Ocean** rebuilt, plus **Stacked** (doubled hook) and **Ad-Libs** (ad-lib layer). Every one is a full, clean rap chain: parametric EQ (low-cut ~100 Hz, mud cut ~300 Hz, 3–5 kHz presence, air), de-esser, firm compression, saturation / tape / phone colour, a short slap, plate, room, ping-pong or hall, and a true-peak limiter at −1 dBFS last — no clipping, no bit-crusher crackle. Each style is its own sound; Intensity-scaled wet amounts are unchanged.

### Changed — clip waveforms
- Clips draw a smooth, mirrored, centred waveform from the real peak data, filled with the clip colour on a darker clip body, a brighter inner body and a hairline centre. Crisp up to 3× device pixel ratio, every bitmap cached per clip / zoom / size / colour (scrolling reuses it), and the take is drawn in the track colour while it records.

### Added — Clip AI menu
- The AI button on the clip pill opens a compact menu that pops out of the clip: **Voice Cleaner** (measured auto-clean or a strong clean), **Voice Changer** (Deep, Bright, Chipmunk, Monster, Robot, Alien, Radio, Telephone), **Harmonizer** (third, fifth, octave down, stacks, choir in the song key), **Splitter**, **Audio-to-MIDI** (the sung notes become a piano-roll clip on a new Keys track), **Beat Match** (a beat — and optionally chords + bass — in the song key and tempo, as long as the clip), **Edit pitch**, **Auto vocal chain** and **Ask AI**. Audio tools render a new take of exactly the clip (offline, latency-compensated, peaks kept under 0 dBFS); every change is one undo step.

### Added — LumaLab AI chat
- The AI assistant is now a chat: idea tiles (**Make a beat · Chord idea · Write lyrics · Hip Hop vocal · Clean my vocal · Master my song**), prompt chips, a message thread and a composer. Tiles and reply buttons really act on the project (new Drums / Chords / Bass tracks, a Vocal Style on the vocal track, auto-clean, Mastering, lyrics into the Lyrics tab, Undo). Typed requests like "make a trap beat" run the action; questions use the same chain as before: your key → server function → free AI (opt-in) → offline help. Lyrics fall back to an on-device starter when no online AI answers.

### Changed — Library
- A big "Library" title with search, import and your profile; underline tabs **Projects · Singles · Albums · EPs · Collaborations**; a shortcut grid (My Projects, Collaborations, Liked Music, Recent, Invitations, Drafts, Archived); an **All ▾ · Updated** filter bar with sort and a **+ New** pill; project rows with a cover, a lock for private projects, "You · 23h ago", a Studio button and ⋮. Tapping a row opens the Project page.

### Changed — badge application
- One short screen: pick the badge (four round buttons), one "why" box with a character hint, a specialty dropdown, a portfolio link (optional except for Verified / Platform Authority, which the database requires), a big **Send application** button and a clear **Application sent** screen. Founder Approve / Decline and Give are unchanged.

### Tests
- `tests/v179.test.mjs` (Hip Hop chains, auto-tune only in Classic, waveform envelope, song ideas / Audio-to-MIDI / intents, Library layout, badge rules, version) and `tests/e2e/v179.py` (390 px phone: every Hip Hop style rendered offline through its chain — finite, under 0 dBFS; Classic-only knob; waveform cache; Clip AI tools; AI chat actions; Library; badge form). v150 / v166 / v173 / v176 / v177 / v178 checks updated for the new Library, Clip AI menu, badge form and Classic-only correction.

## 1.7.8 — 2026-12-31

LumaLab Studio 1.7.8 — **Edit pitch** (LumaLab Pitch): see every sung note as a blob on a piano roll and retune it note by note, a rebuilt **clip edit sheet** where every row works, Tune that starts in **Classic**, a centre line that **never moves**, an **effect rack** with live meters, and the new studio palette.

### Added — Edit pitch (LumaLab Pitch)
- Clip edit sheet → **Edit pitch** ("Open the piano roll for this clip"), also from **Clip AI** and **Track tools**.
- The clip's original audio is pitch-tracked (YIN, 10 ms steps, octave-jump repair) and cut into **note blobs** wherever the voice settles on a new note. Blobs sit on a piano-roll grid with the key's scale lit and the root tinted; each blob shows its own pitch curve (and the original curve faintly once it is edited).
- **Drag a blob up or down** to retune it — snap to the **Scale**, to **Semitones**, or **Free** (cents). **Centre** puts the middle of a note exactly on the note, **Flatten** (0–100 %) pulls drift and vibrato toward a steady line, **↑ / ↓** move a semitone, **Reset** / **Reset all**, **Centre all**, and its own **Undo / Redo**.
- **Preview** plays the edited take; **Apply** renders it with real pitch shifting (pitch-synchronous PSOLA, run offline) into a **new take** — length and timing never change, unedited notes stay bit-for-bit, and the original recording is never written. Reopening Edit pitch renders again from the original with your edits; Reset all + Apply puts the original back. Every Apply is one project undo step, with the processing overlay and the Success bar.
- Phone friendly: one finger on a blob moves it, one finger on empty space pans, two fingers pinch-zoom (time and rows); every control is at least 44 px; works at 360–430 px portrait.
- **Coming soon:** moving notes in time (shown as a disabled "Note timing · Coming soon" button).

### Changed — clip edit sheet (⋮ on the clip)
- A list like a pro editor, each row with a LumaLab icon, a title and what it does: **Denoiser · Adjust precisely · Shift · Speed · Key · Edit pitch · Duplicate · Split · Rename · Reverse**. Every row works, is non-destructive and is one undo step.
- **Denoiser**: hiss and room noise (spectral, amount set from the clip's measured noise floor), **hum** (50 / 60 Hz found automatically, notched with its harmonics), **wind and rumble** (80 Hz high-pass), **clicks and pops** (repaired) — each on its own switch.
- **Adjust precisely**: gain (slider and ±0.5 dB), Normalize, fade in / out with **fade shapes Linear · S-curve · Fast · Slow** (heard in playback and exports, drawn on the clip), and the clip's exact start time.
- **Shift**: Earlier / Later by 1/16, 1/8, a beat, a bar or 10 ms, or slide the audio inside the clip.
- **Speed**: **Fit to the beat** (measures the clip's tempo and fits it to the project BPM), Fit to bars, or 0.5x–2x, without changing the pitch.
- **Key**: **Fit to the song** (measures the clip's key and moves it the shortest way into the song key; relative major / minor count as a match) or ± semitones, same length.
- **Duplicate** places a copy right after the clip.

### Fixed — Tune, centre line, FX
- **Tune defaults to Classic**: every new track starts with Tune in Classic (off until you switch it on), and a missing or unknown mode is Classic; the AutoPitch dot turns on Classic.
- **The centre line never moves**: it is no longer part of the scrolling timeline — it is pinned to the centre of the studio and the song scrolls under it during playback, recording, scrubbing, zooming (buttons, ctrl-wheel, pinch) and when the screen size changes (the timeline grows if playback runs past its end). A browser test measures its x position across all of these: 0 px of movement.
- **FX Blend no longer blends Tune**: the dry side of Blend is taken after Tune, so turning Blend down mixes the tuned voice with the effects, never the untuned recording.
- **Effect rack**: tapping an effect's tile (or its expand arrow) now scrolls its card into view, so its knobs are on screen even when the rack is taller than the sheet.
- **Mastering meters**: the L / R peak-hold markers reset every 1.5 s again.
- Applying an **FX AI** suggestion keeps the track's pitch effects (Pitch correction, Pitch Shift, Harmony, Formant) and never adds a second tuner; Tune stays separate.

### Changed — studio vibe
- **Effect rack**: the Effects sheet shows every effect as a card in chain order with live **IN / OUT meters**, **Bypass** and **expand** for its knobs (the track plays through the live chain while the rack is open so the meters read real audio). Every effect has a family icon.
- Studio palette: background #0C0E14, panels #161A23, raised #202532, text #F2F4F8, muted #8C93A5, accent violet #7C6CFF, record #FF5A4E; track colours beat amber, main vocal teal, layers violet, ad-libs lime. **Inter** and **Space Grotesk** are bundled (work offline).
- The **light theme** now reaches the studio (timeline, tool row, transport, lyrics).
- Lyrics keeps the studio tabs on screen and marks Lyrics as the open view; the Vocal Styles knob has its **Intensity** label underneath; the Mastering A/B preview shows its **timecode**; **true peak shows "—"** when there is nothing to measure.

### Tests
- `tests/v178.test.mjs` (pitch tracking and note blobs, a +2 st edit measured in the render, untouched notes bit-exact, Flatten, the edit session with snap / undo / redo, Denoiser stages, Key / Speed fit, fade shapes, Blend after Tune, Tune defaults, FX AI merge, centre-line wiring, palette, version) and `tests/e2e/v178.py` (390 px touch phone: every clip-sheet row, Edit pitch drag → render → reopen → reset, Clip AI / Track tools entry, centre line measured through playback / zoom / pinch / scrub / recording / resize, effect rack meters / bypass / expand, Blend rendered offline, Lyrics tabs, Intensity label, mastering timecode and "—", light theme). v130 / v166 / v171 / v176 browser and unit checks updated for the new clip sheet; v150 / v171 palette checks updated for the new studio palette.

## 1.7.7 — 2026-12-31

LumaLab Studio 1.7.7 — **every effect and every style checked knob by knob**, a new **AutoPitch → Vocal Styles** panel like the reference, **Mastering Reference Matching**, a reference-style preset browser, chain editor, effects list and track menu, and tighter exports.

### Fixed — effects and styles
- Moving a Delay or Reverb knob while playing no longer crashes the effect (knob changes send the full settings to the running effect).
- All 87 effects swept through every knob (every option, min · 25 % · 50 % · 75 % · max) while audio plays, through the same update path as the studio: 0 errors, no NaN or silent output (`src/js/audio/fxsweep.js`, `tests/e2e/v177_fxsweep.py`).
- About 480 vocal styles, FX styles, voice / genre / chain presets audited against the dry sound and each other; pairs that sounded too alike were re-voiced.
- Play starts with a pre-roll at least as long as the longest Tune / FX latency, so a clip at the playhead starts whole.
- Exported tuned vocals start on time (lead-in cut from 57–112 ms to about 3 ms).
- Sheets (album, publish, Vocal Styles …) open once — a second tap no longer stacks a second dialog.

### Added — AutoPitch and Vocal Styles
- Tool row **AutoPitch pill**: the dot switches AutoPitch on / off, the label opens **Vocal Styles** — a big animated Intensity knob (Light … Heaviest) drawn in the style of each category (Essentials · Hip Hop · Hyperpop · Sci-Fi), round style buttons, key / scale picker with Learn key, and a settings button that opens LumaTune. Styles only change the track's Tune, never its effects; recordings stay dry.
- Tool row: FX AI, **Track tools** (Voice Cleaner, Voice Changer, Harmonizer, Splitter, FX AI) and Import.

### Added — Mastering Reference Matching
- Mastering → **Reference matching**: pick a finished song you like; LumaLab compares its long-term spectrum with your mix (1/3-octave bands, level-independent) and fits up to **8 EQ bands (±6 dB)** so your mix moves toward its tonal balance. On / off, Match amount 0–100 %, Clear. Runs in the mastering chain live and in exports; the reference never leaves your device. (Approach after the MIT-licensed audiojs/audio match EQ; written in plain JS, no new dependency.)

### Changed — presets, chain, effects list, track menu
- Preset browser tabs like the reference: My Presets · New · Recommended · Recent · Vocals · Enhanced · Modulated · Pushed · Amped · Vintage · Tones · Ambient, plus Library, Plug-ins and the chain editor; effects list in sections with icons.
- Track menu in the reference order — Effects · Duplicate · Move Up · Move Down · Collapse · Freeze · Rename · Change Color · Export as MP3 / WAV · Remove — then automation and flatten; long-press a track header to open it. (No M4A export yet: LumaLab has no AAC encoder.)

### Tests
- `tests/v177.test.mjs` (match EQ fit, band math, sanitising, mastering wiring, AutoPitch pill, track menu order, open-once sheets, pre-roll, sweep helpers, version), `tests/e2e/v177.py` (Vocal Styles, AutoPitch dot, reference matching in the browser, 360 / 820 / 1366 px with no horizontal overflow), `tests/e2e/v177_fxsweep.py`; v130 / v150 / v167 / v173 / v176_tune browser tests updated for the AutoPitch pill opening Vocal Styles.

## 1.7.6 — 2026-12-29

LumaLab Studio 1.7.6 — **LumaTune is now completely separate from your effects**, a fixed centre playhead that you scrub and zoom around, cleaner clip edges, a Mastering screen with Clean · Warm · Bright · Loud, a clip More menu with Split / Rename / 0.5x-1x-2x, Google sign-in that works in the app, collaboration and badge fixes, and recording that keeps going with the screen off.

### Fixed — LumaTune and FX are two different things
- **Bug:** picking Classic (or any voice preset) in Auto Tune also replaced the track's effects. Tune now has its own state (`track.tune`) and the effects rack keeps its own (`track.fx`): a Tune mode only changes Tune, it never loads an FX preset, adds or removes an effect or moves an FX knob, and FX presets never touch Tune.
- Tune is not an effect: it is never in the FX chain, the FX count or the effect library. Signal flow: dry voice → **Tune** → FX → volume / pan → master.
- New **LumaTune panel** (tool row → **Tune**, with an *On* badge): track switcher, On/Off, **Learn key**, modes **Classic · Natural · Duet · Choir · Third**, Strength knob 0–100 (double-tap resets), Key, Scale (major, minor, pentatonic, chromatic), a **12-note keyboard** (scale notes lit, tap to turn notes on/off, the sung note glows live), **Detune ±100 cents** (centre = Off), voice range and an input meter. Duet, Choir and Third voices are made inside Tune, not with chorus or reverb.
- Recordings stay dry; Tune plays live (monitoring), on playback and in exports, and can be changed any time. Projects from 1.7.5 and older: an AutoPitch effect becomes the track's Tune automatically.

### Fixed — playhead and crackle
- The playhead line stays at the centre of the screen. Swiping during playback scrubs under the line and seeks when you let go (the line no longer runs off), pinch zoom is anchored on the line, and recording keeps the view locked to the take. The scroll follows the audio clock every frame.
- Clip, split and loop edges fade over 6 ms (was 3 ms) to stop clicks; mic echo cancellation / noise suppression / auto gain stay off by default; automatic mastering analyses at the device sample rate instead of a hard-coded 44.1 kHz; effect changes keep crossfading instead of rebuilding the graph mid-playback.

### Added — Mastering screen
- Back button to the studio, the main four masters **Clean (-14 LUFS) · Warm · Bright · Loud (-10 LUFS)** with a -1 dBTP ceiling, a **Bypass** button and **loudness-matched A/B** (B is turned down by its loudness gain so you compare the sound, not the volume). Mastering only processes the full mix at the very end and never changes a track's Tune or FX; export uses the same chain as playback.

### Added — clip More menu
- **Split at playhead** and **Rename** next to Gain, Normalize, Transpose, Timestretch, Shift, Fade, Denoise and Reverse; Timestretch has **0.5x · 1x · 2x** buttons. Audio edits show a processing overlay on the clip and a green **Success** bar; every edit is one undo step and writes a new recording (the original is never overwritten).

### Fixed — sign-in, collaboration, badges, cloud
- Google sign-in opens the system browser (Custom Tabs via `@capacitor/browser`) instead of the WebView Google refuses; supabase-js is bundled (no CDN at runtime); after signing in you continue where you were going (e.g. an invite link).
- Invitations: Accept / Decline always clear their card, "already answered" no longer errors, only invitations *to you* are listed, and accepting offers to open the project.
- Cloud saves are conditional (two people saving at once get "Cloud copy changed" instead of silently overwriting), the database stamps `updated_at`, cloud audio is stored as FLAC, frozen-track audio is synced, deleting a cloud project removes its audio, and storage-full / file-too-big errors are explained.
- Badges are one tap from Account.

### Added / fixed — app
- Phone tab bar Home · Library · Create · Studio · Account (also in landscape); a sheet opened over playback shows *Playing* with Stop; scroll hints on tab strips; safe areas left/right.
- Android foreground service keeps recording / playback running with the screen off or another app in front.
- Six drum kits; opening the Beat Maker no longer adds a track by itself; a second tap while playback is starting means Stop.
- Settings switches are real switches (`role="switch"`); a "new version ready — Reload" prompt when the web app updates; the free public AI (pollinations.ai) is now **opt-in** in AI settings.

### Database — `supabase/migrations/20261231120000_v176_cloud_sync.sql`
- `projects.updated_at` set by the database, `respond_invite` returning a status, cloud audio bucket limits (100 MB per file, LumaLab audio types, 2 GB per account). Re-runnable; `supabase/schema.sql` includes it. The app works without it (1.7.5 behaviour) but apply it in the Supabase SQL editor for the fixes above.

### Tests
- `tests/v176_tune.test.mjs`: `track.fx` identical before/after every Tune mode (and every mode change), `track.tune` identical after every FX preset and vocal style, Tune never in the rack, Duet/Choir/Third voices inside Tune, **D# major lights D#, F, G, G#, A#, C, D**, strength / detune / voice range reach the pitch corrector, 1.7.5 migration, mastering presets, 6 ms edge fades, playhead and clip-menu checks. `tests/v176.test.mjs` (cloud snapshot + conditional writes, FLAC, invitations, play generation), `tests/sql/v176_cloud.test.sql`, `tests/e2e/v176_tune.py` (Tune panel in the browser, live graph order Tune → FX, clip menu, Mastering screen); older browser suites updated for the Tune panel.

### Not yet
- Mastering limiter and the Tune DSP keep their current engines (look-ahead limiter worklet, PSOLA); a crackle-source report per stage, the redesigned FX rack cards and the project / track pages from the reference recordings are planned for a later release.

## 1.7.5 — 2026-12-28

LumaLab Studio 1.7.5 — every effect and mastering preset really changes the sound (and each one differently), a cleaner AutoPitch without the crackle or "sped-up" sound, a preset browser with your own presets (name + photo), and collaboration that works: invitations, invite links, Accept and Decline.

### Fixed — collaboration and cloud save ("You don't have permission to do that")
- **Root cause:** the first "Save to cloud" of every project failed in the database, so no project ever reached the cloud — and without a cloud copy, inviting people, creating the invite link, visibility and members all answered "You don't have permission to do that". Saving uses an upsert (`INSERT … ON CONFLICT DO UPDATE`), and for that PostgreSQL also checks the table's read policy against the new row; that policy looked the row up in the table, where a row that is still being inserted isn't visible yet. The owner can now always read their own projects (`supabase/migrations/20261230120000_v175_collab_presets.sql`, applied to the live project).
- The 1.7.1 (My FX sync, profile appearance) and 1.7.3 (badges, badge applications, bug reports) database updates were never applied to the live project — that is why **Badges** showed "Badges need the LumaLab 1.7.3 database update" and bug reports weren't stored. Both are applied now (an empty unreleased 1.7.0 draft `bug_reports` table that blocked 1.7.3 is replaced automatically).
- **Accept / Decline** on an invitation now also clears its notification, can't be answered twice, gives the collaborator access only on Accept, and tells the owner either way.
- The invite chip shows the person's name and @username (e.g. "Owner @owner" — that account's username is literally "owner").
- A permission audit against the live database with real throw-away accounts (owner, invitee, stranger, link joiner): **114 / 114** checks pass — every action a person may do works, and strangers stay blocked (`scripts/live-rls-audit.mjs`; 52 of 100 checks failed before this release).

### Fixed — effects and mastering
- **Every effect does something the moment you add it.** Several effects started "flat" (all EQs at 0 dB, the DJ filter fully open, Tape Stop only every 4 bars, a 60 Hz notch, a narrow widener, a gate/expander that never closed, Pitch Shift at 0 semitones …), so adding them changed nothing. Each now starts at its own musical setting; saved projects keep their settings.
- **No two effects sound alike any more:** look-alike effects (compressors, de-essers, reverbs, limiter vs maximizer …) start with their own character.
- **All 19 mastering presets have their own sound** (EQ curve, compression, width and saturation re-voiced; the eight quick masters included).
- Checked by rendering a test signal through all 87 effects and 19 mastering presets with the real Web Audio chain (the same code as playback and export): each one differs from the dry sound and from every other one (3,741 effect pairs, 171 mastering pairs) — `tests/e2e/v175_fx.py`.

### Fixed — AutoPitch crackle and "speed" sound
- New pitch-synchronous shifter: grains are taken at marks that follow the voice's waveform and placed with sub-sample accuracy, so they add up in phase (the old fixed grid drifted against the voice on vibrato and slides and produced a grainy, crackly sound). Corrected notes are about 2–3× cleaner (measured), and with nothing to correct the voice passes through bit-exact.
- **Hard Tune** now holds the note (vibrato flattened to ~2 cents instead of ~11), Classic in between, Natural keeps the vibrato.
- Detection guards: a short octave mistake (the cause of sudden "chipmunk" jumps) is ignored until it is confirmed, and short dropouts inside a note are bridged.
- Timing never changes: same length, constant latency (compensated by the mixer) — tested on a sliding tone with a gap.

### Added — presets like the reference
- **Presets & effects**: ★ Favourites · **My Presets** · **New** · **Recommended** · Library · Plug-ins · Chain, square photo cards in a three-column grid, and a **Generate AI · Create · Search** bar.
- **Create preset** with a **name and a photo** (pick + crop), saved with the track's effects and Blend; edit name / photo, favourite, delete; the applied preset shows its photo and name above the chain. Presets sync to your account when signed in (`fx_presets` table, photos in the `preset-art` bucket, only you can change yours) and work offline without one.
- **Leaving the studio** after editing a saved project asks **Cancel / Discard / Save**; Discard goes back to the last save (LumaLab still autosaves every edit on the device).

### Database — `supabase/migrations/20261230120000_v175_collab_presets.sql`
- projects read/insert policies (upsert fix), `respond_to_invite` (clears the notification, no double answers), `fx_presets` + `preset-art` bucket with owner-only RLS, owner SELECT policy on `fx-artwork`. Re-runnable; `supabase/schema.sql` includes it. Applied to the live project together with the 1.7.1 and 1.7.3 updates.

### Tests
- `tests/v175.test.mjs` (AutoPitch timing / scale snapping / cleanliness / CPU, effect defaults, mastering, presets, collaboration), `tests/sql/v175_collab.test.sql` (owner / invitee / stranger / link joiner as the signed-in role, with the same upserts the app sends), `tests/e2e/v175_fx.py` (rendered FX + mastering audit), `tests/e2e/v175.py` (preset browser with photo upload, AutoPitch worklet, leave-studio dialog, Accept / Decline, invite sheet, layout at 412×915, 360×780 and 800×1280) and `scripts/live-rls-audit.mjs`.

## 1.7.4 — 2026-12-28

LumaLab Studio 1.7.4 — saving works like a real studio app (New Project, Project page, Project Actions), a Mastering sheet with eight quick masters and a preview, Smooth FX playback against crackle and the AutoPitch/FX "speed-up", and an FX AI button in the studio.

### Fixed — crackle and speed-up with AutoPitch / FX on
- **Smooth FX playback** (Settings, on by default): a track whose effects are settled is rendered once through the same effect chain in an OfflineAudioContext — not in real time, so it can never underrun — and that audio plays with no live effects, like a frozen track. Heavy AutoPitch / Auto Tune / harmony chains no longer run on the phone's real-time audio thread during playback (the cause of crackle), and the chain latency stops changing under the song (the cause of the vocal suddenly running ahead — the "speed-up"). Any edit to the track's effects or clips switches straight back to the live chain, so what you hear while tweaking is live; ~0.7 s after the last edit a new copy replaces it. Recording and monitoring always use the live chain, and no swap happens while a take runs. Tracks with a sidechain effect stay live.
- Tested in the browser: the pre-rendered playback lines up with the live chain to within 0.06 ms, and a deterministic chain renders bit-identically (194 dB).

### Added — saving and projects
- Studio cloud button → **Project Actions**: Save, Save & Auto-Mix, Publish, Export, Project details, Project page.
- The first **Save** of a project opens **New Project**: cover image (cropped), Name, Description (0/250), Mastering, Genres (28, including OPM — up to 3) and Additional settings (tempo, key, scale), saved with ✓. Later saves are one tap.
- **"Project saved · View"** opens the **Project page**: cover, name, owner, genres, description, collaborators (Invite), Current Version (Studio, Export, Publish) and Version History (Restore / Open as a copy). Also in the Library's project menu.

### Added — Mastering sheet
- On/off, Reset, EQ & controls, eight preset tiles (**Universal, Fire, Clarity, Tape, Natural, Spatial, Cinematic, Punch** — seven new presets), Intensity with Light / Normal / Heavy, a preview player with the song's waveform that plays the real mix through the mastering stage, and Apply (one undo step; closing without Apply puts the old mastering back). From the session drawer (Mastering) and from New Project.

### Added — FX AI in the studio
- **FX AI** button in the studio tool row. **Analyze & make FX** measures the selected track's real audio (level, noise floor, brightness, sibilance, low end) and builds a chain that fits it; you can also describe any sound, and **Create your own FX** opens the custom FX creator. Preview, edit every effect, Apply, Save preset.

### Layout
- Tool row fits on 320–460 px phones (FX AI shows as a compact "AI" pill); the new sheets are centred on tablets with four mastering tiles per row; the Mastering Apply button stays on screen.

### Tests
- `tests/v174.test.mjs` (project details, quick masters, smooth-FX wiring) and `tests/e2e/v174.py` (smooth FX timing and live/pre-rendered switching, the whole save flow, mastering, FX AI, and layout checks at 360, 412, 800×1280 and 1280×800).

## 1.7.3 — 2026-12-28

LumaLab Studio 1.7.3 — live monitoring you can actually hear, fewer crackles, a Voice presets picker with 16 distinct presets, bug reports that reach the team, an AI assistant that works without a server, and badges you can give, accept or apply for.

### Fixed
- **Live monitoring**: turning monitoring on now really sends your voice to the output, through the selected voice preset, even when the track is muted or another track is soloed; it re-attaches when the project's mixer is rebuilt, follows effect edits live, keeps running after a take, and closes the mic when turned off. A headphones hint shows while monitoring. On Android the volume keys control media volume (what monitoring uses) and the WebView's microphone request is granted directly once Android's permission is given.
- **Crackle reduction — Auto buffer**: the new default audio buffer (**Auto**) uses a stable playback buffer on the Android app and switches to low latency only while live monitoring; anyone on the old "Balanced" default moves to Auto once (other choices stay).
- **Notification cards**: the layout of notification cards is fixed (text, actions and time no longer crowd or overlap).

### Added
- **Voice presets** (studio tool row → **Auto Tune**): a picker with **16 distinct presets** in categories (Essentials, Hip Hop, Hyperpop, Sci-Fi). Each preset is its own real chain — its own pitch-correction character followed by its own tone, dynamics and space effects — and a big **Pitch Correction Intensity** knob moves the correction between the preset's light and heavy ends (strength, retune speed and Flex Tune together). Fine-tune opens the detailed controls.
- **Report a bug**: reports (what happened, steps to reproduce, optional e-mail, optional screenshot, app version and device details) go straight to the founder's e-mail and are also stored in the Supabase `bug_reports` table when signed in. A crash catcher keeps recent errors and offers — once per distinct error, at most once a minute — to send them as a report; nothing is sent unless you tap Report.
- **AI assistant fallbacks**: the assistant now tries, in order, your own API key (Settings → AI: OpenRouter or any OpenAI-compatible endpoint, kept on the device), the `ai-assistant` Supabase Edge Function when it is deployed, a free no-key public service, and finally built-in offline help that answers "how do I …" questions about LumaLab with no network at all.
- **Badges**:
  - The founder / LumaLab admins **give a badge by username**; the recipient gets a notification (and an Android notification while the app runs) and chooses **Accept** or **Decline** — it shows on their profile only after they accept, and the giver is told the answer.
  - **Applications** for **Verified**, **Beta Tester**, **Community** and **Platform Authority** (reason, specialty and portfolio links; Beta Tester is one short question). Applicants can withdraw a pending request.
  - The founder's **Requests** list: approve or decline each application in one tap; the applicant is notified.
  - New badges **Verified** and **Platform Authority**.

### Database — `supabase/migrations/20261229120000_v173_badges_bugs.sql`
- Badge offers (`user_badges.status` gains `pending` / `declined`, `give_badge`, `respond_badge`), `badge_applications` with `badge_application_queue` / `review_badge_application`, the `bug_reports` table (insert-only for app users, readable by admins), and the new notification types `badge_offer`, `badge_reply`, `badge_application`. Additive and re-runnable; `supabase/schema.sql` includes it.

### Android
- Adds `@capacitor/local-notifications` for badge notifications (asks for the Android 13+ notification permission once).

### Tests
- `tests/v173.test.mjs` (voice presets, AI fallbacks, badge applications, bug reports, Auto buffer), `tests/sql/v173_badges.test.sql`, and the browser test `tests/e2e/v173.py` (monitoring reaches the output, voice presets, bug report, offline AI, badge offers / applications / founder requests, 390 px screenshots).

## 1.7.2 — 2026-12-27

LumaLab Studio 1.7.2 — a rebuilt studio: near-black screens with flat lavender accents, teal beats and a big red record button; a Beat Maker under the timeline, a new Add track sheet, a Presets & effects screen with an effect chain, Add effect, a preset gallery and a reworked piano roll. Every earlier feature stays (video-audio import, recording, cloud save, profiles / invites / chat, automation, freeze, mastering …).

### Changed — studio layout
- **Top bar**: song time · LumaLab logo · tempo. Second row: back arrow, a segmented pill (**Tracks · Beat Maker · Instruments · Mixer**) and the loop button. Tapping the logo opens the **session drawer** (project name, Save / Save & Auto-Mix, Export, Publish, Project settings, time signature, key, count-in, snap, speed / key shift, metronome, keyboard, FX AI, monitoring, AI, maximize). On phones the studio is full screen (the tab bar returns on the other screens).
- **Timeline**: bar ruler, fixed centre playhead, compact track headers (type icon + number) on phones; tap a header for the **mini strip** (name, M, S, FX, volume, … menu). Clips are dark with a track-coloured outline and waveform — vocals lavender, beats teal (beats now show their rendered waveform). New tracks get colours by type, always distinct.
- **Tool row**: input, **+ FX**, **Auto Tune**, vocal presets, **Import**. **Transport**: mixer, undo, back to start, record, play, redo, lyrics & notes.
- **Add track**: Screen recording (the audio of a video from Photos — no video editing), Import audio, Record vocals, MIDI (keyboard + recording), Beat Maker, Virtual instruments, New project. **Import beat**: Screen recording / Browse Files.
- **Beat Maker** (panel under the timeline): kit, Pattern 1… / new pattern, MIDI pads (GM notes 36/38/42/39 play and record), steps 1-8 / 9-16, Kick · Snare · Hi-Hat · Clap; makes a looping drum track that plays in sync and updates while playing. **Instruments** tab (Electric Piano, Glass Lead, Soft Pad, Pluck, Sub / 808 / Acid Bass → piano roll, Play keyboard) and a compact **Mixer** tab.
- **Presets & effects**: player bar (play, scrub, track, monitor, Bypass), tabs Vocal · My presets · Library · Plug-ins · Chain; Auto Tune card (on/off, Natural ↔ Hard, scale, key, amount); custom effect chain up to 12 (power, reorder, remove), Blend, Save preset, Post preset (shares a preset file), the selected effect's parameters with reset, **Apply to track**. **Add effect** lists all 88 engine effects with one-line descriptions, favourites, Preset library / Plug-ins / All / Recommended. Preset gallery with abstract artwork (Dream Pop, Late Night, Tape Diary, Top Shelf, Deep Stack, Stereo Sky, Prismatic, Glass Booth, Night Drive). "Knobs" opens the 1.7.0 big-knob rack; the full panel and FX browser stay available.
- **Piano roll**: instrument picker, Done, length (1–8 bars), grid 1/16…1 bar, zoom, its own undo / redo, play; note names on the keys and notes, every bar in one scrolling grid.
- **Look**: default accent is LumaLab Lavender (#a59bff; the old default red switches over once, any other colour you picked stays, red is still a preset), near-black palette, flat surfaces, lavender sliders; responsive from 320 px phones to desktop with safe areas.

### Tests
- `tests/v172.test.mjs` (gallery chains are real effects with in-range parameters, Beat Maker pads, instruments, Auto Tune mapping, type colours, lavender accent, studio hooks, no video editor). Browser tests use `tests/e2e/ui172.py` helpers for the new layout (mini strip, session drawer, FX → Presets & effects → Knobs).

## 1.7.1 — 2026-12-27

LumaLab Studio 1.7.1 — responsive phone/tablet layouts, Settings → Appearance (LumaLab black by default + any accent colour), Custom FX with artwork synced as My FX, a new FX browser and pro effect editors, Smart Auto-Mix, the AI Vocal Enhancer, mastering controls with LUFS / true-peak meters, and the AutoTune timing fix.

### Added
- **Custom FX**: build your own effect chain, give it a name, description, category and **artwork** (cover image), find it under **My FX**, open it again to customise parameters, replace the artwork or rename it. Signed-in users get **My FX cloud sync** across devices (deletes reach the other devices too).
- **FX browser**: categories, search, favourites and A–Z sorting over the whole effects library; **effect editors** with knobs, presets, live preview and visuals. Pro **Reverb, Delay, Compressor, 10-band EQ and Exciter**.
- **AutoTune**: Flex Tune, transition and vibrato controls, formant preservation, custom scales and modes (incl. hard tune). **Genre vocal library**: 32 vocal chains (R&B, Pop, Rap / Hip-Hop, Other).
- **Smart Auto-Mix** (**Save & Auto-Mix**): measures the real tracks in several passes and rebalances vocal vs beat to the chosen profile target, with a wider fader range.
- **AI Vocal Enhancer** with A/B compare; **Luma AI** commands build real effect chains (applied after your approval).
- **Mastering**: profiles plus controls and **LUFS / true-peak meters**.
- **Settings → Appearance**: themes (LumaLab Black AMOLED — the default — Midnight, Dark grey, Light) and any accent colour (named presets or a free colour picker); saved on your profile when signed in.
- **Responsive layouts** for phones (320–430 px), tablets (portrait/landscape) and desktop: the effect editor's Apply button always stays on screen and nothing scrolls sideways.

### Fixed
- **AutoTune timing**: the vocal could drift 55–110 ms against the beat when AutoPitch / harmony styles were toggled during playback, because a change of the effect chain's latency was not re-scheduled. The engine now re-syncs the clips live when the latency changes; renders and exports keep the exact length and timing of the dry vocal (no speed-up).
- **Save & Auto-Mix** always keeps the previous mix as a "before Auto-Mix" version: when the latest autosave already held that exact mix, it is now labelled instead of being skipped.

### Database — `supabase/migrations/20261228120000_v171_custom_fx.sql`
- `custom_fx` table (one row per custom effect, owner-only RLS, tombstones for deletes), the public `fx-artwork` storage bucket (1 MB, JPEG/PNG/WebP, each user writes only inside their own folder) and `profiles.appearance` (`{ accent, theme }`). Additive and re-runnable; `supabase/schema.sql` includes it. Needed for My FX sync and the synced appearance — everything else works without it.

### Tests
- `tests/v171.test.mjs` (pro FX, AutoTune params, genre library, Vocal Enhancer, Auto-Mix, FX library, appearance, Custom FX, Luma AI intents, mastering; `npm test` 158/158), `tests/sql/v171_customfx.test.sql` (My FX rows private to their owner, artwork only in your own folder, appearance shape), `tests/e2e/v171.py` (Custom FX create/edit/apply/persist, AutoTune same-length renders + live latency re-sync, Auto-Mix, AI chains, clean multi-FX renders and WAV export, undo, screenshots at 360×800, 412×915, 800×1280, 1280×800 and 1440×900).
- `tests/e2e/v130.py` opens chain presets under the FX browser's **My FX** / **Genre presets** tabs; `tests/e2e/v170.py` reads the app version from package.json.

## 1.7.0 — 2026-12-26

LumaLab Studio 1.7.0 — a new track effects sheet with ten big-knob effects, live meters and ducking; bug reports from Settings; and fixes for the Account card, the Project settings sheet, profile-picture uploads and imported clip names.

### Added — track effects sheet
- Tapping a track's **FX n** chip (the header chip now shows the count) slides the effects sheet up over the timeline; the transport stays usable. Header: track selector (switch tracks without closing) and close. Preset-pack row: "N presets" (vocal styles + chain presets) and the applied preset. Slot tiles in chain order (icon + name) with a **+** tile.
- Slot panel: on/off switch, slot number, move earlier / later, remove (Undo brings it back), a **live meter** fed by AnalyserNodes tapped onto that effect only while its panel is open (~30 fps, nothing runs when closed): output spectrum with the output level in dBFS, or a scrolling gain-change meter in dB (compressor-based effects report the compressor's own reduction). Preset dropdown ("Custom" + the effect's presets), ducking dropdown, 2–3 rotary knobs (drag up/right, keyboard-accessible, double-tap = default). "All settings" opens the full effects panel.
- **Ten new effects** (`noiseRemover`, `deEsser`, `chorusPro`, `eqTone`, `sweepFilter`, `balancer`, `roomVerb`, `mDelay`, `punch`, `tunePro`), each mapping its knobs onto existing engines: rumble cut + downward expander; split-band compressor with a 4–10 kHz band; two modulated delays; 3-band shelf/bell EQ; DJ low-pass ↔ high-pass with resonance; vocal compressor with automatic make-up; convolution reverb (wet, decay + size, damping); stereo ping-pong delay with darkening repeats; transient shaper + level-matched oversampled saturation + trim; YIN/PSOLA pitch correction.
- **Pitch correction**: style tabs Classic (hard, fast retune), Duet (+ an in-key harmony a third above), Choir (stacked in-key harmonies), Natural (slow retune + humanize) and Thin (formant up + low cut); big Strength knob; key and Major/Minor; piano-key picker that lights the scale notes, sets the key and highlights the detected note while you sing or play.
- **Track ducking** (`track.duck = { source, amount }`): the track's post-FX signal runs through the sidechain compressor worklet keyed by the other track's post-fader signal; crossfaded in/out, loops refused, applied in exports too.
- Tracks are coloured purple, pink, cyan, amber, green, … (new tracks).

### Added — bug reports
- Settings → **Help & feedback → Report a bug**: description, optional e-mail for a reply, optional screenshot (pick an image, or **Capture app screen** — the Android app draws its WebView into a JPEG through the new `LumaAudio.captureScreen()`, browsers redraw the page from its DOM), and app version / device / audio details added automatically.
- Delivered to the LumaLab inbox with a multipart POST to FormSubmit (`https://formsubmit.co/ajax/<inbox>`, free, no API key; the screenshot is an attachment). If that fails (offline, or before the inbox confirmed FormSubmit's one-time activation e-mail) the form offers **Send with e-mail app** — Android opens an e-mail intent with the address, subject, text and the screenshot attached (`LumaAudio.emailReport()` via the app's FileProvider); browsers use the share sheet or `mailto:` — and **Copy report**.

### Fixed
- **Account card**: the name, @username and e-mail were squeezed beside the avatar and buttons until they rendered one character per line; they are now one ellipsised line each and the buttons wrap below on phones.
- **Studio → Project settings**: values (Name, Tempo, Key, Count-in, Input & recording…) were cut off past the screen edge — the list's grid column could grow to the longest value. Rows now always fit (also with large system font sizes); long values are ellipsised.
- **Profile picture / cover / release artwork uploads** failed with "You don't have permission to do that": they used `upsert: true`, which Supabase Storage runs as INSERT … ON CONFLICT DO UPDATE … RETURNING — that needs a SELECT policy on `storage.objects`, and the `avatars` bucket had none, so Row Level Security refused every upload. Uploads are now plain inserts with a fresh file name (retried once on a name clash). The picture picker accepts any image type (some Android galleries send no MIME type; the extension is used then) and the input stays in the document while the picker is open.
- **Imported clips** showed the raw file name ("song - 1797987 (denoised)") as their label; audio clips now show only the waveform (a name typed in the Clip sheet is still shown). The file name is kept in the clip's source info.
- The maximized studio no longer slides under the status bar.

### Database — `supabase/migrations/20261227120000_v170_storage.sql` (optional)
- Adds the owner SELECT policy "avatars: read own" and a WITH CHECK on "avatars: update own". Not needed by 1.7.0 (plain inserts work without it); it lets older app versions replace pictures. Additive and re-runnable; `supabase/schema.sql` includes it.

### Tests
- `tests/v170.test.mjs` (rack catalogue + knob maths, pitch styles, ducking settings, FormSubmit multipart + activation/offline handling, no-upsert uploads, layout/clip source checks), `tests/sql/v170_storage.test.sql` (reproduces the RLS failure of upsert uploads, proves plain inserts and the migration, folders stay private), `tests/e2e/v170.py` (412×915 phone: account card, Project tab at two font scales, clip labels, effects sheet with knobs / meters while playing / reorder / undo / ducking in the graph / pitch-correction piano, picture uploads against a Storage that refuses upserts, bug report capture + multipart POST + fallback).
- The effects-catalogue count test is now 83; existing e2e tests open the full panel through the sheet's All settings.

## 1.6.9 — 2026-12-26

LumaLab Studio 1.6.9 — Studio-only publishing, the Home music feed, pinch / Ctrl+wheel timeline zoom, the Create button and crackle fixes.

### Changed — publishing
- **Only Studio renders can be published.** The new Publish music wizard (Create → Publish music, the Project tab, or the profile Music tab) selects a Studio project, Single / EP / Album, information and credits, artwork, preview, and visibility (Public · Followers only · Private · Unlisted · Save as draft). Tracks are rendered by the Studio export pipeline and validated by the server (`begin_render` / `complete_render` / `publish_release`) before release.
- **Removed: the 1.6.8 profile "Publish a song" audio-file upload.** No new `track` items or `audio_url` values in `profile_projects` and no more uploads to the public `tracks` bucket. Existing 1.6.8 uploads stay on their owner's profile (under "Uploaded before 1.6.9", never in the Home feed) until deleted.
- **Import audio stays a Studio creation tool**: audio files and the sound of MP4/MOV/WebM videos still import onto a new track at the playhead; they can be published only as part of a rendered Studio project.

### Added
- Home music feed (For You, latest, artists; Singles / Albums / EPs / Beats / Vocals / Instrumentals / Artists / Producers filters), release pages and shareable links (`#/r/<id>`, `#/r/t/<token>` for unlisted), likes, saves, comments + replies, shares, plays and reports, with counts always counted in the database; lazy, paginated loading for low-end Android.
- Library sections: My Studio Projects, Published Singles, My Albums, My EPs, Draft Releases, Collaborations, Liked Music (plus Invitations, Recent, Archived).
- Create (+) button in the phone bar: Record, Make a beat, Import audio, Splitter, Publish music.
- Collaborators can be allowed to publish a shared project (`project_collaborators.can_publish`).

### Changed — studio
- Timeline zoom is two-finger pinch (phones/tablets) and Ctrl/⌘ + wheel or trackpad pinch (desktop), anchored at the fingers / pointer. The zoom buttons were removed; track height moved to the Project tab (Ctrl+Shift+wheel also changes it on desktop).
- Fixed DAW layout: the track-header column stays on the left and goes compact while scrolling on phones (Project tab → Track headers).

### Fixed — crackles and glitches
- Buffers at a different sample rate are converted once with a windowed-sinc resampler (cached) instead of linear interpolation on every playback.
- Looped clips play one source per repetition with micro-fades; worklets reuse their input arrays (no per-block allocation / GC pauses); the recording waveform redraws ~8×/s.
- Android: screen kept on, sustained performance and an important-priority WebView renderer while the studio plays or records.
- New click/discontinuity detector used by the offline "no crackle" render test and Audio diagnostics.

### Database — `supabase/migrations/20261226120000_v169_releases.sql`
- **Run it after the 1.5.0, 1.6.5 and 1.6.8 migrations** (`supabase/schema.sql` includes all of them). Additive and re-runnable. New: `studio_renders`, `releases`, `release_tracks`, `release_likes`, `release_saves`, `release_link_grants`, `release_comments`, `release_plays`, `release_shares`, the private `studio-renders` bucket, and the RPCs for rendering, publishing, visibility, feeds, library, likes/saves/comments/plays/shares. Releases can't be written except through the checked functions.

### Tests
- `tests/sql/v169_releases.test.sql`, `tests/v169.test.mjs` (publishing model, artwork, resampler, click detector, zoom maths).
- `tests/e2e/v160.py` now zooms with Ctrl+wheel and pinch, asserts the zoom / track-height buttons are gone, and sets track height from the Project tab.
- `tests/e2e/v168.py` now asserts the profile audio-file upload is gone (no picker, no audio file input, nothing uploaded) instead of publishing an uploaded song.
- `tests/e2e/v150.py` expects the 1.6.9 Library tabs.

## 1.6.8 — 2026-12-25

LumaLab Studio 1.6.8 — a complete artist profile system on top of the existing accounts, follows and collaboration. Nothing was removed.

### Added — artist profiles
- New profile page (`#/u/username`): cover/banner, profile picture, display name with official badges, @username, artist name, musician-role tags, biography, optional location, joined date, and **Followers / Following / Published** counts computed by the database.
- Buttons: Follow / Request to follow / Requested / Following, Share (system share sheet or copy), Copy profile link, Report user, Invite to collaborate, Edit profile and Privacy (own profile). LumaLab has no direct messages, so there is no Message button; collaborators talk in project chat.
- Tabs: **Overview** (introduction, featured music, featured project, musician specialties, recent activity), **Music** (published songs with artwork, description and playback), **Projects** (public projects, production projects & beat collections, collaborations), **Portfolio** (releases, production credits, original compositions, links) and **About** (biography, genres, instruments, specialties, social links, joined date).
- **Edit profile**: picture, cover, display name, username (live availability check), artist name, biography, location, accent colour (presets or any colour), featured project, featured track, genres, instruments, musician roles and social links. Images are validated (JPG/PNG/WebP, 10 MB) and **cropped with a zoomable preview** before upload; links must be https. Songs: MP3/M4A/WAV/OGG/FLAC up to 25 MB.
- **"What do you do in music?"**: 25 self-selected roles in Vocalists / Instrumentalists / Production / Other — asked at sign-up and once after sign-in when a profile has none; editable any time.

### Added — badges and verification
- Badge catalogue: Founder / Owner (gold), Administrator (red), Moderator (purple), Official Staff (green); Verified Artist (blue), Producer (purple), Musician (green), Vocalist (cyan), Songwriter (gold), Audio Engineer (silver), Official LumaLab Creator; OG Creator, Elite Creator, Top Creator, Rising Star, Legend, Beta Tester, Featured Artist, Community Contributor; Singer, Drummer, Guitarist, Pianist, Beatmaker, Rapper, DJ and Composer specialties. Every badge has its own colour + shape + symbol, and opens an information panel (name, category, issuing authority, date issued, status).
- **Verification applications** (Artist, Producer, Musician, Vocalist, Songwriter, Audio Engineer) with artist name, username, biography, portfolio links, original-music links and reason; statuses Pending → Under review → Approved / Rejected, with a notification. Admins review them from their profile's ⋮ menu; approving issues the matching verified badge.
- **Owner**: the account whose **confirmed** auth e-mail is the owner's gets the Founder / Owner badge, Verified Artist / Producer / Musician, Official LumaLab Creator, admin rights, and (first time only) the display name, @username, roles and biography. This is done by the database from `auth.users` — never from a username, local storage or anything the app sends. Only the owner can appoint administrators, moderators and staff; the Founder badge can't be granted to or held by anyone else.

### Added — followers, privacy, discovery
- Follow requests for accounts that approve followers (accept / decline, notifications), "Private account" (followers-only profile + approval), who can follow me (anyone / approval / nobody), visible projects / follower lists / activity, and the blocked-accounts list. Follows can't be duplicated and counts are never stored, only counted. Blocking also clears follow requests. E-mail addresses are never part of a profile.
- **Discover Artists** replaces the Search tab (the 1.5 people search is one tap away): filters for Singers, Rappers, Guitarists, Drummers, Pianists, Producers, Beatmakers, DJs, Verified Artists and Rising Stars; search by @username, artist name, specialty or genre; cards show cover, picture, badges, roles and featured work.

### Database — `supabase/migrations/20261225120000_v168_profiles.sql`
- Additive and re-runnable. New: `musician_roles`, `badges`, `user_badges`, `profile_settings`, `follow_requests`, `verification_requests`, `profile_projects`, a `followers` view over the existing `follows` table, the public `tracks` storage bucket, new profile columns, new notification types, and RPCs (`my_privileges`, `sync_owner_privileges`, `request_follow`, `respond_follow_request`, `grant_badge`, `revoke_badge`, `badges_of`, `badge_info`, `review_verification`, `verification_queue`, `profile_activity`, `discover_profiles`, updated `get_profile`). Row Level Security on every table: users edit only their own profile, items and settings; badges and verification decisions only through the checked functions.

### Tests
- `tests/sql/v168_profiles.test.sql` (owner by confirmed e-mail only, look-alike/unconfirmed e-mails rejected, no self-granted badges, admins can't appoint staff or take Founder, moderators can't verify, follow approval / nobody / no duplicates, hidden lists with real counts, verification flow, discover filters, no e-mail in profiles), `tests/v168.test.mjs` (catalogues match the database, validation, crop maths) and `tests/e2e/v168.py` (the UI end to end at 360, 820 and 1366 px).

## 1.6.7 — 2026-12-25

LumaLab Studio 1.6.7 — a full AutoPitch panel, a much faster Splitter, Bluetooth headphones and mics, and a studio that fits small phones. Everything stays free.

### Added — AutoPitch panel
- Tapping **AutoPitch** in the tool row adds AutoPitch to the track (if missing) and opens its panel: on/off switch, a **key pill** with a dropdown of the 12 notes and **12 scales** (Chromatic, Major, Minor, Harmonic minor, Melodic minor, Major/Minor pentatonic, Blues, Dorian, Mixolydian, Phrygian, Lydian), **AutoDetect Key** (measures the track's recordings; low-confidence results are labelled *best guess*, and with nothing recorded it falls back to the project key), a big **Intensity** knob (1–100 %), styles in categories, and **Retune speed**, **Humanize**, **Formant** and **Mix**.
- **Humanize** (new AutoPitch parameter): note changes keep the fast retune, but on held notes the retune slows down (up to +250 ms) so natural vibrato survives.
- **26 new vocal styles** with original names in new categories — Pop (Radio Shine, Silk Pop, Stadium Lift), R&B & Soul (Velvet, Midnight Soul, Falsetto Glow), Lo-fi & Chill (Tape Diary, Bedroom Haze, Rainy Window), Ballad & Acoustic (Harana, Heartline, Cathedral), Creative (Neon Rush, Pixel Choir, Old Radio, Giant) — plus Studio Polish, Late Night Trap, Cloud Bounce, Sugar Crash, Circuit Board, Orbit Voice and Hologram. Styles apply **instantly** (no "Replace effects?" dialog any more — Undo brings the previous chain back), in the AutoPitch panel and in +Fx → Vocal style.

### Changed — Splitter speed
- AI split now uses the **fp32** Spleeter model (the fp16 graph casts every layer and was ~1.2–1.6× slower) and runs on **several CPU cores in parallel**: a pool of workers (sized from the phone's cores and memory, up to 4) each separates its own ~12 s chunks; the parts are summed into exactly the same stems a single worker produces (tested). Tempo/key analysis runs on its own worker meanwhile. Progress shows an **ETA**.
- **Fast mode** (switch under AI split): runs only the vocals model (instrumental = mix − vocals) — about 2× faster and half the download, slightly less clean instrumental.
- Measured in the test sandbox (2 cores, headless Chromium, 30 s of audio, model cached): 1 worker 5.2 s → 2 workers 3.4 s; fast mode with 2 workers 2.2 s. The model is a one-time ~90 MB download (~50 MB in fast mode); older fp16 files are removed from the cache automatically. When the page is cross-origin isolated each worker may also use WASM threads.

### Added — Bluetooth
- Android reports the Bluetooth route (A2DP / LE audio output, SCO / LE headset mics) to the app; the Input sheet names the Bluetooth headset mic, prefers an **LE audio** headset over classic SCO, and the app is told when Bluetooth connects or disconnects (*routeChanged*).
- **Latency compensation**: with Bluetooth headphones, takes are shifted by a Bluetooth latency (default 200 ms estimate, adjustable 40–450 ms in Input) when the browser reports an implausibly small output latency; a manual latency setting still wins. A warning in the recording panel and Input explains it.
- **Fewer dropouts on Bluetooth**: while Bluetooth is the output the engine uses a larger audio buffer (option in Input), and the whole output **fades out and back in** around a route change instead of crackling.

### Fixed — small phones (320–430 px)
- The project title no longer collapses to "S…", the tempo/key/Count-in bar wraps onto two tidy rows instead of running off the screen, the recording panel's Pause/Stop are always visible (icon-only on narrow screens) and "Count-in 1" stays on one line, style names like "Big Harmony" no longer wrap (ellipsis).
- **Lyrics**: full-height, scrollable and readable (A−/A+ text size); while recording the recording panel shrinks to one line so it no longer covers the lyrics; the Lyrics Assistant sits in a toolbar instead of floating over the text; optional **Auto-scroll** follows the song while it plays or records (touching the text pauses it for 4 s).

### Tests
- `tests/v167.test.mjs`: scales (modes are rotations of major), humanize (held-note vibrato survives), style catalogue (unique names, every parameter exists, no other app's brand names), **parallel split == single split exactly**, fast accompaniment, pool sizing, Bluetooth compensation/buffer rules, lyrics auto-scroll.
- `tests/e2e/v167.py` (CI): no control off-screen at **320, 360, 390 and 430 px** (studio, recording panel, lyrics while recording), lyrics tools + auto-scroll, AutoPitch panel (key dropdown, AutoDetect Key on an A-minor phrase, knob, sliders, instant style + undo), vocal style without a confirm, 2-worker split identical to 1 worker with an ETA. Android unit test for the Bluetooth device classification.

### Notes
- Not verified on a real phone in this release: Bluetooth routing/latency with real headphones, the Bluetooth headset mic, and the Splitter time for a 3.5-minute song on a phone (target ≈ 1–1.5 min).

## 1.6.6 — 2026-12-25

LumaLab Studio 1.6.6 — track FX **and** mastering together, crackle fixes, track freeze, pill-style clip tools, Lyrics tab, cleaner effects. Everything stays free.

### Fixed — the crackle
Measured on the reported screen recording (playback of a take through the 6-effect *Bright Voice* chain):
- **565 flat-topped runs** (up to 33 samples) piling at one ceiling = the output was **hard-clipping**. 1.6.5 had no limiter anywhere after the master fader, so a hot chain (+4.5 dB air shelf, exciter, compressor makeup) summed past 0 dBFS and the phone clipped it.
- **~62 clicks per second spaced at exact multiples of 5.33 ms = 256 frames at 48 kHz**, the Android audio callback size = **audio-thread underruns**. Causes found in the code: the `interactive` (smallest) audio buffer, AutoPitch's pitch detection doing ~580k multiply-adds inside one 128-frame block every 10.7 ms (phase-aligned across AutoPitch and every harmony voice), and reverbs keeping up to three long convolutions running.
- Fixes: a **look-ahead brickwall safety limiter** at −0.3 dBFS at the very end of the master (nothing leaves LumaLab above 0 dBFS); the *Limiter* effect is now a true look-ahead brickwall (no soft clipper); default audio buffer **Balanced** (existing installs are moved off *Low latency* once; recording alignment uses the measured latency compensation); AutoPitch detection decimated to ~16 kHz on a 40 ms window (**3.4× less CPU**) and staggered between instances; parked reverb convolvers are disconnected; playback **stops with an 8 ms fade** instead of cutting mid-waveform; *Bright Voice* preset re-balanced (less shelf/exciter/makeup).

### Changed — FX and mastering are independent (and both on at once)
- Signal flow: every track's **FX chain → volume/pan → master FX → mastering → safety limiter**. In 1.6.5 mastering only existed offline (export and an A/B preview that stopped the studio and played a stale render), so you heard either your FX *or* the master, never both. Now the mastering stage (high-pass, 3-band EQ, glue compressor, mid/side width, loudness gain, look-ahead limiter) runs **live on the master bus** and in exports, using the same node chain. Turning mastering on/off is a click-free crossfade that never rebuilds, bypasses or replaces any track FX.
- *Master preview* measures the song and sets the live loudness gain; exports still finish with exact loudness normalisation (BS.1770) and a true-peak limiter. A/B in Mastering now plays the live studio (A = mastering bypassed, B = mastered — your FX in both).

### Added
- **Freeze track** (track menu): renders the track through its FX chain offline into clean audio, plays that instead of the live FX (no FX CPU, no crackle on slow phones), snowflake *Frozen* badge, clips and FX locked until **Unfreeze**; volume, pan, mute/solo and automation stay live. **Freeze & flatten** commits the FX into one audio clip (undo restores everything). Frozen audio is saved with the project.
- **Clip tools**: select a clip → round **trim handles** on both edges and a floating pill over it with **Split, Delete, Duplicate, Loop** (drag the right handle to repeat), **AI** and **⋮**. The ⋮ menu: **Gain**, **Normalize** (peak −1 dBFS), **Transpose** (±12 semitones, same length), **Timestretch** (50–200 %, same pitch, WSOLA), **Shift** (move the clip by 1/16 or slide the audio inside it), **Fade** (in/out), **Denoise** (spectral noise reduction from the clip's own measured noise profile), **Reverse**. Every tool is undoable; processed audio is written as a new recording, the original is kept.
- **Clip AI** and **Auto Vocal** (FX panel): measure the take (level, peak, noise floor, crest factor, brightness, sibilance, rumble, boxiness) and build a chain from the numbers — high-pass, expander only if noise is audible, EQ, de-esser, compressor with computed makeup, room, brickwall — showing the measured reason for each setting. *Auto-clean* denoises only when the measured noise is audible, then normalises.
- **Effects:** *Tape Saturation* (4×-oversampled, level-matched, head bump, roll-off) and *Vocal Rider* (slow level riding toward a target, leaves silence alone) — 73 effects. **Presets:** Clean Studio (light CPU), Radio Ready, Tape Vocal, Doubled Pop, Shimmer Ballad, Slap Rock, Podcast Leveler.
- **Studio tabs**: Tracks · **Lyrics** · **Project**. Lyrics is a full-screen black editor (*Add lyrics/notes here...*) with the bar ruler (drag to scrub) and transport still there; lyrics save inside the project (autosave, undo, cloud sync with the project). **Lyrics Assistant**: an offline rhyme helper (English + Filipino, spelling-based and labelled approximate) plus AI *Next lines / Rhymes for the line / Rewrite* through the existing `ai-assistant` Edge Function — it says plainly when the build has no cloud, you are signed out or the function is missing. Project tab: tempo, signature, key, count-in, metronome, snap, input, master FX, mastering, lyrics, export.

### Tests
- `tests/v166.test.mjs`: brickwall never above the ceiling and transparent below it, Vocal Rider, cheaper AutoPitch, WSOLA/transposition/reverse/normalize, denoise (−10 dB noise, voice unchanged), Auto Vocal/auto-clean decisions, rhymes, clip/loop/freeze/flatten model.
- `tests/e2e/v166.py` (real Web Audio): FX-only vs master-only vs both — both keep the track FX (5 kHz partial −26 dB) **and** the mastering (+10 dB) — export with both; hot mix peaks at −0.3 dBFS with the limiter (+8.6 dBFS without); **freeze null test −89 dB** vs the live render; mastering toggle leaves the track FX chain untouched; clip pill/menu/tools/undo, Clip AI, Auto Vocal, frozen playback, Lyrics tab + assistant + persistence, Project tab.

### Notes
- To use the Lyrics Assistant's AI with a cloud build, redeploy `supabase/functions/ai-assistant` (adds the `lyrics` task; older deployments still answer through the general task).
- Frozen audio is stored on the device; on another device a frozen track plays its live FX until you freeze it there.

## 1.6.5 — 2026-12-24

LumaLab Studio 1.6.5 — 71 studio-clean effects, a Custom FX builder, LUMA FX AI, the Splitter (vocals / instrumental),
crackle-free recording with diagnostics and verified profiles. Everything is free: no paywalls, limits, locked
features or watermarks.

### Added
- **71 effects** in seven racks (Vocal · Reverb · Delay · EQ & Filters · Dynamics · Modulation · Creative). New: Formant Shifter, Vocal Doubler, Vocal Compressor, Vocal Clarity, Breath Control, Spring / Shimmer / Reverse / Convolution reverb, Early Reflections, Ping-Pong, Dual Stereo, Analog, Digital, Slapback, Reverse and Multi-Tap delay, Parametric, 5-band and 8-band EQ, Dynamic EQ, Band-Pass and Notch filters, Multiband Compressor, Expander, Transient Shaper, Sidechain Compressor, Maximizer, Tremolo, Vibrato, Rotary Speaker, Auto Pan, Lo-Fi, Radio, Telephone, Robot / Alien / Deep / Bright Voice, Glitch, Stutter, Vinyl, Tape Stop, Bitcrusher, Overdrive and Fuzz. Every effect has presets, Reset and a Mix knob; tempo effects (Stutter, Glitch, Tape Stop) lock to the song's bars. 15 new genre chain presets (K-pop, R&B, Hip-hop, Rap, Acoustic, Rock, Lo-Fi, Cinematic, Podcast, Studio Vocal) and a preset library grouped by genre; presets export/import as `.json`.
- **Custom FX builder** (Effects page → *My custom FX* → Build, the *Build custom FX* button in a track's effects, or *Add effect* → *Build a custom FX*): pick any of the 71 effects, stack and reorder them (up to 16), switch each on/off, duplicate, tweak **every** parameter, choose **serial or parallel routing** (parallel branches have their own amount and are summed level-safely, latency-aligned), a level per slot, an overall Mix and Output, and up to 8 **macro knobs** that each drive several parameters with their own ranges (log-scaled for frequencies, choices by step). Name it, give it a category, description and colour, and save it to *My custom FX*; it then appears in the effect picker and plays as one effect with its macro knobs in any chain. Edits play live on the track; custom effects can be shared/imported as `.lumalab-fx.json`, turned from an existing chain, and travel inside saved presets and projects (each chain keeps its own copy, so deleting a saved custom effect never breaks a song).
- **LUMA FX AI** (sixth studio tool button **FX AI**, and the Effects page banner): describe a sound ("warmer R&B vocal", "remove background noise", "cinematic reverb", also some Filipino/Taglish) and get an editable effect chain with a reason for every effect; Preview with Keep/Revert, Apply, Regenerate, undo/redo between suggestions, Save as preset. Runs on the device (rule-based, deterministic); *Analyze my track* measures the real audio (noise floor, level, brightness, sibilance) and adapts the chain. With this build's Supabase AI function connected you can switch to the server model, whose answer is validated and clamped against the catalogue.
- **Splitter:** import a song or a video and separate it into **Vocals** and **Instrumental**. *AI split* uses Deezer's Spleeter 2-stems model (ONNX, run on the device with onnxruntime-web; the model is downloaded once and cached), *Quick split* is an instant centre-channel (karaoke-style) split. Stems play with faders, mute/solo, speed, pitch and loop, with detected **BPM and key**; export WAV/MP3 or send both stems to the Studio as two tracks. Recent splits stay on the device until you delete them.
- **Audio diagnostics** (Input & recording → Diagnostics): sample rates, channel count, latency, measured clipping, dropouts and clicks, CPU/interface load where the platform reports it, and plain-language troubleshooting; values the browser does not expose are shown as *not available*, never estimated. Headroom advice and feedback (howl) detection while monitoring.
- **Verified profiles (blue check):** a blue check next to verified people wherever their name or @username is shown (profiles, search, invitations, chat), managed only by LumaLab admins (database-enforced; users cannot verify themselves). Needs the 1.6.5 database update (`supabase/migrations/20261224120000_v165_verified.sql`).

### Changed — studio-quality, clean effects
- **No zipper noise:** every live parameter change ramps smoothly and is scheduled slightly ahead of the audio clock (the main-thread clock lags, and a ramp that starts in the past jumps part of the way at once); block-rate parameters such as compressor thresholds ramp more slowly so they never step.
- **No clicks when you switch effects on/off, add, remove or reorder them:** the new chain is built beside the old one and the inputs crossfade (12 ms); the old chain keeps running until its reverb or delay tail has rung out, so **tails are never cut off**.
- **Reverbs:** changing decay, size, damping or pre-delay loads the new impulse into a spare convolver and crossfades the input to it (the previous tail rings out, the one before is faded smoothly); impulses now run past the −60 dB point and end in a fade, so a tail never stops abruptly.
- **Distortion family** (Distortion, Saturation, Overdrive, Fuzz, Tape Echo drive, Lo-Fi, Radio, Telephone, Maximizer warmth): every waveshaper is **4x oversampled** (less aliasing), drive changes crossfade between two shapers instead of swapping the curve mid-waveform, a DC blocker removes the offset asymmetric "tube" curves add, and a new **Auto gain** switch (on by default) level-matches the drive so turning it up changes colour, not loudness. Overdrive, Fuzz and Distortion Output now default to 0 dB.
- **Bitcrusher** is band-limited (anti-alias filter before the sample-and-hold, reconstruction filter after it) with a new **Aliasing** knob (and a *Retro (aliased)* preset) for the deliberately harsh sound; bit-depth changes are smoothed.
- **Denormal guard** in all custom DSP (envelopes, filter memories, feedback buffers flush to 0 in silence), DC blocker on Vinyl's rumble, smoother Transient Shaper gain, Reverse Delay crossfades when its time changes.

### Changed — free for everyone
- Everything in LumaLab is free: no paywalls, premium tiers, locked effects, export limits or watermarks (none existed; 1.6.5 adds a test that keeps it that way) and the caps on saved presets (100/200) are removed. The only limits left are technical: the length a low-memory phone can import or split, and the AI assistant's anti-abuse rate limit (12 requests per minute).

### Fixed
- **Crackling / popping while recording:** one input stream at a time (opens are serialised and always closed before reopening), the mic is asked for the engine's sample rate (no resampler where the device allows it) and the real rate is shown, takes start only after the mic and the Android audio route have settled, capture buffers are recycled (no allocation on the audio thread) and checked for gaps, takes are backed up every few seconds so an interrupted recording can be recovered, optional labelled peak protection, browser noise suppression / echo cancellation / AGC off by default for music, monitoring volume and a Direct (dry) mode.
- Key detection on silence no longer reports "C major" (flat chroma means no key).

### Tests
- `tests/v165.test.mjs` (FFT, Quick split math, Spleeter masks, BPM/key, the new effect DSP, recording diagnostics, LUMA FX AI rules, clean-effect checks — max sample-to-sample delta on parameter sweeps, band-limited bitcrusher, DC, denormals, faded IR tails, gain match — the Custom FX model and the no-paywall guarantee).
- `tests/e2e/v165_clean.py` (real Web Audio engine: bypass/add/remove/reorder crossfades without clicks, reverb tails ring out, 16 effect parameter sweeps click-free, drive levels matched within 3 dB, Custom FX racks serial/parallel/macros), plus `v165_effects.py` (all 71 effects and 172 presets) and `v165_splitter.py`.

### Licences
- Spleeter 2-stems model: © Deezer, MIT licence (https://github.com/deezer/spleeter), ONNX conversion from the sherpa-onnx project (Apache-2.0, https://github.com/k2-fsa/sherpa-onnx); downloaded on first use of AI split, not bundled.
- onnxruntime-web 1.22.0: © Microsoft, MIT licence, vendored in `src/vendor/ort/` (licence in `src/vendor/ort/LICENSE.txt`).

## 1.6.4 — 2026-12-23

### Fixed
- **Bluetooth earbuds silent when playing back after a recording.** The microphone stayed open after a take, which kept Android in call mode. The mic is now released the moment recording stops (and reopened on the next record), so playback goes back to the earbuds.
- "Audio input connected" no longer pops up again and again: Bluetooth call-mode and telephony devices that Android adds/removes when the mic opens or closes are not announced any more (USB and wired inputs still are).

## 1.6.3 — 2026-12-23

### Fixed
- **Android + Bluetooth earbuds: the song went silent while recording.** Opening the microphone put Android into "call" mode, which cut the earbuds' media audio. LumaLab now switches Android back to media mode as soon as the mic opens (native `LumaAudio.setRecordRoute`), so the backing track keeps playing on your earbuds at full quality while you record with the phone or USB mic. Bluetooth delay is covered by the automatic latency compensation.
- New option in **Input & recording**: *Use the Bluetooth headset's mic* (call quality) for when you want to sing into the earbuds themselves.

## 1.6.2 — 2026-12-23

### Changed
- The playhead line now **always** stays in the middle of the screen, also when stopped. Drag the timeline left/right to scrub the song under it; the time readout follows. Dragging during playback seeks when you let go. The timeline is padded so the very start of the song (0:00) can sit under the line. Pinch zoom zooms around the line.

## 1.6.1 — 2026-12-23

### Changed
- Playhead now is a thin white hairline with a small dot on the ruler and one at the bottom, and while playing it stays in the centre of the whole screen (not the centre of the lanes beside the track names).

## 1.6.0 — 2026-12-23

### Added
- **Volume and Pan automation lanes** (BandLab-style mix envelopes): open from the track menu, switch with the Volume ▾ / Pan ▾ chip, close with ✕. Tap the lane to add a point, drag to move it, double-tap to delete; snaps to 1/16 when Snap is on. Automation plays back live, loops, and is rendered into every export and mastering pass. "Clear automation" in the track menu.
- **Pinch zoom** on the timeline: spread sideways to zoom time, spread up/down to change track height; Ctrl/⌘ + wheel (Shift for height) on desktop. Zoom keeps the spot under your fingers in place.
- **Track height** button (60 % → 400 %) for a big, BandLab-like waveform view, and **Collapse / Expand** per track.
- **Maximize** button: the studio fills the whole screen (app navigation and inspector hidden, real fullscreen where the device allows it).
- Production web and Android builds now default to the LumaLab Supabase project (URL + public anon key) when no repository variables are set, so accounts and social features work out of the box.

## 1.5.0 — 2026-12-23

LumaLab Studio 1.5.0 — import the sound of videos (MP4/MOV/M4V/3GP/WebM), LumaLab's own solid black look, fixed centre playhead, sessions that stay signed in, and optional social collaboration (@usernames, profiles, follows, invitations with roles, notifications, project chat). Upgrade, not a rebuild: every 1.3 feature, project and setting is kept.

### Added
- **Video audio import:** the studio's new **+♪** import button (tempo bar and next to **+ Track**), Create → Import, Home → Import and drag-and-drop accept MP4, MOV, M4V, 3GP and WebM; the audio becomes a clip on a new track at the playhead (waveform, editing, +Fx, AutoPitch, mixer, export as usual). "Importing…" card with progress and Cancel, then name · duration · size; clear errors for videos without audio, unsupported codecs, damaged or too-long files.
- MP4-family files are read by extracting only the audio track (`src/js/dsp/mp4demux.js`: moov/stbl parser → AAC as ADTS, MP3 frames) with byte-range reads, so 100 MB+ videos never sit in memory; whole-file `decodeAudioData` and a hidden `<video>` → Web Audio capture are the fallbacks. Memory/length limits scale with the device's RAM. Imports run one at a time.
- Android: the file picker shows both **Audio and Videos** (`MainActivity` asks the system picker for any file and passes the audio + video MIME list).
- **Fixed centre playhead** during playback/recording: the timeline scrolls under a white playhead in the middle; your own scrolling takes over until you press play/⏮ again.
- **Session restore:** a saved Supabase session (Google or e-mail) opens the app straight into the Studio; the OAuth redirect is read before the URL hash is rewritten (fixes being asked to sign in again after Google). Native deep links also accept `#/join/<token>`.
- **@usernames** (3–20, a–z 0–9 _ ., case-insensitive unique, reserved names), live availability check, bio, profile visibility, "who can invite me", join date; **profile pages** at `#/u/username` with followers/following, Follow, Invite to collaborate, Edit profile, public projects and collaborations tabs, block/unblock, report, copy link.
- **People search** (username + display name) with Follow/Invite, recent searches, loading/empty states and paging.
- **Invite collaborators** sheet: To: field with live @username search and chips, role per invitee (Editor / Contributor / Viewer), message with 250-character counter, People-you-follow quick pick, invite link (enable / disable / regenerate, states the role it grants), members (change role, remove), pending (resend, cancel), leave project, show on profile; e-mail invitations from 1.3 still work.
- **Notification center** (invites with Accept/Decline, accepted/declined, follows, project updates, role changes, removals, link joins): unread badge, mark read/all read, delete; Supabase Realtime with honest polling fallback.
- **Project chat** (members only) with avatars, times, unread count; **presence** avatars in the studio; role badge (Viewer is read-only; Contributors edit only their own tracks).
- **Library tabs:** My Projects, Shared, Invitations, Recent, Archived — with search, sort and Archive/Unarchive.
- **Cloud conflict detection:** saving never silently overwrites a cloud copy someone else saved; choose theirs, mine, or keep both.
- **Supabase migration** `supabase/migrations/20261223120000_v150_social.sql` (also appended to `schema.sql`): profile columns + rules + case-insensitive unique index, `follows`, `blocks`, `reports`, `project_collaborators`, `project_invite_links`, `notifications`, `project_messages`, project visibility, extended `project_shares` invitations; RLS on everything; security-definer RPCs (`invite_user_to_project`, `respond_to_invite`, `join_project_via_link`, `search_profiles`, `get_profile`, …); a trigger that limits Contributors to their own tracks; Realtime publication entries. Additive and re-runnable; 1.3 accepted shares become collaborators.
- Tests: `tests/v150.test.mjs` (MP4 extraction incl. ffmpeg-made MP4/MOV/M4V/MP3-in-MP4, ADTS, media rules, usernames, permissions, invite/visibility rules, conflicts, session restore, routes, schema checks), `tests/e2e/v150.py` (real MP4/MOV/WebM imports via the picker and drag-and-drop, fallback, no-audio error, centre playhead, library, roles, identity), social UI checks in `tests/e2e/cloud.py`, and `tests/sql/` (schema + migration twice + RLS behaviour on a throwaway Postgres) — all in CI.

### Changed
- New solid identity: #000 background, #090909 secondary, #111 cards, #252525 borders, white/grey text, user accent; glass blur, translucent panels and gradient backgrounds removed (the old "Background: glass/aurora" setting is gone; the AMOLED/Dark/Light themes and accent colour stay).
- Wording: LumaLab's own names throughout (no references to other apps). Project menu "Share & collaborate" is now "Invite collaborators".
- Tracks created while signed in remember their creator (`createdBy`) so Contributor limits can be enforced.

### Not included
- No video editor (no video preview, video tracks or video export) and no live co-editing (save + conflict detection instead). See README → "Not in 1.5.0".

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
