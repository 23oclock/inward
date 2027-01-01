import {
  type DatabaseView,
  type InwardDB,
  type InwardNode,
  type LocalSyncState,
  type PropertyDef,
  type StorageAdapter,
  type StorageChanges,
  collectReferencedAssetIds,
  exportAllToMarkdownBundle,
  normalizeInwardDB,
} from '@inward/core';
import { IndexedDBStorageAdapter } from '../adapters/indexedDbStorage.ts';
import { getAssetBlob } from './assetStore.ts';

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export interface QuickCaptureItem {
  id: string;
  content: string;
  journalDate: string;
  createdAt: number;
}

let pendingDrainPromise: Promise<QuickCaptureItem[]> | null = null;

export async function drainNativeQuickCaptures(): Promise<QuickCaptureItem[]> {
  if (!isTauriRuntime()) return [];
  if (pendingDrainPromise) return pendingDrainPromise;
  pendingDrainPromise = (async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const items = await invoke<QuickCaptureItem[]>('drain_quick_captures');
      return Array.isArray(items) ? items : [];
    } catch {
      return [];
    } finally {
      pendingDrainPromise = null;
    }
  })();
  return pendingDrainPromise;
}

interface SqlDatabaseHandle {
  execute: (query: string, bindValues?: unknown[]) => Promise<unknown>;
  select: <T>(query: string, bindValues?: unknown[]) => Promise<T>;
}

interface SnapshotBatch {
  nodes: Array<Pick<InwardNode, 'id' | 'rootId' | 'parentId' | 'updatedAt' | 'deletedAt'> & { payload: string }>;
  deleteNodes: string[];
  definitions: [string, string][];
  deleteDefinitions: string[];
  syncState?: string;
}

async function commitSnapshot(batch: SnapshotBatch) {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke<void>('commit_snapshot', { batch });
}

async function openDatabase(): Promise<SqlDatabaseHandle> {
  const mod = await import('@tauri-apps/plugin-sql');
  const db = await mod.default.load('sqlite:inward_v2.db');
  await db.execute(
    `CREATE TABLE IF NOT EXISTS nodes (
      id TEXT PRIMARY KEY,
      root_id TEXT NOT NULL,
      parent_id TEXT,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER,
      payload TEXT NOT NULL
    )`,
  );
  await db.execute(
    `CREATE TABLE IF NOT EXISTS property_defs (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL
    )`,
  );
  await db.execute(
    `CREATE TABLE IF NOT EXISTS views (
      id TEXT PRIMARY KEY,
      updated_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    )`,
  );
  await db.execute('CREATE TABLE IF NOT EXISTS inward_meta (key TEXT PRIMARY KEY)');
  await db.execute('CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  return db;
}

export class NativeMigrationError extends Error {}

function parseLocalSyncState(raw: string): LocalSyncState {
  const parsed = JSON.parse(raw) as Partial<LocalSyncState> | null;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.localVersion !== 'number' ||
    !parsed.outbox ||
    typeof parsed.outbox !== 'object' ||
    !parsed.cursors ||
    typeof parsed.cursors !== 'object'
  ) {
    throw new Error('Invalid SQLite sync_state payload');
  }
  return parsed as LocalSyncState;
}

export class TauriSqliteStorageAdapter implements StorageAdapter {
  private connPromise: Promise<SqlDatabaseHandle> | null = null;
  private lastSaved: InwardDB | null = null;
  private syncState: LocalSyncState | undefined;
  private readonly commit: typeof commitSnapshot;
  private readonly readLegacy: () => Promise<{ db: InwardDB; syncState?: LocalSyncState } | null>;
  private readonly open: typeof openDatabase;

  constructor(options: {
    commit?: typeof commitSnapshot;
    readLegacy?: () => Promise<InwardDB | null>;
    open?: typeof openDatabase;
  } = {}) {
    this.commit = options.commit ?? commitSnapshot;
    if (options.readLegacy) {
      const customRead = options.readLegacy;
      this.readLegacy = async () => {
        const db = await customRead();
        return db ? { db } : null;
      };
    } else {
      this.readLegacy = async () => {
        const legacy = new IndexedDBStorageAdapter();
        const db = await legacy.readSnapshot();
        return db ? { db, syncState: legacy.getSyncState() } : null;
      };
    }
    this.open = options.open ?? openDatabase;
  }

  private getDb(): Promise<SqlDatabaseHandle> {
    return this.connPromise ??= this.open().catch(error => {
      this.connPromise = null;
      throw error;
    });
  }

  getSyncState(): LocalSyncState | undefined {
    return this.syncState;
  }

  async load(): Promise<InwardDB | null> {
    const db = await this.getDb();
    const nodes = await readRows<InwardNode>(db, 'nodes');
    const propertyDefs = await readRows<PropertyDef>(db, 'property_defs');
    const views = await readRows<DatabaseView>(db, 'views');
    if (!Object.keys(nodes).length && !Object.keys(propertyDefs).length && !Object.keys(views).length) {
      const initialized = await db.select<unknown[]>("SELECT key FROM inward_meta WHERE key='initialized'");
      if (!initialized.length) {
        try {
          const legacy = await this.readLegacy();
          if (legacy) {
            await this.save(legacy.db, legacy.syncState);
            return legacy.db;
          }
          return null;
        } catch (cause) {
          throw new NativeMigrationError('首次迁移失败，原数据已保留，重启后可重试', { cause });
        }
      }
    }
    this.lastSaved = normalizeInwardDB({ version: 2, nodes, propertyDefs, views });
    const stateRows = await db.select<{ payload: string }[]>("SELECT payload FROM sync_state WHERE key='local'");
    this.syncState = stateRows.length ? parseLocalSyncState(stateRows[0].payload) : undefined;
    return this.lastSaved;
  }

  async save(
    data: InwardDB,
    syncState?: LocalSyncState,
    changes?: StorageChanges,
  ): Promise<void> {
    await this.getDb();
    const prev = this.lastSaved;
    const batch: SnapshotBatch = {
      nodes: [],
      deleteNodes: [],
      definitions: [],
      deleteDefinitions: [],
      ...(syncState !== undefined ? { syncState: JSON.stringify(syncState) } : {}),
    };
    const useIncremental = Boolean(changes && prev !== null);
    if (useIncremental && changes && prev) {
      for (const id of changes.nodeIds) {
        const node = data.nodes[id];
        if (!node) {
          if (id in prev.nodes) batch.deleteNodes.push(id);
          continue;
        }
        if (prev.nodes[id] === node) continue;
        const { rootId, parentId, updatedAt, deletedAt } = node;
        batch.nodes.push({ id, rootId, parentId, updatedAt, deletedAt, payload: JSON.stringify(node) });
      }
      for (const id of changes.propertyDefIds) {
        const def = data.propertyDefs[id];
        if (!def) {
          if (id in prev.propertyDefs) batch.deleteDefinitions.push(id);
          continue;
        }
        if (prev.propertyDefs[id] === def) continue;
        batch.definitions.push([id, JSON.stringify(def)]);
      }
    } else {
      for (const [id, node] of Object.entries(data.nodes)) {
        if (prev?.nodes[id] === node) continue;
        const { rootId, parentId, updatedAt, deletedAt } = node;
        batch.nodes.push({ id, rootId, parentId, updatedAt, deletedAt, payload: JSON.stringify(node) });
      }
      for (const id of Object.keys(prev?.nodes ?? {})) {
        if (!(id in data.nodes)) batch.deleteNodes.push(id);
      }
      for (const [id, def] of Object.entries(data.propertyDefs)) {
        if (prev?.propertyDefs[id] !== def) batch.definitions.push([id, JSON.stringify(def)]);
      }
      for (const id of Object.keys(prev?.propertyDefs ?? {})) {
        if (!(id in data.propertyDefs)) batch.deleteDefinitions.push(id);
      }
    }
    await this.commit(batch);
    this.lastSaved = data;
    if (syncState !== undefined) {
      this.syncState = syncState;
    }
  }
}

async function readRows<T>(db: SqlDatabaseHandle, table: 'nodes' | 'property_defs' | 'views') {
  const rows = await db.select<{ id: string; payload: string }[]>(`SELECT id, payload FROM ${table}`);
  const records: Record<string, T> = {};
  for (const { id, payload } of rows) {
    const record = JSON.parse(payload);
    if (record?.id !== id) throw new Error(`Invalid SQLite row in ${table}: ${id}`);
    records[id] = record;
  }
  return records;
}

export function createAdaptiveStorageAdapter(): StorageAdapter {
  if (isTauriRuntime()) {
    return new TauriSqliteStorageAdapter();
  }
  return new IndexedDBStorageAdapter();
}

/**
 * Mirror the entire Inward vault into a local filesystem directory (`journals/` + `pages/`)
 * when running inside Tauri Desktop.
 */
export async function exportVaultToLocalFolder(
  db: InwardDB,
): Promise<{ ok: boolean; count?: number; folder?: string; message?: string }> {
  if (!isTauriRuntime()) {
    return { ok: false, message: '仅桌面原生客户端支持直接写入本地文件夹' };
  }
  try {
    const dialog = await import('@tauri-apps/plugin-dialog');
    const fs = await import('@tauri-apps/plugin-fs');

    const selected = await dialog.open({
      directory: true,
      multiple: false,
      title: '选择要镜像导出 Markdown 的本地文件夹',
    });
    if (!selected || typeof selected !== 'string') {
      return { ok: false, message: '已取消选择' };
    }

    const bundle = exportAllToMarkdownBundle(db);
    await fs.mkdir(`${selected}/journals`, { recursive: true });
    await fs.mkdir(`${selected}/pages`, { recursive: true });

    const entries = Object.entries(bundle);
    for (const [relPath, content] of entries) {
      await fs.writeTextFile(`${selected}/${relPath}`, content);
    }

    // Export referenced local image assets into `<selected>/assets/`
    const assetIds = collectReferencedAssetIds(db);
    let exportedAssets = 0;
    if (assetIds.length > 0) {
      await fs.mkdir(`${selected}/assets`, { recursive: true });
      for (const assetId of assetIds) {
        const blob = await getAssetBlob(assetId);
        if (!blob) continue;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        await fs.writeFile(`${selected}/assets/${assetId}`, bytes);
        exportedAssets += 1;
      }
    }

    return {
      ok: true,
      count: entries.length,
      folder: selected,
      message:
        exportedAssets > 0
          ? `已镜像导出 ${entries.length} 个 Markdown 文件和 ${exportedAssets} 张原图到本地目录`
          : `已镜像导出 ${entries.length} 个 Markdown 文件到本地目录`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : '本地目录导出失败',
    };
  }
}
