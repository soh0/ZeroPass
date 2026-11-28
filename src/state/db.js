// تخزين محلي في IndexedDB. يقدر يحفظ CryptoKey نفسه (المفتاح الخاص غير قابل للتصدير)
// ولو IndexedDB غير متاح (تصفح خاص في بعض المتصفحات) يرجع لذاكرة مؤقتة.
const DB = 'zero-pass', STORE = 'kv';
let dbp = null;
const mem = new Map();

function open() {
  if (dbp) return dbp;
  dbp = new Promise(res => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch (e) { res(null); }
  });
  return dbp;
}
async function tx(mode, fn) {
  const db = await open();
  if (!db) return null;
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
export async function get(key) {
  const db = await open();
  if (!db) return mem.get(key);
  return tx('readonly', s => s.get(key));
}
export async function set(key, value) {
  const db = await open();
  if (!db) { mem.set(key, value); return; }
  return tx('readwrite', s => s.put(value, key));
}
export async function del(key) {
  const db = await open();
  if (!db) { mem.delete(key); return; }
  return tx('readwrite', s => s.delete(key));
}
export async function delPrefix(prefix) {
  const db = await open();
  if (!db) { [...mem.keys()].filter(k => k.startsWith(prefix)).forEach(k => mem.delete(k)); return; }
  return tx('readwrite', s => s.delete(IDBKeyRange.bound(prefix, prefix + '￿')));
}
