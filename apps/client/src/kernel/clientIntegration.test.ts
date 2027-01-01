import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MemoryStorageAdapter,
  createEmptyDB,
  ensureRootNode,
  updateNodeContent,
  ensureSystemViewNodes,
  type InwardNode,
  type LocalSyncState,
} from '@inward/core';
import { createInwardKernel, type KernelPlugin } from '@inward/kernel';
import { IndexedDBStorageAdapter } from '../adapters/indexedDbStorage.ts';
import { TauriSqliteStorageAdapter } from '../utils/nativeStorage.ts';
import type {} from '../plugins/slotTypes.ts';
import { BUILTIN_PLUGINS } from '../plugins/builtin/index.ts';
import { getActiveThemeTokens, resetThemeTokens } from '../theme/tokens.ts';
import {
  createInitialNavigationState,
  reconcileNavigationWithDB,
} from '../store/slices/navigationSlice.ts';
import {
  createInitialSelectionState,
  reconcileSelectionWithDB,
  restoreSelectionFromMeta,
} from '../store/slices/selectionSlice.ts';

test('03: first migration retries after restart, failed save keeps the previous diff base', async () => {
  const { db, node } = ensureRootNode(createEmptyDB(), 'Legacy');
  const id = node.children[0];
  const source = updateNodeContent(db, id, 'old');
  let reads = 0;
  let fail = true;
  const writes: string[][] = [];
  const restart = () => new TauriSqliteStorageAdapter({
    open: async () => ({ execute: async () => {}, select: async <T>() => [] as T }),
    readLegacy: async () => { reads++; return source; },
    commit: async batch => {
      writes.push(batch.nodes.map(n => n.id));
      if (fail) throw new Error('disk full');
    },
  });
  await assert.rejects(restart().load(), /首次迁移失败/);
  fail = false;
  const storage = restart();
  assert.equal(await storage.load(), source);
  assert.equal(reads, 2);
  const next = updateNodeContent(source, id, 'new');
  fail = true;
  await assert.rejects(storage.save(next), /disk full/);
  fail = false;
  await storage.save(next);
  assert.deepEqual(writes, [Object.keys(source.nodes), Object.keys(source.nodes), [id], [id]]);
  assert.equal(source.nodes[id].content, 'old');
  assert.equal(reads, 2);
});

test('03: failed SQLite reads and initialized empty vaults never import stale data', async () => {
  let reads = 0;
  let fail = true;
  const storage = new TauriSqliteStorageAdapter({
    open: async () => ({
      execute: async () => {},
      select: async <T>(query: string) => {
        if (fail) throw new Error('read failed');
        return (query.includes('inward_meta') ? [{ key: 'initialized' }] : []) as T;
      },
    }),
    readLegacy: async () => { reads++; return null; },
  });
  await assert.rejects(storage.load(), /read failed/);
  fail = false;
  const empty = await storage.load();
  assert.ok(empty);
  assert.ok(Object.values(empty.nodes).every(node => node.isSystem));
  assert.equal(reads, 0);
});

test('02: IndexedDB put success is provisional until transaction completion', async () => {
  const storage = new IndexedDBStorageAdapter();
  const error = new Error('commit failed');
  let closed = 0;
  let abort = true;
  const tx = {
    error,
    oncomplete: () => {},
    onabort: () => {},
    objectStore: () => ({
      put() {
        const request = { onsuccess: () => {} };
        queueMicrotask(() => {
          request.onsuccess();
          if (abort) tx.onabort();
          else tx.oncomplete();
        });
        return request;
      },
    }),
  };
  Object.assign(storage, {
    openDB: async () => ({ transaction: () => tx, close: () => { closed++; } }),
  });
  await assert.rejects(storage.save(createEmptyDB()), error);
  abort = false;
  await storage.save(createEmptyDB());
  assert.equal(closed, 2);
});

test('06: TauriSqliteStorageAdapter commits syncState atomically and advances cache only after commit', async () => {
  const { db, node } = ensureRootNode(createEmptyDB(), 'SQLite Outbox');
  const childId = node.children[0];
  const nextDb = updateNodeContent(db, childId, 'updated');
  const state1: LocalSyncState = {
    localVersion: 1,
    outbox: {
      [`node:${childId}`]: {
        version: 1,
        kind: 'node',
        id: childId,
        value: nextDb.nodes[childId],
      },
    },
    cursors: {},
  };

  let persistedSyncState: string | undefined;
  let fail = true;
  const open = async () => ({
    execute: async () => {},
    select: async <T>(query: string) => {
      if (query.includes('sync_state')) {
        return (persistedSyncState ? [{ payload: persistedSyncState }] : []) as T;
      }
      if (query.includes('inward_meta')) {
        return [{ key: 'initialized' }] as T;
      }
      return [] as T;
    },
  });

  const storage = new TauriSqliteStorageAdapter({
    open,
    commit: async (batch: { syncState?: string }) => {
      if (fail) throw new Error('sqlite busy');
      persistedSyncState = batch.syncState;
    },
  });

  await assert.rejects(storage.save(nextDb, state1), /sqlite busy/);
  assert.equal(storage.getSyncState(), undefined);

  fail = false;
  await storage.save(nextDb, state1);
  assert.deepEqual(storage.getSyncState(), state1);

  const reloaded = new TauriSqliteStorageAdapter({ open });
  await reloaded.load();
  assert.deepEqual(reloaded.getSyncState(), state1);
});

test('06: IndexedDBStorageAdapter persists and rolls back db and syncState in one transaction', async () => {
  const storage = new IndexedDBStorageAdapter();
  const db = ensureRootNode(createEmptyDB(), 'IDB Outbox').db;
  const state1: LocalSyncState = {
    localVersion: 1,
    outbox: {},
    cursors: {},
  };
  const state2: LocalSyncState = {
    localVersion: 2,
    outbox: {},
    cursors: {},
  };

  const storeData = new Map<string, unknown>();
  let shouldAbort = false;
  const error = new Error('idb abort');
  const openDB = async () => ({
    transaction: () => {
      const staged = new Map<string, unknown>();
      const tx = {
        error,
        oncomplete: () => {},
        onabort: () => {},
        objectStore: () => ({
          get(key: string) {
            const req = { result: storeData.get(key) };
            return req;
          },
          put(val: unknown, key: string) {
            staged.set(key, val);
            const req = { onsuccess: () => {} };
            queueMicrotask(() => req.onsuccess());
            return req;
          },
        }),
      };
      queueMicrotask(() => {
        if (shouldAbort) {
          tx.onabort();
        } else {
          for (const [k, v] of staged.entries()) storeData.set(k, v);
          tx.oncomplete();
        }
      });
      return tx;
    },
    close: () => {},
  });
  Object.assign(storage, { openDB });

  await storage.save(db, state1);
  assert.deepEqual(storage.getSyncState(), state1);

  shouldAbort = true;
  await assert.rejects(storage.save(db, state2), error);
  assert.deepEqual(storage.getSyncState(), state1);

  shouldAbort = false;
  const reloaded = new IndexedDBStorageAdapter();
  Object.assign(reloaded, { openDB });
  const loadedDb = await reloaded.readSnapshot();
  assert.ok(loadedDb);
  assert.deepEqual(reloaded.getSyncState(), state1);
});

async function createTestKernel(nowMs = 1_700_000_000_000) {
  let clock = nowMs;
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'test-client',
    clock: () => clock,
    persistDebounceMs: 10,
    syncDebounceMs: 60_000,
    initialDbFactory: () => ensureSystemViewNodes(createEmptyDB()),
  });
  return {
    kernel,
    storage,
    advanceClock(ms: number) {
      clock += ms;
    },
  };
}

test('Client Integration: create, indent, outdent, and undo outline blocks via kernel', async () => {
  const { kernel } = await createTestKernel();

  const { node: page } = kernel.nodes.ensureRoot('Project Alpha');
  const { nodeId: b1 } = kernel.nodes.createChild(page.id, null, 'First item');
  const { nodeId: b2 } = kernel.nodes.createChild(page.id, b1, 'Second item');
  const { nodeId: b3 } = kernel.nodes.createChild(page.id, b2, 'Third item');
  assert.ok(b1 && b2 && b3);

  // Indent b2 under b1
  const indentRes = kernel.tree.indent(b2);
  assert.equal(indentRes.ok, true);
  assert.equal(kernel.getNode(b2)?.parentId, b1);
  assert.deepEqual(kernel.getNode(b1)?.children, [b2]);

  // Indent b3 under b1 (becomes sibling after b2), then outdent b2 -> b2 adopts b3
  assert.equal(kernel.tree.indent(b3).ok, true);
  assert.equal(kernel.getNode(b3)?.parentId, b1);
  assert.equal(kernel.tree.outdent(b2).ok, true);
  assert.equal(kernel.getNode(b2)?.parentId, page.id);
  assert.deepEqual(kernel.getNode(b2)?.children, [b3]);

  // Undo outdent restores b2 and b3 under b1
  const undoRes = kernel.undo();
  assert.equal(undoRes.applied, true);
  assert.equal(undoRes.conflicts.length, 0);
  assert.equal(kernel.getNode(b2)?.parentId, b1);
  assert.deepEqual(kernel.getNode(b1)?.children, [b2, b3]);

  await kernel.dispose();
});

test('Client Integration: wiki-links, #tags, and multi-dimensional table query', async () => {
  const { kernel } = await createTestKernel();

  const { node: targetPage } = kernel.nodes.ensureRoot('Design System');
  const { node: notesPage } = kernel.nodes.ensureRoot('Weekly Notes');
  const { nodeId: taskId } = kernel.nodes.createChild(
    notesPage.id,
    null,
    'TODO Review [[Design System]] #ui',
  );
  assert.ok(taskId);

  // Backlinks & tag index queries
  const linked = kernel.query.getLinkedReferences(targetPage.id);
  assert.equal(linked.length, 1);
  assert.equal(linked[0].items[0].node.id, taskId);

  const tagged = kernel.query.getNodesByTag('ui');
  assert.equal(tagged.some((n) => n.id === taskId), true);

  // Table query filtering by $tags contains '任务'
  const tasksRes = kernel.query.queryTableRows({
    scope: 'nodes',
    layout: 'table',
    filters: [{ id: 'f1', field: '$tags', operator: 'contains', value: '任务' }],
    sorts: [],
    groupBy: null,
    columns: [],
  });
  assert.equal(tasksRes.rows.some((r) => r.node.id === taskId), true);

  // Rename root updates [[Design System]] -> [[Design Tokens]]
  const renameRes = kernel.nodes.renameRoot(targetPage.id, 'Design Tokens');
  assert.equal(renameRes.ok, true);
  assert.equal(kernel.getNode(taskId)?.content, 'TODO Review [[Design Tokens]] #ui');

  await kernel.dispose();
});

test('Client Integration: undo × sync interleave reconciles navigation, selection, and conflicts', async () => {
  const { kernel, advanceClock } = await createTestKernel(1_700_000_000_000);

  const { node: page } = kernel.nodes.ensureRoot('Sync Page');
  const { nodeId: blockId } = kernel.nodes.createChild(page.id, null, 'Initial local text');
  assert.ok(blockId);

  // Edit block with UI selection metadata
  advanceClock(1500);
  kernel.nodes.updateContent(blockId, 'Local edit', {
    meta: {
      before: { blockId, cursorOffset: 4, isEditing: true },
      after: { blockId, cursorOffset: 10, isEditing: true },
    },
  });

  // Simulate remote sync updating the same block with a newer timestamp
  const currentBlock = kernel.getNode(blockId)!;
  const remoteTs = Math.max(kernel.hlc.now(), currentBlock.updatedAt) + 5000;
  const remoteNode: InwardNode = {
    ...currentBlock,
    content: 'Remote device edit',
    updatedAt: remoteTs,
    fieldUpdatedAt: { ...currentBlock.fieldUpdatedAt, content: remoteTs },
  };
  kernel.sync.applyRemoteDelta({
    since: 0,
    nodes: [remoteNode],
    propertyDefs: [],
    serverTime: remoteTs,
  });

  // Attempting to undo local edit detects conflict and preserves remote edit
  const undoResult = kernel.undo();
  assert.equal(undoResult.conflicts.includes(blockId), true);
  assert.equal(kernel.getNode(blockId)?.content, 'Remote device edit');

  // Reconcile navigation & selection when active page is deleted by remote sync
  const navState = {
    ...createInitialNavigationState(),
    viewMode: 'page' as const,
    activePageId: page.id,
    zoomedBlockId: blockId,
  };
  const selState = {
    ...createInitialSelectionState(),
    activeBlockId: blockId,
    isEditingBlock: true,
  };

  const deletedPage: InwardNode = {
    ...kernel.getNode(page.id)!,
    deletedAt: kernel.hlc.now() + 10_000,
    updatedAt: kernel.hlc.now() + 10_000,
  };
  kernel.sync.applyRemoteDelta({
    since: 0,
    nodes: [deletedPage],
    propertyDefs: [],
    serverTime: deletedPage.updatedAt,
  });

  const dbAfterSync = kernel.getDB();
  const navPatch = reconcileNavigationWithDB(navState, dbAfterSync);
  assert.equal(navPatch.viewMode, 'journals');
  assert.equal(navPatch.zoomedBlockId, null);

  const selPatch = reconcileSelectionWithDB(selState, dbAfterSync, {
    clearMultiSelection: true,
  });
  assert.deepEqual(selPatch.selectedBlockIds, []);

  // Restoring selection metadata for an intact node succeeds
  const intactRestored = restoreSelectionFromMeta(0, dbAfterSync, {
    blockId,
    cursorOffset: 3,
    isEditing: true,
  });
  assert.equal(intactRestored.activeBlockId, blockId);
  assert.equal(intactRestored.cursorRequest?.offset, 3);

  await kernel.dispose();
});

test('Client Integration: built-in plugins register commands/slots, deactivate cleanly, and respect safeMode', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  let thirdPartyActivated = false;

  const thirdPartyPlugin: KernelPlugin = {
    manifest: {
      id: 'community.sample',
      name: 'Sample Third Party',
      version: '0.1.0',
      engine: '^3.0.0',
      builtin: false,
    },
    activate() {
      thirdPartyActivated = true;
    },
  };

  await kernel.init({
    storage,
    deviceId: 'test-plugins',
    safeMode: true,
    plugins: [...BUILTIN_PLUGINS, thirdPartyPlugin],
    persistDebounceMs: 5000,
    syncDebounceMs: 60_000,
    initialDbFactory: () => ensureSystemViewNodes(createEmptyDB()),
  });

  try {
    // safeMode: true activates all built-in plugins and skips third-party plugin
    for (const p of BUILTIN_PLUGINS) {
      assert.equal(kernel.plugins.isActive(p.manifest.id), true);
    }
    assert.equal(thirdPartyActivated, false);
    assert.equal(kernel.plugins.isActive('community.sample'), false);

    // GTD commands work through kernel command registry
    const { node: page } = kernel.nodes.ensureRoot('Plugin Tasks');
    const { nodeId: taskId } = kernel.nodes.createChild(page.id, null, 'Write docs');
    assert.ok(taskId);

    await kernel.commands.execute('node.toggleTodo', { nodeId: taskId });
    assert.equal(kernel.getNode(taskId)?.content, 'TODO Write docs');

    await kernel.commands.execute('node.cycleTaskStatus', { nodeId: taskId });
    assert.equal(kernel.getNode(taskId)?.content, 'DOING Write docs');

    await kernel.commands.execute('node.toggleTimer', { nodeId: taskId });
    assert.ok(kernel.getNode(taskId)?.timerStartedAt);

    // UI layout & theme token command updates active tokens
    await kernel.commands.execute('ui.setThemeTokens', {
      tokens: { accent: '#b45309' },
    });
    assert.equal(getActiveThemeTokens().accent, '#b45309');
    resetThemeTokens();

    // Deactivating gtd-tasks removes its commands and block.trailing slot contribution
    assert.equal(
      kernel.extensions.getSlot('block.trailing').some((s) => s.id === 'inward.gtd-tasks.controls'),
      true,
    );
    await kernel.plugins.deactivate('inward.gtd-tasks');
    assert.equal(kernel.commands.get('node.toggleTodo'), undefined);
    assert.equal(kernel.extensions.getSlot('block.trailing').length, 0);

    // Deactivating latex-suite removes its editor.extensions slot contribution
    assert.equal(
      kernel.extensions.getSlot('editor.extensions').some((s) => s.id === 'inward.latex-suite.cm'),
      true,
    );
    await kernel.plugins.deactivate('inward.latex-suite');
    assert.equal(kernel.commands.get('latex.insertInlineMath'), undefined);
    assert.equal(
      kernel.extensions.getSlot('editor.extensions').some((s) => s.id === 'inward.latex-suite.cm'),
      false,
    );
  } finally {
    await kernel.dispose();
  }
});

test('Client Integration: custom view.renderer and property.renderer slots register and clean up on deactivate', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();

  const customRendererPlugin: KernelPlugin = {
    manifest: {
      id: 'community.custom-renderers',
      name: 'Custom Renderers',
      version: '0.1.0',
      engine: '^3.0.0',
      builtin: false,
      capabilities: ['ui:slots'],
    },
    activate(ctx) {
      ctx.registerExtension('view.renderer', {
        id: 'community.custom-renderers.timeline',
        layout: 'timeline',
        label: 'Timeline',
        render: () => null,
      });
      ctx.registerExtension('property.renderer', {
        id: 'community.custom-renderers.rating',
        propertyType: 'rating',
        renderCell: () => null,
      });
    },
  };

  await kernel.init({
    storage,
    deviceId: 'test-custom-slots',
    safeMode: false,
    plugins: [customRendererPlugin],
    persistDebounceMs: 5000,
    syncDebounceMs: 60_000,
    initialDbFactory: () => ensureSystemViewNodes(createEmptyDB()),
  });

  try {
    assert.equal(kernel.plugins.isActive('community.custom-renderers'), true);
    assert.equal(
      kernel.extensions
        .getSlot('view.renderer')
        .some((s) => s.id === 'community.custom-renderers.timeline' && s.layout === 'timeline'),
      true,
    );
    assert.equal(
      kernel.extensions
        .getSlot('property.renderer')
        .some((s) => s.id === 'community.custom-renderers.rating' && s.propertyType === 'rating'),
      true,
    );

    await kernel.plugins.deactivate('community.custom-renderers');
    assert.equal(kernel.plugins.isActive('community.custom-renderers'), false);
    assert.equal(kernel.extensions.getSlot('view.renderer').length, 0);
    assert.equal(kernel.extensions.getSlot('property.renderer').length, 0);
  } finally {
    await kernel.dispose();
  }
});


test('Client Integration: createSeedDB reset restores non-empty demo vault with pages and tasks', async () => {
  const { createSeedDB } = await import('@inward/core');
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();

  await kernel.init({
    storage,
    deviceId: 'test-seed-reset',
    persistDebounceMs: 5000,
    syncDebounceMs: -1,
    initialDbFactory: () => ensureSystemViewNodes(createEmptyDB()),
  });

  try {
    const emptyCount = Object.keys(kernel.getDB().nodes).length;
    kernel.tx('resetDemoData', () => ensureSystemViewNodes(createSeedDB()), {
      source: 'user',
      recordHistory: true,
    });
    const resetDb = kernel.getDB();
    const resetCount = Object.keys(resetDb.nodes).length;
    assert.ok(resetCount > emptyCount, `Expected seed reset to add nodes (${resetCount} > ${emptyCount})`);
    assert.ok(Object.keys(resetDb.propertyDefs).length > 0, 'Expected seed reset to include propertyDefs');
  } finally {
    await kernel.dispose();
  }
});

test('10: client kernel consolidates moveToTarget, pasteSubtrees, batchDelete, and restoreNode', async () => {
  const { kernel } = await createTestKernel();
  try {
    const { node: pageA } = kernel.nodes.ensureRoot('Page A');
    const { node: pageB } = kernel.nodes.ensureRoot('Page B');
    const { nodeId: b1 } = kernel.nodes.createChild(pageA.id, null, 'Movable');
    assert.ok(b1);

    const mv = kernel.tree.moveToTarget(b1, pageB.id, 'inside');
    assert.equal(mv.ok, true);
    assert.equal(mv.focusNodeId, b1);
    assert.equal(kernel.getNode(b1)?.parentId, pageB.id);

    const paste = kernel.tree.pasteSubtrees({
      parentId: pageA.id,
      subtrees: [{ content: 'Pasted', children: [] }],
    });
    assert.equal(paste.insertedIds.length, 1);

    const del = kernel.trash.batchDelete([b1, paste.insertedIds[0]]);
    assert.equal(del.deletedCount, 2);
    assert.equal(del.skippedCount, 0);
    assert.ok(kernel.getNode(b1)?.deletedAt);
    assert.ok(kernel.getNode(paste.insertedIds[0])?.deletedAt);

    assert.equal(kernel.undo().applied, true);
    assert.equal(kernel.getNode(b1)?.deletedAt ?? null, null);
    assert.equal(kernel.getNode(paste.insertedIds[0])?.deletedAt ?? null, null);
  } finally {
    await kernel.dispose();
  }
});

test('12: TauriSqliteStorageAdapter uses incremental StorageChanges only after initial save', async () => {
  const { db, node } = ensureRootNode(createEmptyDB(), 'SQLite Incremental');
  const c1 = node.children[0];
  const { db: db2, focusNodeId: c2 } = (() => {
    const r = ensureRootNode(db, 'Other');
    return { db: r.db, focusNodeId: r.node.children[0] };
  })();
  assert.ok(c2);

  const writtenIds: string[][] = [];
  const storage = new TauriSqliteStorageAdapter({
    open: async () => ({ execute: async () => {}, select: async <T>() => [] as T }),
    commit: async (batch) => {
      writtenIds.push(batch.nodes.map((n) => n.id));
    },
  });

  // Cold save (lastSaved === null) must write all nodes even if changes is passed
  await storage.save(db2, undefined, { nodeIds: [c1], propertyDefIds: [] });
  assert.equal(writtenIds[0].length, Object.keys(db2.nodes).length);

  // Subsequent save with changes only inspects & writes the specified changed IDs
  const db3 = updateNodeContent(db2, c1, 'incremental edit');
  await storage.save(db3, undefined, { nodeIds: [c1], propertyDefIds: [] });
  assert.deepEqual(writtenIds[1], [c1]);
});
