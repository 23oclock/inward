import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addNodeTag,
  createEmptyDB,
  createPropertyDef,
  ensureJournalNode,
  ensureRootNode,
  mergeInwardDB,
  pipeDb,
  setNodeProperty,
  splitNode,
  toggleNodeFavorite,
  updateNodeContent,
  type InwardDB,
} from './index.ts';
import { createTestPureCtx } from './testUtils.ts';

test('pipeDb composes pure DB transformations left-to-right', () => {
  const ctx = createTestPureCtx({
    startMs: 1_700_000_000_000,
    today: '2026-06-15',
    idPrefix: 'pipe',
  });

  const db = pipeDb(
    createEmptyDB(),
    ctx,
    (d, c) => ensureJournalNode(d, undefined, c).db,
    (d, c) => ensureRootNode(d, 'Project Alpha', undefined, c).db,
    (d, c) => {
      const page = Object.values(d.nodes).find((n) => n.content === 'Project Alpha')!;
      return toggleNodeFavorite(d, page.id, true, c).db;
    },
    (d, c) => {
      const page = Object.values(d.nodes).find((n) => n.content === 'Project Alpha')!;
      const firstChildId = page.children[0];
      return updateNodeContent(d, firstChildId, 'First task', c);
    },
    (d, c) => {
      const page = Object.values(d.nodes).find((n) => n.content === 'Project Alpha')!;
      return addNodeTag(d, page.id, 'work', c);
    },
  );

  const journal = db.nodes['journal_2026-06-15'];
  assert.ok(journal);
  assert.equal(journal.journalDate, '2026-06-15');

  const page = Object.values(db.nodes).find((n) => n.content === 'Project Alpha');
  assert.ok(page);
  assert.equal(page.favorited, true);
  assert.deepEqual(page.tags, ['work']);
  assert.equal(db.nodes[page.children[0]].content, 'First task');
});

test('repeated calls with identical createTestPureCtx produce deeply equal InwardDB', () => {
  const runWorkflow = (): InwardDB => {
    const ctx = createTestPureCtx({
      startMs: 1_750_000_000_000,
      today: '2026-07-20',
      idPrefix: 'det',
    });

    let db = createEmptyDB();
    db = ensureJournalNode(db, undefined, ctx).db;

    const rootRes = ensureRootNode(db, 'Roadmap', undefined, ctx);
    db = rootRes.db;
    const firstBlockId = rootRes.node.children[0];

    ctx.advance(1000);
    db = updateNodeContent(db, firstBlockId, 'Milestone 1: Core', ctx);

    ctx.advance(500);
    const splitRes = splitNode(db, firstBlockId, 11, ctx);
    db = splitRes.db;

    ctx.advance(200);
    const propRes = createPropertyDef(db, { name: 'Owner', type: 'text' }, ctx);
    db = propRes.db;
    db = setNodeProperty(db, rootRes.node.id, propRes.propertyDef.id, 'Alice', ctx);

    ctx.advance(300);
    const remote = ensureJournalNode(createEmptyDB(), '2026-07-20', ctx).db;
    db = mergeInwardDB(db, remote, ctx).db;

    return db;
  };

  const db1 = runWorkflow();
  const db2 = runWorkflow();

  assert.deepEqual(db1, db2);
});
