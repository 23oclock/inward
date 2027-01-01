import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MemoryStorageAdapter,
  createEmptyDB,
  computeDeltaSince,
  ensureRootNode,
} from '@inward/core';
import { createInwardKernel } from '@inward/kernel';
import { createSyncServer } from '../apps/sync-server/src/server.ts';

test('08: two clients converge after offline edits, mixed versions, backup generation reset, and rollback', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'inward-rollout-'));
  const file = join(dataDir, 'test.json');
  const startServer = () =>
    createSyncServer({ host: '127.0.0.1', port: 0, dataDir, token: '' });
  let srv = startServer();
  let { port } = await srv.start();

  const clients = [];
  t.after(async () => {
    for (const { kernel } of clients) {
      await kernel.dispose();
    }
    await srv.stop();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function post(body, route = '/api/sync/v3') {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, spaceId: 'test' }),
    });
    assert.equal(res.status, 200);
    return res.json();
  }

  const makeTransport = () => ({
    getStateKey: () => 'local/test',
    exchange: ({ cursor, delta }) => post({ cursor, delta }),
  });

  async function createClient(deviceId, storage = new MemoryStorageAdapter()) {
    const kernel = createInwardKernel();
    await kernel.init({
      storage,
      deviceId,
      initialDbFactory: createEmptyDB,
      syncDebounceMs: -1,
      syncTransport: makeTransport(),
    });
    const entry = { kernel, storage };
    clients.push(entry);
    return entry;
  }

  const clientA = await createClient('A');
  const clientB = await createClient('B');
  let a = clientA.kernel;
  const b = clientB.kernel;
  const sync = async (k) => assert.ok(await k.sync.syncNow());

  const left = a.nodes.ensureRoot('Left').node;
  const right = a.nodes.ensureRoot('Right').node;
  const other = a.nodes.ensureRoot('Other').node;
  const removed = a.nodes.ensureRoot('Removed').node;
  const id = left.children[0];

  await sync(a);
  await sync(b);
  const backup = JSON.parse(await readFile(file, 'utf8'));

  // Offline edit + online edit + legacy v2 upload + offline delete + concurrent move
  a.nodes.updateContent(id, 'offline edit');
  b.nodes.updateContent(other.children[0], 'online edit');
  await sync(b);
  await sync(a);
  await sync(b);
  assert.equal(b.getNode(id).content, 'offline edit');

  const legacy = ensureRootNode(createEmptyDB(), 'Legacy');
  await post({ since: 0, delta: computeDeltaSince(legacy.db, 0) }, '/api/sync');

  a.trash.deleteNode(removed.id);
  a.tree.moveToTarget(id, right.id, 'inside');
  b.tree.moveToTarget(id, other.id, 'inside');
  a.schema.createPropertyDef({ id: 'prop', type: 'text', name: 'Priority' });

  async function converge() {
    for (const k of [b, a, b, a]) await sync(k);
    for (const { kernel, storage } of [clientA, clientB]) {
      const state = storage.getSyncState();
      assert.deepEqual(state.outbox, {});
      assert.ok(state.cursors['local/test'].revision < 1000);
      assert.ok(kernel.getNode(removed.id)?.deletedAt);
      assert.ok(kernel.getNode(legacy.node.id));
      assert.ok(kernel.getDB().propertyDefs.prop);
      assert.equal(kernel.getNode(id).content, 'offline edit');
      const owners = [left, right, other].filter((n) =>
        kernel.getNode(n.id).children.includes(id),
      );
      assert.deepEqual(
        owners.map((n) => n.id),
        [kernel.getNode(id).parentId],
      );
    }
    const project = (db) =>
      Object.fromEntries(
        Object.values(db.nodes).map((n) => [
          n.id,
          [n.content, n.parentId, n.rootId, n.children, n.deletedAt ?? null],
        ]),
      );
    assert.deepEqual(project(a.getDB()), project(b.getDB()));
    const defs = (k) => JSON.parse(JSON.stringify(k.getDB().propertyDefs));
    assert.deepEqual(defs(a), defs(b));

    const before = await readFile(file, 'utf8');
    await sync(a);
    await sync(b);
    assert.equal(await readFile(file, 'utf8'), before);
  }

  await converge();

  // Restore server backup with a new generation and verify both clients converge
  await srv.stop();
  backup.generation = randomUUID();
  await writeFile(file, JSON.stringify(backup));
  srv = startServer();
  port = (await srv.start()).port;

  await converge();
  for (const { storage } of [clientA, clientB]) {
    assert.equal(storage.getSyncState().cursors['local/test'].generation, backup.generation);
  }

  // Rollback rehearsal: pause v3 transport on A, edit offline, restart A, then re-enable v3
  a.sync.setTransport(undefined);
  a.nodes.updateContent(id, 'edited during v3 pause');
  await a.flushPersist();
  await a.dispose();

  const restartedA = await createClient('A', clientA.storage);
  a = restartedA.kernel;
  clientA.kernel = a;
  assert.ok(Object.keys(clientA.storage.getSyncState().outbox).length > 0);
  await sync(a);
  await sync(b);
  assert.equal(b.getNode(id).content, 'edited during v3 pause');
  assert.deepEqual(clientA.storage.getSyncState().outbox, {});
});
