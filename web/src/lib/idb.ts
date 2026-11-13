/** Tiny IndexedDB wrapper. No deps, no migrations beyond a version bump. */

const DB_NAME = "voxid";
const DB_VERSION = 1;

export type StoredContact = {
  id: string;
  signPub: string;
  boxPub: string;
  verified: boolean;
  addedAt: number;
};

export type StoredMsg = {
  id: string;
  peer: string;
  dir: "in" | "out";
  text: string;
  ts: number;
  status: "sending" | "sent" | "delivered" | "failed";
};

let dbp: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("identity")) db.createObjectStore("identity", { keyPath: "id" });
      if (!db.objectStoreNames.contains("contacts")) db.createObjectStore("contacts", { keyPath: "id" });
      if (!db.objectStoreNames.contains("messages")) {
        const s = db.createObjectStore("messages", { keyPath: "id" });
        s.createIndex("peer", "peer");
      }
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export const idb = {
  get: <T>(store: string, key: IDBValidKey) => tx<T>(store, "readonly", (s) => s.get(key) as IDBRequest<T>),
  put: (store: string, value: unknown, key?: IDBValidKey) =>
    tx(store, "readwrite", (s) => (key === undefined ? s.put(value) : s.put(value, key))),
  del: (store: string, key: IDBValidKey) => tx(store, "readwrite", (s) => s.delete(key)),
  all: <T>(store: string) => tx<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>),
  clear: (store: string) => tx(store, "readwrite", (s) => s.clear()),
};

export async function loadContacts(): Promise<Record<string, StoredContact>> {
  const rows = await idb.all<StoredContact>("contacts");
  const out: Record<string, StoredContact> = {};
  for (const c of rows) out[c.id] = c;
  return out;
}

export async function loadMessages(): Promise<Record<string, StoredMsg[]>> {
  const rows = await idb.all<StoredMsg>("messages");
  const out: Record<string, StoredMsg[]> = {};
  for (const m of rows) (out[m.peer] ??= []).push(m);
  for (const k of Object.keys(out)) out[k]!.sort((a, b) => a.ts - b.ts);
  return out;
}
