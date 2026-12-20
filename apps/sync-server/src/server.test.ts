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
  createEmptyDB,
  ensureRootNode,
  updateNodeContent,
} from '@inward/core';
import { createSyncServer } from './server.ts';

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
