/** Keeps the SQLite file in IndexedDB so the demo shop survives a reload. Everything stays in this browser. */
const DB_NAME = 'duka-admin-demo';
const STORE = 'snapshot';
const KEY = 'db';

export interface Snapshot {
  bytes: Uint8Array;
  /** Nairobi calendar day the shop was seeded for. */
  day: string;
  schema: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
    });
  } finally {
    db.close();
  }
}

export async function loadSnapshot(): Promise<Snapshot | null> {
  try {
    const found = await withStore<Snapshot | undefined>('readonly', (s) => s.get(KEY));
    return found ?? null;
  } catch {
    return null;
  }
}

/** Returns false when the browser refused (private window, storage blocked): the demo then lives in memory only. */
export async function saveSnapshot(snapshot: Snapshot): Promise<boolean> {
  try {
    await withStore('readwrite', (s) => s.put(snapshot, KEY));
    return true;
  } catch {
    return false;
  }
}

export async function clearSnapshot(): Promise<void> {
  try {
    await withStore('readwrite', (s) => s.delete(KEY));
  } catch {
    /* nothing stored */
  }
}
