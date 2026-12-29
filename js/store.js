// Notes stay on this device: recordings and text in IndexedDB, settings in localStorage.

import { matchLanguage, same } from './languages.js';

let opening;
function db() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('fala', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('notes', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

async function run(mode, work) {
  const store = (await db()).transaction('notes', mode).objectStore('notes');
  const req = work(store);
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Safari won't store Blobs in private windows, so recordings go in as raw bytes.
async function pack(track) {
  if (!track) return track;
  const { blob, ...rest } = track;
  return { ...rest, mime: blob.type, bytes: await blob.arrayBuffer() };
}
function unpack(track) {
  if (!track) return track;
  const { bytes, mime, ...rest } = track;
  return { ...rest, blob: new Blob([bytes], { type: mime }) };
}

export async function saveNote(note) {
  const packed = { ...note, original: await pack(note.original), voice: await pack(note.voice) };
  return run('readwrite', (s) => s.put(packed));
}
export const deleteNote = (id) => run('readwrite', (s) => s.delete(id));
export const clearNotes = () => run('readwrite', (s) => s.clear());
export async function loadNotes() {
  const rows = await run('readonly', (s) => s.getAll());
  return rows
    .map((n) => ({ ...n, original: unpack(n.original), voice: unpack(n.voice) }))
    .sort((a, b) => a.at - b.at);
}

const spoken = matchLanguage(navigator.language) ?? 'en';
const DEFAULTS = {
  key: '',
  mine: spoken,
  theirs: same(spoken, 'pt') ? 'en' : 'pt-BR',
  voiceIn: 'own',
  voiceOut: 'own',
  autoplay: true,
  aloud: true,
  look: 'auto',
  waves: 'green',
  source: 'system',
  pillMode: 'read',
  takeOver: true,
};

// Undefined means "sound like the person speaking".
export const fixedVoice = (which) => (settings[which] === 'own' ? undefined : settings[which]);

export const settings = new Proxy({}, {
  get(_, name) {
    const raw = localStorage.getItem(`fala.${name}`);
    return raw === null ? DEFAULTS[name] : JSON.parse(raw);
  },
  set(_, name, value) {
    localStorage.setItem(`fala.${name}`, JSON.stringify(value));
    return true;
  },
});
