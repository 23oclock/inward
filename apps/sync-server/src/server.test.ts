import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type SyncDelta,
  applySyncDelta,
  computeDeltaSince,
  createChildNode,
  createPropertyDef,
  createEmptyDB,
  ensureRootNode,
  updateNodeContent,
} from '@inward/core';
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
