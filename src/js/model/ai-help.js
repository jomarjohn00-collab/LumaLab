// 1.7.3 AI assistant without a server deploy. The assistant tries, in order:
//   1. the user's own API key (Settings → AI: OpenRouter or any OpenAI-compatible endpoint), stored only on the device
//   2. the "ai-assistant" Supabase Edge Function, when it is deployed (supabase/functions/ai-assistant)
//   3. a free, no-key public endpoint (Pollinations text API, OpenAI-compatible, CORS-enabled) — shared, may be slow
//   4. built-in offline help: answers "how do I …" questions about LumaLab from the FAQ below, no network at all
// This module is pure (prompts, request bodies, the FAQ) so it is unit-tested; ui/account.js + cloud.js do the I/O.

export const FREE_AI_URL = 'https://text.pollinations.ai/openai';
export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const DEFAULT_MODELS = { openrouter: 'openrouter/auto', custom: 'gpt-4o-mini', free: 'openai' };

export const AI_TASKS = {
  preset: 'Recommend a vocal effect chain/preset for this voice and genre, naming LumaLab effects and concrete settings.',
  mix: 'Give practical mixing suggestions (levels, panning, effects, balance) for this project.',
  eq: 'Recommend EQ moves (frequencies in Hz, gain in dB, Q) for the tracks described.',
  record: 'Give recording assistance: mic technique, input gain, room treatment, latency and monitoring tips for this setup.',
  master: 'Give mastering suggestions: target loudness (LUFS), true-peak ceiling, EQ, compression, stereo width, and which LumaLab mastering preset fits.',
  explain: 'Explain the named audio effect or term simply, what its parameters do, and typical vocal settings.',
  organize: 'Suggest how to organize this project: track names, colours, order, grouping and a session checklist.',
  help: 'Answer the user\'s question about how to use the LumaLab app, step by step.',
  free: 'Answer the user\'s music-production question.',
  lyrics: 'Help write song lyrics: suggest rhymes, next lines or rewrites exactly as asked, in the same language as the user\'s lyrics (English, Filipino or Taglish). Reply with the lyric lines only, no commentary.',
  fxchain: 'Design a LumaLab effect chain for the requested sound. Reply with ONLY minified JSON, no prose, shaped {"chain":[{"type":"<effect id>","params":{"<param>":<number|string>},"why":"<one sentence>"}],"notes":"<optional one sentence>"}. Use only effect ids and parameter names listed in context.effects, at most 8 effects, in signal-flow order (cleanup, pitch, EQ/dynamics, character, modulation, delay, reverb, limiter). If context.analysis exists it holds real measurements of the track (dBFS, Hz); use them, otherwise do not claim anything about the audio.',
};
export const SYSTEM_PROMPT = 'You are the assistant inside LumaLab Studio, a mobile/desktop multitrack music studio (recording with live monitoring, Voice presets with real pitch correction — Classic, Natural, Duet, Big Harmony, Modern Rap, Hard Tune, Melodic Trap, Robot …, Beat Maker, piano roll, mixer, Studio/Hall/Plate reverb, Delay, Chorus, EQ, Compressor, De-Esser, Saturation, Limiter, mastering, publishing, profiles, badges, project invites and chat). Be concise and concrete (numbers, settings, steps). Use short Markdown lists. Never claim you changed the project yourself.';

/** chat messages for any OpenAI-compatible endpoint */
export function buildMessages(task, question, context) {
  const t = AI_TASKS[task] ? task : 'free';
  const ctx = JSON.stringify(context ?? {}).slice(0, t === 'fxchain' ? 12000 : 6000);
  return [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: `Task: ${AI_TASKS[t]}\nProject: ${ctx}\nQuestion: ${String(question || '').slice(0, 800) || '(none)'}` }];
}
export function requestBody(task, question, context, model) {
  return { model, max_tokens: task === 'fxchain' ? 900 : 600, temperature: task === 'fxchain' ? 0.3 : 0.7, messages: buildMessages(task, question, context) };
}
/** the text of an OpenAI-style answer (also accepts plain text) */
export function replyText(j) {
  if (typeof j === 'string') return j.trim();
  return String(j?.choices?.[0]?.message?.content ?? j?.reply ?? '').trim();
}

/* ------------------------------------------------ offline help ------------------------------------------------ */
const FAQ = [
  { k: ['monitor', 'hear myself', 'hear my voice', 'headphone', 'hear nothing', 'live'], a: '**Hear yourself while you sing (live monitoring)**\n- Plug in **wired headphones** (Bluetooth adds 150–300 ms delay).\n- Studio → tap **Auto Tune** → the 🎧 button, or tap the LumaLab logo → **Monitor**.\n- Allow the microphone when Android asks.\n- You hear your voice through the selected track\'s voice preset. For the lowest delay pick Input → Monitoring → **Direct**.\n- No sound? Turn the phone\'s media volume up, check the track isn\'t muted and that monitor volume (Input sheet) isn\'t 0.' },
  { k: ['auto tune', 'autotune', 'pitch', 'voice preset', 'preset', 'robot', 'classic', 'natural', 'rap', 'hard tune'], a: '**Voice presets / Auto Tune**\n- Select your vocal track → **Auto Tune** in the tool row.\n- Pick a category (Essentials, Hip Hop, Hyperpop, Sci-Fi) and a preset — each is its own pitch-correction style + vocal chain.\n- Turn the big **Pitch Correction Intensity** knob: Light = natural, Heaviest = robotic.\n- Set the song\'s **key** with the key pill (or AutoDetect Key) so notes snap to the right scale.\n- **Fine-tune** opens retune speed, Flex Tune, humanize, formant and mix.' },
  { k: ['record', 'recording', 'mic', 'microphone', 'take'], a: '**Recording**\n- Select (or add) a voice track, press the red **Record** button.\n- Count-in and metronome: tap the logo → Count-in / Click.\n- Input, gain, USB mic and monitoring: the 🎤 button in the tool row.\n- Recordings are saved clean; effects and voice presets play on top and can be changed later.' },
  { k: ['crackl', 'glitch', 'pop', 'dropout', 'stutter', 'distort'], a: '**Crackling or dropouts**\n- Settings → Audio → Buffer: **Auto** (stable playback, low latency only while monitoring) or **Stable**.\n- Close other apps; use fewer heavy effects (Harmony, Shimmer) while recording.\n- Input sheet → Sample rate → **Match microphone** avoids resampling.\n- Keep the input level out of the red (the meter in the Input sheet).' },
  { k: ['import', 'video', 'mp3', 'file', 'screen recording'], a: '**Import audio**\n- Tool row → **Import**, or **+** (Add track) → Import audio / Screen recording.\n- MP3, WAV, FLAC, M4A and the audio of MP4/MOV/WebM videos are supported.' },
  { k: ['beat', 'drum', 'pattern', 'kick', 'snare'], a: '**Beat Maker**\n- Studio → the grid tab (Beat Maker) under the timeline.\n- Tap steps for Kick, Snare, Hi-Hat, Clap; switch steps 1-8 / 9-16; add patterns.\n- The beat becomes a looping drum track that plays in sync.' },
  { k: ['piano', 'midi', 'instrument', 'keyboard', 'synth', 'note'], a: '**Instruments & piano roll**\n- Studio → Instruments tab → pick a sound (Electric Piano, Pads, 808 …) → it opens the **piano roll**.\n- Tap the grid to add notes, drag to move/resize, set length and grid at the top, **Done** to finish.\n- Play keyboard: logo → Keys.' },
  { k: ['mix', 'volume', 'pan', 'mixer', 'balance', 'level'], a: '**Mixing**\n- Mixer tab (or the mixer button at the bottom left): volume, pan, mute, solo per track.\n- Logo → **Save & Auto-Mix** balances vocals against the beat automatically.\n- Keep vocals about 3–6 dB above the beat\'s busiest part.' },
  { k: ['export', 'save', 'mp3 export', 'wav', 'download', 'share'], a: '**Save & export**\n- Logo → **Save** (projects also autosave).\n- Logo → **Export**: WAV, MP3 or FLAC, with mastering if you like. On Android it opens the share sheet.' },
  { k: ['publish', 'release', 'upload song', 'feed'], a: '**Publishing**\n- Logo → **Publish**: title, artwork, genre and visibility. Signed-in users publish to their profile and the feed.' },
  { k: ['invite', 'collab', 'share project', 'chat', 'together'], a: '**Collaborate**\n- Sign in → Projects → **Invite** by @username (or share an invite link).\n- Invited people accept from Notifications. Project chat sits in the collaboration bar of a shared project.' },
  { k: ['badge', 'verified', 'verify', 'beta tester', 'founder'], a: '**Badges**\n- Profile → ⋯ → **Badges**: apply for Verified, Beta Tester, Community or Platform Authority.\n- When the LumaLab team gives you a badge you get a notification — **Accept** it to show it on your profile (or Decline).' },
  { k: ['bug', 'report', 'problem', 'crash', 'error'], a: '**Report a bug**\n- Tap the LumaLab logo → **Report a bug**, or Settings → Help & feedback → Report a bug.\n- Describe what happened and the steps; a screenshot and the error log can be attached.' },
  { k: ['master', 'loud', 'lufs', 'limiter'], a: '**Mastering**\n- Project settings → Mastering: pick a profile (Pop, Hip-Hop, R&B …), set intensity and target loudness (about −14 LUFS for streaming, −1 dB true peak).' },
  { k: ['latency', 'delay', 'late', 'out of sync', 'offset'], a: '**Takes out of sync**\n- LumaLab measures and compensates latency automatically. If a take is still late, set Settings → Audio → Latency compensation (ms) by ear.\n- Bluetooth headphones: takes are shifted by about 200 ms — wired headphones are tighter.' },
  { k: ['eq', 'muddy', 'harsh', 'boomy', 'thin'], a: '**Quick vocal EQ**\n- High-pass at 80–100 Hz (rumble). Muddy: −2 to −4 dB around 250–400 Hz. Harsh: −2 dB at 2.5–4 kHz or a De-Esser. Air: +2 dB shelf at 10–12 kHz.' },
  { k: ['ai', 'key', 'api', 'openrouter', 'assistant'], a: '**AI assistant**\n- Works offline for how-to questions (this mode). For full answers it uses a free public AI service, or add your own **OpenRouter / OpenAI-compatible key** in the assistant\'s settings (stored only on this device).' },
];

/** best offline answer for a question (always returns something useful) */
export function offlineAnswer(task, question = '') {
  const q = ` ${String(question || '').toLowerCase()} `;
  const has = k => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(q);
  const scored = FAQ.map(f => ({ f, s: f.k.reduce((n, k) => n + (has(k) ? k.length + 2 : 0), 0) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s);
  const byTask = { record: 2, preset: 1, eq: 15, master: 13, mix: 7 };
  const picked = scored.length ? scored.slice(0, 2).map(x => x.f) : (byTask[task] != null ? [FAQ[byTask[task]]] : []);
  if (!picked.length) return { reply: '**Offline help**\nI can answer how-to questions about LumaLab here — try "how do I hear myself while recording?", "how do voice presets work?", "how do I export an MP3?" or "why does it crackle?". For open music questions the assistant goes online when there is a connection.', offline: true };
  return { reply: picked.map(f => f.a).join('\n\n'), offline: true };
}

/** where a request goes, in order, from the saved settings and what is available */
export function providerOrder({ key = '', provider = 'auto', edge = false, free = true } = {}) {
  if (provider === 'offline') return ['offline'];
  const out = [];
  if (key) out.push('key');
  if (edge) out.push('edge');
  if (free && provider !== 'key') out.push('free');
  out.push('offline');
  return out;
}
