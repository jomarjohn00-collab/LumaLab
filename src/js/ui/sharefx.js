// 1.8.5 Share FX presets: the share sheet (copy link / code, system share, Send to @username, list in Browse), the
// import preview (from a link, a code or a notification — nothing is saved until "Save to My Presets"), and Browse
// shared presets. Only FX preset settings ever leave the device (model/shared-fx.js validates every payload).
// Works without the 1.8.5 SQL: the self-contained LL1. code needs no server; links / send / browse say what's missing.
import { $, esc, icon, toast, sheet, prompt } from './dom.js';
import { app } from '../state.js';
import { listPresets, savePreset, presetImage } from '../model/fx-presets.js';
import { presetToShare, shareToPreset, shareSummary, encodeShareCode, decodeShareCode, parseShareInput, validateSharedPreset, shareWebUrl, shareAppUrl, ShareError } from '../model/shared-fx.js';

const PUBLIC_URL = 'https://jomarjohn00-collab.github.io/LumaLab/';
const webBase = () => (window.Capacitor?.isNativePlatform?.() || !/^https?:/.test(location.protocol) ? PUBLIC_URL : location.origin + location.pathname);
const NO_SQL = 'Preset links need the 1.8.5 server update (ask the admin to run the 1.8.5 SQL). The share code still works.';
const missingFn = e => /PGRST202|42883|could not find the function|does not exist|schema cache/i.test(`${e?.code || ''} ${e?.message || ''}`);
const errText = e => (missingFn(e) ? NO_SQL : e instanceof ShareError ? e.message : e?.message || 'Something went wrong');

async function cloud({ needUser = true } = {}) {
  const C = await import('../cloud.js'); if (!C.cloudConfigured) return null;
  const user = await C.auth.user().catch(() => null); if (needUser && !user) return null;
  return { c: await C.client(), user };
}
async function rpc(name, args, opts) {
  const k = await cloud(opts); if (!k) { const e = new Error('Sign in to use preset links'); e.code = 'signin'; throw e; }
  const { data, error } = await k.c.rpc(name, args); if (error) { const e = new Error(error.message); e.code = error.code; throw e; } return data;
}
async function copy(text, what = 'Copied') { try { await navigator.clipboard.writeText(text); toast(what); } catch { await prompt('Copy', text, { ok: 'Done' }); } }
async function systemShare(title, text, url) {
  try { const S = window.Capacitor?.Plugins?.Share; if (S?.share) return await S.share({ title, text, url, dialogTitle: 'Share preset' }); if (navigator.share) return await navigator.share({ title, text, url }); } catch (e) { if (e?.name === 'AbortError' || /cancel/i.test(e?.message || '')) return; }
  return copy(url || text, 'Link copied');
}
const creatorName = () => String(app.settings.displayName || app.settings.username || '').slice(0, 40);

/** Share one My Presets entry */
export async function openShareSheet(u) {
  let payload; try { payload = presetToShare(u, creatorName()); } catch (e) { return toast(errText(e)); }
  const code = await encodeShareCode(payload).catch(() => '');
  const s = sheet(`<div class="dlg sfx"><div class="sfx-item"><span class="sfx-art" style="--a:${esc(payload.color || '#7C6CFF')}">${presetImage(u) ? `<img src="${esc(presetImage(u))}" alt="" style="width:100%;height:100%;object-fit:cover">` : ''}</span><div class="sfx-meta"><b>${esc(payload.name)}</b><small>${esc(shareSummary(payload))}</small></div></div>
      <p class="small muted">Shares only this preset’s effect settings — never your audio, tracks or projects.</p>
      <div class="row-gap"><button class="btn primary sm" data-sshare>${icon('share')} Share</button><button class="btn ghost sm" data-slink disabled>${icon('copy')} Copy link</button><button class="btn ghost sm" data-scode ${code ? '' : 'disabled'}>${icon('copy')} Copy code</button></div>
      <label class="ctl"><span>Send to</span><div class="row-gap"><input class="field" data-suser placeholder="@username" autocomplete="off" autocapitalize="off"><button class="btn ghost sm" data-ssend>Send</button></div></label>
      <label class="check"><input type="checkbox" data-spub> Also list it in Browse shared presets</label>
      <textarea class="field sfx-code" data-scodebox readonly aria-label="Share code">${esc(code)}</textarea><p class="sfx-err" data-serr hidden></p></div>`, { title: 'Share preset', cls: 'compact' });
  let id = null, pubId = null;
  const err = m => { const x = $('[data-serr]', s.body); x.hidden = !m; x.textContent = m || ''; };
  const ensureId = async (pub = false) => {
    if (pub ? pubId : id) return pub ? pubId : id;
    const nid = await rpc('share_fx_preset', { p_payload: { ...payload, art: undefined }, p_art: payload.art || null, p_public: pub });
    if (pub) pubId = nid; else id = nid; return nid;
  };
  const links = () => ({ web: id ? shareWebUrl(webBase(), { id }) : code ? shareWebUrl(webBase(), { code }) : '', app: id ? shareAppUrl({ id }) : shareAppUrl({ code }) });
  ensureId().then(() => { $('[data-slink]', s.body).disabled = false; }).catch(e => { if (code) $('[data-slink]', s.body).disabled = false; if (e.code !== 'signin') err(errText(e)); });
  s.body.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    try {
      if (b.dataset.scode !== undefined) return copy(code, 'Code copied');
      if (b.dataset.slink !== undefined) return copy(links().web, 'Link copied');
      if (b.dataset.sshare !== undefined) { const l = links(); return systemShare(payload.name, `“${payload.name}” — an FX preset for LumaLab. Open: ${l.web}${id ? '' : `\nOr paste this code in LumaLab: ${code}`}`, l.web); }
      if (b.dataset.ssend !== undefined) {
        const who = $('[data-suser]', s.body).value.trim().replace(/^@/, ''); if (!who) return err('Type a @username');
        b.disabled = true; const r = await rpc('send_fx_to_username', { p_id: await ensureId($('[data-spub]', s.body).checked), p_username: who });
        err(''); toast(r === 'already_sent' ? `Already sent to @${who}` : `Sent to @${who}`); $('[data-suser]', s.body).value = ''; b.disabled = false; return;
      }
    } catch (x) { b.disabled = false; err(x.code === 'signin' ? 'Sign in to send presets to people — the code works without an account.' : errText(x)); }
  });
  $('[data-spub]', s.body).onchange = async ev => { if (!ev.target.checked) return; try { await ensureId(true); toast('Listed in Browse shared presets'); } catch (x) { ev.target.checked = false; err(errText(x)); } };
  return s;
}

/** resolve a link / code / id to a validated payload (+ server meta) */
export async function resolveShared(input) {
  const r = typeof input === 'string' ? parseShareInput(input) : input; if (!r) throw new ShareError('That isn’t a LumaLab preset link or code');
  if (r.code) return { payload: await decodeShareCode(r.code) };
  const row = await rpc('get_shared_fx', { p_id: r.id }, { needUser: false });
  if (!row) throw new ShareError('This preset isn’t available any more');
  return { id: row.id, username: row.username, payload: validateSharedPreset({ ...row.payload, art: row.art || '' }) };
}
const uniqueName = (n, list) => { let x = n, i = 2; while (list.some(u => u.name.toLowerCase() === x.toLowerCase())) x = `${n.slice(0, 34)} (${i++})`; return x; };

/** preview → Save to My Presets (nothing is saved or applied before the tap) */
export async function openImport(input) {
  let res; try { res = await resolveShared(input); } catch (e) { return toast(errText(e)); }
  const p = res.payload, by = res.username ? `@${res.username}` : p.creator;
  const s = sheet(`<div class="dlg sfx"><div class="sfx-item"><span class="sfx-art" style="--a:${esc(p.color || '#7C6CFF')}">${p.art ? `<img src="${esc(p.art)}" alt="" style="width:100%;height:100%;object-fit:cover">` : ''}</span><div class="sfx-meta"><b>${esc(p.name)}</b><small>${by ? `by ${esc(by)}` : 'Shared preset'}</small></div></div>
      <p class="small">${p.chain.length} effect${p.chain.length === 1 ? '' : 's'}: ${esc(shareSummary(p))} · Blend ${Math.round(p.blend * 100)} %</p>
      <p class="small muted">Only effect settings — this adds a preset to My Presets, nothing else.</p>
      <div class="row-end"><button class="btn ghost" data-icancel>Cancel</button><button class="btn primary" data-isave>${icon('check')} Save to My Presets</button></div></div>`, { title: 'Import preset', cls: 'compact' });
  s.body.addEventListener('click', e => {
    if (e.target.closest('[data-icancel]')) return s.close();
    if (!e.target.closest('[data-isave]')) return;
    const cur = listPresets(app.settings.userPresets || []), f = shareToPreset(p); f.name = uniqueName(f.name, cur); if (res.username) f.desc = `Shared by @${res.username}`;
    app.saveSettings({ userPresets: savePreset(cur, f) }); s.close(); toast(`Saved “${f.name}” to My Presets`);
    import('./presets.js').then(m => m.cloudSyncPresets()).catch(() => { });
  });
  return s;
}

/** paste a link or code */
export async function importFromPaste() {
  let clip = ''; try { clip = await navigator.clipboard.readText(); } catch { }
  const v = await prompt('Import preset', parseShareInput(clip) ? clip : '', { placeholder: 'Paste a preset link or LL1. code', ok: 'Preview' });
  if (v) return openImport(v);
}

/** Browse shared presets: Public · Mine */
export async function openBrowse() {
  const s = sheet(`<div class="sfx"><div class="sfx-tabs"><button class="on" data-btab="public">Public</button><button data-btab="mine">Shared by me</button><button data-bpaste>${icon('plus')} Paste link or code</button></div><div class="sfx-list" data-blist><p class="muted small">Loading…</p></div></div>`, { title: 'Shared presets', full: true });
  let tab = 'public';
  const load = async () => {
    const box = $('[data-blist]', s.body); box.innerHTML = '<p class="muted small">Loading…</p>';
    try {
      const rows = (await rpc(tab === 'public' ? 'list_public_shared_fx' : 'list_my_shared_fx', tab === 'public' ? { p_limit: 60 } : {}, { needUser: tab === 'mine' })) || [];
      box.innerHTML = rows.length ? rows.map(r => { let sum = ''; try { sum = shareSummary(validateSharedPreset(r.payload)); } catch { return ''; } return `<div class="sfx-item"><span class="sfx-art"></span><div class="sfx-meta"><b>${esc(r.name)}</b><small>${r.username ? '@' + esc(r.username) + ' · ' : ''}${esc(sum)}</small></div>
        <button class="btn ghost sm" data-bimp="${esc(r.id)}">Import</button>${tab === 'mine' ? `<button class="icon-btn sm" data-bdel="${esc(r.id)}" aria-label="Stop sharing">${icon('trash')}</button>` : ''}</div>`; }).join('')
        : `<p class="muted small pad">${tab === 'public' ? 'No public presets yet. Share one of yours and tick “Also list it”.' : 'Presets you share show up here.'}</p>`;
    } catch (e) { box.innerHTML = `<p class="sfx-err">${esc(e.code === 'signin' ? 'Sign in to see presets you shared.' : errText(e))}</p>`; }
  };
  s.body.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.btab) { tab = b.dataset.btab; s.body.querySelectorAll('[data-btab]').forEach(x => x.classList.toggle('on', x === b)); return load(); }
    if (b.dataset.bpaste !== undefined) return importFromPaste();
    if (b.dataset.bimp) return openImport({ id: b.dataset.bimp });
    if (b.dataset.bdel) { try { await rpc('delete_shared_fx', { p_id: b.dataset.bdel }); toast('Stopped sharing — the link no longer opens'); load(); } catch (x) { toast(errText(x)); } }
  });
  load();
  return s;
}
