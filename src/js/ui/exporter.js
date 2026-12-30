// Export sheet: master mix or individual tracks, WAV 16/24/32-bit or MP3, 44.1/48 kHz, optional mastering, share.
import { $, $$, esc, icon, sheet, toast } from './dom.js';
import { app, track } from '../state.js';
import { renderForExport, encode } from '../audio/render.js';
import { shareOrDownload, isNative, canWebShareFiles } from '../audio/native.js';

const safe = s => String(s).replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'LumaLab';

export function openExportSheet() {
  const p = app.project, st = app.settings;
  const s = sheet(`<form class="dlg export">
    <label class="ctl"><span>What</span><select class="field" name="what"><option value="mix">Full mix (master)</option><option value="stems">Every track separately (stems)</option></select></label>
    <div class="two">
      <label class="ctl"><span>Format</span><select class="field" name="format"><option value="wav" ${st.exportFormat === 'wav' ? 'selected' : ''}>WAV</option><option value="mp3" ${st.exportFormat === 'mp3' ? 'selected' : ''}>MP3</option><option value="flac" ${st.exportFormat === 'flac' ? 'selected' : ''}>FLAC (lossless)</option></select></label>
      <label class="ctl"><span>Sample rate</span><select class="field" name="rate"><option value="44100" ${st.exportRate === 44100 ? 'selected' : ''}>44.1 kHz</option><option value="48000" ${st.exportRate === 48000 ? 'selected' : ''}>48 kHz</option><option value="96000" ${st.exportRate === 96000 ? 'selected' : ''}>96 kHz (WAV/FLAC)</option></select></label>
    </div>
    <div class="two">
      <label class="ctl" data-wav><span>Bit depth</span><select class="field" name="bits"><option value="16" ${st.bitDepth === 16 ? 'selected' : ''}>16-bit (dithered)</option><option value="24" ${st.bitDepth === 24 ? 'selected' : ''}>24-bit</option><option value="32" ${st.bitDepth === 32 ? 'selected' : ''}>32-bit float</option></select></label>
      <label class="ctl" data-mp3><span>MP3 bitrate</span><select class="field" name="kbps">${[128, 192, 256, 320].map(k => `<option ${st.mp3kbps === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
    </div>
    <label class="ctl"><span>Channels</span><select class="field" name="channels"><option value="stereo" ${st.exportChannels !== 'mono' ? 'selected' : ''}>Stereo</option><option value="mono" ${st.exportChannels === 'mono' ? 'selected' : ''}>Mono (downmix)</option></select></label>
    <label class="switch" data-mix><input type="checkbox" role="switch" name="master" ${p.mastering.enabled ? 'checked' : ''}><span></span>Apply mastering (${esc(p.mastering.preset)} · ${p.mastering.intensity}, ${p.mastering.targetLufs} LUFS)</label>
    <p class="small muted">FLAC is lossless and about half the size of WAV. AAC/M4A export isn't offered: browsers and Android WebView have no built-in AAC encoder. ${isNative() ? 'Files open in the Android share sheet — save to Files, Drive or send them anywhere.' : canWebShareFiles() ? 'Your browser can share files directly.' : 'Files download to your device.'}</p>
    <div class="progress" hidden><i></i><span></span></div>
    <div class="row-end"><button type="button" class="btn ghost" data-c>Cancel</button><button class="btn primary" data-go>${icon('share')} Export</button></div>
  </form>`, { title: 'Export & share' });
  const f = $('form', s.body);
  const sync = () => { const fm = f.format.value; if (fm === 'mp3' && +f.rate.value > 48000) f.rate.value = '48000'; $$('option[value="96000"]', f).forEach(o => (o.disabled = fm === 'mp3')); $('[data-wav]', f).hidden = fm === 'mp3'; $$('[name=bits] option[value="32"]', f).forEach(o => { o.disabled = fm === 'flac'; if (fm === 'flac' && f.bits.value === '32') f.bits.value = '24'; }); $('[data-mp3]', f).hidden = fm !== 'mp3'; $('[data-mix]', f).hidden = f.what.value !== 'mix'; };
  f.onchange = sync; sync();
  $('[data-c]', f).onclick = () => s.close();
  f.onsubmit = async e => {
    e.preventDefault();
    const opts = { format: f.format.value, sampleRate: +f.rate.value, bitDepth: +f.bits.value, kbps: +f.kbps.value, master: f.master.checked, channels: f.channels.value };
    app.saveSettings({ exportFormat: opts.format, exportRate: opts.sampleRate, bitDepth: opts.bitDepth, mp3kbps: opts.kbps, exportChannels: opts.channels });
    const prog = $('.progress', f), bar = $('i', prog), label = $('span', prog), go = $('[data-go]', f);
    prog.hidden = false; go.disabled = true;
    const step = (t, x) => { label.textContent = t; bar.style.width = Math.round(x * 100) + '%'; };
    try {
      if (f.what.value === 'mix') {
        step('Rendering mix…', 0.1);
        const buf = await renderForExport(p, { sampleRate: opts.sampleRate, withMastering: opts.master });
        const label = { mp3: 'Encoding MP3…', flac: 'Encoding FLAC…', wav: 'Writing WAV…' }[opts.format];
        step(label, 0.6);
        const blob = await encode(buf, opts, x => step(label, 0.6 + x * 0.35));
        step('Done', 1);
        const name = `${safe(p.name)}${opts.master ? '_mastered' : ''}.${opts.format}`;
        const how = await shareOrDownload(blob, name, { preferShare: true });
        toast(how === 'downloaded' ? `Saved ${name}` : how === 'shared' ? 'Shared' : 'Export ready');
      } else {
        const tracks = p.tracks.filter(t => p.clips.some(c => c.trackId === t.id));
        for (let i = 0; i < tracks.length; i++) {
          step(`Rendering ${tracks[i].name} (${i + 1}/${tracks.length})…`, i / tracks.length);
          const buf = await renderForExport(p, { sampleRate: opts.sampleRate, trackIds: [tracks[i].id] });
          const blob = await encode(buf, opts, x => step(`Encoding ${tracks[i].name} (${i + 1}/${tracks.length})…`, (i + 0.5 + x * 0.5) / tracks.length));
          await shareOrDownload(blob, `${safe(p.name)}_${String(i + 1).padStart(2, '0')}_${safe(tracks[i].name)}.${opts.format}`);
        }
        step('Done', 1); toast(`Exported ${tracks.length} stem${tracks.length === 1 ? '' : 's'}`);
      }
      setTimeout(() => s.close(), 600);
    } catch (err) { console.error(err); toast(err.message || 'Export failed'); prog.hidden = true; go.disabled = false; }
  };
}

export async function exportTrack(trackId, { format = 'wav' } = {}) {
  const t = track(trackId), p = app.project, st = app.settings;
  try {
    toast(`Rendering ${t.name}…`);
    const buf = await renderForExport(p, { sampleRate: st.exportRate, trackIds: [trackId] });
    const blob = await encode(buf, { format, bitDepth: st.bitDepth, kbps: st.mp3Kbps || 192 }); // 1.7.7: MP3 from the track menu too
    const how = await shareOrDownload(blob, `${safe(p.name)}_${safe(t.name)}.${format === 'mp3' ? 'mp3' : 'wav'}`, { preferShare: true });
    toast(how === 'downloaded' ? 'Track exported' : 'Ready');
  } catch (err) { toast(err.message || 'Export failed'); }
}
