// 1.8.5 loudness-matched presets: how many dB each preset's chain is trimmed by so that it plays at the loudness of
// your dry voice (a vocal at about −18 LUFS in → about −18 LUFS out), so switching presets, styles or Intensity never
// jumps in level — you hear the character of the preset, not "louder = better".
//
// The numbers are MEASURED, not guessed: the QA harness (audio/qa185.js) renders every preset through the real export path on
// the reference vocal at 44.1 and 48 kHz (audio/qa185.js calibrateLevels) and this table is what that calibration
// wrote (scripts/write-preset-levels.mjs). The same test then checks that every preset lands within ±1 LU of the dry
// voice. Chains keep their own limiters; the trim sits before them (after the last tone / space effect).
//
//   style:  Vocal Styles (model/tune.js), trim in dB at Intensity [40 %, 70 %, 100 %] (interpolated, 0 dB at 0 %)
//   chain:  track presets (CHAIN_PRESETS incl. the genre library)
//   sgroup: the older style library (STYLE_GROUPS)
//   voice:  AutoPitch voice presets (VOICE_GROUPS)
import { LEVELS } from './preset-levels-table.js';

export { LEVELS };
const TAIL = new Set(['limiter', 'maximizer']);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** the item the trim goes on: the last enabled effect that is not the final limiter */
export function trimIndex(list) {
  for (let i = list.length - 1; i >= 0; i--) if (list[i] && list[i].enabled !== false && !TAIL.has(list[i].type)) return i;
  return list.length ? 0 : -1;
}
/** put `db` on the chain (in place; returns the list). 0 dB is written too, so a later change updates it in place. */
export function leveled(list, db) {
  const i = trimIndex(list); if (i < 0 || !Number.isFinite(+db)) return list;
  list[i].trim = Math.round(clamp(+db, -24, 24) * 100) / 100;
  return list;
}
/** a Vocal Style's trim at an Intensity 0..1 (table at 0.4 / 0.7 / 1, linear between, 0 dB at 0) */
export function styleTrimDb(id, k) {
  const t = LEVELS.style?.[id]; if (!t) return 0;
  k = clamp(+k || 0, 0, 1); const xs = [0, 0.4, 0.7, 1], ys = [0, ...t];
  for (let i = 1; i < xs.length; i++) if (k <= xs[i]) { const u = (k - xs[i - 1]) / (xs[i] - xs[i - 1]); return Math.round((ys[i - 1] + (ys[i] - ys[i - 1]) * u) * 100) / 100; }
  return ys[ys.length - 1];
}
export const presetTrimDb = (kind, name) => { const v = LEVELS[kind]?.[name]; return Number.isFinite(v) ? v : 0; };
