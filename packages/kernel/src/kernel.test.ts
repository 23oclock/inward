import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MemoryStorageAdapter,
  computeDeltaSince,
  createChildNode,
  createEmptyDB,
  createSeedDB,
  ensureRootNode,
  getLinkedReferences as coreGetLinkedReferences,
  toggleNodeTodo,
  updateNodeContent,
  type InwardDB,
  type InwardNode,
  type LocalSyncState,
} from '@inward/core';
import {
  HybridLogicalClock,
  compareHlc,
  createInwardKernel,
  runMigrations,
  type KernelPlugin,
  type Migration,
} from './index.ts';

function makeNode(overrides: Partial<InwardNode> & { id: string }): InwardNode {
  return {
    parentId: null,
    rootId: overrides.id,
    children: [],
    content: '',
    collapsed: false,
    refs: [],
    nodeRefs: [],
    tags: [],
    properties: {},
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
    ...overrides,
  };
}

class ControlledStorage extends MemoryStorageAdapter {
  attempts: Array<{ resolve(): void; reject(error: Error): void; db: InwardDB; syncState?: LocalSyncState }> = [];
  private started = Promise.withResolvers<void>();
  active = 0;
  peak = 0;

  async attempt(index: number) {
    while (!this.attempts[index]) await this.started.promise;
    return this.attempts[index];
  }

  override save(db: InwardDB, syncState?: LocalSyncState) {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.peak = Math.max(this.peak, ++this.active);
    const done = promise.then(() => super.save(db, syncState)).finally(() => {
      this.active--;
    });
    this.attempts.push({ resolve, reject, db, syncState });
    this.started.resolve();
    this.started = Promise.withResolvers<void>();
    return done;
  }
}

test('02: timer and concurrent flushes serialize writes and wait for their target', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
  const storage = new ControlledStorage();
  const kernel = createInwardKernel();
  await kernel.init({ storage, deviceId: 'race', initialDbFactory: () => createEmptyDB(), persistDebounceMs: 800 });
  const { node } = kernel.nodes.ensureRoot('Inbox');
  const id = node.children[0];
  kernel.nodes.updateContent(id, 'v1');
  t.mock.timers.tick(800);
  const first = await storage.attempt(0);
  const early = kernel.flushPersist();
  kernel.nodes.updateContent(id, 'v2');
  t.mock.timers.tick(800);
  kernel.nodes.updateContent(id, 'v3');
  let finished = false;
  const flush = kernel.flushPersist().then(() => { finished = true; });
  first.resolve();
  await early;
  const second = await storage.attempt(1);
  assert.equal((await storage.load())?.nodes[id].content, 'v1');
  assert.equal(second.db.nodes[id].content, 'v3');
  assert.equal(finished, false);
  second.resolve();
  await flush;
  await kernel.dispose();
  assert.equal(storage.peak, 1);
  assert.equal(storage.attempts.length, 2);
  assert.equal(storage.active, 0);
  assert.equal((await storage.load())?.nodes[id].content, 'v3');
});

test('02: timer failure reports once, retry persists latest edit across restart', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
  const storage = new ControlledStorage();
  const kernel = createInwardKernel();
  await kernel.init({ storage, deviceId: 'retry', initialDbFactory: () => createEmptyDB() });
  const errors: unknown[] = [];
  const saved: number[] = [];
  kernel.events.on('persist:error', event => errors.push(event.error));
  kernel.events.on('persist:saved', event => saved.push(event.version));
  const { node } = kernel.nodes.ensureRoot('Unsaved');
  const id = node.children[0];
  t.mock.timers.tick(800);
  const first = await storage.attempt(0);
  kernel.nodes.updateContent(id, 'latest');
  const flush = kernel.flushPersist();
  const failure = new Error('disk full');
  first.reject(failure);
  await assert.rejects(flush, /disk full/);
  assert.deepEqual(errors, [failure]);
  assert.deepEqual(saved, []);
  assert.equal(await storage.load(), null);
  const retry = kernel.flushPersist();
  (await storage.attempt(1)).resolve();
  await retry;
  assert.deepEqual(saved, [2]);
  await kernel.dispose();
  const restarted = createInwardKernel();
  await restarted.init({ storage, deviceId: 'retry' });
  assert.equal(restarted.getNode(id)?.content, 'latest');
  await restarted.dispose();
});

test('02: a transaction listener can flush immediately and retry without another edit', async () => {
  const storage = new MemoryStorageAdapter();
  let fail = true;
  const save = storage.save.bind(storage);
  storage.save = db => {
    if (fail) throw new Error('write denied');
    return save(db);
  };
  const kernel = createInwardKernel();
  await kernel.init({ storage, deviceId: 'listener', initialDbFactory: () => createEmptyDB() });
  let flush: Promise<void> | undefined;
  kernel.events.once('tx:applied', () => { flush = kernel.flushPersist(); });
  const { node } = kernel.nodes.ensureRoot('Inbox');
  assert.ok(flush);
  await assert.rejects(flush, /write denied/);
  fail = false;
  await kernel.flushPersist();
  assert.equal((await storage.load())?.nodes[node.id].content, 'Inbox');
  await kernel.dispose();
});

test('02: close drains edits during an active write and can retry a failed close', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1700000000000 });
  const storage = new ControlledStorage();
  const kernel = createInwardKernel();
  await kernel.init({ storage, deviceId: 'close', initialDbFactory: () => createEmptyDB() });
  const { node } = kernel.nodes.ensureRoot('Inbox');
  const id = node.children[0];
  t.mock.timers.tick(800);
  const first = await storage.attempt(0);
  const close = kernel.dispose();
  kernel.nodes.updateContent(id, 'pending');
  first.resolve();
  const second = await storage.attempt(1);
  kernel.nodes.updateContent(id, 'during close');
  second.resolve();
  (await storage.attempt(2)).reject(new Error('disk full'));
  await assert.rejects(close, /disk full/);
  const retry = kernel.dispose();
  (await storage.attempt(3)).resolve();
  await retry;
  assert.equal(storage.peak, 1);
  assert.equal((await storage.load())?.nodes[id].content, 'during close');
});

test('lifecycle, persistence, and clean dispose', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  let readyFired = false;
  kernel.events.on('app:ready', () => {
    readyFired = true;
  });

  await kernel.init({
    storage,
    deviceId: 'dev-a',
    persistDebounceMs: 20,
    initialDbFactory: () => createEmptyDB(),
  });

  try {
    assert.equal(readyFired, true);
    const { node } = kernel.nodes.ensureRoot('Inbox');
    assert.equal(kernel.getNode(node.id)?.content, 'Inbox');

    // dispose() flushes dirty state and clears timers
    await kernel.dispose();
    const saved = await storage.load();
    assert.ok(saved);
    assert.equal(saved.nodes[node.id]?.content, 'Inbox');
  } finally {
    await kernel.dispose();
  }
});

test('P-05: Undo x Sync interleave preserves non-overlapping remote edits and advances HLC', async () => {
  const storage = new MemoryStorageAdapter();
  let wallClock = Date.now() + 10_000;
  const kernel = createInwardKernel();

  await kernel.init({
    storage,
    deviceId: 'dev-local',
    clock: () => wallClock,
    persistDebounceMs: 5000,
    initialDbFactory: () => createEmptyDB(),
  });

  try {
    const { node: pageA } = kernel.nodes.ensureRoot('Page A');
    const childAId = pageA.children[0];
    kernel.nodes.updateContent(childAId, 'local v1');
    wallClock += 2000; // avoid 1s typing coalesce
    kernel.nodes.updateContent(childAId, 'local v2');

    // Remote device edits a different node (Page B) and syncs it in
    const remoteNodeB = makeNode({
      id: 'remote_page_b',
      content: 'Remote Page B',
      normalizedTitle: 'remote page b',
      updatedAt: 15_000,
    });
    const mergeRes = kernel.sync.applyRemoteDelta({
      since: 0,
      serverTime: 15_000,
      nodes: [remoteNodeB],
      propertyDefs: [],
    });
    assert.equal(mergeRes.mergedCount, 1);
    assert.equal(kernel.getNode('remote_page_b')?.content, 'Remote Page B');

    // Sync transaction must NOT enter undo stack; undo() should revert childAId to 'local v1'
    const undoRes = kernel.undo();
    assert.equal(undoRes.applied, true);
    assert.deepEqual(undoRes.conflicts, []);
    // Remote edit on Page B is preserved!
    assert.equal(kernel.getNode('remote_page_b')?.content, 'Remote Page B');
    // Local node reverted to 'local v1' with fresh HLC > remote serverTime (15_000)
    const reverted = kernel.getNode(childAId)!;
    assert.equal(reverted.content, 'local v1');
    assert.ok(reverted.updatedAt > 15_000, `Expected ${reverted.updatedAt} > 15000`);

    // Redo restores 'local v2' with even newer HLC
    const redoRes = kernel.redo();
    assert.equal(redoRes.applied, true);
    assert.equal(kernel.getNode(childAId)?.content, 'local v2');
    assert.ok((kernel.getNode(childAId)?.updatedAt ?? 0) > reverted.updatedAt);
  } finally {
    await kernel.dispose();
  }
});

test('P-05: Undo reports conflict when same node was modified by remote sync', async () => {
  const storage = new MemoryStorageAdapter();
  let wallClock = Date.now() + 10_000;
  const kernel = createInwardKernel();

  await kernel.init({
    storage,
    deviceId: 'dev-local',
    clock: () => wallClock,
    persistDebounceMs: 5000,
    initialDbFactory: () => createEmptyDB(),
  });

  try {
    const { node: pageA } = kernel.nodes.ensureRoot('Page A');
    const childAId = pageA.children[0];
    kernel.nodes.updateContent(childAId, 'local edit');

    // Remote device overwrites the exact same node with newer timestamp
    const currentChild = kernel.getNode(childAId)!;
    const remoteTs = Math.max(wallClock, currentChild.updatedAt) + 20_000;
    kernel.sync.applyRemoteDelta({
      since: 0,
      serverTime: remoteTs,
      nodes: [
        {
          ...currentChild,
          content: 'remote overwrite',
          updatedAt: remoteTs,
        },
      ],
      propertyDefs: [],
    });

    const events: Array<{ conflicts: string[] }> = [];
    kernel.events.on('tx:undone', (e) => events.push({ conflicts: e.conflicts }));

    const undoRes = kernel.undo();
    assert.equal(undoRes.applied, false);
    assert.deepEqual(undoRes.conflicts, [childAId]);
    assert.equal(kernel.getNode(childAId)?.content, 'remote overwrite');
    assert.equal(events.length, 0);
  } finally {
    await kernel.dispose();
  }
});

test('P-06: HLC handles 5-minute lagging physical clock', async () => {
  const fiveMinMs = 5 * 60 * 1000;
  let laggingClock = 1_000_000;
  const hlc = new HybridLogicalClock('dev-lag', () => laggingClock);

  const remoteTs = laggingClock + fiveMinMs;
  hlc.receive(remoteTs);
  const localAfterReceive = hlc.tick();
  assert.ok(localAfterReceive > remoteTs);
  assert.ok(hlc.tick() > localAfterReceive);
  assert.ok(compareHlc(100, 'a', 100, 'b') < 0);

  // Full kernel integration with lagging clock
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-lag',
    clock: () => laggingClock,
    persistDebounceMs: 5000,
    initialDbFactory: () => createEmptyDB(),
  });

  try {
    const remoteNode = makeNode({
      id: 'shared_node',
      content: 'from fast device',
      updatedAt: laggingClock + fiveMinMs,
    });
    kernel.sync.applyRemoteDelta({
      since: 0,
      serverTime: laggingClock + fiveMinMs,
      nodes: [remoteNode],
      propertyDefs: [],
    });

    kernel.nodes.updateContent('shared_node', 'edited on lagging device');
    const updated = kernel.getNode('shared_node')!;
    assert.equal(updated.content, 'edited on lagging device');
    assert.ok(updated.updatedAt > remoteNode.updatedAt);
  } finally {
    await kernel.dispose();
  }
});

test('P-15: subscribeNode notifies only listeners of modified nodes', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-a',
    persistDebounceMs: 5000,
    initialDbFactory: () => createEmptyDB(),
  });

  try {
    const { node: p1 } = kernel.nodes.ensureRoot('Page 1');
    const { node: p2 } = kernel.nodes.ensureRoot('Page 2');
    const c1 = p1.children[0];
    const c2 = p2.children[0];

    const calls1: Array<string | undefined> = [];
    const calls2: Array<string | undefined> = [];

    const unsub1 = kernel.subscribeNode(c1, (n) => calls1.push(n?.content));
    const unsub2 = kernel.subscribeNode(c2, (n) => calls2.push(n?.content));

    kernel.nodes.updateContent(c1, 'changed 1');
    assert.deepEqual(calls1, ['changed 1']);
    assert.deepEqual(calls2, []);

    unsub1();
    unsub2();
    kernel.nodes.updateContent(c1, 'changed again');
    assert.deepEqual(calls1, ['changed 1']);
  } finally {
    await kernel.dispose();
  }
});

test('DerivedIndexes maintain backlinks, tags, journals, and search tokens incrementally', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-a',
    persistDebounceMs: 5000,
    initialDbFactory: () => createEmptyDB(),
  });

  try {
    const { node: journal } = kernel.nodes.ensureJournal('2026-12-31');
    assert.equal(kernel.query.getJournalByDate('2026-12-31')?.id, journal.id);

    const { nodeId: blockId } = kernel.nodes.createChild(
      journal.id,
      null,
      'Reading [[Clean Architecture]] #reading',
    );
    assert.ok(blockId);

    assert.equal(kernel.query.getBacklinks('Clean Architecture').length, 1);
    assert.equal(kernel.query.getNodesByTag('reading').length, 1);
    assert.equal(kernel.query.searchTokens('clean architecture').length, 1);

    // Updating content removes old index entries and adds new ones
    kernel.nodes.updateContent(blockId, 'Studying [[Kernel Design]] #systems');
    assert.equal(kernel.query.getBacklinks('Clean Architecture').length, 0);
    assert.equal(kernel.query.getBacklinks('Kernel Design').length, 1);
    assert.equal(kernel.query.getNodesByTag('reading').length, 0);
    assert.equal(kernel.query.getNodesByTag('systems').length, 1);
    assert.equal(kernel.query.searchTokens('clean').length, 0);
    assert.equal(kernel.query.searchTokens('kernel').length, 1);
  } finally {
    await kernel.dispose();
  }
});

test('CommandRegistry enforces `when` and `argsSchema`', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-a',
    persistDebounceMs: 5000,
    initialDbFactory: () => createEmptyDB(),
  });

  try {
    let executedWith: unknown = null;
    const disp = kernel.commands.register<{ text: string }>({
      id: 'test.echo',
      title: 'Echo',
      argsSchema: {
        type: 'object',
        required: ['text'],
        properties: { text: { type: 'string' } },
      },
      when: (ctx) => Boolean(ctx.ui.canEcho),
      run: (_ctx, args) => {
        executedWith = args.text;
      },
    });

    assert.equal(kernel.commands.list({ kernel, ui: { canEcho: false } }).length, 0);
    assert.equal(kernel.commands.list({ kernel, ui: { canEcho: true } }).length, 1);

    await assert.rejects(
      () => kernel.commands.execute('test.echo', { text: 'hi' }, { canEcho: false }),
      /disabled/,
    );
    await assert.rejects(
      () => kernel.commands.execute('test.echo', {}, { canEcho: true }),
      /Missing required argument/,
    );

    await kernel.commands.execute('test.echo', { text: 'hello' }, { canEcho: true });
    assert.equal(executedWith, 'hello');

    disp.dispose();
    assert.equal(kernel.commands.get('test.echo'), undefined);
  } finally {
    await kernel.dispose();
  }
});

test('PluginManager: Disposable cleanup, error isolation, safeMode, migrateData, and batchId', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();

  let customDisposed = false;
  let migratedFrom: number | null = null;
  let nonBuiltinActivated = false;

  const builtinPlugin: KernelPlugin = {
    manifest: {
      id: 'inward.builtin-test',
      name: 'Builtin Test',
      version: '1.0.0',
      engine: '^3.0.0',
      builtin: true,
      dataVersion: 2,
    },
    migrateData(fromVersion, ctx) {
      migratedFrom = fromVersion;
      ctx.storage.set('migrated', true);
    },
    activate(ctx) {
      ctx.registerCommand({
        id: 'plugin.batchCreate',
        title: 'Batch Create',
        run: () => {
          const { node } = ctx.kernel.nodes.ensureRoot('BatchPage', {
            source: 'plugin',
            pluginId: 'inward.builtin-test',
            batchId: 'batch-1',
          });
          ctx.kernel.nodes.createChild(node.id, null, 'Child 1', {
            source: 'plugin',
            pluginId: 'inward.builtin-test',
            batchId: 'batch-1',
          });
        },
      });
      ctx.track(() => {
        customDisposed = true;
      });
    },
  };

  const brokenPlugin: KernelPlugin = {
    manifest: {
      id: 'inward.broken',
      name: 'Broken',
      version: '1.0.0',
      engine: '^3.0.0',
      builtin: true,
    },
    activate() {
      throw new Error('boom');
    },
  };

  const thirdPartyPlugin: KernelPlugin = {
    manifest: {
      id: 'community.extra',
      name: 'Third Party',
      version: '1.0.0',
      engine: '^3.0.0',
      builtin: false,
    },
    activate() {
      nonBuiltinActivated = true;
    },
  };

  await kernel.init({
    storage,
    deviceId: 'dev-a',
    persistDebounceMs: 5000,
    safeMode: true,
    plugins: [brokenPlugin, builtinPlugin, thirdPartyPlugin],
    initialDbFactory: () => createEmptyDB(),
  });

  try {
    // Error isolation: brokenPlugin failed, builtinPlugin still activated
    assert.equal(kernel.plugins.isActive('inward.broken'), false);
    assert.equal(kernel.plugins.isActive('inward.builtin-test'), true);
    assert.equal(kernel.plugins.getErrors().length, 1);
    assert.equal(kernel.plugins.getErrors()[0].pluginId, 'inward.broken');

    // safeMode skipped non-builtin plugin
    assert.equal(nonBuiltinActivated, false);
    assert.equal(kernel.plugins.isActive('community.extra'), false);

    // migrateData ran
    assert.equal(migratedFrom, 0);
    assert.equal(kernel.plugins.getStorage('inward.builtin-test').get('migrated'), true);

    // batchId coalesces multiple tx() calls into 1 undo step
    await kernel.commands.execute('plugin.batchCreate');
    assert.ok(kernel.nodes.findByTitle('BatchPage'));
    const undoRes = kernel.undo();
    assert.equal(undoRes.applied, true);
    assert.equal(kernel.nodes.findByTitle('BatchPage'), undefined);

    // Deactivation cleans up commands and tracked disposables
    await kernel.plugins.deactivate('inward.builtin-test');
    assert.equal(customDisposed, true);
    assert.equal(kernel.commands.get('plugin.batchCreate'), undefined);
  } finally {
    await kernel.dispose();
  }
});

test('Migrations run sequentially on kernel.init()', async () => {
  const storage = new MemoryStorageAdapter();
  const legacySnapshot = {
    version: 1,
    nodes: {
      n1: makeNode({ id: 'n1', content: 'Legacy Page', normalizedTitle: 'legacy page' }),
    },
    propertyDefs: {},
  } as unknown as InwardDB;
  await storage.save(legacySnapshot);

  const migrations: Migration[] = [
    {
      from: 1,
      to: 2,
      migrate: (raw, ctx) => {
        const obj = raw as { version: number; nodes: Record<string, InwardNode>; propertyDefs: Record<string, never> };
        return {
          ...obj,
          version: 2,
          nodes: {
            ...obj.nodes,
            n1: {
              ...obj.nodes.n1,
              updatedAt: ctx.now,
            },
          },
        };
      },
    },
  ];

  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-a',
    clock: () => 42_000,
    migrations,
    persistDebounceMs: 5000,
  });

  try {
    assert.equal(kernel.getDB().version, 2);
    assert.equal(kernel.getNode('n1')?.updatedAt, 42_000);
    // Direct runMigrations check
    const direct = runMigrations(
      { version: 1, nodes: { n1: makeNode({ id: 'n1' }) }, propertyDefs: {} },
      migrations,
      { now: 99, today: '2026-12-31', nextId: () => 'x' },
    ) as InwardDB;
    assert.equal(direct.nodes.n1.updatedAt, 99);
  } finally {
    await kernel.dispose();
  }
});

test('Core-vs-Kernel equivalence for node & task operations', async () => {
  // 1. Direct @inward/core pipeline
  let coreDb = createSeedDB();
  const coreRootRes = ensureRootNode(coreDb, 'Equiv Test');
  coreDb = coreRootRes.db;
  const coreChildRes = createChildNode(coreDb, coreRootRes.node.id, 'Buy milk #errands');
  coreDb = coreChildRes.db;
  coreDb = toggleNodeTodo(coreDb, coreChildRes.focusNodeId!);
  coreDb = updateNodeContent(coreDb, coreChildRes.focusNodeId!, 'TODO Buy oat milk #errands');

  // 2. @inward/kernel service pipeline
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-equiv',
    persistDebounceMs: 5000,
    initialDbFactory: () => createSeedDB(),
  });

  try {
    const { node: kRoot } = kernel.nodes.ensureRoot('Equiv Test');
    const { nodeId: kChildId } = kernel.nodes.createChild(kRoot.id, null, 'Buy milk #errands');
    assert.ok(kChildId);
    kernel.nodes.toggleTodo(kChildId);
    kernel.nodes.updateContent(kChildId, 'TODO Buy oat milk #errands');

    const coreChild = coreDb.nodes[coreChildRes.focusNodeId!]!;
    const kernelChild = kernel.getNode(kChildId)!;

    assert.equal(kernelChild.content, coreChild.content);
    assert.deepEqual(kernelChild.tags, coreChild.tags);
    assert.deepEqual(kernelChild.refs, coreChild.refs);
  } finally {
    await kernel.dispose();
  }
});


test('ExtensionRegistry.getSlot returns reference-stable frozen arrays for useSyncExternalStore', () => {
  const kernel = createInwardKernel();
  const empty1 = kernel.extensions.getSlot('block.trailing' as never);
  const empty2 = kernel.extensions.getSlot('block.trailing' as never);
  assert.strictEqual(empty1, empty2);
  assert.equal(Object.isFrozen(empty1), true);

  const disp = kernel.extensions.register('block.trailing' as never, { id: 'w1' } as never);
  const filled1 = kernel.extensions.getSlot('block.trailing' as never);
  const filled2 = kernel.extensions.getSlot('block.trailing' as never);
  assert.strictEqual(filled1, filled2);
  assert.equal(filled1.length, 1);
  assert.equal(Object.isFrozen(filled1), true);

  disp.dispose();
  const afterDispose = kernel.extensions.getSlot('block.trailing' as never);
  assert.strictEqual(afterDispose, empty1);
});

test('kernel.subscribe and subscribeNode work when registered before init()', async () => {
  const kernel = createInwardKernel();
  const storage = new MemoryStorageAdapter();
  const seed = createSeedDB();
  const firstNodeId = Object.keys(seed.nodes)[0];
  assert.ok(firstNodeId);

  let globalHits = 0;
  let nodeHits = 0;
  let lastSeenContent: string | undefined;

  kernel.subscribe(() => {
    globalHits += 1;
  });
  kernel.subscribeNode(firstNodeId, (node) => {
    nodeHits += 1;
    lastSeenContent = node?.content;
  });

  await kernel.init({
    storage,
    deviceId: 'dev-early-sub',
    persistDebounceMs: 5000,
    initialDbFactory: () => seed,
  });

  try {
    assert.equal(globalHits, 1);
    assert.equal(nodeHits, 1);
    assert.equal(lastSeenContent, seed.nodes[firstNodeId].content);

    kernel.nodes.updateContent(firstNodeId, 'Updated after init');
    assert.equal(globalHits, 2);
    assert.equal(nodeHits, 2);
    assert.equal(lastSeenContent, 'Updated after init');
  } finally {
    await kernel.dispose();
  }
});

test('syncDebounceMs < 0 disables automatic TxEngine sync timer', async () => {
  const kernel = createInwardKernel();
  const storage = new MemoryStorageAdapter();
  let syncCalls = 0;

  await kernel.init({
    storage,
    deviceId: 'dev-no-autosync',
    persistDebounceMs: 5000,
    syncDebounceMs: -1,
    syncTransport: {
      async pull(since) {
        syncCalls += 1;
        return { since, nodes: [], propertyDefs: [], serverTime: since };
      },
      async push() {
        syncCalls += 1;
        return { serverTime: 1, accepted: true };
      },
    },
    initialDbFactory: () => createEmptyDB(),
  });

  try {
    kernel.nodes.ensureRoot('NoAutoSync');
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(syncCalls, 0);
  } finally {
    await kernel.dispose();
  }
});

test('06: outbox survives offline restart and lost response, and ack only clears matching versions', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-outbox-restart',
    initialDbFactory: () => createEmptyDB(),
    syncDebounceMs: -1,
  });

  const { node: page } = kernel.nodes.ensureRoot('Inbox');
  const childId = page.children[0];
  kernel.nodes.updateContent(childId, 'v1 content');
  const prop = kernel.schema.createPropertyDef({ name: 'Priority', type: 'text' });

  await kernel.flushPersist();
  const savedBeforeRestart = storage.getSyncState();
  assert.ok(savedBeforeRestart);
  assert.ok(savedBeforeRestart.localVersion > 0);
  assert.equal((savedBeforeRestart.outbox[`node:${childId}`]?.value as InwardNode).content, 'v1 content');
  assert.equal(savedBeforeRestart.outbox[`propertyDef:${prop.id}`]?.id, prop.id);
  await kernel.dispose();

  // Restart #1: outbox and localVersion are restored intact
  const restarted = createInwardKernel();
  await restarted.init({ storage, deviceId: 'dev-outbox-restart', syncDebounceMs: -1 });
  const batch1 = restarted.sync.takeOutboxBatch();
  assert.equal(batch1.delta.nodes.some((n) => n.id === childId && n.content === 'v1 content'), true);
  assert.equal(batch1.delta.propertyDefs.some((d) => d.id === prop.id), true);

  // Simulate lost response (no ackOutbox called) and restart #2
  await restarted.dispose();
  const restarted2 = createInwardKernel();
  await restarted2.init({ storage, deviceId: 'dev-outbox-restart', syncDebounceMs: -1 });
  const retryBatch = restarted2.sync.takeOutboxBatch();
  assert.equal(retryBatch.localVersion, batch1.localVersion);
  assert.deepEqual(retryBatch.versions, batch1.versions);

  // Edit same node during in-flight upload (v2) before acknowledging batch1
  restarted2.nodes.updateContent(childId, 'v2 in-flight');
  const ack1 = restarted2.sync.ackOutbox(retryBatch.versions);
  assert.equal(ack1.retained.includes(`node:${childId}`), true);
  assert.equal(ack1.acknowledged.includes(`node:${childId}`), false);
  assert.equal(ack1.acknowledged.includes(`propertyDef:${prop.id}`), true);

  const batch2 = restarted2.sync.takeOutboxBatch();
  assert.equal(batch2.entries.length, 1);
  assert.equal((batch2.entries[0].value as InwardNode).content, 'v2 in-flight');

  const ack2 = restarted2.sync.ackOutbox(batch2.versions);
  assert.deepEqual(ack2.acknowledged, [`node:${childId}`]);
  assert.deepEqual(ack2.retained, []);
  await restarted2.flushPersist();
  await restarted2.dispose();

  const restarted3 = createInwardKernel();
  await restarted3.init({ storage, deviceId: 'dev-outbox-restart', syncDebounceMs: -1 });
  assert.equal(restarted3.sync.getPendingOutboxCount(), 0);
  await restarted3.dispose();
});

test('06: outbox handles soft delete, in-flight delete, hard purge, undo/redo, and plugin/sync filtering', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-outbox-cases',
    initialDbFactory: () => createEmptyDB(),
    syncDebounceMs: -1,
  });

  const { node: page } = kernel.nodes.ensureRoot('Notes');
  const { nodeId: blockId } = kernel.nodes.createChild(page.id, null, 'initial');
  assert.ok(blockId);
  kernel.sync.ackOutbox(kernel.sync.takeOutboxBatch().versions);

  // Edit v1 -> take batch -> soft delete v2 during upload -> ack(v1) retains tombstone
  kernel.nodes.updateContent(blockId, 'before delete');
  const batchBeforeDelete = kernel.sync.takeOutboxBatch();
  kernel.trash.deleteNode(blockId);
  const ackStale = kernel.sync.ackOutbox(batchBeforeDelete.versions);
  assert.equal(ackStale.retained.includes(`node:${blockId}`), true);

  await kernel.flushPersist();
  await kernel.dispose();

  // Restart preserves soft-delete tombstone in outbox until acked
  const restarted = createInwardKernel();
  await restarted.init({ storage, deviceId: 'dev-outbox-cases', syncDebounceMs: -1 });
  const deleteBatch = restarted.sync.takeOutboxBatch();
  const deletedEntry = deleteBatch.delta.nodes.find((n) => n.id === blockId);
  assert.ok(deletedEntry?.deletedAt);
  restarted.sync.ackOutbox(deleteBatch.versions);
  assert.equal(restarted.sync.getPendingOutboxCount(), 0);

  // Hard purge writes/keeps tombstone in outbox
  restarted.trash.purgeNode(blockId);
  const purgeBatch = restarted.sync.takeOutboxBatch();
  const purgedEntry = purgeBatch.delta.nodes.find((n) => n.id === blockId);
  assert.ok(purgedEntry?.deletedAt);
  restarted.sync.ackOutbox(purgeBatch.versions);

  // Undo & redo enqueue restored/reapplied state and advance localVersion
  const { nodeId: undoBlock } = restarted.nodes.createChild(page.id, null, 'first');
  assert.ok(undoBlock);
  restarted.nodes.updateContent(undoBlock, 'second');
  const vBeforeUndo = restarted.sync.getSyncState().localVersion;
  assert.equal(restarted.undo().applied, true);
  const vAfterUndo = restarted.sync.getSyncState().localVersion;
  assert.ok(vAfterUndo > vBeforeUndo);
  assert.equal(
    (restarted.sync.getSyncState().outbox[`node:${undoBlock}`]?.value as InwardNode).content,
    'first',
  );
  assert.equal(restarted.redo().applied, true);
  assert.ok(restarted.sync.getSyncState().localVersion > vAfterUndo);
  assert.equal(
    (restarted.sync.getSyncState().outbox[`node:${undoBlock}`]?.value as InwardNode).content,
    'second',
  );
  restarted.sync.ackOutbox(restarted.sync.takeOutboxBatch().versions);

  // Syncable plugin write enters outbox; triggerSync: false, remote sync, and toggleCollapse do not
  restarted.tx(
    'plugin:syncable',
    (db, ctx) => updateNodeContent(db, undoBlock, 'by plugin', ctx),
    { source: 'plugin', pluginId: 'test.plugin' },
  );
  assert.equal(restarted.sync.getPendingOutboxCount(), 1);
  restarted.sync.ackOutbox(restarted.sync.takeOutboxBatch().versions);

  const versionBeforeSkipped = restarted.sync.getSyncState().localVersion;
  restarted.tx(
    'plugin:localOnly',
    (db, ctx) => updateNodeContent(db, undoBlock, 'local only', ctx),
    { source: 'plugin', pluginId: 'test.plugin', triggerSync: false },
  );
  assert.equal(restarted.sync.getPendingOutboxCount(), 0);
  assert.equal(restarted.sync.getSyncState().localVersion, versionBeforeSkipped);

  restarted.tree.toggleCollapse(page.id);
  assert.equal(restarted.sync.getPendingOutboxCount(), 0);
  assert.equal(restarted.sync.getSyncState().localVersion, versionBeforeSkipped);

  const remoteNode: InwardNode = {
    ...restarted.getNode(undoBlock)!,
    content: 'from remote',
    updatedAt: restarted.hlc.now() + 10_000,
  };
  restarted.sync.applyRemoteDelta({
    since: 0,
    serverTime: remoteNode.updatedAt,
    nodes: [remoteNode],
    propertyDefs: [],
  });
  assert.equal(restarted.sync.getPendingOutboxCount(), 0);
  assert.equal(restarted.sync.getSyncState().localVersion, versionBeforeSkipped);

  // Undoing a newly created node writes an autoPruned tombstone into outbox
  const { nodeId: ephemeralId } = restarted.nodes.createChild(page.id, null, 'ephemeral');
  assert.ok(ephemeralId);
  restarted.sync.ackOutbox(restarted.sync.takeOutboxBatch().versions);
  assert.equal(restarted.undo().applied, true);
  const undoCreateEntry = restarted.sync.getSyncState().outbox[`node:${ephemeralId}`]?.value as InwardNode;
  assert.ok(undoCreateEntry?.deletedAt);
  assert.equal(undoCreateEntry?.autoPruned, true);

  await restarted.dispose();
});

test('07: v3 exchange solves 01 late offline edit, isolates cursors per space, and rejects stale switched-space response', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({ storage, deviceId: 'dev-v3', initialDbFactory: () => createEmptyDB(), syncDebounceMs: -1 });

  const { node } = kernel.nodes.ensureRoot('Shared');
  const childId = node.children[0];
  await kernel.flushPersist();

  const requests: Array<{ stateKey: string; fullSync: boolean; cursor?: { generation: string; revision: number }; delta: { nodes: InwardNode[] } }> = [];
  let pendingResolve: (() => void) | null = null;

  kernel.sync.setTransport({
    getStateKey: () => 'server:a',
    async exchange(req) {
      requests.push(req);
      if (requests.length === 2) {
        await new Promise<void>((resolve) => {
          pendingResolve = resolve;
        });
      }
      return {
        cursor: { generation: 'gen-a', revision: requests.length },
        fullSync: !req.cursor,
        delta: { since: 0, serverTime: 5000, nodes: [], propertyDefs: [] },
      };
    },
  });

  // First sync on space A
  await kernel.sync.syncNow();
  assert.equal(storage.getSyncState()?.cursors['server:a']?.generation, 'gen-a');
  assert.equal(Object.keys(storage.getSyncState()?.outbox ?? {}).length, 0);

  // Edit locally, start sync on space A, and switch to space B mid-flight
  kernel.nodes.updateContent(childId, 'edited on A');
  const staleSync = kernel.sync.syncNow();
  while (!pendingResolve) await new Promise((r) => setTimeout(r, 1));

  kernel.sync.setTransport({
    getStateKey: () => 'server:b',
    async exchange(req) {
      return {
        cursor: { generation: 'gen-b', revision: 1 },
        fullSync: !req.cursor,
        delta: { since: 0, serverTime: 6000, nodes: [], propertyDefs: [] },
      };
    },
  });
  pendingResolve();
  await staleSync;

  // Stale space-A response must be discarded: space-A cursor stays at rev 1, outbox still has 'edited on A'
  assert.equal(storage.getSyncState()?.cursors['server:a']?.revision, 1);
  assert.equal((storage.getSyncState()?.outbox[`node:${childId}`]?.value as InwardNode).content, 'edited on A');

  // Sync on space B isolates cursor to 'server:b' and retains outbox for space A
  await kernel.sync.syncNow();
  assert.equal(storage.getSyncState()?.cursors['server:b']?.generation, 'gen-b');
  assert.ok(storage.getSyncState()?.outbox[`node:${childId}`]);

  await kernel.dispose();
});

test('07: concurrent syncNow calls coalesce into a single follow-up round', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({ storage, deviceId: 'dev-coalesce', initialDbFactory: () => createEmptyDB(), syncDebounceMs: -1 });

  let calls = 0;
  let releaseFirst: (() => void) | null = null;
  kernel.sync.setTransport({
    getStateKey: () => 'space:1',
    async exchange(req) {
      calls++;
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return {
        cursor: { generation: 'g1', revision: calls },
        fullSync: !req.cursor,
        delta: { since: 0, serverTime: 1000 * calls, nodes: [], propertyDefs: [] },
      };
    },
  });

  const p1 = kernel.sync.syncNow();
  while (!releaseFirst) await new Promise((r) => setTimeout(r, 1));
  const p2 = kernel.sync.syncNow();
  const p3 = kernel.sync.syncNow();
  releaseFirst();
  await Promise.all([p1, p2, p3]);
  assert.equal(calls, 2);
  await kernel.dispose();
});

test('07: generation change runs bidirectional full sync preserving unconfirmed local edits', async () => {
  const storage = new MemoryStorageAdapter();
  const local = ensureRootNode(createEmptyDB(), 'LocalPage').db;
  await storage.save(local, {
    localVersion: 0,
    outbox: {},
    cursors: { 'server:space': { generation: 'old-gen', revision: 5 } },
    outboxAcks: { 'server:space': 0 },
  });

  const kernel = createInwardKernel();
  await kernel.init({ storage, deviceId: 'dev-gen', syncDebounceMs: -1 });

  const requests: Array<{ fullSync: boolean; delta: { nodes: InwardNode[] } }> = [];
  kernel.sync.setTransport({
    getStateKey: () => 'server:space',
    async exchange(req) {
      requests.push(req);
      return {
        cursor: { generation: 'new-gen', revision: requests.length },
        fullSync: requests.length === 1,
        delta: { since: 0, serverTime: 200, nodes: [], propertyDefs: [] },
      };
    },
  });

  await kernel.sync.syncNow();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].fullSync, true);
  assert.ok(requests[1].delta.nodes.some((n) => n.content === 'LocalPage'));
  assert.equal(storage.getSyncState()?.cursors['server:space']?.generation, 'new-gen');
  await kernel.dispose();
});

test('07: local persist failure rolls back cursor and outbox without skipping remote updates', async () => {
  const storage = new MemoryStorageAdapter();
  let failSave = false;
  const origSave = storage.save.bind(storage);
  storage.save = async (db, syncState) => {
    if (failSave) throw new Error('disk full');
    return origSave(db, syncState);
  };

  const kernel = createInwardKernel();
  await kernel.init({ storage, deviceId: 'dev-rollback', initialDbFactory: () => createEmptyDB(), syncDebounceMs: -1 });
  const { node } = kernel.nodes.ensureRoot('Page');
  const childId = node.children[0];
  await kernel.flushPersist();

  const remoteNode: InwardNode = {
    ...kernel.getNode(childId)!,
    content: 'remote v1',
    updatedAt: kernel.hlc.now() + 5000,
  };
  kernel.sync.setTransport({
    getStateKey: () => 'server:rb',
    async exchange() {
      return {
        cursor: { generation: 'gen-rb', revision: 3 },
        fullSync: true,
        delta: { since: 0, serverTime: 5000, nodes: [remoteNode], propertyDefs: [] },
      };
    },
  });

  failSave = true;
  const res = await kernel.sync.syncNow();
  assert.equal(res, null);
  assert.equal(kernel.sync.getSyncState().cursors['server:rb'], undefined);
  assert.ok(kernel.sync.getSyncState().outbox[`node:${childId}`]);

  failSave = false;
  const res2 = await kernel.sync.syncNow();
  assert.ok(res2);
  assert.equal(kernel.getNode(childId)?.content, 'remote v1');
  assert.equal(storage.getSyncState()?.cursors['server:rb']?.revision, 3);
  await kernel.dispose();
});

test('09: consecutive edits within 3s debounce trigger exactly one sync round', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  let syncCalls = 0;

  await kernel.init({
    storage,
    deviceId: 'dev-debounce',
    initialDbFactory: () => createEmptyDB(),
    persistDebounceMs: 800,
    syncDebounceMs: 3000,
    syncTransport: {
      getStateKey: () => 'server:deb',
      isAutoSyncEnabled: () => true,
      async exchange(req) {
        syncCalls++;
        return {
          cursor: { generation: 'g1', revision: syncCalls },
          fullSync: !req.cursor,
          delta: { since: 0, serverTime: 1000, nodes: [], propertyDefs: [] },
        };
      },
    },
  });

  try {
    const { node } = kernel.nodes.ensureRoot('Debounced');
    const childId = node.children[0];
    t.mock.timers.tick(1000);
    kernel.nodes.updateContent(childId, 'edit 1');
    t.mock.timers.tick(1000);
    kernel.nodes.updateContent(childId, 'edit 2');
    t.mock.timers.tick(2999);
    assert.equal(syncCalls, 0);

    t.mock.timers.tick(1);
    await new Promise((r) => setImmediate(r));
    assert.equal(syncCalls, 1);
    assert.equal(kernel.sync.getPendingOutboxCount(), 0);
  } finally {
    await kernel.dispose();
  }
});

test('09: remote merge and post-sync cleanup never trigger an infinite echo sync loop', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  let syncCalls = 0;

  const remotePage = ensureRootNode(createEmptyDB(), 'RemotePage').node;
  await kernel.init({
    storage,
    deviceId: 'dev-echo',
    initialDbFactory: () => createEmptyDB(),
    persistDebounceMs: 800,
    syncDebounceMs: 3000,
    onPostSync() {
      kernel.nodes.ensureJournal('2026-06-01', {
        source: 'sync',
        recordHistory: false,
        triggerSync: false,
      });
    },
    syncTransport: {
      getStateKey: () => 'server:echo',
      isAutoSyncEnabled: () => true,
      async exchange(req) {
        syncCalls++;
        return {
          cursor: { generation: 'g1', revision: 1 },
          fullSync: !req.cursor,
          delta: {
            since: 0,
            serverTime: 2000,
            nodes: syncCalls === 1 ? [remotePage] : [],
            propertyDefs: [],
          },
        };
      },
    },
  });

  try {
    await kernel.sync.syncNow();
    assert.equal(syncCalls, 1);
    assert.ok(kernel.getNode(remotePage.id));
    assert.ok(kernel.query.getJournalByDate('2026-06-01'));
    assert.equal(kernel.sync.getPendingOutboxCount(), 0);

    // Advance past debounce window: no echo sync should fire
    t.mock.timers.tick(10_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(syncCalls, 1);
  } finally {
    await kernel.dispose();
  }
});

test('09: manual syncNow and debounced auto-sync never run concurrently', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  let active = 0;
  let peak = 0;
  let calls = 0;
  let releaseFirst: (() => void) | null = null;

  await kernel.init({
    storage,
    deviceId: 'dev-mutex',
    initialDbFactory: () => createEmptyDB(),
    persistDebounceMs: 800,
    syncDebounceMs: 3000,
    syncTransport: {
      getStateKey: () => 'server:mutex',
      isAutoSyncEnabled: () => true,
      async exchange(req) {
        calls++;
        peak = Math.max(peak, ++active);
        try {
          if (calls === 1) {
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
          }
          return {
            cursor: { generation: 'g1', revision: calls },
            fullSync: !req.cursor,
            delta: { since: 0, serverTime: 1000 * calls, nodes: [], propertyDefs: [] },
          };
        } finally {
          active--;
        }
      },
    },
  });

  try {
    kernel.nodes.ensureRoot('TriggerDebounce');
    // Start manual sync immediately while 3s debounce timer is pending
    const manual = kernel.sync.syncNow();
    while (!releaseFirst) await new Promise((r) => setImmediate(r));

    // Debounce fires while manual sync is still in flight -> must coalesce, never run concurrently
    t.mock.timers.tick(3000);
    await new Promise((r) => setImmediate(r));
    assert.equal(active, 1);
    assert.equal(calls, 1);

    releaseFirst();
    await manual;
    assert.equal(peak, 1);
    assert.equal(calls, 2);
  } finally {
    await kernel.dispose();
  }
});

test('09: failed sync retries after delay and recovers without leaking timers on dispose', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  let attempts = 0;
  let shouldFail = true;
  const errors: string[] = [];

  await kernel.init({
    storage,
    deviceId: 'dev-retry-sync',
    initialDbFactory: () => createEmptyDB(),
    persistDebounceMs: 800,
    syncDebounceMs: 3000,
    syncRetryDelayMs: 5000,
    maxSyncRetries: 2,
    syncTransport: {
      getStateKey: () => 'server:retry',
      isAutoSyncEnabled: () => true,
      async exchange(req) {
        attempts++;
        if (shouldFail) throw new Error('network down');
        return {
          cursor: { generation: 'g1', revision: 1 },
          fullSync: !req.cursor,
          delta: { since: 0, serverTime: 3000, nodes: [], propertyDefs: [] },
        };
      },
    },
  });
  kernel.events.on('sync:error', ({ error }) => errors.push(error));

  try {
    kernel.nodes.ensureRoot('RetryPage');
    t.mock.timers.tick(3000);
    await new Promise((r) => setImmediate(r));
    assert.equal(attempts, 1);
    assert.deepEqual(errors, ['network down']);

    // Retry fires after 5000ms and succeeds
    shouldFail = false;
    t.mock.timers.tick(5000);
    await new Promise((r) => setImmediate(r));
    assert.equal(attempts, 2);
    assert.equal(kernel.sync.getPendingOutboxCount(), 0);

    // Trigger another failure then dispose immediately -> retry timer must be cancelled
    shouldFail = true;
    kernel.nodes.ensureRoot('AfterDispose');
    t.mock.timers.tick(3000);
    await new Promise((r) => setImmediate(r));
    assert.equal(attempts, 3);
    await kernel.dispose();

    t.mock.timers.tick(20_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(attempts, 3);
  } finally {
    await kernel.dispose();
  }
});

test('10: moveToTarget, pasteSubtrees, batchDelete, and restoreNode each produce one history entry and restore on undo', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-cmd',
    initialDbFactory: () => createEmptyDB(),
    syncDebounceMs: -1,
  });

  try {
    const pageA = kernel.nodes.ensureRoot('PageA').node;
    const pageB = kernel.nodes.ensureRoot('PageB').node;
    const protectedSys = kernel.nodes.ensureRoot('SystemView').node;
    kernel.tx('markSys', (db) => ({
      ...db,
      nodes: {
        ...db.nodes,
        [protectedSys.id]: { ...db.nodes[protectedSys.id], isSystem: true },
      },
    }), { recordHistory: false });

    const { nodeId: itemId } = kernel.nodes.createChild(pageA.id, null, 'movable');
    assert.ok(itemId);

    const moveRes = kernel.tree.moveToTarget(itemId, pageB.id, 'inside');
    assert.equal(moveRes.ok, true);
    assert.equal(moveRes.focusNodeId, itemId);
    assert.equal(kernel.getNode(itemId)?.parentId, pageB.id);
    assert.equal(kernel.undo().applied, true);
    assert.equal(kernel.getNode(itemId)?.parentId, pageA.id);
    assert.equal(kernel.redo().applied, true);
    assert.equal(kernel.getNode(itemId)?.parentId, pageB.id);

    const pasteRes = kernel.tree.pasteSubtrees({
      parentId: pageA.id,
      subtrees: [{ content: 'Pasted Parent', children: [{ content: 'Pasted Child', children: [] }] }],
    });
    assert.equal(pasteRes.insertedIds.length, 1);
    const pastedId = pasteRes.insertedIds[0];
    assert.equal(kernel.getNode(pastedId)?.content, 'Pasted Parent');
    assert.equal(kernel.undo().applied, true);
    assert.equal(kernel.getNode(pastedId), undefined);
    assert.equal(kernel.redo().applied, true);
    assert.equal(kernel.getNode(pastedId)?.content, 'Pasted Parent');

    const pageC = kernel.nodes.ensureRoot('PageC').node;
    const delRes = kernel.trash.batchDelete([itemId, pageC.id, protectedSys.id]);
    assert.equal(delRes.deletedCount, 2);
    assert.equal(delRes.skippedCount, 1);
    assert.ok(kernel.getNode(itemId)?.deletedAt);
    assert.ok(kernel.getNode(pageC.id)?.deletedAt);
    assert.equal(kernel.getNode(protectedSys.id)?.deletedAt ?? null, null);

    assert.equal(kernel.undo().applied, true);
    assert.equal(kernel.getNode(itemId)?.deletedAt ?? null, null);
    assert.equal(kernel.getNode(pageC.id)?.deletedAt ?? null, null);

    kernel.trash.deleteNode(pageC.id);
    assert.ok(kernel.getNode(pageC.id)?.deletedAt);
    const restRes = kernel.trash.restoreNode(pageC.id);
    assert.equal(restRes.ok, true);
    assert.equal(restRes.isRoot, true);
    assert.equal(kernel.getNode(pageC.id)?.deletedAt ?? null, null);
    assert.equal(kernel.undo().applied, true);
    assert.ok(kernel.getNode(pageC.id)?.deletedAt);
  } finally {
    await kernel.dispose();
  }
});

test('11: candidate-scoped diff matches full diff across edits, moves, rename, delete, undo/redo, and sync', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-diff',
    initialDbFactory: () => createEmptyDB(),
    syncDebounceMs: -1,
    verifyDiff: true,
  });

  try {
    const left = kernel.nodes.ensureRoot('Left').node;
    const right = kernel.nodes.ensureRoot('Right').node;
    const soleChildId = left.children[0];
    const { nodeId: grandChildId } = kernel.nodes.createChild(soleChildId, null, 'grand');
    assert.ok(grandChildId);

    // Content edit, metadata, collapse, favorite, fullWidth, properties
    assert.equal(kernel.nodes.updateContent(soleChildId, 'Updated [[Left]]').ok, true);
    assert.equal(kernel.nodes.toggleFavorite(soleChildId).ok, true);
    assert.equal(kernel.nodes.toggleFullWidth(soleChildId).ok, true);
    assert.equal(kernel.nodes.updateTaskMeta(soleChildId, { priority: 'high' }).ok, true);
    assert.equal(kernel.tree.toggleCollapse(soleChildId).ok, true);
    const prop = kernel.schema.createPropertyDef({ name: 'Tag', type: 'text' });
    assert.equal(kernel.schema.setNodeProperty(soleChildId, prop.id, 'v1').ok, true);
    assert.equal(kernel.schema.removeNodeProperty(soleChildId, prop.id).ok, true);

    // Cross-root subtree move with placeholder creation on emptied Left
    const moveRes = kernel.tree.moveToTarget(soleChildId, right.id, 'inside');
    assert.equal(moveRes.ok, true);
    assert.equal(kernel.getNode(soleChildId)?.rootId, right.id);
    assert.equal(kernel.getNode(grandChildId)?.rootId, right.id);
    assert.equal(kernel.getNode(left.id)?.children.length, 1);

    // Rename, delete, undo, redo, and sync all remain consistent
    assert.equal(kernel.nodes.renameRoot(left.id, 'LeftRenamed').ok, true);
    assert.equal(kernel.undo().applied, true);
    assert.equal(kernel.redo().applied, true);
    kernel.trash.deleteNode(grandChildId);
    assert.equal(kernel.undo().applied, true);

    const remoteNode: InwardNode = {
      ...kernel.getNode(soleChildId)!,
      content: 'Remote [[LeftRenamed]]',
      updatedAt: kernel.hlc.now() + 5000,
    };
    kernel.sync.applyRemoteDelta({
      since: 0,
      serverTime: remoteNode.updatedAt,
      nodes: [remoteNode],
      propertyDefs: [],
    });

    // Incomplete affectedNodeIds triggers verification error when verifyDiff is enabled
    assert.throws(
      () =>
        kernel.tx(
          'buggy:incompleteHint',
          (db, ctx) => updateNodeContent(db, soleChildId, 'Should fail verification', ctx),
          { affectedNodeIds: [] },
        ),
      /Diff scope mismatch/,
    );
  } finally {
    await kernel.dispose();
  }
});

test('12: debounce window coalesces patches and passes only changed IDs after initial full save', async () => {
  const storage = new MemoryStorageAdapter();
  const recordedChanges: Array<import('@inward/core').StorageChanges | undefined> = [];
  let failNext = false;
  const origSave = storage.save.bind(storage);
  storage.save = async (db, syncState, changes) => {
    recordedChanges.push(changes);
    if (failNext) throw new Error('disk full');
    return origSave(db, syncState, changes);
  };

  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-inc',
    initialDbFactory: () => createEmptyDB(),
    persistDebounceMs: 5000,
    syncDebounceMs: -1,
  });

  try {
    const p1 = kernel.nodes.ensureRoot('Page1').node;
    const p2 = kernel.nodes.ensureRoot('Page2').node;
    const c1 = p1.children[0];
    kernel.nodes.updateContent(c1, 'v1');
    kernel.nodes.updateContent(c1, 'v2');

    // First save must pass changes=undefined (full initial save)
    await kernel.flushPersist();
    assert.equal(recordedChanges.length, 1);
    assert.equal(recordedChanges[0], undefined);

    // Subsequent edits coalesce and pass exact changed node IDs
    kernel.nodes.updateContent(c1, 'v3');
    kernel.nodes.updateContent(c1, 'v4');
    const prop = kernel.schema.createPropertyDef({ name: 'Score', type: 'number' });

    failNext = true;
    await assert.rejects(kernel.flushPersist(), /disk full/);

    // Retry retains all pending IDs from failed save
    failNext = false;
    await kernel.flushPersist();
    const lastChange = recordedChanges[recordedChanges.length - 1];
    assert.ok(lastChange);
    assert.deepEqual(lastChange.nodeIds, [c1]);
    assert.deepEqual(lastChange.propertyDefIds, [prop.id]);
    assert.equal(lastChange.nodeIds.includes(p2.id), false);
  } finally {
    await kernel.dispose();
  }
});

test('12: randomized operations keep DerivedIndexes identical to full rebuild and backlinks match core', async () => {
  const storage = new MemoryStorageAdapter();
  const kernel = createInwardKernel();
  await kernel.init({
    storage,
    deviceId: 'dev-rand-idx',
    initialDbFactory: () => createEmptyDB(),
    syncDebounceMs: -1,
  });

  try {
    let seed = 1337;
    const nextRand = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed;
    };
    const rootIds: string[] = [];
    const blockIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = kernel.nodes.ensureRoot(`Root${i}`).node;
      rootIds.push(r.id);
      blockIds.push(r.children[0]);
    }

    for (let step = 0; step < 120; step++) {
      const op = nextRand() % 7;
      const rId = rootIds[nextRand() % rootIds.length];
      const bId = blockIds[nextRand() % blockIds.length];
      if (op === 0) {
        const res = kernel.nodes.createChild(rId, null, `Note ${step} [[Root${step % 4}]] #t${step % 3}`);
        if (res.nodeId) blockIds.push(res.nodeId);
      } else if (op === 1) {
        kernel.nodes.updateContent(bId, `Edited ${step} [[Root${(step + 1) % 4}]] #t${step % 3}`);
      } else if (op === 2) {
        const target = rootIds[nextRand() % rootIds.length];
        kernel.tree.moveToTarget(bId, target, 'inside');
      } else if (op === 3) {
        kernel.nodes.ensureJournal(`2026-06-0${(step % 5) + 1}`);
      } else if (op === 4) {
        kernel.trash.deleteNode(bId);
      } else if (op === 5) {
        kernel.trash.restoreNode(bId);
      } else {
        if (kernel.canUndo()) kernel.undo();
      }
    }

    const db = kernel.getDB();
    const fresh = new (await import('./indexes.ts')).DerivedIndexes();
    fresh.rebuild(db);

    const normalizeGroups = (groups: ReturnType<typeof coreGetLinkedReferences>) =>
      groups.map((g) => ({
        ...g,
        items: [...g.items].sort((a, b) => a.node.id.localeCompare(b.node.id)),
      }));

    for (const rId of rootIds) {
      const title = db.nodes[rId]?.content ?? '';
      assert.deepEqual(
        [...kernel.indexes.getBacklinkIds(title)].sort(),
        [...fresh.getBacklinkIds(title)].sort(),
      );
      assert.deepEqual(
        normalizeGroups(kernel.query.getLinkedReferences(rId)),
        normalizeGroups(coreGetLinkedReferences(db, rId)),
      );
    }
    for (const tag of ['t0', 't1', 't2']) {
      assert.deepEqual(
        [...kernel.indexes.getTagNodeIds(tag)].sort(),
        [...fresh.getTagNodeIds(tag)].sort(),
      );
    }
    for (let d = 1; d <= 5; d++) {
      assert.equal(
        kernel.indexes.getJournalId(`2026-06-0${d}`),
        fresh.getJournalId(`2026-06-0${d}`),
      );
    }
    for (const q of ['edited', 'note', 'root0']) {
      assert.deepEqual(
        kernel.indexes.searchTokens(q).sort(),
        fresh.searchTokens(q).sort(),
      );
    }
  } finally {
    await kernel.dispose();
  }
});
