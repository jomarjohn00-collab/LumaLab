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
