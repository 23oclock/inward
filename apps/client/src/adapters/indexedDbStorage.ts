import { type InwardDB, type StorageAdapter, normalizeInwardDB } from '@inward/core';

const IDB_NAME = 'inward_notes_db';
const IDB_STORE = 'snapshots';
const IDB_KEY = 'primary_v2';
const LS_FALLBACK_KEY = 'inward_notes_snapshot_v2';

/**
 * Database-first local persistence adapter using IndexedDB,
 * with localStorage fallback if IndexedDB is restricted.
 */
export class IndexedDBStorageAdapter implements StorageAdapter {
  private openDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB not available'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async load(): Promise<InwardDB | null> {
    try {
      const db = await this.openDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(IDB_KEY);
        req.onsuccess = () => {
          try {
            const val = req.result as InwardDB | undefined;
            resolve(val && val.version === 2 && val.nodes ? normalizeInwardDB(val) : null);
          } catch (err) {
            reject(err);
          }
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      try {
        const raw = localStorage.getItem(LS_FALLBACK_KEY);
        const val = raw ? (JSON.parse(raw) as InwardDB) : null;
        return val && val.version === 2 && val.nodes ? normalizeInwardDB(val) : null;
      } catch {
        return null;
      }
    }
  }

  async save(data: InwardDB): Promise<void> {
    let db: IDBDatabase;
    try {
      db = await this.openDB();
    } catch {
      // Restricted environments may have no IndexedDB. Propagate quota failures.
      localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(data));
      return;
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        tx.objectStore(IDB_STORE).put(data, IDB_KEY);
      });
    } finally {
      db.close();
    }
  }
}
