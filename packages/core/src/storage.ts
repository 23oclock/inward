import type { InwardDB, InwardNode, PropertyDef } from './types.ts';

export interface OutboxEntry {
  version: number;
  kind: 'node' | 'propertyDef';
  id: string;
  value: InwardNode | PropertyDef;
}

export interface SyncCursorState {
  generation: string;
  revision: number;
}

export interface LocalSyncState {
  localVersion: number;
  outbox: Record<string, OutboxEntry>;
  cursors: Record<string, SyncCursorState>;
  outboxAcks?: Record<string, number>;
}

export interface StorageChanges {
  nodeIds: string[];
  propertyDefIds: string[];
}

export interface StorageAdapter {
  load(): Promise<InwardDB | null>;
  getSyncState?(): LocalSyncState | undefined;
  save(db: InwardDB, syncState?: LocalSyncState, changes?: StorageChanges): Promise<void>;
}

export class MemoryStorageAdapter implements StorageAdapter {
  private data: InwardDB | null = null;
  private syncState: LocalSyncState | undefined;

  async load(): Promise<InwardDB | null> {
    return this.data;
  }

  getSyncState(): LocalSyncState | undefined {
    return this.syncState;
  }

  async save(db: InwardDB, syncState?: LocalSyncState): Promise<void> {
    this.data = db;
    if (syncState !== undefined) {
      this.syncState = syncState;
    }
  }
}
