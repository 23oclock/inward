import { type InwardDB, type LocalSyncState, type StorageAdapter, normalizeInwardDB } from '@inward/core';

const IDB_NAME = 'inward_notes_db';
const IDB_STORE = 'snapshots';
const IDB_KEY = 'primary_v2';
const IDB_SYNC_KEY = 'sync_state_v1';
const LS_FALLBACK_KEY = 'inward_notes_snapshot_v2';

/**
 * Database-first local persistence adapter using IndexedDB,
 * with localStorage fallback if IndexedDB is restricted.
 */
export class IndexedDBStorageAdapter implements StorageAdapter {
  private syncState: LocalSyncState | undefined;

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

  getSyncState(): LocalSyncState | undefined {
    return this.syncState;
  }

  // A missing snapshot permits first launch. A failed read must stop native migration.
  async readSnapshot(): Promise<InwardDB | null> {
    const db = await this.openDB();
    try {
      const { val, state } = await new Promise<{
        val: InwardDB | undefined;
        state: LocalSyncState | undefined;
      }>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(IDB_KEY);
        const stateReq = store.get(IDB_SYNC_KEY);
        tx.oncomplete = () =>
          resolve({
            val: req.result as InwardDB | undefined,
            state: stateReq.result as LocalSyncState | undefined,
          });
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB read aborted'));
      });
      if (val === undefined) {
        this.syncState = undefined;
        return null;
      }
      if (val?.version !== 2 || !val.nodes) throw new Error('Invalid IndexedDB snapshot');
      this.syncState = state;
      return normalizeInwardDB(val);
    } finally {
      db.close();
    }
  }

  async load(): Promise<InwardDB | null> {
    try {
      return await this.readSnapshot();
    } catch {
      try {
        const raw = localStorage.getItem(LS_FALLBACK_KEY);
        const stored = raw
          ? (JSON.parse(raw) as { db?: InwardDB; syncState?: LocalSyncState } | InwardDB)
          : null;
        const val =
          stored && typeof stored === 'object' && 'db' in stored
            ? (stored.db ?? null)
            : (stored as InwardDB | null);
        if (!val || val.version !== 2 || !val.nodes) {
          return null;
        }
        this.syncState =
          stored && typeof stored === 'object' && 'db' in stored ? stored.syncState : undefined;
        return normalizeInwardDB(val);
      } catch {
        return null;
      }
    }
  }

  async save(data: InwardDB, syncState?: LocalSyncState): Promise<void> {
    let db: IDBDatabase;
    try {
      db = await this.openDB();
    } catch {
      // Restricted environments may have no IndexedDB. Propagate quota failures.
      localStorage.setItem(
        LS_FALLBACK_KEY,
        JSON.stringify({ db: data, syncState: syncState ?? this.syncState }),
      );
      if (syncState !== undefined) {
        this.syncState = syncState;
      }
      return;
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.oncomplete = () => {
          if (syncState !== undefined) {
            this.syncState = syncState;
          }
          resolve();
        };
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        const store = tx.objectStore(IDB_STORE);
        store.put(data, IDB_KEY);
        if (syncState !== undefined) {
          store.put(syncState, IDB_SYNC_KEY);
        }
      });
    } finally {
      db.close();
    }
  }
}
