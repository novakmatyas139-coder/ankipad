// Thin promise wrapper over IndexedDB.
const DB_NAME = 'ankipad';
const VERSION = 1;
export const STORES = ['notes', 'cards', 'decks', 'notetypes', 'dconf', 'revlog'];
let dbPromise;

export function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const s of STORES) {
          const os = d.createObjectStore(s, { keyPath: 'id' });
          if (s === 'revlog') os.createIndex('cid', 'cid');
        }
        d.createObjectStore('media', { keyPath: 'name' });
        d.createObjectStore('meta');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

const done = (tx) => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = () => rej(tx.error);
  tx.onabort = () => rej(tx.error || new Error('Transakce přerušena'));
});
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function getAll(store) {
  const d = await openDB();
  return reqP(d.transaction(store).objectStore(store).getAll());
}
export async function get(store, key) {
  const d = await openDB();
  return reqP(d.transaction(store).objectStore(store).get(key));
}
export async function getAllKeys(store) {
  const d = await openDB();
  return reqP(d.transaction(store).objectStore(store).getAllKeys());
}
export async function put(store, items) {
  if (!Array.isArray(items)) items = [items];
  if (!items.length) return;
  const d = await openDB();
  const tx = d.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const it of items) os.put(it);
  return done(tx);
}
export async function del(store, keys) {
  if (!Array.isArray(keys)) keys = [keys];
  if (!keys.length) return;
  const d = await openDB();
  const tx = d.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const k of keys) os.delete(k);
  return done(tx);
}
export async function clear(store) {
  const d = await openDB();
  const tx = d.transaction(store, 'readwrite');
  tx.objectStore(store).clear();
  return done(tx);
}
export async function revlogForCards(cids) {
  const d = await openDB();
  const idx = d.transaction('revlog').objectStore('revlog').index('cid');
  const out = [];
  for (const cid of cids) out.push(...(await reqP(idx.getAll(cid))));
  return out;
}
export async function revlogKeysForCards(cids) {
  const d = await openDB();
  const idx = d.transaction('revlog').objectStore('revlog').index('cid');
  const out = [];
  for (const cid of cids) out.push(...(await reqP(idx.getAllKeys(cid))));
  return out;
}
export async function metaGet(key) {
  const d = await openDB();
  return reqP(d.transaction('meta').objectStore('meta').get(key));
}
export async function metaSet(key, value) {
  const d = await openDB();
  const tx = d.transaction('meta', 'readwrite');
  tx.objectStore('meta').put(value, key);
  return done(tx);
}
