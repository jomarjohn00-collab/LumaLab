// Bridge to the Android shell (Capacitor). Everything here degrades to web APIs in a normal browser.
const C = () => window.Capacitor;
export const isNative = () => !!C()?.isNativePlatform?.();
const plugin = name => (isNative() ? C().Plugins?.[name] || null : null);
export const LumaAudio = () => plugin('LumaAudio');

/** Android: native input list from AudioManager.getDevices(GET_DEVICES_INPUTS) (flags USB). Web: [] */
export async function nativeInputs() {
  const p = LumaAudio(); if (!p) return [];
  try { return (await p.listInputs()).devices || []; } catch { return []; }
}

export async function nativeAudioInfo() {
  const p = LumaAudio(); if (!p) return null;
  try { return await p.getAudioInfo(); } catch { return null; }
}

/** microphone permission state: 'granted' | 'denied' | 'prompt' | 'unknown' */
export async function micPermission() {
  const p = LumaAudio();
  if (p) { try { return (await p.checkMicrophone()).microphone; } catch { /* fall through */ } }
  try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch { return 'unknown'; }
}

/** Android: runtime RECORD_AUDIO request (the app shows its own explanation first). Web: getUserMedia prompts. */
export async function requestMic() {
  const p = LumaAudio();
  if (p) { try { return (await p.requestMicrophone()).microphone; } catch { return 'denied'; } }
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); return 'granted'; } catch { return 'denied'; }
}

/** 1.8.3 moderation: the phone's hashed hardware id (SHA-256 of ANDROID_ID + app salt, made natively) — null on the web / old APKs */
export async function nativeDeviceId() {
  const p = LumaAudio(); if (!p?.getDeviceId) return null;
  try { const r = await p.getDeviceId(); return /^[0-9a-f]{64}$/.test(r?.id || '') ? r.id : null; } catch { return null; }
}

export async function openAppSettings() { const p = LumaAudio(); if (p) { try { await p.openAppSettings(); return true; } catch { /* */ } } return false; }

/** subscribe to native device connect/disconnect; returns unsubscribe */
export function onNativeInputsChanged(cb) {
  const p = LumaAudio(); if (!p) return () => { };
  let h = null;
  Promise.resolve(p.addListener('inputsChanged', cb)).then(x => (h = x)).catch(() => { });
  return () => h?.remove?.();
}

const blobToBase64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });

/**
 * Save/share an exported file. Android: writes to the app cache and opens the system share sheet.
 * Web: Web Share (files) when available, else a normal download.
 */
export async function shareOrDownload(blob, filename, { preferShare = false } = {}) {
  if (isNative()) {
    const FS = plugin('Filesystem'), Share = plugin('Share');
    if (FS && Share) {
      const data = await blobToBase64(blob);
      const res = await FS.writeFile({ path: `exports/${filename}`, data, directory: 'CACHE', recursive: true });
      await Share.share({ title: filename, text: 'Made with LumaLab', files: [res.uri], dialogTitle: 'Share or save your track' });
      return 'shared';
    }
  }
  const file = new File([blob], filename, { type: blob.type });
  if (preferShare && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename, text: 'Made with LumaLab' }); return 'shared'; } catch (e) { if (e?.name === 'AbortError') return 'cancelled'; }
  }
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return 'downloaded';
}

export const canWebShareFiles = () => { try { return !!navigator.canShare?.({ files: [new File([''], 'x.wav', { type: 'audio/wav' })] }); } catch { return false; } };

/**
 * Android: keep playback on Bluetooth earbuds while recording. getUserMedia puts Android in "call" mode, which
 * silences or reroutes A2DP output; "media" switches back to normal media mode (record from the phone / USB mic),
 * "bluetoothMic" keeps the headset's own microphone (call quality). Applied a few times because the WebView changes
 * the mode asynchronously after the microphone opens. No-op on the web.
 */
export async function setRecordRoute(route = 'media') {
  const p = LumaAudio(); if (!p?.setRecordRoute) return null;
  let last = null;
  for (const wait of [0, 250, 900, 2000]) {
    if (wait) await new Promise(r => setTimeout(r, wait));
    try { last = await p.setRecordRoute({ route }); } catch { /* older app build */ return null; }
  }
  return last;
}
export async function bluetoothOutput() { const p = LumaAudio(); if (!p?.getOutputRoute) return false; try { return !!(await p.getOutputRoute()).bluetoothOutput; } catch { return false; } }

/** 1.6.9 Android: keep the screen on + sustained performance mode while the studio plays or records (no-op on the web) */
// 1.7.6: also starts / stops the Android foreground service (mediaPlayback, + microphone while recording), so a take or
// playback keeps going with the screen off
let audioActive = null;
export async function setAudioActive(on, { recording = false } = {}) {
  on = !!on; const key = on ? (recording ? 'rec' : 'play') : 'off'; if (key === audioActive) return; audioActive = key;
  const p = LumaAudio(); if (!p?.setAudioActive) return;
  try { await p.setAudioActive({ active: on, recording: !!recording }); } catch { /* older shell */ }
}

/**
 * 1.7.3 Android notification for in-app events (badge offers, badge decisions) while the app is running.
 * Uses @capacitor/local-notifications; asks for the Android 13+ notification permission once. No-op on the web.
 */
let notifPerm = null, notifTap = false;
export async function notifyLocal({ title, body, extra = {} }) {
  const LN = isNative() ? C().Plugins?.LocalNotifications : null; if (!LN) return false;
  try {
    if (notifPerm == null) { let p = await LN.checkPermissions(); if (p.display === 'prompt' || p.display === 'prompt-with-rationale') p = await LN.requestPermissions(); notifPerm = p.display === 'granted'; }
    if (!notifPerm) return false;
    if (!notifTap) { notifTap = true; LN.addListener?.('localNotificationActionPerformed', a => { if (a?.notification?.extra?.open === 'badges') import('../ui/badges.js').then(m => m.openBadges({ tab: 'mine' })); }); }
    await LN.schedule({ notifications: [{ id: Math.floor(Date.now() % 2000000000), title: String(title).slice(0, 80), body: String(body).slice(0, 200), extra }] });
    return true;
  } catch { return false; }
}
