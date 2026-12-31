// LUMA FX AI — the on-device chain generator (pure, deterministic, unit-tested).
// It is a rule-based assistant, not a neural network: it recognises what you ask for (keywords and phrases in English
// and some Filipino/Taglish), combines matching recipes into one effect chain in a sensible signal-flow order, and
// explains every choice. When — and only when — a real measurement of the track ran (dsp/analysis.js analyzeVoice),
// it adapts thresholds and amounts to the measured noise floor, level, brightness and sibilance and says so.
// "Regenerate" picks the alternative recipe variants (seeded), so it is repeatable.
import { tunerScale } from '../dsp/scales.js';
import { EFFECTS, defaultParams } from './effects-def.js';

const R = (re, w = 1) => ({ re, w });
/** intents: what the user can ask for. Each has phrases and the effects (with roles) it contributes. */
export const INTENTS = {
  professional: { label: 'Professional / studio vocal', match: [R(/\bpro(fessional)?\b|\bstudio\b|\bpolish(ed)?\b|\bradio[- ]ready\b|\bclean(er)? vocal|\bmaganda|\bpang[- ]?studio/i)] },
  noise: { label: 'Remove background noise', match: [R(/\bnois(e|y)\b|\bhiss\b|\bhum\b|\bbackground\b|\broom tone\b|\bingay\b|\bfan\b|\bair ?con/i)] },
  warm: { label: 'Warmer voice', match: [R(/\bwarm(er|th)?\b|\bvintage\b|\banalog(ue)?\b|\bsmooth(er)?\b|\bthick(er)?\b|\bfull(er)?\b/i)] },
  kpop: { label: 'K-pop vocal', match: [R(/\bk[- ]?pop\b|\bkorean\b|\bidol\b/i)] },
  rnb: { label: 'R&B vocal', match: [R(/\br ?(&|and|n) ?b\b|\brnb\b|\bsoul(ful)?\b|\bneo[- ]soul/i)] },
  cinematic: { label: 'Cinematic space', match: [R(/\bcinematic\b|\bepic\b|\bmovie\b|\bfilm\b|\bambient\b|\bethereal\b|\bhuge (space|reverb)|\bspace(y)?\b|\bangelic\b|\bheaven/i)] },
  autotune: { label: 'Clean autotune', match: [R(/\bauto[- ]?tune|\bpitch correct|\bin tune\b|\btuned?\b|\boff[- ]?key|\bsintunado|\bflat notes?\b/i)] },
  hardtune: { label: 'Hard / robotic tune', match: [R(/\bhard[- ]?tune|\bt[- ]?pain\b|\brobotic tune|\btrap (tune|vocal)|\bstrong autotune|\bheavy autotune/i)] },
  wide: { label: 'Wider vocal', match: [R(/\bwid(e|er|th)\b|\bstereo\b|\bspread\b|\bdouble(d|r)?\b|\bthick stereo/i)] },
  deep: { label: 'Deep voice', match: [R(/\bdeep(er)?\b|\blow(er)? voice|\bbaritone\b|\bbass(y)? voice|\bmalalim/i)] },
  bright: { label: 'Bright / airy', match: [R(/\bbright(er)?\b|\bair(y)?\b|\bcrisp\b|\bsparkl|\bclear(er)?\b|\bclarity\b/i)] },
  rap: { label: 'Rap / hip-hop vocal', match: [R(/\brap(per)?\b|\bhip[- ]?hop\b|\bdrill\b|\bupfront\b|\bpunchy\b|\baggressive/i)] },
  podcast: { label: 'Podcast / speech', match: [R(/\bpodcast\b|\bspeech\b|\bvoice[- ]?over\b|\bnarrat|\bstream(ing)?\b|\bspoken/i)] },
  reverb: { label: 'Reverb', match: [R(/\breverb\b|\bhall\b|\broom\b|\bplate\b|\bechoey\b|\bwet(ter)?\b/i, 0.7)] },
  delay: { label: 'Delay / echo', match: [R(/\bdelay\b|\becho(es)?\b|\bping[- ]?pong\b/i)] },
  lofi: { label: 'Lo-fi', match: [R(/\blo[- ]?fi\b|\bvinyl\b|\bcassette\b|\bdusty\b|\bold record/i)] },
  telephone: { label: 'Telephone / radio voice', match: [R(/\btele?phone\b|\bphone\b|\bradio voice\b|\bmegaphone\b|\bwalkie/i)] },
  robot: { label: 'Robot voice', match: [R(/\brobot(ic)? voice|\brobot\b|\bdalek\b|\bcyborg\b/i)] },
  alien: { label: 'Alien voice', match: [R(/\balien\b|\bmonster\b|\bdemon\b|\bchipmunk\b/i)] },
  harmony: { label: 'Harmonies', match: [R(/\bharmon(y|ies|ize)\b|\bchoir\b|\bbacking vocals?\b|\bstack(s|ed)?\b/i)] },
  sibilance: { label: 'Less harsh "s"', match: [R(/\bsibilan|\bharsh\b|\bs sounds?\b|\bessy\b|\bde[- ]?ess/i)] },
  breaths: { label: 'Quieter breaths', match: [R(/\bbreath(s|ing)?\b|\bhinga/i)] },
  loud: { label: 'Louder / punchier', match: [R(/\bloud(er)?\b|\bpunch(y|ier)\b|\bin your face\b|\bforward\b|\bcompress/i)] },
  acoustic: { label: 'Acoustic / natural', match: [R(/\bacoustic\b|\bnatural\b|\bunplugged\b|\bguitar\b|\bsinger[- ]songwriter|\bfolk\b/i)] },
  rock: { label: 'Rock vocal', match: [R(/\brock\b|\bgrit(ty)?\b|\bpunk\b|\bmetal\b|\bdistort/i)] },
  // 1.7.1
  pop: { label: 'Modern pop vocal', match: [R(/(?<!k[- ]?)\bpop\b(?![- ]?s\b)|\bmainstream\b|\bchart\b|\btop ?40\b/i)] },
  pitchfix: { label: 'Fix pitch', match: [R(/\bfix(ing)? (my |the )?pitch|\bpitch(y)?\b|\bout of tune|\bwrong notes?/i)] },
  dreamy: { label: 'Dreamy vocal', match: [R(/\bdream(y)?\b|\bhaz(e|y)\b|\bfloat(y|ing)\b|\bwash(ed)?\b|\blush\b|\bvaporwave/i)] },
  balance: { label: 'Balance beat and vocals', match: [R(/\bbalanc(e|ed|ing)\b|\bbeat and (the )?vocals?|\bvocals? and (the )?beat|\blevels?\b|\bmix (it|this|the song)\b|\bauto[- ]?mix/i)] },
  sitmix: { label: 'Vocal sits in the mix', match: [R(/\bsit(s)? (better )?in|\bsit better|\bblend (in|with)|\bglue|\bin the (mix|instrumental|beat)|\bburied\b|\bstick(s)? out/i)] },
};
/** "subtle", "a little", "a touch of", "light" lower the amount of space/time effects */
export const SUBTLE_RE = /\bsubtle\b|\ba (little|touch|bit)( of)?\b|\blight(ly)?\b|\bslight(ly)?\b|\bgentle\b|\bkonti/i;

/** which intents a prompt asks for, strongest first */
export function parseIntents(text) {
  const t = String(text || ''), found = [];
  for (const [id, it] of Object.entries(INTENTS)) { let s = 0; for (const m of it.match) if (m.re.test(t)) s += m.w; if (s) found.push({ id, score: s }); }
  // "hard tune" also says "tune": keep only the stronger tuning intent
  if (found.some(f => f.id === 'hardtune')) { for (const x of ['autotune', 'pitchfix']) { const i = found.findIndex(f => f.id === x); if (i >= 0) found.splice(i, 1); } }
  if (found.some(f => f.id === 'pitchfix')) { const i = found.findIndex(f => f.id === 'autotune'); if (i >= 0) found.splice(i, 1); }
  return found.sort((a, b) => b.score - a.score).map(f => f.id);
}

// signal-flow order of the rack (cleanup -> pitch -> tone/dynamics -> character -> modulation -> time -> output)
const ORDER = ['highpass', 'notch', 'gate', 'expander', 'breath', 'pitchcorrect', 'autotune', 'pitch', 'formant', 'harmony', 'deesser', 'clarity', 'eq3', 'eq5', 'parametric', 'dynamicEq', 'vocalcomp', 'compressor', 'multiband',
  'saturation', 'overdrive', 'distortion', 'enhancer', 'brightVoice', 'deepVoice', 'robot', 'alien', 'telephone', 'radio', 'lofi', 'vinyl', 'doubler', 'chorus', 'widener', 'slapback', 'delay', 'pingpong', 'dualDelay', 'echo',
  'studioReverb', 'plateReverb', 'hallReverb', 'shimmer', 'reverseReverb', 'reverb', 'limiter', 'maximizer'];
const SPACE = new Set(['studioReverb', 'plateReverb', 'hallReverb', 'shimmer', 'reverseReverb', 'reverb']);
const TIME = new Set(['slapback', 'delay', 'pingpong', 'dualDelay', 'echo']);

/** recipes: [type, params, why] lists; arrays of alternatives are picked by the variation index */
const RECIPES = {
  professional: [['highpass', { frequency: 90 }, 'Removes rumble and plosive thumps below the voice.'], ['deesser', {}, 'Keeps "s" sounds smooth after the compressor and EQ.'], ['vocalcomp', { amount: 0.55 }, 'Evens out the level so every word sits forward.'], ['clarity', { amount: 0.45 }, 'Cuts boxiness and adds presence for intelligibility.'], [['plateReverb', { mix: 0.14 }, 'A short, bright plate gives a finished, studio-like space.'], ['studioReverb', { mix: 0.16 }, 'A tight studio room adds depth without washing the voice out.']], ['limiter', { gain: 0, ceiling: -1 }, 'Catches peaks so the vocal never clips.']],
  noise: [['highpass', { frequency: 100 }, 'Low cut removes fan, traffic and handling rumble.'], [['gate', { threshold: -48, range: -40 }, 'A noise gate closes between phrases so background noise disappears in the gaps.'], ['expander', { threshold: -46, ratio: 2.5, range: -24 }, 'A downward expander lowers background noise between phrases more gently than a gate.']]],
  warm: [['eq3', { low: 2, lowFreq: 180, mid: -1, midFreq: 2800, high: -1.5 }, 'More body around 180 Hz, softer upper mids for a warmer tone.'], ['saturation', { drive: 0.35, mix: 0.5 }, 'Tape-style harmonics add warmth and thickness.'], ['vocalcomp', { amount: 0.45, speed: 'slow' }, 'Slow compression smooths the voice without squashing it.']],
  kpop: [['highpass', { frequency: 110 }, 'Clean low end like a K-pop mix.'], ['autotune', { strength: 0.9, speed: 15 }, 'Fast, polished tuning — the glossy K-pop sound.'], ['deesser', {}, 'Tames sibilance from the bright EQ.'], ['vocalcomp', { amount: 0.6 }, 'Tight, consistent level.'], ['enhancer', { amount: 0.55, air: 0.8 }, 'Sparkle and air on top.'], ['doubler', { amount: 0.3, detune: 0.25 }, 'A subtle double for a fuller, idol-style vocal.'], [['pingpong', { time: 0.25, feedback: 0.3, mix: 0.12 }, 'Short ping-pong echoes for width.'], ['delay', { time: 0.25, feedback: 0.25, mix: 0.1 }, 'A short stereo delay adds movement.']], ['plateReverb', { mix: 0.2 }, 'Bright plate reverb.']],
  rnb: [['highpass', { frequency: 85 }, 'Low cut for a clean foundation.'], ['autotune', { strength: 0.7, speed: 40 }, 'Medium-speed tuning keeps runs smooth but natural.'], ['vocalcomp', { amount: 0.5 }, 'Smooth, controlled dynamics.'], ['eq3', { low: 1, mid: -1, midFreq: 600, high: 2 }, 'Silky top and less boxiness.'], ['chorus', { mix: 0.15, depth: 0.3 }, 'A touch of chorus for a lush sound.'], [['hallReverb', { mix: 0.22, decay: 2.4 }, 'A warm hall for that R&B space.'], ['plateReverb', { mix: 0.22, decay: 2 }, 'A long plate keeps the vocal silky.']]],
  cinematic: [[['shimmer', { mix: 0.3, decay: 5, shimmer: 0.4 }, 'Shimmer reverb: an octave-up wash for a cinematic, angelic tail.'], ['hallReverb', { mix: 0.3, decay: 4.5, preDelay: 0.05 }, 'A large hall with long pre-delay for an epic space.']], ['earlyRef', { size: 0.8, mix: 0.2 }, 'Large early reflections place the voice in a big room.'], ['delay', { time: 0.5, feedback: 0.35, mix: 0.12 }, 'Long, soft echoes extend the space.']],
  autotune: [['pitchcorrect', { strength: 0.65, speed: 70 }, 'Transparent pitch correction toward the song key — clean, not robotic.']],
  hardtune: [['autotune', { strength: 1, speed: 0 }, 'Instant retune (0 ms) — the hard, robotic tune effect.']],
  wide: [['doubler', { amount: 0.5, spread: 0.9 }, 'Two detuned copies panned left and right — a wide double-track.'], ['widener', { width: 1.5 }, 'Mid/side widening for a bigger stereo image.'], ['pingpong', { time: 0.3, feedback: 0.25, mix: 0.12 }, 'Ping-pong echoes bounce across the stereo field.']],
  deep: [[['deepVoice', { pitch: -3, formant: -1.5, weight: 0.5 }, 'Pitch and formants down a little, plus low-end weight.'], ['pitch', { semitones: -3, formant: -1.5, mode: 'voice' }, 'Pitch down 3 semitones with natural-sounding formants.']], ['eq3', { low: 3, lowFreq: 140, high: -1 }, 'More chest and less fizz.']],
  bright: [['clarity', { amount: 0.5, presence: 0.7, air: 0.6 }, 'Presence and air boost for a clear voice.'], ['enhancer', { amount: 0.5, air: 0.7 }, 'Harmonic exciter adds sparkle.'], ['deesser', { threshold: -30 }, 'Keeps the brighter top from getting harsh.']],
  rap: [['highpass', { frequency: 100 }, 'Tight low end.'], ['gate', { threshold: -50 }, 'Silence between bars.'], ['vocalcomp', { amount: 0.8, speed: 'fast' }, 'Fast, heavy compression for an upfront rap vocal.'], ['eq3', { mid: 2, midFreq: 3000, high: 2 }, 'Presence so every word cuts through the beat.'], ['saturation', { drive: 0.3, mix: 0.4 }, 'Grit and density.'], ['slapback', { time: 0.1, mix: 0.15 }, 'A slap echo for attitude.']],
  podcast: [['highpass', { frequency: 80 }, 'Removes rumble.'], ['expander', { threshold: -45, ratio: 1.8, range: -18 }, 'Turns down room noise between sentences.'], ['deesser', {}, 'Smooth "s" sounds.'], ['vocalcomp', { amount: 0.6 }, 'Consistent speech level.'], ['clarity', { amount: 0.6 }, 'Clear, intelligible voice.'], ['limiter', { gain: 3, ceiling: -1 }, 'Loud and safe for streaming platforms.']],
  reverb: [[['plateReverb', { mix: 0.2 }, 'Plate reverb — smooth and bright.'], ['hallReverb', { mix: 0.22 }, 'Hall reverb — big and lush.'], ['studioReverb', { mix: 0.18 }, 'Studio room — subtle depth.']]],
  delay: [[['delay', { time: 0.375, feedback: 0.35, mix: 0.18 }, 'A stereo delay.'], ['pingpong', { time: 0.3, feedback: 0.4, mix: 0.18 }, 'Ping-pong delay.'], ['echo', { time: 0.4, feedback: 0.45, mix: 0.2 }, 'Warm tape echo.']]],
  lofi: [['lofi', { amount: 0.5 }, 'Narrow band, light bit-crush and tape wobble.'], ['vinyl', { crackle: 0.35, hiss: 0.15, wow: 0.2 }, 'Record crackle and hiss.'], ['reverb', { mix: 0.12, decay: 0.9 }, 'Small, dark room.']],
  telephone: [['telephone', { drive: 0.25 }, 'Band-limited phone voice with a little grit.']],
  robot: [['autotune', { strength: 1, speed: 0, scale: 'chromatic' }, 'Instant retune flattens the melody.'], ['robot', { freq: 60, metal: 0.5 }, 'Ring modulation + metallic comb resonance.']],
  alien: [['alien', { pitch: 5, formant: -3, ring: 0.3 }, 'Pitched up with formants down and ring-mod shimmer.'], ['phaser', { mix: 0.4 }, 'Sweeping, otherworldly movement.']],
  harmony: [['harmony', { thirdUp: 0.45, fifthUp: 0.3, octaveDown: 0.25, width: 0.9 }, 'In-key harmonies a third and fifth above plus an octave below.']],
  sibilance: [['deesser', { threshold: -32, amount: 10 }, 'Stronger de-essing on harsh "s" sounds.'], ['dynamicEq', { frequency: 6500, q: 2, range: -8 }, 'A dynamic cut that only reacts when sibilance spikes.']],
  breaths: [['breath', { reduction: -15 }, 'Lowers breaths between phrases without touching the notes.']],
  loud: [['vocalcomp', { amount: 0.75, speed: 'fast' }, 'Heavier compression for a forward vocal.'], ['maximizer', { threshold: -4, ceiling: -1 }, 'More loudness into a safe ceiling.']],
  acoustic: [['highpass', { frequency: 70 }, 'Gentle low cut, keeps the body.'], ['vocalcomp', { amount: 0.35, speed: 'slow' }, 'Light, transparent leveling.'], ['studioReverb', { mix: 0.15, decay: 1 }, 'A natural room.']],
  rock: [['highpass', { frequency: 100 }, 'Tight low end.'], ['vocalcomp', { amount: 0.7 }, 'Strong compression for energy.'], ['overdrive', { drive: 0.25, mix: 0.3, output: -3 }, 'Parallel grit.'], ['slapback', { time: 0.12, mix: 0.2 }, 'Classic rock slapback.']],
  pop: [['highpass', { frequency: 100 }, 'Cleans the low end so the vocal stays tight.'], ['autotune', { strength: 0.88, speed: 18, transition: 20 }, 'Modern pop tuning: fast, clean retune.'], ['deesser', {}, 'Smooth "s" sounds before the brightening.'], ['vocalcomp', { amount: 0.6 }, 'Pop compression keeps every word upfront.'], ['enhancer', { amount: 0.55, air: 0.75 }, 'Presence and air for a glossy top end.'], ['delay', { time: 0.25, feedback: 0.2, mix: 0.1 }, 'A short eighth-note throw for width.'], ['plateReverb', { mix: 0.2 }, 'A bright plate, the classic pop vocal space.']],
  pitchfix: [['pitchcorrect', { strength: 0.75, speed: 60 }, 'Natural pitch correction pulls notes to the song key without sounding robotic; retune 60 ms keeps your expression.']],
  dreamy: [['highpass', { frequency: 110 }, 'Thins the lows so the wash stays clear.'], ['autotune', { strength: 0.7, speed: 40 }, 'Soft tuning for a smooth, floating line.'], ['chorus', { mix: 0.3, depth: 0.55 }, 'Chorus adds a hazy shimmer.'], ['pingpong', { time: 0.375, feedback: 0.45, mix: 0.2 }, 'Long ping-pong echoes drift left and right.'], ['shimmer', { mix: 0.32, decay: 5 }, 'A shimmer reverb tail for the dreamy wash.']],
  balance: [['vocalcomp', { amount: 0.5 }, 'Steadies the vocal level so it stays on top of the beat; for the full beat/vocal balance use Smart Auto-Mix (it measures every track and sets the volumes).']],
  sitmix: [['highpass', { frequency: 110 }, 'Removes low end that clashes with the bass and kick.'], ['dynamicEq', { frequency: 300, q: 1.2, range: -5 }, 'Turns down boomy low-mids only when they build up, so the vocal blends with the instrumental.'], ['vocalcomp', { amount: 0.55 }, 'Even level so the vocal never jumps out or drops under the beat.'], ['deesser', {}, 'Smooth sibilance so it does not poke out of the mix.'], ['studioReverb', { mix: 0.12 }, 'A little shared space glues the vocal to the instrumental.']],
};

const pick = (x, v) => (Array.isArray(x[0]) ? x[v % x.length] : x);

/**
 * Build an effect chain for a prompt.
 * @param {string} text  what the user asked for
 * @param {{variation?:number, analysis?:object|null, key?:number, scale?:string, bpm?:number}} o
 * @returns {{intents:string[], chain:{type:string,params:object,why:string}[], notes:string[], analyzed:boolean, understood:boolean}}
 */
export function generateChain(text, { variation = 0, analysis = null, key, scale, bpm } = {}) {
  let intents = parseIntents(text);
  const understood = intents.length > 0;
  if (!understood) intents = ['professional'];
  const byType = new Map(), notes = [];
  for (const id of intents) for (const item of RECIPES[id] || []) {
    const [type, params, why] = pick(item, variation + id.length);
    if (byType.has(type)) { const cur = byType.get(type); Object.assign(cur.params, params); if (!cur.why.includes(why)) cur.why += ' ' + why; continue; }
    byType.set(type, { type, params: { ...params }, why });
  }
  // one main space and one main delay: keep the strongest intent's choice
  for (const group of [SPACE, TIME]) { const hits = [...byType.keys()].filter(t => group.has(t)); hits.slice(1).forEach(t => byType.delete(t)); }
  if (byType.has('autotune') && byType.has('pitchcorrect')) byType.delete('pitchcorrect');
  if (byType.has('gate') && byType.has('expander')) byType.delete('gate');
  if (SUBTLE_RE.test(String(text || ''))) for (const f of byType.values()) if ((SPACE.has(f.type) || TIME.has(f.type)) && f.params.mix != null) { f.params.mix = +(f.params.mix * 0.55).toFixed(2); if (!/subtle/.test(f.why)) f.why += ' Kept subtle, as asked (lower mix).'; }
  // real measurements adapt the settings (only when analysis actually ran)
  if (analysis) {
    const a = analysis;
    const gate = byType.get('gate') || byType.get('expander');
    if (gate && Number.isFinite(a.noiseFloorDb) && a.noiseFloorDb > -100) { gate.params.threshold = Math.round(Math.min(-20, Math.max(-75, a.noiseFloorDb + 8))); gate.why += ` Threshold set 8 dB above the measured noise floor (${a.noiseFloorDb.toFixed(0)} dBFS).`; }
    else if (!gate && a.noiseFloorDb > -50 && a.loudDb - a.noiseFloorDb < 30) { byType.set('expander', { type: 'expander', params: { threshold: Math.round(a.noiseFloorDb + 8), ratio: 2, range: -18 }, why: `Measured background noise is high (${a.noiseFloorDb.toFixed(0)} dBFS), so an expander lowers it between phrases.` }); }
    const de = byType.get('deesser'); if (de && a.sibilance > 0.12) { de.params.amount = 12; de.params.threshold = -34; de.why += ` Strong sibilance measured (${Math.round(a.sibilance * 100)} % of the voice energy above 5 kHz), so it works harder.`; }
    const cl = byType.get('clarity'); if (cl && a.centroidHz && a.centroidHz < 1200) { cl.params.presence = Math.min(1, (cl.params.presence ?? 0.5) + 0.25); cl.params.air = Math.min(1, (cl.params.air ?? 0.35) + 0.2); cl.why += ` The voice measured dark (centroid ${Math.round(a.centroidHz)} Hz), so more presence and air.`; }
    const vc = byType.get('vocalcomp'); if (vc && a.crestDb > 18) { vc.params.amount = Math.min(1, (vc.params.amount ?? 0.5) + 0.15); vc.why += ` Wide dynamics measured (crest factor ${a.crestDb.toFixed(0)} dB), so a bit more compression.`; }
    if (a.peakDb > -1) notes.push(`The recording peaks at ${a.peakDb.toFixed(1)} dBFS — it may already be clipped; effects can't undo clipping. Re-record with a little less input gain if you hear distortion.`);
    if (a.rmsDb < -35) notes.push(`The recording is quiet (${a.rmsDb.toFixed(0)} dBFS RMS); the chain adds make-up gain, but recording a little louder gives a cleaner result.`);
  }
  for (const f of byType.values()) { // tuners follow the song key; tempo effects follow the song tempo
    if (['autotune', 'pitchcorrect', 'harmony'].includes(f.type)) { if (key != null) f.params.key = key; if (scale && !f.params.scale) f.params.scale = tunerScale(scale); }
    if (bpm && 'bpm' in EFFECTS[f.type].params) f.params.bpm = bpm;
  }
  const chain = [...byType.values()].sort((a, b) => (ORDER.indexOf(a.type) + 1 || 99) - (ORDER.indexOf(b.type) + 1 || 99)).slice(0, 10)
    .map(f => ({ ...f, params: clampParams(f.type, { ...defaultParams(f.type), ...f.params }) }));
  if (!understood) notes.unshift("I didn't recognise a specific style, so this is a balanced studio-vocal starting point. Try words like warmer, wider, K-pop, R&B, cinematic, deep, noise, autotune, podcast or lo-fi.");
  // 1.7.1: some requests are better served by a whole-mix action; the assistant offers it next to the chain
  const actions = intents.includes('balance') ? ['automix'] : [];
  if (actions.includes('automix')) notes.push('Tip: tap “Smart Auto-Mix” to measure the beat and the vocals and balance their levels automatically (saved as a new version — your recordings are never changed).');
  return { intents, chain, notes, analyzed: !!analysis, understood, actions };
}

/** keep every value inside the effect's ranges (also used to validate a server AI's JSON) */
export function clampParams(type, params) {
  const def = EFFECTS[type]; if (!def) return {};
  const out = {};
  for (const [k, p] of Object.entries(def.params)) {
    let v = params[k] ?? p.def;
    if (p.type === 'choice') { if (!p.options.some(o => String(o[0]) === String(v))) v = p.def; else v = typeof p.def === 'number' ? Number(v) : v; }
    else if (p.type === 'track') v = typeof v === 'string' ? v : '';
    else { v = Number(v); if (!Number.isFinite(v)) v = p.def; v = Math.max(p.min, Math.min(p.max, v)); }
    out[k] = v;
  }
  return out;
}

/** validate a chain returned by a server-side AI model: only known effects, clamped params, at most 10 */
export function validateServerChain(json) {
  const arr = Array.isArray(json) ? json : Array.isArray(json?.chain) ? json.chain : null; if (!arr) return null;
  const chain = arr.filter(x => x && EFFECTS[x.type]).slice(0, 10).map(x => ({ type: x.type, params: clampParams(x.type, x.params || {}), why: String(x.why || x.reason || '').slice(0, 200) }));
  return chain.length ? chain : null;
}

/** the example prompts shown as chips */
export const FXAI_EXAMPLES = ['Make my voice sound professional', 'Remove unwanted background noise', 'Make my voice warmer', 'Create K-pop vocal effects', 'Create an R&B vocal chain', 'Make a cinematic reverb', 'Give my voice clean autotune', 'Make my vocals wider', 'Create a deep vocal preset', 'Make my recording sound like a studio recording'];

/** preset category guess for "Save preset" */
export function categoryFor(intents) {
  const m = { kpop: 'K-pop', rnb: 'R&B', rap: 'Rap', podcast: 'Podcast', cinematic: 'Cinematic', lofi: 'Lo-Fi', acoustic: 'Acoustic', rock: 'Rock', professional: 'Studio Vocal' };
  for (const i of intents) if (m[i]) return m[i];
  return '';
}

/** 1.7.8: the chain after applying an FX AI suggestion — pitch effects already on the track stay first, in their order */
export const PITCH_FX = new Set(['autotune', 'pitchcorrect', 'tunePro', 'pitch', 'harmony', 'formant']);
export function mergeKeepingPitch(current, suggested) {
  const keep = (current || []).filter(f => PITCH_FX.has(f.type)), have = new Set(keep.map(f => f.type));
  return [...keep, ...(suggested || []).filter(f => !(PITCH_FX.has(f.type) && have.has(f.type)) && f.type !== 'autotune')];
}
