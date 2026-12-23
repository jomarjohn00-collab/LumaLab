// IndexedDB persistence: projects (JSON), audio (raw Float32 channel data), crash-recovery snapshots.
const DB_NAME = 'lumalab', DB_VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('recovery')) db.createObjectStore('recovery', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(storeName, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode), s = t.objectStore(storeName);
    let result;
    Promise.resolve(fn(s)).then(r => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaction aborted'));
  });
}
const req2p = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const store = {
  async listProjects() {
    const all = await tx('projects', 'readonly', s => req2p(s.getAll()));
    return (all || []).sort((a, b) => b.updated - a.updated);
  },
  getProject: id => tx('projects', 'readonly', s => req2p(s.get(id))),
  async saveProject(p) { p.updated = Date.now(); await tx('projects', 'readwrite', s => s.put(structuredClone(p))); await this.clearRecovery(p.id); return p; },
  deleteProject: id => tx('projects', 'readwrite', s => s.delete(id)),

  /** audio record: {id, name, sampleRate, length, channels: ArrayBuffer[]} */
  putAudio: rec => tx('audio', 'readwrite', s => s.put(rec)),
  getAudio: id => tx('audio', 'readonly', s => req2p(s.get(id))),
  deleteAudio: id => tx('audio', 'readwrite', s => s.delete(id)),
  allAudioIds: () => tx('audio', 'readonly', s => req2p(s.getAllKeys())),

  saveRecovery: p => tx('recovery', 'readwrite', s => s.put({ id: p.id, time: Date.now(), project: structuredClone(p) })),
  getRecovery: id => tx('recovery', 'readonly', s => req2p(s.get(id))),
  listRecovery: () => tx('recovery', 'readonly', s => req2p(s.getAll())),
  clearRecovery: id => tx('recovery', 'readwrite', s => s.delete(id)),

  /** delete audio no project references any more */
  async garbageCollect() {
    const projects = await this.listProjects(), rec = await this.listRecovery();
    const used = new Set();
    for (const p of [...projects, ...rec.map(r => r.project)]) for (const c of p.clips) if (c.audioId) used.add(c.audioId);
    for (const id of await this.allAudioIds()) if (!used.has(id)) await this.deleteAudio(id);
  },

  async estimate() { try { return await navigator.storage.estimate(); } catch { return null; } },
  async persist() { try { return await navigator.storage.persist(); } catch { return false; } },
};

/** AudioBuffer|{sampleRate, channels} -> stored record */
export function audioRecord(id, name, sampleRate, channels) {
  return { id, name, sampleRate, length: channels[0].length, channels: channels.map(c => (c.byteOffset === 0 && c.buffer.byteLength === c.length * 4 ? c.buffer : c.slice().buffer)) };
}
