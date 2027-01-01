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
