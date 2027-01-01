# LumaLab Studio

**RECORD. MIX. MASTER.** — *Your voice deserves a studio.*

LumaLab Studio is a free, private music production studio for **Android phones and tablets, iPhone/iPad (browser), Windows, macOS, Linux and any modern web browser**. Record vocals with your phone mic, a USB microphone or an audio interface, import the sound of any audio file or video (MP4, MOV, WebM), tune it with AutoPitch, stack 71 real-time effects or build your own custom effects, split songs into vocals and instrumental, build beats and keys, mix, master and export WAV, MP3 or FLAC — all on your device. An account is optional (cloud projects, @usernames and profiles, collaboration invites, notifications, project chat, AI assistant).

Version **1.8.4** · package `com.lumalab.studio` · Android 8.0+ (API 26) · targets Android 16 (API 36)

- Web app: https://jomarjohn00-collab.github.io/LumaLab/ (installable PWA; requires GitHub Pages — see [BUILD_WEB.md](BUILD_WEB.md))
- Android APK/AAB: [GitHub Releases](https://github.com/jomarjohn00-collab/LumaLab/releases) and the artifacts of the **Android** workflow

## What's new in 1.8.4

- **No more speed-up or crackle when you add an effect or switch AutoPitch / Tune while the song plays.** Only that track is handed over to its new effect chain, at the exact moment the old and new sound line up — no gap, no doubled audio, no jump ahead.
- **AutoPitch is smoother on big note jumps** (no clicks where the voice changes note or goes quiet), at 44.1 and 48 kHz.
- **Phone track headers:** name + FX beside each lane; they fold to an icon column (with an **Fx** badge) while the song scrolls. **Tap a header** for the **Track mixer** — M / S, FX, volume, a **pan knob with a value bubble**, AutoMix, the Mastering switch and the master volume. The full 1.8.3 header is still available (Project settings → Track headers → Always full).
- **The clip tools never cover the track headers** (they sit under the lanes on phones).
- **Account:** long project names no longer push the page sideways; "Failed to fetch" now reads as a plain connection message.

## What's new in 1.8.3

- **Multitrack view:** every lane has its header beside it — colour, name, M / S and a volume slider — with the clips' waveforms in the track colour, on phones too.
- **Vocal Styles cards + Blend:** each preset is an art card with its icon; a **Blend** slider (dry ↔ wet, 0–100 %) for the selected preset. Only Classic auto-tunes; the AutoPitch pill reads **Style** for the others.
- **Device bans survive clearing app data** (Android: hashed device id); a banned phone can't sign in while signed out. Needs the 1.8.3 database update (see INSTALLATION.md).
- **New projects sync right away** when you are signed in, and **LumaLab AI changes the project itself** (tempo, key, vocal style, tracks, mute / solo, volume, mastering — each one undo step).
- **Clip AI panels fit the phone** (Voice Cleaner and the other tools wrap their text and buttons, no clipping).

## What's new in 1.8.2

- **Crackle fixes (root causes):** starts, stops, fades and volume ramps are now scheduled ahead of the real audio buffer (the bigger 1.8.1 buffer made the old 3–6 ms lead land in the past → instant cuts = cracks), effect chains bring their own dry delay (no delay-time jump when an effect changes while playing), a steadier buffer while monitoring through AutoPitch or after dropouts, and on Android the audio keeps top priority with the screen off.
- **Takes save instantly:** the clip appears the moment you stop and is written to the device right after; when you are signed in it then syncs to the cloud in the background (retries, works offline, catches up right after sign-in) with a status dot on the studio's cloud button.
- **Moderation:** automatic bans for spam bursts, several reports and new accounts made on a banned device; banned accounts see a ban screen with an appeal form, and the owner gets each appeal in Notifications with **Accept (unban)** / **Decline** — plus a Moderation sheet to unban anyone. Needs the 1.8.2 database update (see INSTALLATION.md).
- **Phone layout fixes (360–412 px):** Vocal Styles tabs no longer cover the "No pitch correction" box, the mixer never runs off the left edge, the Shift sheet's Earlier / Later buttons share the row, the track ⋯ menu stays on screen and scrolls, and the FX AI sheet no longer cuts text.

## What's new in 1.8.1

- **Loop Library:** 17 drum, bass, chord and melody loops made in your song's key and tempo — preview, then add one as a looping clip on a new track.
- **Vocal Styles knob with a value bubble**, a new key picker with **AutoDetect Key**, and **AutoPitch Settings** (Harmony Mix, Algorithm: Original / Smooth / Hard).
- **Redesigned mixer** (colour cards, M | S, pan knob, AutoMix, Mastering switch), **less crackle** (video import captured on the audio thread, a bigger default buffer) and a **faster app** (about half the startup JavaScript, much smoother pinch-zoom).

## What's new in 1.8.0

- **Style Intensity 1–100 %:** every vocal style that is not auto-tune (Modern Rap, Stone, Yummy, Play Card, Ocean …) has an Intensity slider (default 70 %) that scales its whole chain — EQ, compression, saturation, de-ess, reverb / delay — from practically dry to full. No pitch correction; only Classic auto-tunes. Saved per track, heard in playback and exports.
- **No more crackle, "crack" or sped-up jumps:** the smooth-FX swap no longer plays raw voice ahead of the beat, compressor / saturation latency is compensated (no phasey Mix), and octave-down harmony no longer clicks. Every style, effect and master is checked by offline renders at 44.1 and 48 kHz.
- **Report a bug** goes straight to the team inbox (lumalabb1@gmail.com).

## What's new in 1.7.5

- **Collaboration works:** cloud save, invitations, invite links, visibility and members no longer fail with "You don't have permission"; Accept / Decline clear the invitation. Badges and bug reports work on the live database.
- **Every effect and mastering preset really changes the sound, and each one differently** (87 effects, 19 masters — checked by rendering).
- **Cleaner AutoPitch:** no crackle or "sped-up" sound, a real hard-tune hold, timing never changes.
- **Preset browser with your own presets:** ★ / My Presets / New / Recommended, photo cards, Generate · Create · Search; create presets with a name and a photo (synced to your account).
- **Leave Studio:** Cancel / Discard / Save after editing a saved project.

## What's new in 1.7.4

- **Saving like a studio app**: the cloud button opens Project Actions; the first Save asks for a cover, name, description, mastering and genres; "Project saved · View" opens the Project page with the current version and version history.
- **Mastering sheet**: Universal, Fire, Clarity, Tape, Natural, Spatial, Cinematic and Punch, Light / Normal / Heavy, a preview of the real mix, Apply.
- **Smooth FX playback** (default on): tracks with AutoPitch / effects play a pre-rendered copy of the same chain — no crackle and no timing jump when effects are on; edits are live until the new copy is ready.
- **FX AI button** in the studio: analyzes the track and builds an effect chain that fits it, or makes the sound you describe.

## What's new in 1.7.2

A rebuilt studio: near-black screens with flat lavender accents, a segmented Tracks · Beat Maker · Instruments · Mixer pill, compact track headers with a mini strip (M · S · FX · volume), the Beat Maker step sequencer under the timeline, a new Add track sheet (screen recording audio, import, vocals, MIDI, beats, virtual instruments), Presets & effects with an Auto Tune card, a 12-slot effect chain, Add effect (all 88 effects) and a preset gallery, and a reworked piano roll. Tap the LumaLab logo in the studio for the project menu (save, export, settings). See CHANGELOG.md.

## What's new in 1.7.1

- **Looks right on every screen**: reworked phone (320–430 px) and tablet (portrait and landscape) layouts — editors keep their Apply button on screen and nothing scrolls sideways.
- **Settings → Appearance**: LumaLab Black (AMOLED) stays the default; pick Midnight, Dark grey or Light, and any accent colour from the presets or a colour picker.
- **Custom FX with artwork**: build your own effect, name it, give it a cover picture and find it under **My FX** — edit, rename or swap the artwork any time; synced across your devices when you're signed in.
- **New FX browser and pro editors**: categories, search and favourites; knobs, presets and live preview; pro Reverb, Delay, Compressor, 10-band EQ and Exciter; AutoTune with Flex Tune, vibrato, formant preservation and custom scales; 32 genre vocal chains.
- **Smart Auto-Mix** (Save & Auto-Mix) measures your tracks and balances the vocal against the beat; plus the **AI Vocal Enhancer** and mastering controls with LUFS / true-peak meters.
- **AutoTune timing fix**: the vocal no longer slips against the beat when you switch AutoPitch or harmony styles while the song plays.
- Database (1.8.3): run `supabase/migrations/20261231200000_v183_device_ban.sql` after the 1.8.2 file for device bans that survive clearing app data ([INSTALLATION.md](INSTALLATION.md#database-update-for-183-device-bans--owner-once)).
- Database (1.8.2): run `supabase/migrations/20261231180000_v182_moderation.sql` in the Supabase SQL editor for bans, appeals and auto-bans (owner steps in [INSTALLATION.md](INSTALLATION.md#database-update-for-182-moderation--owner-once)); `supabase/schema.sql` already includes it.
- Database: run `supabase/migrations/20261228120000_v171_custom_fx.sql` (or `supabase db push`) for My FX sync and synced appearance; `supabase/schema.sql` already includes it.

## What's new in 1.7.0

- **New track effects sheet**: tap a track's **FX n** chip and the effects slide up over the timeline (the transport keeps working, so you can play while you tweak). Track selector and close at the top, a preset-pack row (vocal styles + chains) and the effect slots in chain order with a **+** tile. Tapping a slot opens its panel: on/off, slot number, move / remove, a **live meter** (output spectrum, or gain reduction in dB, read from real AnalyserNodes on that effect while the song plays), a preset dropdown, a **ducking** dropdown and 2–3 big knobs (drag up/right, double-tap to reset).
- **Ten new big-knob effects (all real DSP)**: Noise remover (Amount, Fade), De-esser (Amount, Tone), Chorus (Depth, Speed), EQ (Low, Mid, High), Filter (DJ cutoff, Resonance), Balancer (Amount, Volume), Reverb (Amount, Length, Darkness), M-Delay (Amount, Time, Feedback), Punch (Punch, Grit, Volume) and **Pitch correction** with Classic / Duet / Choir / Natural / Thin styles, a Strength knob, key + Major/Minor and a piano note picker that lights the scale and shows the note you sing. Every other effect in the library also opens in the sheet (first three settings as knobs, the rest under All settings).
- **Ducking**: "Duck under <track>" runs the track through a sidechain compressor keyed by the other track's signal — real ducking, also in exports.
- **Tracks get distinct colours** (purple, pink, cyan, …) and clips **no longer show the imported file's name** — just the waveform (a name you type in the Clip sheet still shows).
- **Report a bug** (Settings → Help & feedback): describe the problem, add a picture or capture the app screen; the app version and device details are attached automatically and the report goes straight to the LumaLab bug-report inbox (lumalabb1@gmail.com since 1.8.0) (falls back to your e-mail app with the screenshot attached when offline).
- **Fixes**: the Account card no longer stacks your name and e-mail one letter per line; the Project settings rows always fit the screen (also with large system fonts); profile picture and cover uploads no longer fail with "You don't have permission to do that"; the maximized studio no longer slides under the status bar.
- Database (optional): `supabase/migrations/20261227120000_v170_storage.sql` adds the missing owner read policy on the `avatars` bucket so older app versions can replace pictures too. 1.7.0 uploads work without it.

## What's new in 1.6.9

- **Publish music from the Studio only**: Create → **Publish music** (also in the Project tab and on your profile's Music tab) walks through six steps — pick a Studio project, Single / EP / Album, information and credits, artwork (built-in editor), preview, and publish as Public, Followers only, Private, Unlisted or a draft. Every track is rendered by the Studio's own export pipeline and checked by the server before it can go live.
- **The profile "Publish a song" audio-file upload is gone.** Only Studio renders can be published. Songs uploaded in 1.6.8 stay playable on their owner's profile (never in the Home feed) until the owner removes them.
- **Import audio stays a Studio creation tool**: audio files (and the sound of MP4/MOV/WebM videos) still import onto a new track to build a song with — they just can't be published on their own.
- **Home music feed**: For You, latest and artist sections with Singles / Albums / EPs / Beats / Vocals / Instrumentals / Artists / Producers filters, release pages, likes, saves, comments, shares and play counts (always counted by the database), loaded lazily for low-end phones. **Library** gains Published Singles, My Albums, My EPs, Draft Releases and Liked Music.
- **Create button**: the red (+) in the middle of the phone bar opens Record, Make a beat, Import audio, Splitter and Publish music.
- **Timeline zoom**: two-finger pinch on phones and tablets, Ctrl/⌘ + mouse wheel (or trackpad pinch) on desktop — the zoom buttons were removed. **Track height** moved to the **Project** tab. The track-header column stays fixed on the left and turns compact while you scroll on phones.
- **Fewer crackles**: audio is converted once to the device's sample rate with a high-quality resampler instead of on the fly, looped clips get per-repetition micro-fades, audio worklets no longer allocate every block, the live take waveform redraws less often, and on Android the screen stays on and the WebView's audio process keeps priority while you play or record.
- Database update: run `supabase/migrations/20261226120000_v169_releases.sql` in the Supabase SQL editor **after** the 1.5.0, 1.6.5 and 1.6.8 migrations (`supabase/schema.sql` already includes all of them). It is additive and safe to re-run.

## What's new in 1.6.8

- **Artist profiles**: cover image and profile picture (cropped and previewed before upload), display name, @username, artist name, location, bio, accent colour, joined date and real follower / following / published counts, with **Overview, Music, Projects, Portfolio and About** tabs. Publish songs (audio + artwork + description) that play right on the profile (audio-file upload replaced by Studio-only publishing in 1.6.9), and add releases, production credits, compositions, beat collections and links.
- **"What do you do in music?"** at sign-up (and once after sign-in for existing accounts): 25 roles from Singer and Rapper to Mixing Engineer and DJ, shown as tags and editable any time. These are self-descriptions, not verification.
- **Official badges** beside names everywhere — Founder / Owner, Administrator, Moderator, Official Staff, seven verified identities, eight community awards and eight music specialties — each with its own colour and shape. Tap one for its category, who issued it, when, and its status.
- **Verification**: apply as an Artist, Producer, Musician, Vocalist, Songwriter or Audio Engineer; LumaLab administrators approve or reject, and approval issues the badge. Admins manage badges from a profile's ⋮ menu; only the owner can appoint administrators, moderators and staff, and only the owner's verified account can hold the Founder badge.
- **Followers**: private accounts with follow requests to approve, "who can follow me", hidden follower lists, projects or activity, blocked accounts list. Counts always come straight from the database.
- **Discover Artists** (the Discover tab): filter Singers, Rappers, Guitarists, Drummers, Pianists, Producers, Beatmakers, DJs, Verified Artists and Rising Stars, and search by @username, artist name, specialty or genre.
- Database update: run `supabase/migrations/20261225120000_v168_profiles.sql` (after the 1.5.0 and 1.6.5 migrations) in the Supabase SQL editor.

## What's new in 1.6.7

- **AutoPitch panel**: key pill with 12 notes × 12 scales, **AutoDetect Key**, a 1–100 % Intensity knob, retune speed, **Humanize**, formant and mix, and 26 new vocal styles in Pop, R&B & Soul, Lo-fi & Chill, Ballad & Acoustic and Creative categories — styles apply instantly (Undo restores your chain).
- **Faster Splitter**: fp32 model on several CPU cores in parallel, with an ETA; optional **Fast mode** (vocals model only, ~2× faster).
- **Bluetooth**: headphone latency compensation with a warning, larger buffer on Bluetooth (fewer dropouts), fades around route changes, Bluetooth / LE-audio headset mic as an input.
- **Small phones**: header, tempo bar, recording panel and style names fit at 320–430 px; **Lyrics** is full-height with text size, auto-scroll and a one-line recording panel.

## What's new in 1.6.6

- **Track FX and mastering at the same time**: every track's FX → volume/pan → master FX → live mastering → safety limiter, in playback and export. Mastering never replaces or bypasses the FX.
- **No more crackle**: look-ahead brickwall safety limiter (nothing above −0.3 dBFS), true brickwall *Limiter* effect, Balanced audio buffer by default, AutoPitch detection 3.4× cheaper, idle reverbs stop processing, click-free stop.
- **Freeze / Unfreeze / Freeze & flatten** from the track menu: the track's FX are rendered offline into clean audio and played instead of the live FX.
- **Clip tools**: trim handles and a floating pill (Split, Delete, Duplicate, Loop, AI, ⋮) with Gain, Normalize, Transpose, Timestretch, Shift, Fade, Denoise and Reverse — all undoable.
- **Clip AI / Auto Vocal**: chains and clean-ups computed from measurements of your take, with the reason for each setting.
- **Tape Saturation** and **Vocal Rider** effects (73 in total) and 7 new presets.
- **Lyrics tab** (saved in the project, cloud-synced with it) with the **Lyrics Assistant**: offline English/Filipino rhymes plus AI next lines / rewrites when the cloud AI is set up; and a **Project** tab with the song settings.

## What's new in 1.6.5

Everything in LumaLab is **free** — no paywalls, premium tiers, locked effects, export limits or watermarks, and no cap on saved presets or custom effects.

- **71 studio-clean effects** in seven racks — Vocal · Reverb · Delay · EQ & Filters · Dynamics · Modulation · Creative — each with presets, Reset and Mix. New since 1.6.4 include Vocal Doubler, Vocal Compressor, Vocal Clarity, Breath Control, Formant Shifter, Spring / Shimmer / Reverse / Convolution reverb, Ping-Pong, Dual, Analog, Digital, Slapback, Reverse and Multi-Tap delays, Parametric / 5-band / 8-band / Dynamic EQ, Multiband Compressor, Expander, Transient Shaper, Sidechain Compressor, Maximizer, Tremolo, Vibrato, Rotary, Auto Pan, Lo-Fi, Radio, Telephone, Robot / Alien / Deep / Bright Voice, Glitch, Stutter, Vinyl, Tape Stop, Bitcrusher, Overdrive and Fuzz, plus genre chain presets (K-pop, R&B, Hip-hop, Rap, Acoustic, Rock, Lo-Fi, Cinematic, Podcast, Studio Vocal).
- **Clean by design:** parameter changes ramp (no zipper noise); switching an effect on/off, adding, removing or reordering crossfades (no clicks) and lets reverb and delay tails ring out; reverb impulses end in a fade; every waveshaper is 4x oversampled with a DC blocker and an **Auto gain** level match (drive changes colour, not loudness); the Bitcrusher is band-limited unless you turn up its **Aliasing** knob; custom DSP flushes denormals in silence.
- **Custom FX builder:** build your own effect from any of the 71 — stack and reorder up to 16 slots, tweak every parameter, **serial or parallel** routing, a level per slot (and an amount per parallel branch), overall Mix/Output and up to 8 **macro knobs** that each move several parameters. Name it, pick a category and colour, save it to *My custom FX*, use it on any track or the master bus like any other effect, share it as a `.lumalab-fx.json` file. Open it from the Effects page, a track's effects (*Build custom FX*) or *Add effect*.
- **LUMA FX AI** (the **FX AI** button in the studio's tool row): describe a sound and get an editable, explained effect chain — preview, apply, regenerate, save as preset. Runs on your device; *Analyze my track* adapts it to real measurements of your recording.
- **Splitter:** separate any song or video into **Vocals** and **Instrumental** — *AI split* (Spleeter 2-stems on the device) or instant *Quick split* — with stem faders, mute/solo, speed, pitch, loop, detected **BPM and key**, WAV/MP3 export and *Send to Studio*.
- **Recording without crackles** (one input stream at a time, matched sample rates, recycled capture buffers, settled audio route before a take, automatic take backup and recovery) and an **Audio diagnostics** panel with measured clipping, dropouts and clicks and plain-language fixes.
- **Verified profiles:** a blue check next to verified people, managed only by LumaLab admins. Database update: run `supabase/migrations/20261224120000_v165_verified.sql` in the Supabase SQL editor, and add admins with `insert into public.app_admins (user_id) values ('<auth user id>');`.

### Third-party models and libraries (1.6.5)

| Component | Licence | Where |
|---|---|---|
| Spleeter 2-stems vocal/accompaniment model (Deezer) | MIT | downloaded on first AI split (ONNX fp32 conversion by the sherpa-onnx project, Apache-2.0); not bundled |
| onnxruntime-web 1.22.0 (Microsoft) | MIT | vendored in `src/vendor/ort/` (licence: `src/vendor/ort/LICENSE.txt`); its `.wasm` is fetched on first use and checked against its SHA-256 |
| lamejs 1.2.1 | LGPL-3.0 | `src/vendor/lame.min.js` |
| Test song excerpt "The CC BY Song" (loveshadow) | CC BY 3.0 | `tests/fixtures/` (tests only) |

## What's new in 1.5.0

- **Import the audio of a video.** The studio's **+♪** button (next to Zoom, and beside **+ Track**), Create → Import, Home → Import audio and drag-and-drop all accept **MP4, MOV, M4V, 3GP and WebM** as well as audio files; the Android picker shows both *Audio* and *Videos*. The sound lands on a **new track at the playhead** as a normal audio clip (waveform, trim, split, +Fx, AutoPitch, mixer, export). An *Importing…* card shows progress, then the file name, length and size; a video with no audio track gets a clear message. Large phone videos (100 MB+) are fine on low-memory phones: LumaLab reads only the MP4's index and audio samples (AAC/MP3) instead of loading the whole video, falling back to whole-file decoding or a hidden `<video>` element for other formats. **No video is shown or edited** — LumaLab is an audio studio.
- **Own look:** solid pure-black UI (#000 / #090909 / #111 cards / #252525 borders), white and grey text, your accent colour; no glass, blur or gradients.
- **Fixed centre playhead:** while playing or recording, the white playhead stays in the middle and the timeline scrolls underneath (scroll yourself to look around; ⏮ or Play re-centres).
- **Signed-in stays signed in:** a saved Google/e-mail session is restored on launch and the app opens straight into the Studio; the Google redirect is read before the app touches the URL, so it no longer asks you to sign in again.
- **Accounts & social (optional, needs the 1.5 database update):** unique **@usernames** (3–20 characters, a–z 0–9 _ ., case-insensitive, live availability check), display name, bio, profile picture, join date, profile pages at `#/u/username`, follow/unfollow, followers/following lists, **profile visibility** (everyone / followers / only me) and **who can invite me** (everyone / people I follow / nobody), block and report. E-mail addresses are never shown to other people.
- **People search** by username or name with Follow / Invite buttons, recent searches, paging.
- **Collaboration:** a project's ⋮ → **Invite collaborators** sheet — "To:" field with @username search and chips, a role per person (**Editor**, **Contributor**, **Viewer**; the creator is the Owner), an optional message (250 characters), *People you follow* quick-pick, an **invite link** you can enable, disable or regenerate (it says which role it grants), members with role changes and Remove, pending invitations with Resend and Cancel, Leave project, and "Show on my profile". Invitees get a notification and **Accept or Decline — access is granted only on accept, by the database**.
- **Notifications** (invitations, accepted/declined, new followers, changes to shared projects, role changes) with unread badge, mark read / all read, delete; live through Supabase Realtime, otherwise checked on a timer (the inbox says which).
- **Project chat** for members only, with avatars, times and an unread count; **who's here** avatars (Realtime presence) in the studio.
- **Library tabs:** My Projects · Shared · Invitations · Recent · Archived, with search and sorting; Archive/Unarchive.
- **Safe cloud saving:** saving to the cloud checks whether someone else saved since you opened the project and asks what to do (get theirs, overwrite, keep both) instead of overwriting. Viewers are read-only (badge in the studio); Contributors can add tracks and edit only their own tracks (also enforced by the database).

## What's new in 1.3.0

- **New logo and red-on-black look**, three layouts: phone (5-item bottom bar with a red **Create** button, full-screen multitrack, tool row with Input · +Fx · AutoPitch · Styles · Monitor), tablet (landscape gets the docked inspector, portrait keeps the full-screen timeline) and desktop (sidebar, timeline, docked **Track / Mixer / Master** inspector with vertical faders and meters, resizable).
- **Effects:** AutoPitch, Pitch Correction, Studio / Hall / Plate reverb, Tape Echo, 8-band Graphic EQ, Limiter, Vocal Enhancer (plus the existing 16), chain **Blend** (wet/dry), and the spec presets **Natural, Clean, Studio, Pop, R&B, Rap, Deep Voice, Bright Voice, Soft Voice, Wide Vocal, Vintage** + Custom (save, preview with Keep/Revert, rename, describe, colour, update chain, delete).
- **Transport:** seamless loop playback with a ruler region, playback speed 50–150 %, live key shift (with "keep key"), tap tempo.
- **Virtual keyboard** (touch, computer keys, **Web MIDI** controllers) that plays synth/bass tracks through their effects and records into the piano roll.
- **Projects:** version history (restore or open as copy), drag-and-drop audio onto the timeline.
- **Export:** FLAC (lossless), mono downmix, 96 kHz, per-stem progress. **Mastering:** Automatic mastering (analyzes tonal balance and dynamics), Light/Normal/Heavy.
- **Accounts (optional, Supabase):** email sign-up with verification, sign-in, Google, password reset, profile (username, display name, picture), cloud project storage, sharing & collaboration invites, secure sign-out (this device / everywhere). **AI music assistant** via your own Supabase Edge Function, with live configuration status.
- **Customization:** AMOLED black / Dark / Light, accent colour, studio density, docked panel toggle, font size, reduced motion, performance mode, language (English; Filipino partial), audio **output** device selection where the platform allows it.

## Features

| Area | What works |
|---|---|
| **Recording** | Mic and USB-mic input selection (MediaDevices `deviceId`), input gain, live oscilloscope + level meter with clip LED, recording timer, 0/1/2-bar count-in, pause/resume, overdub while the project plays, sample-accurate punch-in (AudioWorklet capture), latency compensation, headphone monitoring through the track's effects, mono/stereo, disconnect/reconnect handling, screen kept awake while recording |
| **Timeline** | Multitrack timeline with coloured tracks and clips; move (also across tracks), trim both edges, split at playhead, duplicate, delete, clip gain; snap to grid; zoom; tap the ruler to seek; undo/redo for every edit |
| **Tempo** | BPM (30–300), time signatures (4/4, 3/4, 6/8, 2/4, 5/4, 7/8, 12/8), project key/scale, metronome with accented downbeat |
| **Effects** (per track and master, any order) | AutoPitch, Pitch Correction, Room/Studio/Hall/Plate reverb, Tape Echo, Graphic EQ, Limiter, Vocal Enhancer, Reverb (convolution, generated IR), Delay/Echo (ping-pong), Chorus, Flanger, Phaser, Distortion, Saturation, Compressor, 3-band EQ, De-esser (split-band), Noise gate (AudioWorklet), High-pass, Low-pass, Stereo widener (M/S + Haas), Pitch shift (voice/PSOLA or any-material mode), **AutoTune** |
| **Vocal styles** | Classic, Natural, Duet, Big Harmony, Third, Trap Tune, Ad-Libs, Rap Punch, Glitch Pop, Angel, Robot, Alien; Intensity knob 0–100 % |
| **Harmony** | Octave/fifth/fourth/third up and down voices, lead, blend, width, In-key (diatonic) mode |
| **AutoTune** | AudioWorklet: YIN pitch detection + TD-PSOLA correction toward key/scale (major, minor, chromatic, pentatonics, harmonic minor), strength, retune speed (0 ms = robotic), formant shift, transpose, mix, live pitch readout. Presets: Natural, Pop Polish, Hard Tune, Robot, Chipmunk, Deep Voice |
| **Chain presets** | Natural, Clean, Studio, Pop, R&B, Rap, Deep Voice, Bright Voice, Soft Voice, Wide Vocal, Vintage, Clean Vocal, Modern Pop, Club Echo, Full Drip, Hard Tune, Lo-Fi, Telephone, Rap Vocal, Big Room, Guitar Crunch |
| **Mixer** | Volume, pan, mute, solo, stereo peak meters with clip indicators (tap to reset), master volume + master FX, plugin latency compensation for AutoTune/pitch tracks |
| **Mastering** (offline, free) | Presets Universal, Warm, Balanced, Vocal, Hip-Hop, Pop, R&B, Electronic, Acoustic; intensity; EQ → glue compressor → M/S width → ITU-R BS.1770 LUFS normalisation (EBU R128 gating) → look-ahead true-peak limiter; before/after LUFS + true-peak readout; synced A/B preview; export mastered WAV/MP3 |
| **Beat making** | Drum machine: 8-voice synthesized kit, 16-step grid, 1/2/4 bars, accents, swing. Synth & bass piano roll: Glass Lead, Soft Pad, Pluck, Electric Keys, Sub Bass, 808 Bass, Acid Bass; scale highlighting; note lengths 1/16–1 bar |
| **Projects** | IndexedDB storage: new, save, autosave, open, rename, duplicate, archive, delete, folders, library tabs + search/sort, audio import (WAV/MP3/M4A/OGG/FLAC — whatever the platform decodes) and **the audio of MP4/MOV/M4V/3GP/WebM videos**, crash recovery snapshots, export/import `.lumalab` project files (backup / move between devices) |
| **Export** | WAV 16-bit (TPDF dither) / 24-bit / 32-bit float, MP3 128–320 kbps (lamejs vendored locally), 44.1 or 48 kHz, full mix with or without mastering, stems (every track), single track from the track menu; Android share sheet / Web Share / download |
| **UI** | Solid pure-black design (no glass/blur), customizable accent color, Home · Studio · Projects · Effects · Mastering · Settings, mobile + desktop layouts, light mode for low-end phones (no blur/animations, 30 fps meters), animations paused while recording |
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

**Not in 1.5.0** (honest list): **no video editor** — no video preview, video tracks or video export (video files are imported for their sound only); **no live co-editing** — collaborators work on their own copy and save to the cloud; LumaLab warns when the cloud copy changed and lets you choose, but does not merge edits automatically; "who's here" shows presence only. Also not included: push notifications when the app is closed (the inbox updates while LumaLab is open), track automation lanes, MIDI *file* import/export, loop recording/comping, sample browser, AAC export, a native (Oboe/AAudio) low-latency path and multi-channel audio-interface routing (the WebView/browser records the interface's stereo/mono input only), and background recording when the app is suspended. Contributor limits are enforced by the database for project settings, other people's tracks and their clips; everything else a Contributor can do equals an Editor. These are documented in [CHANGELOG.md](CHANGELOG.md) under *Planned*.

## Project layout

```
src/                     web app (served as-is: native ES modules, no bundler)
  index.html, css/, icons/, manifest.webmanifest, sw.js
  js/dsp/                pure DSP (unit-tested in Node): YIN, PSOLA, AutoTune core, delay-line shifter, MP4 audio extractor,
                         gate + limiter, LUFS/true-peak, WAV, MP3 wrapper, IR/curve generators, music timing
  js/model/              project model + edit ops + undo history, effect & mastering catalogues, media-import rules,
                         social rules (usernames, roles, invite/visibility checks — mirrored in the SQL)
  js/audio/              Web Audio engine, effects, mixer graph, instruments, recorder, AudioWorklets,
                         offline render/mastering, workers, Capacitor bridge
  js/ui/                 Studio (timeline, transport, mixer, recording), FX editor, drum machine,
                         piano roll, export sheet, Home/Library/Effects/Mastering/Settings, account.js + social.js
                         (People, profiles, inbox, invite sheet, chat — lazy-loaded)
  js/cloud.js, js/social.js  Supabase data layer (lazy-loaded)
  vendor/lame.min.js     lamejs 1.2.1 (LGPL-3.0) for MP3 encoding
  vendor/ort/            onnxruntime-web 1.22.0 (MIT) for the Splitter's AI split
android/                 Capacitor Android project (Android Studio compatible)
  app/src/main/java/com/lumalab/studio/  MainActivity.kt, LumaAudioPlugin.kt, AudioTypes.kt
tests/                   node --test unit tests (DSP, model, v1.3 effects/FLAC, v1.5 MP4 extraction/usernames/roles), tests/e2e/*.py
                         (headless Chromium: smoke, v130, v150 video import + playhead + library, cloud/social UI with a fake
                         Supabase client, responsive screenshots) and tests/sql (the SQL + RLS on a throwaway Postgres)
supabase/                schema.sql (complete, RLS), migrations/ (1.5 social, 1.6.5 verified profiles), functions/ai-assistant (Edge Function)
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
3. `git tag v1.3.1 && git push origin v1.3.1` — **release.yml** builds the APKs/AAB and attaches them (plus `SHA256SUMS.txt`) to a GitHub Release.

## Cloud accounts (optional) — environment variables

LumaLab runs fully in **Local mode** without any configuration. To turn on accounts, cloud projects, sharing and the AI assistant:

1. Create a Supabase project, open the SQL editor and run [`supabase/schema.sql`](supabase/schema.sql) (tables, RLS, storage buckets `audio` + `avatars`, invitations, 1.5 social tables and functions). **Upgrading from 1.3?** Run just [`supabase/migrations/20261223120000_v150_social.sql`](supabase/migrations/20261223120000_v150_social.sql) — it is additive and safe to re-run; it keeps every account, project and accepted share (accepted shares become collaborators). Until it is run, 1.5 keeps working with the 1.3 features and the new screens say that the database update is needed.
2. Authentication → URL configuration: set the **Site URL** to your Pages URL and add redirect URLs: the Pages URL (e.g. `https://jomarjohn00-collab.github.io/LumaLab/`, also with `**` at the end so `#/join/…` invite links work) and `com.lumalab.studio://auth-callback`. Authentication → Providers: enable **Google** (Client ID + secret from Google Cloud, with `https://<project>.supabase.co/auth/v1/callback` as the authorised redirect URI) if you want Google sign-in.
3. Database → Publications (or Realtime): make sure `supabase_realtime` includes **notifications** and **project_messages** (the migration adds them when the publication exists). Without it, the inbox and chat poll every 15–60 s and say so.
4. GitHub → Settings → Secrets and variables → Actions → **Variables** (public values only):

| Variable | Required | Meaning |
|---|---|---|
| `SUPABASE_URL` | for cloud | `https://<project>.supabase.co` |
| `SUPABASE_ANON_KEY` | for cloud | the **anon / publishable** key (the build refuses a service_role/secret key) |
| `AI_FUNCTION` | no | Edge Function name, default `ai-assistant` |
| `PUBLIC_URL` | no | web URL used for email links from the Android app |

5. Optional AI assistant: `supabase functions deploy ai-assistant` and set **function secrets** `AI_PROVIDER_URL` (any OpenAI-compatible chat-completions endpoint), `AI_API_KEY`, `AI_MODEL`. The app shows the real status (not configured / sign in / function missing / connected).

Reports (Block & Report) are written to the `reports` table, which no app user can read — review them in the Supabase dashboard (Table editor) with your own admin access.

For a local build: `SUPABASE_URL=… SUPABASE_ANON_KEY=… npm run build` (writes `dist/config.js`). Never commit keys; the service_role key is never needed.

## Privacy

Recordings and imported videos never leave your device unless you export/share them or upload a project to your own cloud account (only the extracted audio is ever stored, never the video). No analytics. Only the AI assistant sends text (your question and a summary of track names/effects — never audio) to the AI service its owner configured. The microphone permission is requested only when you first record.

## Credits

Original LumaLab design, code and icon. MP3 encoding: [lamejs](https://github.com/zhuker/lamejs) (LGPL-3.0, `src/vendor/lamejs-LICENSE.txt`). AI split: [Spleeter](https://github.com/deezer/spleeter) 2-stems model by Deezer (MIT) as converted to ONNX by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0), run with [onnxruntime-web](https://github.com/microsoft/onnxruntime) (MIT, `src/vendor/ort/LICENSE.txt`). Android shell: [Capacitor](https://capacitorjs.com) (MIT). LumaLab is an independent project with its own design; it is not affiliated with any other music app.
