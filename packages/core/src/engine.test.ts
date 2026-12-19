import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyDB,
  createId,
  cycleBlockTaskStatus,
  ensurePage,
  exportPageToMarkdown,
  getGtdTasks,
  getLinkedReferences,
  getSubtaskProgress,
  importMarkdownIntoPage,
  indentBlock,
  mergeBlockWithPrev,
  moveBlockToTarget,
  outdentBlock,
  parseHeadingPrefix,
  parseTodoPrefix,
  renamePage,
  setBlockTaskStatus,
  splitBlock,
  toggleBlockTodo,
  tokenizeInline,
  updateBlockContent,
  updateBlockTaskMeta,
} from './index.ts';

test('split, indent, outdent, and merge block operations', () => {
  let { db, page } = ensurePage(createEmptyDB(), 'Test Page');
  const firstId = page.rootBlockIds[0];

  db = updateBlockContent(db, firstId, 'Hello World');
  const splitRes = splitBlock(db, firstId, 5);
  db = splitRes.db;
  const secondId = splitRes.focusBlockId!;

  assert.equal(db.blocks[firstId].content, 'Hello');
  assert.equal(db.blocks[secondId].content, ' World');
  assert.equal(db.pages[page.id].rootBlockIds.length, 2);

  // Indent second block under first
  const indentRes = indentBlock(db, secondId);
  db = indentRes.db;
  assert.equal(db.blocks[secondId].parentId, firstId);
  assert.deepEqual(db.blocks[firstId].children, [secondId]);

  // Outdent back to root
  const outdentRes = outdentBlock(db, secondId);
  db = outdentRes.db;
  assert.equal(db.blocks[secondId].parentId, null);
  assert.deepEqual(db.pages[page.id].rootBlockIds, [firstId, secondId]);

  // Merge back with previous
  const mergeRes = mergeBlockWithPrev(db, secondId, [firstId, secondId]);
  db = mergeRes.db;
  assert.equal(db.blocks[firstId].content, 'Hello World');
  assert.equal(db.pages[page.id].rootBlockIds.length, 1);
});

test('bi-directional linked references and TODO toggle', () => {
  let { db, page: pageA } = ensurePage(createEmptyDB(), 'Daily Note');
  const pageBRes = ensurePage(db, 'Project Alpha');
  db = pageBRes.db;

  const blockId = pageA.rootBlockIds[0];
  db = updateBlockContent(db, blockId, 'Working on [[Project Alpha]] today');
  db = toggleBlockTodo(db, blockId);
  assert.ok(db.blocks[blockId].content.startsWith('TODO '));

  const refs = getLinkedReferences(db, pageBRes.page.id);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].sourcePage.id, pageA.id);
  assert.equal(refs[0].items[0].block.id, blockId);
});

test('markdown export and import round-trip', () => {
  let { db, page } = ensurePage(createEmptyDB(), 'Export Test');
  db = importMarkdownIntoPage(
    db,
    page.id,
    '- Parent Item\n  - Child One\n  - Child Two\n- Second Root\n',
    createId,
  );

  const md = exportPageToMarkdown(db, page.id);
  assert.ok(md.includes('# Export Test'));
  assert.ok(md.includes('- Parent Item'));
  assert.ok(md.includes('  - Child One'));
  assert.ok(md.includes('  - Child Two'));
  assert.ok(md.includes('- Second Root'));
});

test('inline token raw offset mapping with TODO prefix and markdown syntax', () => {
  const raw = 'TODO Hello **Inward** and [[Guide]]';
  const { status, rest, restOffset } = parseTodoPrefix(raw);
  assert.equal(status, 'TODO');
  assert.equal(restOffset, 5);

  const tokens = tokenizeInline(rest, restOffset);
  const bold = tokens.find((t) => t.type === 'bold');
  const link = tokens.find((t) => t.type === 'page-link');

  assert.ok(bold);
  assert.equal(raw.slice(bold.contentStart, bold.contentStart + bold.value.length), 'Inward');
  assert.ok(link);
  assert.equal(raw.slice(link.contentStart, link.contentStart + link.title.length), 'Guide');
});

test('block reference parsing, markdown id:: export, and drag-and-drop moveBlockToTarget', () => {
  let { db, page: pageA } = ensurePage(createEmptyDB(), 'Page A');
  const pageBRes = ensurePage(db, 'Page B');
  db = pageBRes.db;

  const blockA = pageA.rootBlockIds[0];
  const blockB = pageBRes.page.rootBlockIds[0];

  db = updateBlockContent(db, blockA, 'Important idea');
  db = updateBlockContent(db, blockB, `Referencing [[${blockA}]] here`);

  const tokens = tokenizeInline(db.blocks[blockB].content);
  const blockRef = tokens.find((t) => t.type === 'block-ref');
  assert.ok(blockRef && blockRef.type === 'block-ref');
  assert.equal(blockRef.blockId, blockA);
  // Block UUID refs must not pollute page refs
  assert.deepEqual(db.blocks[blockB].refs, []);
  assert.deepEqual(db.blocks[blockB].blockRefs, [blockA]);

  // Markdown export should emit id:: for referenced blocks
  const mdA = exportPageToMarkdown(db, pageA.id);
  assert.ok(mdA.includes(`id:: ${blockA}`));

  // Drag blockA inside blockB across pages
  const moveRes = moveBlockToTarget(db, blockA, blockB, 'inside');
  db = moveRes.db;
  assert.equal(db.blocks[blockA].parentId, blockB);
  assert.equal(db.blocks[blockA].pageId, pageBRes.page.id);
  assert.ok(db.blocks[blockB].children.includes(blockA));
  // Page A should still have at least 1 placeholder root block
  assert.equal(db.pages[pageA.id].rootBlockIds.length, 1);

  // Cycle protection: dragging blockB inside its own child blockA must be a no-op
  const cycleRes = moveBlockToTarget(db, blockB, blockA, 'inside');
  assert.equal(cycleRes.db, db);
});

test('outdent adopts following siblings as children to preserve document order', () => {
  let { db, page } = ensurePage(createEmptyDB(), 'Outdent Test');
  db = importMarkdownIntoPage(
    db,
    page.id,
    '- Parent\n  - A\n  - B\n    - B1\n  - C\n  - D\n',
    createId,
  );

  const parentId = db.pages[page.id].rootBlockIds[0];
  const [aId, bId, cId, dId] = db.blocks[parentId].children;
  const [b1Id] = db.blocks[bId].children;

  const res = outdentBlock(db, bId);
  db = res.db;

  // Root now has [Parent, B]
  assert.deepEqual(db.pages[page.id].rootBlockIds, [parentId, bId]);
  // Parent keeps only [A]
  assert.deepEqual(db.blocks[parentId].children, [aId]);
  // B now parents [B1, C, D]
  assert.deepEqual(db.blocks[bId].children, [b1Id, cId, dId]);
  assert.equal(db.blocks[cId].parentId, bId);
  assert.equal(db.blocks[dId].parentId, bId);

  // When zoomed into B, outdenting its direct child C must be blocked
  const blockedRes = outdentBlock(db, cId, bId);
  assert.equal(blockedRes.db, db);
  assert.equal(db.blocks[cId].parentId, bId);
});

test('renamePage updates page title and rewrites [[links]] across blocks', () => {
  let { db, page: pageA } = ensurePage(createEmptyDB(), 'Old Topic');
  const pageBRes = ensurePage(db, 'Journal');
  db = pageBRes.db;

  const blockB = pageBRes.page.rootBlockIds[0];
  db = updateBlockContent(db, blockB, 'Notes about [[Old Topic]] here');

  const renamed = renamePage(db, pageA.id, 'New Topic');
  assert.equal(renamed.error, undefined);
  db = renamed.db;

  assert.equal(db.pages[pageA.id].title, 'New Topic');
  assert.equal(db.blocks[blockB].content, 'Notes about [[New Topic]] here');
  const refs = getLinkedReferences(db, pageA.id);
  assert.equal(refs.length, 1);
});

test('reference aliases [[target|alias]] work for both pages and blocks', () => {
  let { db, page: pageA } = ensurePage(createEmptyDB(), 'Long Page Name');
  const pageBRes = ensurePage(db, 'Notes');
  db = pageBRes.db;

  const blockA = pageA.rootBlockIds[0];
  const blockB = pageBRes.page.rootBlockIds[0];
  db = updateBlockContent(db, blockA, 'A very long detailed paragraph block...');
  db = updateBlockContent(
    db,
    blockB,
    `See [[Long Page Name|Short Page]] and [[${blockA}|Short Summary]]`,
  );

  const tokens = tokenizeInline(db.blocks[blockB].content);
  const pageTok = tokens.find((t) => t.type === 'page-link');
  const blockTok = tokens.find((t) => t.type === 'block-ref');

  assert.ok(pageTok && pageTok.type === 'page-link');
  assert.equal(pageTok.title, 'Long Page Name');
  assert.equal(pageTok.alias, 'Short Page');

  assert.ok(blockTok && blockTok.type === 'block-ref');
  assert.equal(blockTok.blockId, blockA);
  assert.equal(blockTok.alias, 'Short Summary');

  assert.equal(getLinkedReferences(db, pageA.id).length, 1);

  // Renaming page should preserve the alias
  const renamed = renamePage(db, pageA.id, 'Renamed Page');
  assert.ok(
    renamed.db.blocks[blockB].content.includes('[[Renamed Page|Short Page]]'),
  );
});

test('inline and block math tokens parse accurately without breaking currency', () => {
  const tokens = tokenizeInline(
    'Price $100, formula $E = mc^2$ and $$\\int_0^1 x^2 dx$$ end',
  );
  const inlineMath = tokens.find((t) => t.type === 'math-inline');
  const blockMath = tokens.find((t) => t.type === 'math-block');

  assert.ok(inlineMath && inlineMath.type === 'math-inline');
  assert.equal(inlineMath.formula, 'E = mc^2');

  assert.ok(blockMath && blockMath.type === 'math-block');
  assert.equal(blockMath.formula, '\\int_0^1 x^2 dx');
});

test('GTD 4-state cycle, scheduling, buckets, and markdown metadata round-trip', () => {
  let { db, page } = ensurePage(createEmptyDB(), 'GTD Test');
  const id1 = page.rootBlockIds[0];
  db = updateBlockContent(db, id1, 'Write proposal');

  // Cycle: normal -> TODO -> DOING -> WAITING -> SOMEDAY -> DONE -> normal
  db = cycleBlockTaskStatus(db, id1);
  assert.equal(parseTodoPrefix(db.blocks[id1].content).status, 'TODO');
  db = cycleBlockTaskStatus(db, id1);
  assert.equal(parseTodoPrefix(db.blocks[id1].content).status, 'DOING');
  db = cycleBlockTaskStatus(db, id1);
  assert.equal(parseTodoPrefix(db.blocks[id1].content).status, 'WAITING');
  db = cycleBlockTaskStatus(db, id1);
  assert.equal(parseTodoPrefix(db.blocks[id1].content).status, 'SOMEDAY');
  assert.equal(getGtdTasks(db, '2026-12-19').someday.length, 1);
  db = cycleBlockTaskStatus(db, id1);
  assert.equal(parseTodoPrefix(db.blocks[id1].content).status, 'DONE');
  db = cycleBlockTaskStatus(db, id1);
  assert.equal(parseTodoPrefix(db.blocks[id1].content).status, null);

  // Setting schedule promotes normal/TODO block to DOING and places into today & doing buckets
  db = updateBlockTaskMeta(db, id1, {
    scheduled: '2026-12-19',
    deadline: '2026-12-22',
    priority: 'high',
  });
  assert.equal(parseTodoPrefix(db.blocks[id1].content).status, 'DOING');

  const buckets = getGtdTasks(db, '2026-12-19');
  assert.equal(buckets.today.length, 1);
  assert.equal(buckets.doing.length, 1);
  assert.equal(buckets.today[0].block.priority, 'high');

  // Markdown export & re-import preserves SCHEDULED, DEADLINE, priority
  const md = exportPageToMarkdown(db, page.id);
  assert.ok(md.includes('SCHEDULED: <2026-12-19>'));
  assert.ok(md.includes('DEADLINE: <2026-12-22>'));
  assert.ok(md.includes('priority:: high'));

  const page2Res = ensurePage(db, 'GTD Reimport');
  const reimported = importMarkdownIntoPage(
    page2Res.db,
    page2Res.page.id,
    md,
    createId,
  );
  const importedId = reimported.pages[page2Res.page.id].rootBlockIds[0];
  assert.equal(reimported.blocks[importedId].scheduled, '2026-12-19');
  assert.equal(reimported.blocks[importedId].deadline, '2026-12-22');
  // CANCELED preserves prefix and goes into dedicated canceled bucket without triggering overdue
  db = setBlockTaskStatus(db, id1, 'CANCELED');
  assert.equal(parseTodoPrefix(db.blocks[id1].content).status, 'CANCELED');
  assert.ok(db.blocks[id1].content.startsWith('CANCELED '));
  const afterCancel = getGtdTasks(db, '2026-12-25');
  assert.equal(afterCancel.done.length, 0);
  assert.equal(afterCancel.canceled.length, 1);
  assert.equal(afterCancel.canceled[0].isOverdue, false);
});

test('parent task DONE/CANCELED cascades gently to active subtasks and computes progress', () => {
  let { db, page } = ensurePage(createEmptyDB(), 'Cascade Test');
  db = importMarkdownIntoPage(
    db,
    page.id,
    [
      '- DOING Ship release',
      '  - DONE Already finished step',
      '  - TODO Active subtask',
      '  - Plain context note',
    ].join('\n'),
    createId,
  );

  const parentId = db.pages[page.id].rootBlockIds[0];
  const [doneChildId, todoChildId, noteChildId] = db.blocks[parentId].children;

  // Subtask progress: 1 done out of 2 tasks, plus 1 plain note
  const prog = getSubtaskProgress(db, parentId);
  assert.deepEqual(prog, { total: 2, done: 1, noteCount: 1 });

  // Active child under active parent task does not duplicate in inbox unless scheduled today
  const buckets = getGtdTasks(db, '2026-12-19');
  assert.equal(buckets.doing.length, 1);
  assert.equal(buckets.inbox.length, 0);

  // Canceling parent cascades to active subtask, preserves DONE child and plain note
  const canceledDb = setBlockTaskStatus(db, parentId, 'CANCELED');
  assert.equal(parseTodoPrefix(canceledDb.blocks[parentId].content).status, 'CANCELED');
  assert.equal(parseTodoPrefix(canceledDb.blocks[todoChildId].content).status, 'CANCELED');
  assert.equal(parseTodoPrefix(canceledDb.blocks[doneChildId].content).status, 'DONE');
  assert.equal(canceledDb.blocks[noteChildId].content, 'Plain context note');

  // Completing parent cascades DONE to active subtask, leaves plain note untouched
  const doneDb = setBlockTaskStatus(db, parentId, 'DONE');
  assert.equal(parseTodoPrefix(doneDb.blocks[todoChildId].content).status, 'DONE');
  assert.equal(doneDb.blocks[noteChildId].content, 'Plain context note');
});

test('parseHeadingPrefix recognizes # through ###### headings and ignores tags', () => {
  assert.deepEqual(parseHeadingPrefix('# 一级标题'), {
    level: 1,
    markerLength: 2,
    rest: '一级标题',
  });
  assert.deepEqual(parseHeadingPrefix('### 三级 **加粗** $x^2$'), {
    level: 3,
    markerLength: 4,
    rest: '三级 **加粗** $x^2$',
  });
  assert.deepEqual(parseHeadingPrefix('###### H6'), {
    level: 6,
    markerLength: 7,
    rest: 'H6',
  });
  // Tags without space and >6 hashes are not headings
  assert.deepEqual(parseHeadingPrefix('#标签 不是标题'), {
    level: null,
    markerLength: 0,
    rest: '#标签 不是标题',
  });
  assert.deepEqual(parseHeadingPrefix('####### Seven hashes'), {
    level: null,
    markerLength: 0,
    rest: '####### Seven hashes',
  });
});
