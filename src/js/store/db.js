// IndexedDB persistence: projects (JSON), audio (raw Float32 channel data), crash-recovery snapshots.
const DB_NAME = 'lumalab', DB_VERSION = 3; // v2 (1.3.0): + versions (project history) · v3 (1.6.5): + splits (Splitter), takes (recording recovery)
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
      if (!db.objectStoreNames.contains('versions')) db.createObjectStore('versions', { keyPath: 'vid' }).createIndex('project', 'projectId');
      if (!db.objectStoreNames.contains('splits')) db.createObjectStore('splits', { keyPath: 'id' });   // 1.6.5 Splitter: recently imported songs
      if (!db.objectStoreNames.contains('takes')) db.createObjectStore('takes', { keyPath: 'key' });   // 1.6.5 crash-safe recording chunks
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
  /** 1.8.2: record a finished cloud sync on the stored project without touching its edit time or recovery snapshot */
  async setCloudMeta(id, cloud) { await tx('projects', 'readwrite', async s => { const p = await req2p(s.get(id)); if (p) { p.cloud = cloud; s.put(p); } }); },
  async deleteProject(id) { await tx('projects', 'readwrite', s => s.delete(id)); await this.deleteVersions(id); },

  /* ---- version history: snapshots of the project JSON (audio is shared, so versions are small) ---- */
  async listVersions(projectId) {
    const all = await tx('versions', 'readonly', s => req2p(s.index('project').getAll(projectId)));
    return (all || []).sort((a, b) => b.time - a.time);
  },
  getVersion: vid => tx('versions', 'readonly', s => req2p(s.get(vid))),
  async deleteVersions(projectId) { for (const v of await this.listVersions(projectId)) await tx('versions', 'readwrite', s => s.delete(v.vid)); },
  /** add a snapshot when asked explicitly (manual save, before a restore) or when the newest is older than `minGapMs`; keeps `keep` */
  async addVersion(p, reason = 'auto', { minGapMs = 5 * 60000, keep = 30 } = {}) {
    const list = await this.listVersions(p.id);
    if (reason === 'auto' && list[0] && Date.now() - list[0].time < minGapMs) return null;
    p = structuredClone(p);
    const same = (a, b) => JSON.stringify({ ...a, updated: 0 }) === JSON.stringify({ ...b, updated: 0 });
    if (list[0] && same(list[0].project, p)) { // nothing changed: a named checkpoint (e.g. "before Auto-Mix") labels the unnamed autosave of that same state
      if (reason === 'auto' || list[0].reason !== 'auto') return null;
      const v = { ...list[0], reason }; await tx('versions', 'readwrite', s => s.put(v)); return v;
    }
    const v = { vid: `${p.id}:${Date.now()}`, projectId: p.id, time: Date.now(), reason, name: p.name, tracks: p.tracks.length, clips: p.clips.length, project: p };
    await tx('versions', 'readwrite', s => s.put(v));
    for (const old of list.slice(keep - 1)) await tx('versions', 'readwrite', s => s.delete(old.vid));
    return v;
  },
  allVersions: () => tx('versions', 'readonly', s => req2p(s.getAll())),

  /** audio record: {id, name, sampleRate, length, channels: ArrayBuffer[]} */
  putAudio: rec => tx('audio', 'readwrite', s => s.put(rec)),
  getAudio: id => tx('audio', 'readonly', s => req2p(s.get(id))),
  deleteAudio: id => tx('audio', 'readwrite', s => s.delete(id)),
  allAudioIds: () => tx('audio', 'readonly', s => req2p(s.getAllKeys())),

  saveRecovery: p => tx('recovery', 'readwrite', s => s.put({ id: p.id, time: Date.now(), project: structuredClone(p) })),
  getRecovery: id => tx('recovery', 'readonly', s => req2p(s.get(id))),
  listRecovery: () => tx('recovery', 'readonly', s => req2p(s.getAll())),
  clearRecovery: id => tx('recovery', 'readwrite', s => s.delete(id)),

  /* ---- 1.6.5 Splitter: {id, name, created, duration, sampleRate, method, analysis, audio: {vocals, others}} ---- */
  async listSplits() { return ((await tx('splits', 'readonly', s => req2p(s.getAll()))) || []).sort((a, b) => b.created - a.created); },
  saveSplit: rec => tx('splits', 'readwrite', s => s.put(rec)),
  deleteSplitRecord: id => tx('splits', 'readwrite', s => s.delete(id)),

  /* ---- 1.6.5 recording recovery: captured audio is written here in chunks while recording ---- */
  putTakeChunk: rec => tx('takes', 'readwrite', s => s.put(rec)),
  listTakeChunks: () => tx('takes', 'readonly', s => req2p(s.getAll())),
  async clearTake(takeId) { const all = (await this.listTakeChunks()) || []; for (const r of all) if (r.take === takeId) await tx('takes', 'readwrite', s => s.delete(r.key)); },

  /** delete audio no project (or Splitter item) references any more */
  async garbageCollect() {
    const projects = await this.listProjects(), rec = await this.listRecovery(), vers = await this.allVersions();
    const used = new Set();
    for (const sp of await this.listSplits()) for (const id of Object.values(sp.audio || {})) used.add(id);
    for (const p of [...projects, ...rec.map(r => r.project), ...vers.map(v => v.project)]) { for (const c of p.clips) if (c.audioId) used.add(c.audioId); for (const t of p.tracks || []) if (t.frozen?.audioId) used.add(t.frozen.audioId); }
    for (const id of await this.allAudioIds()) if (!used.has(id)) await this.deleteAudio(id);
  },

  async estimate() { try { return await navigator.storage.estimate(); } catch { return null; } },
  async persist() { try { return await navigator.storage.persist(); } catch { return false; } },
};

/** AudioBuffer|{sampleRate, channels} -> stored record */
export function audioRecord(id, name, sampleRate, channels) {
  return { id, name, sampleRate, length: channels[0].length, channels: channels.map(c => (c.byteOffset === 0 && c.buffer.byteLength === c.length * 4 ? c.buffer : c.slice().buffer)) };
}
