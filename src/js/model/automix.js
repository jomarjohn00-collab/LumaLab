// 1.7.1 Smart Auto-Mix (pure, unit-tested). Input: per-track measurements of the REAL rendered audio (each track through
// its own effects: integrated loudness BS.1770, true peak, crest factor, band energies, stereo width). Output: a plan of
// concrete, reversible changes — track volume and pan, corrective EQ / compression / de-essing inserted as ordinary,
// editable effects (marked auto: 'automix'), and mastering settings. Recordings are never touched; the plan is applied to a
// copy of the project and saved as a new version.
import { newFx } from './effects-def.js';

export const AUTOMIX_PROFILES = {
  Balanced: { offset: 1, warmth: 0, brightness: 0, width: 0, comp: 1, master: 'Balanced', target: -14, desc: 'Even balance, natural dynamics.' },
  'Vocal Forward': { offset: 3.5, warmth: 0, brightness: 0.5, width: 0, comp: 1.2, master: 'Vocal', target: -14, desc: 'Vocals clearly on top of the beat.' },
  Warm: { offset: 1, warmth: 1, brightness: -0.5, width: 0, comp: 1, master: 'Warm', target: -14, desc: 'Round low end, smooth highs.' },
  Bright: { offset: 1.5, warmth: -0.3, brightness: 1, width: 0.1, comp: 1, master: 'Bright', target: -14, desc: 'Open, crisp and airy.' },
  'Soft R&B': { offset: 1.5, warmth: 0.6, brightness: 0.3, width: 0.1, comp: 0.8, master: 'R&B', target: -13, desc: 'Silky vocals, warm and gentle.' },
  'Modern Pop': { offset: 2, warmth: 0, brightness: 0.8, width: 0.15, comp: 1.2, master: 'Pop', target: -11, desc: 'Bright, wide, polished and loud.' },
  'Hip-Hop': { offset: 1.5, warmth: 0.4, brightness: 0.3, width: 0, comp: 1.3, master: 'Hip-Hop', target: -10, desc: 'Heavy low end, punchy and loud.' },
  Rap: { offset: 3, warmth: 0, brightness: 0.4, width: 0, comp: 1.5, master: 'Rap', target: -10, desc: 'Upfront, clear rap vocal.' },
  Acoustic: { offset: 1, warmth: 0.2, brightness: 0.3, width: 0, comp: 0.6, master: 'Acoustic', target: -16, desc: 'Natural dynamics, detailed.' },
  Cinematic: { offset: 0, warmth: 0.2, brightness: 0, width: 0.25, comp: 0.7, master: 'Balanced', target: -16, desc: 'Wide and dynamic, vocals inside the music.' },
  Custom: { offset: 1, warmth: 0, brightness: 0, width: 0, comp: 1, master: 'Balanced', target: -14, desc: 'Your own vocal level, tone and loudness.' },
};
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const dbToLin = d => Math.pow(10, d / 20), linToDb = v => 20 * Math.log10(Math.max(1e-9, v));
const sumDb = list => (list.length ? 10 * Math.log10(list.reduce((s, l) => s + Math.pow(10, l / 10), 0)) : -Infinity);
const VOCAL_RE = /vocal|vox|voice|lead|sing|verse|hook|chorus|adlib|ad-lib|double|harmon|backing|bgv|rap|take|mic|boses|kanta/i;
const BACK_RE = /adlib|ad-lib|double|dbl|harmon|backing|bgv|stack|choir/i;

/** vocal | instrumental, from the track's name / kind / recorded takes */
export function trackRole(t, { recorded = false } = {}) {
  if (t.role === 'vocal' || t.role === 'instrumental') return t.role;
  if (t.kind && t.kind !== 'audio') return 'instrumental';
  if (/beat|instrumental|inst\b|music|drum|bass|guitar|piano|keys|synth|pad|808|loop|sample|stem/i.test(t.name || '')) return 'instrumental';
  if (VOCAL_RE.test(t.name || '') || recorded) return 'vocal';
  return 'instrumental';
}

/**
 * Measure one track's rendered audio. `chans` Float32Array[], `sr`. Uses a cheap 2-pole band split (no FFT) on a
 * decimated copy, so it runs on low-end phones. Returns band levels in dB relative to the track's full-band energy.
 */
export function measureTrack(chans, sr, { lufs, truePeakDb } = {}) {
  const n = chans[0].length, L = chans[0], R = chans[1] || chans[0];
  let s = 0, m2 = 0, sd2 = 0, pk = 0;
  for (let i = 0; i < n; i++) { const a = L[i], b = R[i], mm = (a + b) / 2, ss = (a - b) / 2; m2 += mm * mm; sd2 += ss * ss; s += mm * mm; const p = Math.max(Math.abs(a), Math.abs(b)); if (p > pk) pk = p; }
  const rms = Math.sqrt(s / Math.max(1, n));
  // band energies with state-variable filters on the mono sum
  const bands = { low: [20, 150], mud: [200, 500], mid: [500, 2000], harsh: [2500, 5000], sib: [5000, 9000], air: [10000, 16000] }, out = {};
  for (const [k, [f1, f2]] of Object.entries(bands)) {
    if (f2 >= sr / 2) { out[k] = -60; continue; }
    const fc = Math.sqrt(f1 * f2), q = fc / (f2 - f1), f = 2 * Math.sin(Math.PI * fc / sr), d = 1 / q;
    let lo = 0, bp = 0, e = 0;
    for (let i = 0; i < n; i += 1) { const x = (L[i] + R[i]) / 2, hi = x - lo - d * bp; bp += f * hi; lo += f * bp; e += bp * bp; }
    out[k] = linToDb(Math.sqrt(e / Math.max(1, n))) - linToDb(rms || 1e-9);
  }
  // crest: peak vs RMS of the active (non-silent) part
  let act = 0, an = 0; const thr = rms * 0.1; for (let i = 0; i < n; i += 4) { const v = (L[i] + R[i]) / 2; if (Math.abs(v) > thr) { act += v * v; an++; } }
  const activeRms = an ? Math.sqrt(act / an) : rms;
  return { lufs: Number.isFinite(lufs) ? lufs : linToDb(rms) - 0.7, truePeakDb: Number.isFinite(truePeakDb) ? truePeakDb : linToDb(pk), peakDb: linToDb(pk), rmsDb: linToDb(rms), crestDb: linToDb(pk) - linToDb(activeRms || 1e-9), bands: out, width: m2 > 0 ? Math.sqrt(sd2 / m2) : 0, silent: rms < 1e-5 };
}

/**
 * The plan. `tracks`: [{ id, name, role, volume, pan, fxTypes: string[], m: measureTrack(...) }] measured at their
 * CURRENT volume. `profile`: a name from AUTOMIX_PROFILES; `custom` overrides for the Custom profile.
 */
export function planAutoMix(tracks, profileName = 'Balanced', custom = {}) {
  const P = { ...(AUTOMIX_PROFILES[profileName] || AUTOMIX_PROFILES.Balanced), ...(profileName === 'Custom' ? custom : {}) };
  const live = tracks.filter(t => t.m && !t.m.silent && !t.muted);
  const vocals = live.filter(t => t.role === 'vocal'), music = live.filter(t => t.role !== 'vocal');
  const notes = [], changes = new Map(live.map(t => [t.id, { id: t.id, name: t.name, gainDb: 0, pan: t.pan ?? 0, add: [], why: [] }]));
  // lead vocal = the loudest vocal not named like a backing part
  const leads = vocals.filter(t => !BACK_RE.test(t.name)), lead = (leads.length ? leads : vocals).slice().sort((a, b) => b.m.lufs - a.m.lufs)[0];
  // 1) backing vocals sit 5 dB under the lead and spread left/right
  let side = -1;
  for (const v of vocals) {
    if (v === lead) continue;
    const c = changes.get(v.id), want = lead.m.lufs - 5; c.gainDb += clamp(want - v.m.lufs, -12, 6);
    if (Math.abs(v.pan ?? 0) < 0.1) { c.pan = 0.35 * side; side = -side; c.why.push(`panned ${c.pan < 0 ? 'left' : 'right'} as a backing part`); }
    c.why.push('set 5 dB under the lead vocal');
  }
  // 2) vocal vs music balance: lead vocal loudness = music bus loudness + profile offset
  const musicDb = sumDb(music.map(t => t.m.lufs));
  if (lead && Number.isFinite(musicDb)) {
    const need = musicDb + P.offset - lead.m.lufs; // > 0: vocal too quiet
    let up = clamp(need, -12, 9), down = 0;
    if (need > 6) { up = 6; down = clamp(need - 6, 0, 12); } // raise vocals at most 6 dB, then turn the music down instead
    for (const v of vocals) changes.get(v.id).gainDb += up;
    for (const t of music) changes.get(t.id).gainDb -= down;
    if (Math.abs(need) >= 0.5) notes.push(`Vocal was ${Math.abs(need).toFixed(1)} dB ${need > 0 ? 'too quiet' : 'too loud'} against the music (target: ${P.offset >= 0 ? '+' : ''}${P.offset} dB, profile ${profileName}).`);
    else notes.push('Vocal and music were already balanced for this profile.');
  }
  // 3) per-track tone, dynamics and peaks
  for (const t of live) {
    const c = changes.get(t.id), b = t.m.bands, has = ty => (t.fxTypes || []).includes(ty);
    if (t.role === 'vocal') {
      const eq = {}; let why = [];
      if (b.low > -14 && !has('highpass')) { eq.hp = 90; why.push('low rumble cut'); }
      if (b.mud > -8) { eq.g4 = -clamp((b.mud + 8) * 0.8 + 1.5, 1.5, 5); eq.q4 = 1.4; why.push('mud cut around 250 Hz'); }
      if (b.harsh > -10) { eq.g8 = -clamp((b.harsh + 10) * 0.6 + 1, 1, 4); why.push('harshness reduced at 4 kHz'); }
      eq.g3 = (eq.g3 || 0) + P.warmth * 1.2; eq.g9 = (eq.g9 || 0) + P.brightness * 1.5; eq.g10 = (eq.g10 || 0) + P.brightness * 1.5;
      if (Object.values(eq).some(v => Math.abs(v) >= 0.3) || eq.hp) c.add.push(['eq10', eq, `Auto-Mix EQ: ${why.concat(P.warmth ? ['warmth'] : [], P.brightness > 0 ? ['air'] : P.brightness < 0 ? ['softer top'] : []).join(', ') || 'tone'}`]);
      if (b.sib > -12 && !has('deesser') && !has('deEsser')) c.add.push(['deesser', { threshold: -30, amount: 8 }, 'Auto-Mix de-esser: strong sibilance measured']);
      if (t.m.crestDb > 15 && !has('compressor') && !has('vocalcomp') && !has('proComp')) {
        const r = clamp((2 + (t.m.crestDb - 15) * 0.25) * P.comp, 1.5, 6);
        c.add.push(['proComp', { threshold: -22, ratio: +r.toFixed(1), attack: 8, release: 140, knee: 8, makeup: +(Math.min(6, (r - 1) * 1.5)).toFixed(1), mix: 1 }, `Auto-Mix compression ${r.toFixed(1)}:1 (crest factor ${t.m.crestDb.toFixed(0)} dB)`]);
      }
    } else {
      const eq = {}; const why = [];
      if (b.low > -3) { eq.g2 = -clamp((b.low + 3) * 0.7 + 1, 1, 4); eq.g1 = eq.g2 / 2; why.push('bass build-up controlled'); }
      if (lead && b.harsh > -14) { eq.g7 = -1.5; eq.f7 = 2500; eq.q7 = 0.9; why.push('room made for the vocal at 2.5 kHz'); }
      eq.g3 = (eq.g3 || 0) + P.warmth * 0.8; eq.g9 = (eq.g9 || 0) + P.brightness * 0.8;
      if (Object.values(eq).some(v => Math.abs(v) >= 0.3)) c.add.push(['eq10', eq, `Auto-Mix EQ: ${why.join(', ') || 'tone'}`]);
    }
    // peaks after the gain change: leave 3 dB headroom per track (the master limiter catches the rest)
    const peakAfter = t.m.truePeakDb + c.gainDb;
    if (peakAfter > -3) { c.add.push(['limiter', { gain: 0, ceiling: -3, release: 80 }, `Auto-Mix peak control (peaks reached ${peakAfter.toFixed(1)} dBTP)`]); }
    c.gainDb = +clamp(c.gainDb, -18, 12).toFixed(1);
  }
  // 4) stereo: Cinematic / wide profiles widen the music a little
  if (P.width > 0) for (const t of music) if (t.m.width < 0.6) changes.get(t.id).add.push(['widener', { width: 1 + P.width, haas: 0 }, 'Auto-Mix width']);
  const master = { enabled: true, preset: P.master, targetLufs: P.target, ceilingDb: -1, intensity: clamp(Math.round(45 * P.comp), 20, 80) };
  return { profile: profileName, offset: P.offset, tracks: [...changes.values()], master, notes, leadId: lead?.id || null };
}

/** apply a plan to a COPY of the project (the caller commits it with undo); track volume is linear (1 = 0 dB) */
export function applyAutoMix(project, plan) {
  const p = structuredClone(project);
  for (const c of plan.tracks) {
    const t = p.tracks.find(x => x.id === c.id); if (!t) continue;
    t.fx = (t.fx || []).filter(f => f.auto !== 'automix'); // a second run replaces the first run's corrections
    t.volume = (t.volume ?? 1) * dbToLin(c.gainDb); t.pan = clamp(c.pan, -1, 1);
    for (const [type, params, why] of c.add) { const f = newFx(type, params); f.auto = 'automix'; f.note = why; t.fx.push(f); }
  }
  fitFaders(p);
  p.mastering = { ...(p.mastering || {}), ...plan.master };
  p.automix = { profile: plan.profile, at: Date.now(), notes: plan.notes };
  return p;
}
/** keep every fader inside its range (0..1.5): when a boost would pass the top, ALL tracks come down together (the
 *  balance is what matters; mastering restores the loudness) */
export const FADER_MAX = 1.5;
export function fitFaders(p) {
  const top = Math.max(0, ...p.tracks.map(t => t.volume ?? 1)), k = top > FADER_MAX ? FADER_MAX / top : 1;
  for (const t of p.tracks) t.volume = +clamp((t.volume ?? 1) * k, 0, FADER_MAX).toFixed(4);
  return k;
}
/** loudness of the vocal relative to the music bus, from measurements (dB) — used by tests and the before/after card */
export function vocalBalance(tracks) {
  const v = tracks.filter(t => t.role === 'vocal' && t.m && !t.m.silent), m = tracks.filter(t => t.role !== 'vocal' && t.m && !t.m.silent);
  if (!v.length || !m.length) return null;
  return Math.max(...v.map(t => t.m.lufs)) - sumDb(m.map(t => t.m.lufs));
}
