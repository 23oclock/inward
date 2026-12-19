import type { InwardDB } from './types.ts';

export interface StorageAdapter {
  load(): Promise<InwardDB | null>;
  save(db: InwardDB): Promise<void>;
}

export class MemoryStorageAdapter implements StorageAdapter {
  private data: InwardDB | null = null;
  async load(): Promise<InwardDB | null> {
    return this.data;
  }
  async save(db: InwardDB): Promise<void> {
    this.data = db;
  }
}

const IDB_NAME = 'inward_notes_db';
const IDB_STORE = 'snapshots';
const IDB_KEY = 'primary';
const LS_FALLBACK_KEY = 'inward_notes_snapshot_v1';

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
        req.onsuccess = () => resolve((req.result as InwardDB) ?? null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      try {
        const raw = localStorage.getItem(LS_FALLBACK_KEY);
        return raw ? (JSON.parse(raw) as InwardDB) : null;
      } catch {
        return null;
      }
    }
  }

  async save(data: InwardDB): Promise<void> {
    try {
      const db = await this.openDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const req = store.put(data, IDB_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch {
      try {
        localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(data));
      } catch {
        // Ignore storage quota errors in restricted mode
      }
    }
  }
}
