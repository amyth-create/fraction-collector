// Storage on the device.
//   IndexedDB "paper-notes": papers (one record per PDF, with its annotations)
//                            files  (the PDF itself, so a paper reopens with one tap)
//   localStorage:            colour meanings and small preferences
//
// The Android app will replace this file with a bridge to Kotlin; nothing else
// in the web app touches IndexedDB or localStorage.

// The app's first name. Kept so papers saved before the rename still open.
const DB_NAME = 'paper-notes';
const DB_VERSION = 1;

/** The fixed palette. A data type is a colour plus the name the user gives it. */
export const PALETTE = [
  { key: 'yellow', name: 'Yellow', hex: '#f5c400' },
  { key: 'green',  name: 'Green',  hex: '#34b556' },
  { key: 'red',    name: 'Red',    hex: '#ef4b3f' },
  { key: 'blue',   name: 'Blue',   hex: '#2f86f6' },
  { key: 'purple', name: 'Purple', hex: '#9b5de5' },
  { key: 'orange', name: 'Orange', hex: '#f58a1f' },
  { key: 'teal',   name: 'Teal',   hex: '#12b5a6' },
  { key: 'pink',   name: 'Pink',   hex: '#ec5fa4' },
];

const DEFAULT_TYPES = {
  yellow: { label: 'Study notes', on: true },
  green:  { label: 'Important point', on: true },
  red:    { label: 'To dive into', on: true },
  blue:   { label: 'For reference', on: true },
  purple: { label: 'Definition', on: false },
  orange: { label: 'Data', on: false },
  teal:   { label: 'Background', on: false },
  pink:   { label: 'Quote', on: false },
};

export function defaultTypes() {
  return structuredClone(DEFAULT_TYPES);
}

// ------------------------------------------------------------ preferences

function readPref(key, fallback) {
  try {
    const raw = localStorage.getItem('pn:' + key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writePref(key, value) {
  try {
    localStorage.setItem('pn:' + key, JSON.stringify(value));
  } catch { /* storage may be unavailable; the app still works for this session */ }
}

export const prefs = { get: readPref, set: writePref };

export function loadTypes() {
  const saved = readPref('types', null);
  const types = defaultTypes();
  if (saved && typeof saved === 'object') {
    for (const { key } of PALETTE) {
      const s = saved[key];
      if (s && typeof s.label === 'string') types[key] = { label: s.label, on: !!s.on };
    }
  }
  return types;
}

export function saveTypes(types) {
  writePref('types', types);
}

// ------------------------------------------------------------ database

let dbPromise = null;
const memory = { papers: new Map(), files: new Map() };   // used when IndexedDB is unavailable
export let persistent = true;

function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('papers')) db.createObjectStore('papers', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(err => {
    console.warn('IndexedDB unavailable, notes last for this session only', err);
    persistent = false;
    return null;
  });
  return dbPromise;
}

async function run(storeName, mode, action) {
  const db = await openDb();
  if (!db) return action(null)?.result;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = action(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const store = {
  /** All papers, most recently opened first. */
  async listPapers() {
    const all = await run('papers', 'readonly', s => (s ? s.getAll() : { result: [...memory.papers.values()] }));
    return (all ?? []).sort((a, b) => (b.opened ?? '').localeCompare(a.opened ?? ''));
  },
  getPaper(id) {
    return run('papers', 'readonly', s => (s ? s.get(id) : { result: memory.papers.get(id) }));
  },
  putPaper(paper) {
    return run('papers', 'readwrite', s => (s ? s.put(paper) : void memory.papers.set(paper.id, structuredClone(paper))));
  },
  async deletePaper(id) {
    await run('papers', 'readwrite', s => (s ? s.delete(id) : void memory.papers.delete(id)));
    await run('files', 'readwrite', s => (s ? s.delete(id) : void memory.files.delete(id)));
  },
  getFile(id) {
    return run('files', 'readonly', s => (s ? s.get(id) : { result: memory.files.get(id) }));
  },
  putFile(id, blob) {
    return run('files', 'readwrite', s => (s ? s.put(blob, id) : void memory.files.set(id, blob)));
  },
  /** Asks the browser not to evict the data when the device runs low on space. */
  async requestPersistence() {
    try {
      return (await navigator.storage?.persist?.()) ?? false;
    } catch {
      return false;
    }
  },
};
