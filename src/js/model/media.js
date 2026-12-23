// Media import rules (pure, unit-tested): which files LumaLab accepts, size/length limits for low-memory phones,
// and labels for the import result. Video files are accepted for their AUDIO only — LumaLab has no video editor.

// Order matters on Android: the WebView turns the first entry into the picker's main type and passes the full list as
// EXTRA_MIME_TYPES, so the system picker shows both Audio and Videos.
export const MEDIA_ACCEPT = 'audio/*,video/*,video/mp4,video/quicktime,video/webm,video/x-m4v,video/3gpp,.wav,.mp3,.m4a,.aac,.flac,.ogg,.oga,.opus,.webm,.mp4,.mov,.m4v,.3gp';
export const AUDIO_EXT = ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'weba', 'aif', 'aiff', 'caf', 'amr'];
export const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', '3gp', 'mkv'];
export const MP4_FAMILY = ['mp4', 'mov', 'm4v', '3gp', 'm4a'];

export const extOf = name => (/\.([a-z0-9]+)$/i.exec(name || '')?.[1] || '').toLowerCase();
export const baseName = name => String(name || 'Import').replace(/\.[^.]+$/, '').trim().slice(0, 40) || 'Import';

/** classify a File-like {name, type, size}: kind 'audio' | 'video' | null; container hint */
export function classifyMedia({ name = '', type = '' } = {}) {
  const ext = extOf(name), t = String(type).toLowerCase();
  let kind = null;
  if (t.startsWith('video/') || (VIDEO_EXT.includes(ext) && ext !== 'webm')) kind = 'video';
  else if (t.startsWith('audio/') || AUDIO_EXT.includes(ext)) kind = 'audio';
  else if (ext === 'webm') kind = 'video'; // .webm without a type: may be audio-only; decoded the same way
  else if (t === 'application/octet-stream' || !t) kind = null;
  const mp4 = MP4_FAMILY.includes(ext) || /video\/(mp4|quicktime|x-m4v|3gpp)|audio\/(mp4|x-m4a|m4a)/.test(t);
  return { kind, ext, mp4 };
}

/** memory budget for reading a whole file into RAM, by device memory (GB) */
export function memoryLimits(deviceMemoryGB = 4) {
  const m = Number(deviceMemoryGB) || 4;
  if (m <= 2) return { wholeFileBytes: 48 * 2 ** 20, maxMinutes: 15 };
  if (m <= 4) return { wholeFileBytes: 160 * 2 ** 20, maxMinutes: 30 };
  return { wholeFileBytes: 400 * 2 ** 20, maxMinutes: 60 };
}
export const MAX_IMPORT_BYTES = 2 * 2 ** 30; // 2 GB: larger files are refused up front

/** validate before reading anything; returns {ok, kind, mp4, error} */
export function validateMedia(file, { maxBytes = MAX_IMPORT_BYTES } = {}) {
  const c = classifyMedia(file);
  if (!file || !file.size) return { ok: false, ...c, error: 'The file is empty.' };
  if (!c.kind) return { ok: false, ...c, error: `“${file.name}” isn't an audio or video file. Use MP4, MOV, M4V, WebM, WAV, MP3, M4A, FLAC or OGG.` };
  if (file.size > maxBytes) return { ok: false, ...c, error: `“${file.name}” is ${formatBytes(file.size)} — the limit is ${formatBytes(maxBytes)}.` };
  return { ok: true, ...c, error: '' };
}

/** decoded PCM size estimate (Float32, at most 2 channels kept) */
export const pcmBytes = (seconds, rate = 48000, channels = 2) => Math.ceil(seconds * rate) * Math.min(2, Math.max(1, channels)) * 4;

export function checkDuration(seconds, limits) {
  if (seconds > 0 && seconds / 60 > limits.maxMinutes) return `It's ${formatDuration(seconds)} long — this device can import up to ${limits.maxMinutes} minutes at a time. Trim it first or use a device with more memory.`;
  return '';
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB']; let v = n / 1024, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
export function formatDuration(s) {
  s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
}

/** user-facing message for an import failure */
export function importErrorText(name, err, kind) {
  const code = err?.code || '';
  if (code === 'no-audio') return `“${name}” has no audio track, so there's nothing to import.`;
  if (code === 'aborted') return 'Import cancelled.';
  if (code === 'too-long' || code === 'too-big' || code === 'invalid') return err.message;
  if (code === 'truncated' || code === 'no-index') return `“${name}” looks incomplete or damaged (${err.message}).`;
  return `Couldn't import “${name}”: this ${kind === 'video' ? "video's audio codec" : 'format'} isn't supported by this browser/WebView, or the file is damaged.`;
}
