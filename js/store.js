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

export const saveNote = (note) => run('readwrite', (s) => s.put(note));
export const deleteNote = (id) => run('readwrite', (s) => s.delete(id));
export const clearNotes = () => run('readwrite', (s) => s.clear());
export const loadNotes = async () => (await run('readonly', (s) => s.getAll())).sort((a, b) => a.at - b.at);

const spoken = matchLanguage(navigator.language) ?? 'en';
const DEFAULTS = {
  key: '',
  mine: spoken,
  theirs: same(spoken, 'pt') ? 'en' : 'pt-BR',
  voiceIn: 'Orus',
  voiceOut: 'Puck',
  autoplay: true,
  ownVoice: false,
  aloud: true,
};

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
