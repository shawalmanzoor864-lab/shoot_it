const DB_NAME = 'ar_fps_models_db';
const STORE_NAME = 'models';
const DB_VERSION = 1;

export type ModelSlot = 'gun' | 'bullet';

export interface StoredModelRecord {
  slot: ModelSlot;
  name: string;
  buffer: ArrayBuffer;
  yawDeg?: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'slot' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveModelRecord(record: StoredModelRecord): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore storage quota or private-mode errors
  }
}

export async function loadModelRecord(slot: ModelSlot): Promise<StoredModelRecord | null> {
  try {
    const db = await openDb();
    const record = await new Promise<StoredModelRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(slot);
      req.onsuccess = () => resolve((req.result as StoredModelRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return record;
  } catch {
    return null;
  }
}

export async function updateGunYawDeg(yawDeg: number): Promise<void> {
  const existing = await loadModelRecord('gun');
  if (!existing) return;
  await saveModelRecord({ ...existing, yawDeg });
}
