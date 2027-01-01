import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type SyncDelta,
  MemoryStorageAdapter,
  applySyncDelta,
  computeDeltaSince,
  createChildNode,
  createPropertyDef,
  createEmptyDB,
  ensureRootNode,
  moveNodeToTarget,
  updateNodeContent,
} from '@inward/core';
import { createInwardKernel } from '@inward/kernel';
import { createSyncServer } from './server.ts';

test('01: legacy timestamp pull misses an offline edit uploaded after B advanced', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inward-late-'));
  const srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  const { port } = await srv.start();
  t.after(async () => {
    await srv.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  async function sync(cursor: number, delta?: SyncDelta) {
    // Match the five-second overlap in executeSync.
    const since = Math.max(0, cursor - 5000);
    const response = await fetch(`http://127.0.0.1:${port}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spaceId: 'late', since, delta }),
    });
    assert.equal(response.status, 200);
    return await response.json() as { serverTime: number; delta: SyncDelta };
  }

  const { db, node } = ensureRootNode(createEmptyDB(), 'Shared');
  const id = node.children[0];
  const a = await sync(0, computeDeltaSince(db, 0));
  const b = await sync(0);
  let deviceB = applySyncDelta(createEmptyDB(), b.delta).db;
  t.mock.timers.tick(1000);
  const offline = updateNodeContent(db, id, 'offline');
  t.mock.timers.tick(10000);
  const advanced = await sync(b.serverTime);
  deviceB = applySyncDelta(deviceB, advanced.delta).db;
  assert.ok(offline.nodes[id].updatedAt < advanced.serverTime - 5000);
  t.mock.timers.tick(1000);
  await sync(a.serverTime, computeDeltaSince(offline, a.serverTime - 5000));
  const incremental = await sync(advanced.serverTime);
  // Preserve legacy evidence. The revision path in 05/07 must deliver this edit.
  assert.equal(incremental.delta.nodes.some(n => n.id === id), false);
  assert.equal(applySyncDelta(deviceB, incremental.delta).db.nodes[id].content, '');
  const full = await sync(0);
  assert.equal(applySyncDelta(deviceB, full.delta).db.nodes[id].content, 'offline');
});

test('sync-server merges concurrent changes between two devices over HTTP with token auth', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inward-sync-test-'));
  const token = 'test-secret-token';
  const srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir, token });

  const { port } = await srv.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; version: number };
    assert.equal(health.ok, true);
    assert.equal(health.version, 2);

    // 2. Unauthorized sync rejected
    const unauthRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spaceId: 'demo', since: 0 }),
    });
    assert.equal(unauthRes.status, 401);

    // 3. Device A creates a page and pushes to server
    const rootRes = ensureRootNode(createEmptyDB(), 'Sync Page');
    let devA = updateNodeContent(rootRes.db, rootRes.node.children[0], 'Line from PC');

    const syncA1 = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        spaceId: 'demo',
        since: 0,
        delta: computeDeltaSince(devA, 0),
      }),
    });
    assert.equal(syncA1.status, 200);
    const bodyA1 = (await syncA1.json()) as { ok: boolean; serverTime: number; delta: SyncDelta };
    assert.equal(bodyA1.ok, true);

    // 4. Device B starts empty, pulls from server, adds a child line, and pushes back
    let devB = createEmptyDB();
    const syncB1 = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        spaceId: 'demo',
        since: 0,
        delta: computeDeltaSince(devB, 0),
      }),
    });
    const bodyB1 = (await syncB1.json()) as { delta: SyncDelta; serverTime: number };
    devB = applySyncDelta(devB, bodyB1.delta).db;
    assert.equal(devB.nodes[rootRes.node.id].content, 'Sync Page');

    const addedOnB = createChildNode(devB, rootRes.node.id, 'Line from Phone');
    devB = addedOnB.db;

    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        spaceId: 'demo',
        since: bodyB1.serverTime - 10,
        delta: computeDeltaSince(devB, bodyB1.serverTime - 10),
      }),
    });

    // 5. Device A pulls incremental delta and receives Device B's new line!
    const syncA2 = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        spaceId: 'demo',
        since: bodyA1.serverTime - 10,
        delta: computeDeltaSince(devA, bodyA1.serverTime - 10),
      }),
    });
    const bodyA2 = (await syncA2.json()) as { delta: SyncDelta };
    devA = applySyncDelta(devA, bodyA2.delta).db;

    assert.equal(devA.nodes[addedOnB.focusNodeId!].content, 'Line from Phone');
    assert.equal(devA.nodes[rootRes.node.id].children.length, 2);

    // 6. Binary asset upload, HEAD check, GET download, and path traversal rejection
    const assetBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
    const assetUrl = `${baseUrl}/api/assets/demo/abc123def456.png`;
    const headBefore = await fetch(assetUrl, {
      method: 'HEAD',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(headBefore.status, 404);

    const putRes = await fetch(assetUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'image/png',
      },
      body: assetBytes,
    });
    assert.equal(putRes.status, 200);

    const headAfter = await fetch(assetUrl, {
      method: 'HEAD',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(headAfter.status, 200);

    const getRes = await fetch(assetUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get('content-type'), 'image/png');
    const downloaded = Buffer.from(await getRes.arrayBuffer());
    assert.deepEqual(downloaded, assetBytes);

    const badNameRes = await fetch(`${baseUrl}/api/assets/demo/..%2Fsecret.png`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(badNameRes.status, 400);

    const delRes = await fetch(assetUrl, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(delRes.status, 200);

    const headDeleted = await fetch(assetUrl, {
      method: 'HEAD',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(headDeleted.status, 404);
  } finally {
    await srv.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('04: cold concurrent writes serialize and survive restart', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inward-04-concurrent-'));
  let srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  let { port } = await srv.start();
  t.after(async () => {
    await srv.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const post = async (delta?: SyncDelta) => fetch(`http://127.0.0.1:${port}/api/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId: 'shared', since: 0, delta }),
  });
  const first = ensureRootNode(createEmptyDB(), 'First');
  const second = ensureRootNode(createEmptyDB(), 'Second');
  const [r1, r2] = await Promise.all([
    post(computeDeltaSince(first.db, 0)),
    post(computeDeltaSince(second.db, 0)),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const verify = await post();
  const all = (await verify.json() as { delta: SyncDelta }).delta;
  assert.ok(all.nodes.some(node => node.id === first.node.id));
  assert.ok(all.nodes.some(node => node.id === second.node.id));
  await srv.stop();
  srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  port = (await srv.start()).port;
  const afterRestart = await post();
  const persisted = (await afterRestart.json() as { delta: SyncDelta }).delta;
  assert.ok(persisted.nodes.some(node => node.id === first.node.id));
  assert.ok(persisted.nodes.some(node => node.id === second.node.id));
});

test('04: corrupt, unsupported, and malformed space files are rejected without overwrite', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inward-04-corrupt-'));
  const invalidFiles = [
    ['broken', '{broken json'],
    ['version', JSON.stringify({ ...createEmptyDB(), version: 3 })],
    ['structure', JSON.stringify({ ...createEmptyDB(), nodes: [] })],
    ['record', JSON.stringify({
      ...createEmptyDB(),
      nodes: { wrong: { id: 'different', content: 'bad', children: [] } },
    })],
  ] as const;
  for (const [spaceId, contents] of invalidFiles) {
    await fs.writeFile(path.join(dataDir, `${spaceId}.json`), contents);
  }
  const srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  const { port } = await srv.start();
  t.after(async () => {
    await srv.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const validDelta = computeDeltaSince(ensureRootNode(createEmptyDB(), 'Attempted').db, 0);
  for (const [spaceId, contents] of invalidFiles) {
    const response = await fetch(`http://127.0.0.1:${port}/api/sync`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spaceId, since: 0, delta: validDelta }),
    });
    assert.equal(response.status, 500);
    assert.equal(await fs.readFile(path.join(dataDir, `${spaceId}.json`), 'utf8'), contents);
  }
  // A repaired file can be retried after a failed request; the queue was released.
  const repairedPath = path.join(dataDir, 'structure.json');
  await fs.writeFile(repairedPath, JSON.stringify(createEmptyDB()));
  const retry = await fetch(`http://127.0.0.1:${port}/api/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId: 'structure', since: 0, delta: validDelta }),
  });
  assert.equal(retry.status, 200);
});

test('04: failed replacement keeps the last cached database readable', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inward-04-write-fail-'));
  const seeded = ensureRootNode(createEmptyDB(), 'Before');
  const filePath = path.join(dataDir, 'writefail.json');
  await fs.writeFile(filePath, JSON.stringify(seeded.db));
  const srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  const { port } = await srv.start();
  t.after(async () => {
    await srv.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const post = (delta?: SyncDelta) => fetch(`http://127.0.0.1:${port}/api/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId: 'writefail', since: 0, delta }),
  });
  assert.equal((await post()).status, 200); // Load and cache the valid old snapshot.
  await fs.rename(filePath, `${filePath}.saved`);
  await fs.mkdir(filePath); // Force the atomic replacement to fail.
  const changed = updateNodeContent(seeded.db, seeded.node.children[0], 'New value', {
    now: seeded.db.nodes[seeded.node.children[0]].updatedAt + 10_000,
  });
  assert.equal((await post(computeDeltaSince(changed, 0))).status, 500);
  const readBack = await post();
  assert.equal(readBack.status, 200);
  const delta = (await readBack.json() as { delta: SyncDelta }).delta;
  assert.equal(delta.nodes.find(node => node.id === seeded.node.children[0])?.content, '');
  assert.equal((await fs.stat(filePath)).isDirectory(), true);
  assert.equal((await fs.readdir(dataDir)).some(name => name.endsWith('.tmp')), false);
});

test('05: revision protocol tracks records, legacy writes, restart, and v2 backup', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inward-05-revisions-'));
  const seeded = ensureRootNode(createEmptyDB(), 'Legacy space');
  const filePath = path.join(dataDir, 'versioned.json');
  await fs.writeFile(filePath, JSON.stringify(seeded.db));
  let srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  let { port } = await srv.start();
  t.after(async () => {
    await srv.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const postV3 = (body: object) => fetch(`http://127.0.0.1:${port}/api/sync/v3`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId: 'versioned', ...body }),
  });
  const fullResponse = await postV3({ delta: computeDeltaSince(seeded.db, 0) });
  assert.equal(fullResponse.status, 200);
  const full = await fullResponse.json() as {
    cursor: { generation: string; revision: number };
    fullSync: boolean;
    delta: SyncDelta;
  };
  assert.equal(full.fullSync, true);
  assert.ok(full.delta.nodes.some(node => node.id === seeded.node.id));
  assert.equal(await fs.readFile(`${filePath}.v2.bak`, 'utf8'), JSON.stringify(seeded.db));

  const changed = updateNodeContent(seeded.db, seeded.node.children[0], 'Updated at same logical time', {
    now: seeded.db.nodes[seeded.node.children[0]].updatedAt + 100,
  });
  const withProperty = createPropertyDef(changed, { id: 'prop_test', name: '测试属性', type: 'text' }, {
    now: seeded.db.nodes[seeded.node.children[0]].updatedAt + 100,
  }).db;
  const withTombstone = {
    ...withProperty,
    nodes: {
      ...withProperty.nodes,
      [seeded.node.children[0]]: {
        ...withProperty.nodes[seeded.node.children[0]],
        deletedAt: seeded.db.nodes[seeded.node.children[0]].updatedAt + 150,
        updatedAt: seeded.db.nodes[seeded.node.children[0]].updatedAt + 150,
      },
    },
  };
  const upload = await postV3({ cursor: full.cursor, delta: computeDeltaSince(withTombstone, 0) });
  const uploaded = await upload.json() as {
    cursor: { generation: string; revision: number }; delta: SyncDelta;
  };
  assert.equal(uploaded.cursor.revision, full.cursor.revision + 1);
  assert.ok(uploaded.delta.nodes.some(node => node.id === seeded.node.children[0] && node.content === 'Updated at same logical time'));
  assert.ok(uploaded.delta.nodes.some(node => node.id === seeded.node.children[0] && node.deletedAt));
  assert.ok(uploaded.delta.propertyDefs.some(def => def.id === 'prop_test'));

  const duplicate = await postV3({ cursor: uploaded.cursor, delta: computeDeltaSince(withTombstone, 0) });
  const duplicateBody = await duplicate.json() as { cursor: { revision: number }; delta: SyncDelta };
  assert.equal(duplicateBody.cursor.revision, uploaded.cursor.revision);
  assert.equal(duplicateBody.delta.nodes.length, 0);
  assert.equal(duplicateBody.delta.propertyDefs.length, 0);

  const legacyChanged = updateNodeContent(withProperty, seeded.node.id, 'Old client update', {
    now: seeded.db.nodes[seeded.node.children[0]].updatedAt + 200,
  });
  const legacyResponse = await fetch(`http://127.0.0.1:${port}/api/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId: 'versioned', since: 0, delta: computeDeltaSince(legacyChanged, 0) }),
  });
  assert.equal(legacyResponse.status, 200);
  const afterLegacyResponse = await postV3({ cursor: uploaded.cursor });
  const afterLegacy = await afterLegacyResponse.json() as {
    cursor: { generation: string; revision: number }; delta: SyncDelta;
  };
  assert.equal(afterLegacy.cursor.revision, uploaded.cursor.revision + 1);
  assert.equal(afterLegacy.delta.nodes.find(node => node.id === seeded.node.id)?.content, 'Old client update');

  await srv.stop();
  srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  port = (await srv.start()).port;
  const afterRestartResponse = await postV3({ cursor: afterLegacy.cursor });
  const afterRestart = await afterRestartResponse.json() as {
    cursor: { generation: string; revision: number }; fullSync: boolean; delta: SyncDelta;
  };
  assert.equal(afterRestart.cursor.generation, full.cursor.generation);
  assert.equal(afterRestart.cursor.revision, afterLegacy.cursor.revision);
  assert.equal(afterRestart.fullSync, false);
  assert.equal(afterRestart.delta.nodes.length, 0);

  const freshInitResponse = await postV3({ spaceId: 'fresh', });
  const freshInit = await freshInitResponse.json() as { cursor: { generation: string; revision: number } };
  await srv.stop();
  srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  port = (await srv.start()).port;
  const freshRestart = await postV3({ spaceId: 'fresh', cursor: freshInit.cursor });
  const freshRestartBody = await freshRestart.json() as { fullSync: boolean; cursor: { generation: string; revision: number } };
  assert.equal(freshRestartBody.fullSync, false);
  assert.equal(freshRestartBody.cursor.generation, freshInit.cursor.generation);

  const staleGeneration = await postV3({ cursor: { generation: 'restored-backup', revision: 999 } });
  assert.equal((await staleGeneration.json() as { fullSync: boolean }).fullSync, true);
  const invalidCursor = await postV3({ cursor: { generation: full.cursor.generation, revision: -1 } });
  assert.equal(invalidCursor.status, 400);
});

test('05b: concurrent move of same node at identical timestamp converges over /api/sync/v3', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inward-05b-move-'));
  const srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  const { port } = await srv.start();
  t.after(async () => {
    await srv.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const postV3 = async (body: object) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/sync/v3`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spaceId: 'concurrent-move', ...body }),
    });
    assert.equal(res.status, 200);
    return res.json() as Promise<{
      cursor: { generation: string; revision: number };
      fullSync: boolean;
      delta: SyncDelta;
    }>;
  };

  let base = createEmptyDB();
  let seq = 0;
  const ctx = { now: 1_700_000_000_000, today: '2026-06-01', nextId: () => `base_${++seq}` };
  const left = ensureRootNode(base, 'Left', undefined, ctx);
  base = left.db;
  const right = ensureRootNode(base, 'Right', undefined, ctx);
  base = right.db;
  const other = ensureRootNode(base, 'Other', undefined, ctx);
  base = other.db;
  const id = left.node.children[0];
  base = updateNodeContent(base, id, 'Movable block', { ...ctx, now: 1_700_000_000_100 });

  const initRes = await postV3({ delta: computeDeltaSince(base, 0) });
  let dbA = applySyncDelta(base, initRes.delta).db;
  let cursorA = initRes.cursor;
  let dbB = applySyncDelta(base, initRes.delta).db;
  let cursorB = initRes.cursor;

  // Both devices concurrently move `id` to different parents at the exact same timestamp
  let seqA = 0;
  let seqB = 0;
  dbA = moveNodeToTarget(dbA, id, right.node.id, 'inside', {
    now: 1_700_000_005_000,
    today: '2026-06-01',
    nextId: () => `phA_${++seqA}`,
  }).db;
  dbB = moveNodeToTarget(dbB, id, other.node.id, 'inside', {
    now: 1_700_000_005_000,
    today: '2026-06-01',
    nextId: () => `phB_${++seqB}`,
  }).db;

  const syncDevice = async (
    localDb: typeof base,
    cursor: { generation: string; revision: number },
    pushDelta?: SyncDelta,
  ) => {
    const res = await postV3({ cursor, delta: pushDelta });
    const merged = applySyncDelta(localDb, res.delta);
    return { db: merged.db, cursor: res.cursor, delta: res.delta };
  };

  // Sync in order B -> A -> B -> A
  const rB1 = await syncDevice(dbB, cursorB, computeDeltaSince(dbB, 0));
  dbB = rB1.db;
  cursorB = rB1.cursor;

  const rA1 = await syncDevice(dbA, cursorA, computeDeltaSince(dbA, 0));
  dbA = rA1.db;
  cursorA = rA1.cursor;

  const rB2 = await syncDevice(dbB, cursorB, computeDeltaSince(dbB, 0));
  dbB = rB2.db;
  cursorB = rB2.cursor;

  const rA2 = await syncDevice(dbA, cursorA, computeDeltaSince(dbA, 0));
  dbA = rA2.db;
  cursorA = rA2.cursor;

  for (const pid of [left.node.id, right.node.id, other.node.id]) {
    assert.deepEqual(dbA.nodes[pid].children, dbB.nodes[pid].children);
  }
  assert.equal(dbA.nodes[id].parentId, dbB.nodes[id].parentId);
  assert.equal(dbA.nodes[id].rootId, dbB.nodes[id].rootId);
  const owners = [left.node.id, right.node.id, other.node.id].filter((pid) =>
    dbA.nodes[pid].children.includes(id),
  );
  assert.deepEqual(owners, [dbA.nodes[id].parentId]);

  // Idempotent final round: no new delta and unchanged server revision
  const finalA = await postV3({ cursor: cursorA, delta: computeDeltaSince(dbA, 0) });
  const finalB = await postV3({ cursor: cursorB, delta: computeDeltaSince(dbB, 0) });
  assert.equal(finalA.delta.nodes.length, 0);
  assert.equal(finalB.delta.nodes.length, 0);
  assert.equal(finalA.cursor.revision, cursorA.revision);
  assert.equal(finalB.cursor.revision, cursorB.revision);
});

test('07: two kernels converge on 01 late offline edit via /api/sync/v3', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 });
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'inward-07-v3-'));
  const srv = createSyncServer({ port: 0, host: '127.0.0.1', dataDir, token: '' });
  const { port } = await srv.start();
  const kernels: Array<ReturnType<typeof createInwardKernel>> = [];
  t.after(async () => {
    for (const k of kernels) await k.dispose();
    await srv.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const makeKernel = async (deviceId: string) => {
    const storage = new MemoryStorageAdapter();
    const k = createInwardKernel();
    await k.init({
      storage,
      deviceId,
      initialDbFactory: () => createEmptyDB(),
      syncDebounceMs: -1,
      syncTransport: {
        getStateKey: () => `http://127.0.0.1:${port}/01`,
        async exchange(req) {
          const res = await fetch(`http://127.0.0.1:${port}/api/sync/v3`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ spaceId: '01-late', cursor: req.cursor, delta: req.delta }),
          });
          assert.equal(res.status, 200);
          return (await res.json()) as {
            cursor: { generation: string; revision: number };
            fullSync: boolean;
            delta: SyncDelta;
          };
        },
      },
    });
    kernels.push(k);
    return k;
  };

  const a = await makeKernel('A');
  const b = await makeKernel('B');
  const root = a.nodes.ensureRoot('Shared').node;
  const childId = root.children[0];
  await a.sync.syncNow();
  await b.sync.syncNow();

  // t=1000: A edits offline
  t.mock.timers.tick(1000);
  a.nodes.updateContent(childId, 'A offline edit');

  // t=11000: B advances cursor
  t.mock.timers.tick(10_000);
  const bOther = b.nodes.ensureRoot('Other').node;
  b.nodes.updateContent(bOther.children[0], 'B edit');
  await b.sync.syncNow();

  // t=12000: A uploads late, then B pulls
  t.mock.timers.tick(1000);
  await a.sync.syncNow();
  await b.sync.syncNow();

  assert.equal(b.getNode(childId)?.content, 'A offline edit');
  assert.equal(a.getNode(bOther.children[0])?.content, 'B edit');
});
