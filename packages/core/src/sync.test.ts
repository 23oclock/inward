import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createChildNode,
  createEmptyDB,
  createPropertyDef,
  ensureRootNode,
  mergeInwardDB,
  moveNodeToTarget,
  removeNodeProperty,
  setNodeProperty,
  updateNodeContent,
  updateNodeTaskMeta,
} from './index.ts';
import { createTestPureCtx } from './testUtils.ts';

test('field-level LWW merges concurrent edits to disjoint fields losslessly', () => {
  const ctxA = createTestPureCtx({
    startMs: 1_700_000_000_000,
    today: '2026-06-01',
    idPrefix: 'shared',
  });

  let base = createEmptyDB();
  const rootRes = ensureRootNode(base, 'Sprint', undefined, ctxA);
  base = rootRes.db;
  const blockId = rootRes.node.children[0];

  const propRes = createPropertyDef(
    base,
    { name: 'Assignee', type: 'text', id: 'prop_assignee' },
    ctxA,
  );
  base = propRes.db;
  const prop2Res = createPropertyDef(
    base,
    { name: 'Points', type: 'number', id: 'prop_points' },
    ctxA,
  );
  base = prop2Res.db;

  // Device A edits content at t + 5000 and sets prop_assignee at t + 6000
  const devACtx = createTestPureCtx({
    startMs: 1_700_000_005_000,
    today: '2026-06-01',
    idPrefix: 'devA',
  });
  let devA = updateNodeContent(base, blockId, 'TODO Ship field-level LWW', devACtx);
  devACtx.advance(1000);
  devA = setNodeProperty(devA, blockId, 'prop_assignee', 'Alice', devACtx);

  // Device B (lagging clock: t + 2000) edits scheduled, priority, deadline, and prop_points
  const devBCtx = createTestPureCtx({
    startMs: 1_700_000_002_000,
    today: '2026-06-01',
    idPrefix: 'devB',
  });
  let devB = updateNodeTaskMeta(
    base,
    blockId,
    { scheduled: '2026-06-05 10:00', deadline: '2026-06-10', priority: 'high', reminderOffset: 15 },
    devBCtx,
  );
  devBCtx.advance(500);
  devB = setNodeProperty(devB, blockId, 'prop_points', 5, devBCtx);

  const mergedAB = mergeInwardDB(devA, devB, devACtx);
  const nodeAB = mergedAB.db.nodes[blockId];
  assert.equal(nodeAB.content, 'TODO Ship field-level LWW');
  assert.equal(nodeAB.scheduled, '2026-06-05 10:00');
  assert.equal(nodeAB.deadline, '2026-06-10');
  assert.equal(nodeAB.priority, 'high');
  assert.equal(nodeAB.reminderOffset, 15);
  assert.equal(nodeAB.properties.prop_assignee, 'Alice');
  assert.equal(nodeAB.properties.prop_points, 5);

  // Symmetric merge produces identical merged fields
  const mergedBA = mergeInwardDB(devB, devA, devACtx);
  const nodeBA = mergedBA.db.nodes[blockId];
  assert.equal(nodeBA.content, nodeAB.content);
  assert.equal(nodeBA.scheduled, nodeAB.scheduled);
  assert.equal(nodeBA.deadline, nodeAB.deadline);
  assert.equal(nodeBA.priority, nodeAB.priority);
  assert.equal(nodeBA.properties.prop_assignee, 'Alice');
  assert.equal(nodeBA.properties.prop_points, 5);
});

test('field-level LWW respects newer property deletion over older property value', () => {
  const ctx = createTestPureCtx({
    startMs: 1_700_000_000_000,
    today: '2026-06-01',
    idPrefix: 'del',
  });

  let base = createEmptyDB();
  const rootRes = ensureRootNode(base, 'Notes', undefined, ctx);
  base = rootRes.db;
  const blockId = rootRes.node.children[0];
  base = createPropertyDef(base, { name: 'Status', type: 'text', id: 'prop_st' }, ctx).db;

  ctx.advance(1000);
  base = setNodeProperty(base, blockId, 'prop_st', 'draft', ctx);

  // Device A edits content at t + 2000 (keeps prop_st = 'draft')
  const devACtx = createTestPureCtx({ startMs: 1_700_000_002_000, today: '2026-06-01' });
  const devA = updateNodeContent(base, blockId, 'Updated text', devACtx);

  // Device B removes prop_st at t + 3000
  const devBCtx = createTestPureCtx({ startMs: 1_700_000_003_000, today: '2026-06-01' });
  const devB = removeNodeProperty(base, blockId, 'prop_st', devBCtx);

  const merged = mergeInwardDB(devA, devB, devBCtx);
  const node = merged.db.nodes[blockId];
  assert.equal(node.content, 'Updated text');
  assert.equal('prop_st' in node.properties, false);
});

test('legacy nodes without fieldUpdatedAt still merge identically via node-level LWW', () => {
  const base = createEmptyDB();
  base.nodes['n1'] = {
    id: 'n1',
    parentId: null,
    rootId: 'n1',
    children: [],
    content: 'Old Title',
    normalizedTitle: 'old title',
    collapsed: false,
    refs: [],
    nodeRefs: [],
    tags: [],
    properties: { p1: 'local' },
    createdAt: 100,
    updatedAt: 200,
    deletedAt: null,
  };

  const remote = createEmptyDB();
  remote.nodes['n1'] = {
    id: 'n1',
    parentId: null,
    rootId: 'n1',
    children: [],
    content: 'New Title',
    normalizedTitle: 'new title',
    collapsed: true,
    refs: [],
    nodeRefs: [],
    tags: [],
    properties: { p2: 'remote' },
    createdAt: 100,
    updatedAt: 300,
    deletedAt: null,
  };

  const merged = mergeInwardDB(base, remote);
  assert.equal(merged.db.nodes['n1'].content, 'New Title');
  assert.deepEqual(merged.db.nodes['n1'].properties, { p2: 'remote' });
  // Preserves local collapsed state
  assert.equal(merged.db.nodes['n1'].collapsed, false);
  assert.equal(merged.db.nodes['n1'].fieldUpdatedAt, undefined);
});

test('05b: same-ms concurrent move with fieldUpdatedAt converges symmetrically', () => {
  const baseCtx = createTestPureCtx({
    startMs: 1_700_000_000_000,
    today: '2026-06-01',
    idPrefix: 'base',
  });
  let base = createEmptyDB();
  const leftRes = ensureRootNode(base, 'Left', undefined, baseCtx);
  base = leftRes.db;
  const rightRes = ensureRootNode(base, 'Right', undefined, baseCtx);
  base = rightRes.db;
  const otherRes = ensureRootNode(base, 'Other', undefined, baseCtx);
  base = otherRes.db;
  const id = leftRes.node.children[0];
  baseCtx.advance(100);
  base = updateNodeContent(base, id, 'Shared item', baseCtx);

  const sameMsCtxA = createTestPureCtx({
    startMs: 1_700_000_005_000,
    today: '2026-06-01',
    idPrefix: 'phA',
  });
  const sameMsCtxB = createTestPureCtx({
    startMs: 1_700_000_005_000,
    today: '2026-06-01',
    idPrefix: 'phB',
  });

  const devA = moveNodeToTarget(base, id, rightRes.node.id, 'inside', sameMsCtxA).db;
  const devB = moveNodeToTarget(base, id, otherRes.node.id, 'inside', sameMsCtxB).db;

  const ab = mergeInwardDB(devA, devB, sameMsCtxA);
  const ba = mergeInwardDB(devB, devA, sameMsCtxA);

  assert.equal(ab.db.nodes[id].parentId, ba.db.nodes[id].parentId);
  assert.equal(ab.db.nodes[id].rootId, ba.db.nodes[id].rootId);
  assert.deepEqual(ab.db.nodes[leftRes.node.id].children, ba.db.nodes[leftRes.node.id].children);
  assert.deepEqual(ab.db.nodes[rightRes.node.id].children, ba.db.nodes[rightRes.node.id].children);
  assert.deepEqual(ab.db.nodes[otherRes.node.id].children, ba.db.nodes[otherRes.node.id].children);

  const owners = [leftRes.node.id, rightRes.node.id, otherRes.node.id].filter((pid) =>
    ab.db.nodes[pid].children.includes(id),
  );
  assert.deepEqual(owners, [ab.db.nodes[id].parentId]);

  // Idempotent re-merge
  const idempotent = mergeInwardDB(ab.db, ba.db, sameMsCtxA);
  assert.equal(idempotent.changedLocal, false);
  assert.equal(idempotent.changedRemote, false);
  const remergeA = mergeInwardDB(ab.db, devA, sameMsCtxA);
  assert.equal(remergeA.db.nodes[id].parentId, ab.db.nodes[id].parentId);
  const remergeB = mergeInwardDB(ab.db, devB, sameMsCtxA);
  assert.equal(remergeB.db.nodes[id].parentId, ab.db.nodes[id].parentId);
});

test('05b: field-LWW node applies newer remote children reorder and metadata updates', () => {
  const ctx = createTestPureCtx({
    startMs: 1_700_000_000_000,
    today: '2026-06-01',
    idPrefix: 'ord',
  });
  let base = createEmptyDB();
  const rootRes = ensureRootNode(base, 'Page', undefined, ctx);
  base = rootRes.db;
  const c1 = rootRes.node.children[0];
  ctx.advance(10);
  const c2Res = createChildNode(base, rootRes.node.id, 'Second', ctx);
  base = c2Res.db;
  const c2 = c2Res.focusNodeId!;
  ctx.advance(10);
  base = updateNodeContent(base, rootRes.node.id, 'Page', ctx);

  const remote = {
    ...base,
    nodes: {
      ...base.nodes,
      [rootRes.node.id]: {
        ...base.nodes[rootRes.node.id],
        children: [c2, c1],
        favorited: true,
        updatedAt: base.nodes[rootRes.node.id].updatedAt + 1000,
      },
    },
  };

  const merged = mergeInwardDB(base, remote, ctx);
  assert.equal(merged.changedLocal, true);
  assert.deepEqual(merged.db.nodes[rootRes.node.id].children, [c2, c1]);
  assert.equal(merged.db.nodes[rootRes.node.id].favorited, true);
});

test('05b: concurrent cross-root subtree move and descendant edit align rootId symmetrically', () => {
  const ctx = createTestPureCtx({
    startMs: 1_700_000_000_000,
    today: '2026-06-01',
    idPrefix: 'sub',
  });
  let base = createEmptyDB();
  const leftRes = ensureRootNode(base, 'Left', undefined, ctx);
  base = leftRes.db;
  const rightRes = ensureRootNode(base, 'Right', undefined, ctx);
  base = rightRes.db;
  const sId = leftRes.node.children[0];
  ctx.advance(10);
  base = updateNodeContent(base, sId, 'Subtree parent', ctx);
  ctx.advance(10);
  const cRes = createChildNode(base, sId, 'Original C', ctx);
  base = cRes.db;
  const cId = cRes.focusNodeId!;

  const moveCtx = createTestPureCtx({
    startMs: 1_700_000_001_000,
    today: '2026-06-01',
    idPrefix: 'mv',
  });
  const devA = moveNodeToTarget(base, sId, rightRes.node.id, 'inside', moveCtx).db;

  const editCtx = createTestPureCtx({
    startMs: 1_700_000_002_000,
    today: '2026-06-01',
    idPrefix: 'ed',
  });
  const devB = updateNodeContent(base, cId, 'Edited C', editCtx);

  const ab = mergeInwardDB(devA, devB, editCtx);
  const ba = mergeInwardDB(devB, devA, editCtx);

  for (const res of [ab, ba]) {
    assert.equal(res.db.nodes[cId].content, 'Edited C');
    assert.equal(res.db.nodes[sId].parentId, rightRes.node.id);
    assert.equal(res.db.nodes[sId].rootId, rightRes.node.id);
    assert.equal(res.db.nodes[cId].rootId, rightRes.node.id);
  }
});

test('05b: concurrent mutual move breaks active parent cycle deterministically', () => {
  const ctx = createTestPureCtx({
    startMs: 1_700_000_000_000,
    today: '2026-06-01',
    idPrefix: 'cyc',
  });
  let base = createEmptyDB();
  const rootRes = ensureRootNode(base, 'Root', undefined, ctx);
  base = rootRes.db;
  const xId = rootRes.node.children[0];
  ctx.advance(10);
  const yRes = createChildNode(base, rootRes.node.id, 'Y', ctx);
  base = yRes.db;
  const yId = yRes.focusNodeId!;

  const sameCtxA = createTestPureCtx({ startMs: 1_700_000_005_000, today: '2026-06-01' });
  const sameCtxB = createTestPureCtx({ startMs: 1_700_000_005_000, today: '2026-06-01' });

  const devA = moveNodeToTarget(base, xId, yId, 'inside', sameCtxA).db;
  const devB = moveNodeToTarget(base, yId, xId, 'inside', sameCtxB).db;

  const ab = mergeInwardDB(devA, devB, sameCtxA);
  const ba = mergeInwardDB(devB, devA, sameCtxA);

  assert.equal(ab.db.nodes[xId].parentId, ba.db.nodes[xId].parentId);
  assert.equal(ab.db.nodes[yId].parentId, ba.db.nodes[yId].parentId);
  assert.deepEqual(ab.db.nodes[xId].children, ba.db.nodes[xId].children);
  assert.deepEqual(ab.db.nodes[yId].children, ba.db.nodes[yId].children);

  // Verify no active parentId cycle
  for (const id of [xId, yId]) {
    const seen = new Set<string>();
    let cur: string | null = id;
    while (cur) {
      assert.equal(seen.has(cur), false);
      seen.add(cur);
      cur = ab.db.nodes[cur]?.parentId ?? null;
    }
  }
});
