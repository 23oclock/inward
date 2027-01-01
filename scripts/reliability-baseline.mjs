import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { TauriSqliteStorageAdapter } from '../apps/client/src/utils/nativeStorage.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createEmptyDB, MemoryStorageAdapter } from '@inward/core';
import { createInwardKernel } from '@inward/kernel';

const operations = ['edit', 'move', 'backlinks', 'tag', 'save', 'shallowCopy', 'idbSerialize'];
const size = Number(process.argv[2]);
const operation = process.argv[3];
if (!size) {
  console.log('nodes operation p50_ms p95_ms peak_RSS_MiB');
  for (const n of [10000, 100000]) {
    for (const name of operations) {
      const run = spawnSync(process.execPath, [process.argv[1], String(n), name], { stdio: 'inherit' });
      if (run.status !== 0) throw run.error ?? Error(name);
    }
  }
  process.exit(0);
}

function fixture() {
  const db = createEmptyDB();
  let seed = 42;
  for (let i = 0; i < size; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const id = 'n' + i;
    // Two pages, a 100-node subtree and one permanent child on each page.
    const parentId = i < 2 ? null : i === 2 || i === 102 ? 'n0'
      : i < 102 ? 'n2' : i === 103 ? 'n1' : 'n' + (102 + seed % (i - 102));
    const linked = i >= 104 && i % 100 === 0;
    db.nodes[id] = {
      id, parentId, rootId: parentId ? db.nodes[parentId].rootId : id,
      children: [], collapsed: false, properties: {}, nodeRefs: [],
      content: id + (linked ? ' [[n0]] #bench' : ''),
      refs: linked ? ['n0', 'bench'] : [], tags: linked ? ['bench'] : [],
      createdAt: 1000, updatedAt: 1000, deletedAt: null,
    };
    if (parentId) db.nodes[parentId].children.push(id);
  }
  return db;
}

// Run the client adapter against a local SQLite file without a Tauri bridge.
async function sqliteStorage(dir, initial) {
  const sql = new DatabaseSync(join(dir, 'bench.db'));
  sql.exec('CREATE TABLE nodes(id TEXT PRIMARY KEY, root_id TEXT NOT NULL, parent_id TEXT, updated_at INTEGER NOT NULL, deleted_at INTEGER, payload TEXT NOT NULL)');
  const insert = sql.prepare('INSERT OR REPLACE INTO nodes VALUES (?,?,?,?,?,?)');
  const commit = async batch => {
    assert.equal(batch.deleteNodes.length + batch.definitions.length + batch.deleteDefinitions.length, 0);
    sql.exec('BEGIN');
    try {
      for (const n of batch.nodes) {
        insert.run(n.id, n.rootId, n.parentId, n.updatedAt, n.deletedAt ?? null, n.payload);
      }
      sql.exec('COMMIT');
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  };
  const storage = new TauriSqliteStorageAdapter({ commit, open: async () => sql });
  await storage.save(initial);
  return { storage, sql };
}

const dir = mkdtempSync(join(tmpdir(), 'inward-bench-'));
const kernel = createInwardKernel();
const initial = fixture();
let sqlite;
try {
  if (operation === 'save') sqlite = await sqliteStorage(dir, initial);
  const storage = sqlite?.storage ?? new MemoryStorageAdapter();
  // Keep object identity with the seeded adapter snapshot; for save, mark DB as already persisted.
  storage.load = async () => (sqlite ? initial : null);
  await kernel.init({ storage, deviceId: 'bench', initialDbFactory: () => initial, persistDebounceMs: 600000, syncDebounceMs: -1 });
  const edit = i => kernel.nodes.updateContent('n102', 'edit ' + i);
  let lastSink = 0;
  const actions = {
    edit,
    move: i => kernel.tree.moveToTarget('n2', i % 2 ? 'n0' : 'n1', 'inside'),
    backlinks: () => kernel.query.getBacklinks('n0'),
    tag: () => kernel.query.getNodesByTag('bench'),
    save: () => kernel.flushPersist(),
    shallowCopy: i => {
      const db = kernel.getDB();
      const copied = { ...db.nodes, n102: { ...db.nodes.n102, content: 'copy ' + i } };
      lastSink ^= copied.n102.content.length;
      return copied;
    },
    idbSerialize: () => {
      const raw = JSON.stringify(kernel.getDB());
      lastSink ^= raw.length;
      return raw;
    },
  };
  const samples = [];
  for (let i = 0; i < 35; i++) {
    if (sqlite) edit(i);
    const start = performance.now();
    const result = actions[operation](i);
    if (sqlite) await result;
    const elapsed = performance.now() - start;
    if (i >= 5) samples.push(elapsed);
    if (operation === 'move') assert.equal(kernel.getNode('n101').rootId, i % 2 ? 'n0' : 'n1');
    if (operation === 'edit') assert.equal(kernel.getNode('n102').content, 'edit ' + i);
    if (operation === 'tag' || operation === 'backlinks') assert.equal(result.length, size / 100 - 2);
    if (sqlite) {
      const row = sqlite.sql.prepare("SELECT payload FROM nodes WHERE id='n102'").get();
      assert.equal(JSON.parse(row.payload).content, 'edit ' + i);
      assert.equal(sqlite.sql.prepare('SELECT total_changes() AS n').get().n, size + i + 1);
    }
  }
  samples.sort((a, b) => a - b);
  const quantile = p => samples[Math.ceil(samples.length * p) - 1].toFixed(4);
  console.log(size, operation, quantile(.5), quantile(.95), (process.resourceUsage().maxRSS / 1024).toFixed(1));
} finally {
  await kernel.dispose();
  sqlite?.sql.close();
  rmSync(dir, { recursive: true, force: true });
}
