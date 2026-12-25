// Lyrics auto-scroll math (pure; used by ui/lyrics.js and the unit tests).
/** scrollTop for a song position: the whole text spans the song */
export const lyricsScrollTarget = (pos, dur, max) => Math.max(0, Math.min(max, (pos / Math.max(1e-3, dur)) * max));
