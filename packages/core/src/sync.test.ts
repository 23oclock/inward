import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyDB,
  createPropertyDef,
  ensureRootNode,
  mergeInwardDB,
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
