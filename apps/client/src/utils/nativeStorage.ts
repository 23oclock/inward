import {
  type DatabaseView,
  type InwardDB,
  type InwardNode,
  type PropertyDef,
  type StorageAdapter,
  collectReferencedAssetIds,
  exportAllToMarkdownBundle,
  normalizeInwardDB,
} from '@inward/core';
import { IndexedDBStorageAdapter } from '../adapters/indexedDbStorage';
import { getAssetBlob } from './assetStore';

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

/**
 * Incremental SQLite StorageAdapter powered by `@tauri-apps/plugin-sql`.
 * Writes ONLY records whose object references changed since the last flush.
 */
export class TauriSqliteStorageAdapter implements StorageAdapter {
  private connPromise: Promise<SqlDatabaseHandle> | null = null;
  private lastSaved: InwardDB | null = null;
  private fallback = new IndexedDBStorageAdapter();

  private async getDb(): Promise<SqlDatabaseHandle> {
    if (!this.connPromise) {
      this.connPromise = (async () => {
        const mod = await import('@tauri-apps/plugin-sql');
        const db = (await mod.default.load('sqlite:inward_v2.db')) as unknown as SqlDatabaseHandle;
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
        return db;
      })();
    }
    return this.connPromise;
  }

  async load(): Promise<InwardDB | null> {
    try {
      const db = await this.getDb();
      const nodeRows = await db.select<Array<{ id: string; payload: string }>>(
        'SELECT id, payload FROM nodes',
      );
      const propRows = await db.select<Array<{ id: string; payload: string }>>(
        'SELECT id, payload FROM property_defs',
      );
      let viewRows: Array<{ id: string; payload: string }> = [];
      try {
        viewRows = await db.select<Array<{ id: string; payload: string }>>(
          'SELECT id, payload FROM views',
        );
      } catch {
        // Legacy views table optional
      }

      if (nodeRows.length === 0) {
        // Check if browser IndexedDB has existing v2 data to migrate on first native launch
        const existing = await this.fallback.load();
        if (existing) {
          await this.save(existing);
          return existing;
        }
        return null;
      }

      const nodes: Record<string, InwardNode> = {};
      for (const r of nodeRows) {
        nodes[r.id] = JSON.parse(r.payload) as InwardNode;
      }
      const propertyDefs: Record<string, PropertyDef> = {};
      for (const r of propRows) {
        propertyDefs[r.id] = JSON.parse(r.payload) as PropertyDef;
      }
      const legacyViews: Record<string, DatabaseView> = {};
      for (const r of viewRows) {
        legacyViews[r.id] = JSON.parse(r.payload) as DatabaseView;
      }

      const loaded = normalizeInwardDB({ version: 2, nodes, propertyDefs, views: legacyViews });
      this.lastSaved = loaded;
      return loaded;
    } catch {
      return this.fallback.load();
    }
  }

  async save(data: InwardDB): Promise<void> {
    try {
      const db = await this.getDb();
      const prev = this.lastSaved;

      // 1. Incremental nodes upsert & purge
      for (const [id, node] of Object.entries(data.nodes)) {
        if (!prev || prev.nodes[id] !== node) {
          await db.execute(
            `INSERT OR REPLACE INTO nodes (id, root_id, parent_id, updated_at, deleted_at, payload)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              node.id,
              node.rootId,
              node.parentId,
              node.updatedAt,
              node.deletedAt ?? null,
              JSON.stringify(node),
            ],
          );
        }
      }
      if (prev) {
        for (const oldId of Object.keys(prev.nodes)) {
          if (!(oldId in data.nodes)) {
            await db.execute('DELETE FROM nodes WHERE id = $1', [oldId]);
          }
        }
      }

      // 2. Incremental propertyDefs upsert & delete
      for (const [id, def] of Object.entries(data.propertyDefs ?? {})) {
        if (!prev || prev.propertyDefs[id] !== def) {
          await db.execute(
            'INSERT OR REPLACE INTO property_defs (id, payload) VALUES ($1, $2)',
            [id, JSON.stringify(def)],
          );
        }
      }
      if (prev) {
        for (const oldId of Object.keys(prev.propertyDefs ?? {})) {
          if (!(oldId in (data.propertyDefs ?? {}))) {
            await db.execute('DELETE FROM property_defs WHERE id = $1', [oldId]);
          }
        }
      }

      this.lastSaved = data;
    } catch {
      await this.fallback.save(data);
    }
  }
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
