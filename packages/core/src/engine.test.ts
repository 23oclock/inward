import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addNodeTag,
  applySyncDelta,
  collectReferencedAssetIds,
  combineDateAndTime,
  computeDeltaSince,
  computeReminderTimestamp,
  createChildNode,
  createEmptyDB,
  createId,
  createPropertyDef,
  createSeedDB,
  createViewNode,
  cycleNodeTaskStatus,
  DEFAULT_ALL_PAGES_VIEW_ID,
  DEFAULT_TASKS_VIEW_ID,
  deleteNode,
  deleteNodes,
  deleteNodeTimeLog,
  deletePropertyDef,
  deriveInitialFieldsFromFilters,
  emptyTrash,
  ensureJournalNode,
  ensureRootNode,
  expandSelectionUpward,
  exportNodesToMarkdown,
  exportRootToMarkdown,
  extractAssetIds,
  formatImageMarkdown,
  formatTrackedDuration,
  getAllViewNodes,
  getDefaultAllPagesView,
  getDefaultTasksView,
  getDirectParentTagNodes,
  getEffectivePropertyIdsForNode,
  getEffectiveSchemaForTagNode,
  getFavoritedNodes,
  getGtdTasks,
  getLinkedReferences,
  getNodeTimeBounds,
  getNodeTrackedMs,
  getRelevantPropertyIdsForView,
  getRowFieldValue,
  getSubtaskProgress,
  getTagAggregationView,
  getTagAncestorIds,
  getTrashItems,
  importMarkdownIntoRoot,
  indentNode,
  insertNodeSubtrees,
  isLocalAssetSrc,
  isScheduleOverdue,
  isTagNode,
  liftNodeInlineTags,
  mergeInwardDB,
  mergeNodeWithPrev,
  moveNodeToTarget,
  nodeToDatabaseView,
  normalizeInwardDB,
  orgCycleGlobal,
  orgCycleNode,
  outdentNode,
  parseHeadingPrefix,
  parseLocalAssetId,
  parseMarkdownToSubtrees,
  parseTodoPrefix,
  pauseNodeTimer,
  promoteNodeToRoot,
  pruneEmptyPastJournals,
  purgeNode,
  queryTableRows,
  renameRootNode,
  removeNodeTag,
  resetNodeTimer,
  restoreNode,
  serializeNodesToPayload,
  setNodeExtendsTags,
  toggleCollapse,
  setNodeProperty,
  setNodeSchemaProperties,
  setNodeTaskStatus,
  splitNode,
  startNodeTimer,
  stripInlineTagsFromContent,
  SYSTEM_TAG_NODE_IDS,
  toggleNodeFavorite,
  toggleNodeTimer,
  toggleNodeTodo,
  tokenizeInline,
  updateNodeContent,
  updateNodeTaskMeta,
  updateNodeViewConfig,
  wouldCreateTagCycle,
} from './index.ts';

test('split, indent, outdent, and merge node operations', () => {
  let { db, node: root } = ensureRootNode(createEmptyDB(), 'Test Page');
  const firstId = root.children[0];

  db = updateNodeContent(db, firstId, 'Hello World');
  const splitRes = splitNode(db, firstId, 5);
  db = splitRes.db;
  const secondId = splitRes.focusNodeId!;

  assert.equal(db.nodes[firstId].content, 'Hello');
  assert.equal(db.nodes[secondId].content, ' World');
  assert.equal(db.nodes[root.id].children.length, 2);

  // Indent second node under first
  const indentRes = indentNode(db, secondId);
  db = indentRes.db;
  assert.equal(db.nodes[secondId].parentId, firstId);
  assert.deepEqual(db.nodes[firstId].children, [secondId]);

  // Outdent back to direct child of root
  const outdentRes = outdentNode(db, secondId);
  db = outdentRes.db;
  assert.equal(db.nodes[secondId].parentId, root.id);
  assert.deepEqual(db.nodes[root.id].children, [firstId, secondId]);

  // Merge back with previous
  const mergeRes = mergeNodeWithPrev(db, secondId, [firstId, secondId]);
  db = mergeRes.db;
  assert.equal(db.nodes[firstId].content, 'Hello World');
  assert.equal(db.nodes[root.id].children.length, 1);
});

test('bi-directional linked references and TODO toggle', () => {
  let { db, node: rootA } = ensureRootNode(createEmptyDB(), 'Daily Note');
  const rootBRes = ensureRootNode(db, 'Project Alpha');
  db = rootBRes.db;

  const childId = rootA.children[0];
  db = updateNodeContent(db, childId, 'Working on [[Project Alpha]] today');
  db = toggleNodeTodo(db, childId);
  assert.ok(db.nodes[childId].content.startsWith('TODO '));

  const refs = getLinkedReferences(db, rootBRes.node.id);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].sourceRoot.id, rootA.id);
  assert.equal(refs[0].items[0].node.id, childId);
});

test('markdown export and import round-trip with root and child properties', () => {
  let { db, node: root } = ensureRootNode(createEmptyDB(), 'Export Test');
  const catProp = createPropertyDef(db, { name: '分类', type: 'select' });
  db = catProp.db;
  const scoreProp = createPropertyDef(db, { name: '评分', type: 'number' });
  db = scoreProp.db;

  db = setNodeProperty(db, root.id, catProp.propertyDef.id, '项目');
  db = importMarkdownIntoRoot(
    db,
    root.id,
    '- Parent Item\n  评分:: 5\n  - Child One\n  - Child Two\n- Second Root\n',
    createId,
  );

  const md = exportRootToMarkdown(db, root.id);
  assert.ok(md.includes('# Export Test'));
  assert.ok(md.includes('分类:: 项目'));
  assert.ok(md.includes('- Parent Item'));
  assert.ok(md.includes('  评分:: 5'));
  assert.ok(md.includes('  - Child One'));
  assert.ok(md.includes('- Second Root'));

  // Re-import into a fresh page and verify both root & child properties survive round-trip
  const freshRes = ensureRootNode(db, 'Reimported Test');
  const reimported = importMarkdownIntoRoot(freshRes.db, freshRes.node.id, md, createId);
  assert.equal(
    reimported.nodes[freshRes.node.id].properties[catProp.propertyDef.id],
    '项目',
  );
  const firstChildId = reimported.nodes[freshRes.node.id].children[0];
  assert.equal(
    reimported.nodes[firstChildId].properties[scoreProp.propertyDef.id],
    5,
  );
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

test('node reference parsing, markdown id:: export, and drag-and-drop moveNodeToTarget', () => {
  let { db, node: rootA } = ensureRootNode(createEmptyDB(), 'Page A');
  const rootBRes = ensureRootNode(db, 'Page B');
  db = rootBRes.db;

  const nodeA = rootA.children[0];
  const nodeB = rootBRes.node.children[0];

  db = updateNodeContent(db, nodeA, 'Important idea');
  db = updateNodeContent(db, nodeB, `Referencing [[${nodeA}]] here`);

  const tokens = tokenizeInline(db.nodes[nodeB].content);
  const blockRef = tokens.find((t) => t.type === 'block-ref');
  assert.ok(blockRef && blockRef.type === 'block-ref');
  assert.equal(blockRef.blockId, nodeA);
  assert.deepEqual(db.nodes[nodeB].refs, []);
  assert.deepEqual(db.nodes[nodeB].nodeRefs, [nodeA]);

  const mdA = exportRootToMarkdown(db, rootA.id);
  assert.ok(mdA.includes(`id:: ${nodeA}`));

  // Drag nodeA inside nodeB across root pages
  const moveRes = moveNodeToTarget(db, nodeA, nodeB, 'inside');
  db = moveRes.db;
  assert.equal(db.nodes[nodeA].parentId, nodeB);
  assert.equal(db.nodes[nodeA].rootId, rootBRes.node.id);
  assert.ok(db.nodes[nodeB].children.includes(nodeA));
  // Page A should still have at least 1 placeholder child
  assert.equal(db.nodes[rootA.id].children.length, 1);

  // Cycle protection
  const cycleRes = moveNodeToTarget(db, nodeB, nodeA, 'inside');
  assert.equal(cycleRes.db, db);
});

test('outdent adopts following siblings as children to preserve document order', () => {
  let { db, node: root } = ensureRootNode(createEmptyDB(), 'Outdent Test');
  db = importMarkdownIntoRoot(
    db,
    root.id,
    '- Parent\n  - A\n  - B\n    - B1\n  - C\n  - D\n',
    createId,
  );

  const parentId = db.nodes[root.id].children[0];
  const [aId, bId, cId, dId] = db.nodes[parentId].children;
  const [b1Id] = db.nodes[bId].children;

  const res = outdentNode(db, bId);
  db = res.db;

  assert.deepEqual(db.nodes[root.id].children, [parentId, bId]);
  assert.deepEqual(db.nodes[parentId].children, [aId]);
  assert.deepEqual(db.nodes[bId].children, [b1Id, cId, dId]);
  assert.equal(db.nodes[cId].parentId, bId);
  assert.equal(db.nodes[dId].parentId, bId);

  // Direct children under zoom root must not outdent
  const blockedRes = outdentNode(db, cId, bId);
  assert.equal(blockedRes.db, db);
  assert.equal(db.nodes[cId].parentId, bId);
});

test('renameRootNode rewrites both [[links]] and #tags across nodes', () => {
  let { db, node: tagRoot } = ensureRootNode(createEmptyDB(), '读书');
  const journalRes = ensureRootNode(db, 'Journal');
  db = journalRes.db;

  const childId = journalRes.node.children[0];
  db = updateNodeContent(db, childId, 'Notes about [[读书|阅读记录]] and #读书 today');

  const renamed = renameRootNode(db, tagRoot.id, '书单');
  assert.equal(renamed.error, undefined);
  db = renamed.db;

  assert.equal(db.nodes[tagRoot.id].content, '书单');
  assert.equal(db.nodes[childId].content, 'Notes about [[书单|阅读记录]] and #书单 today');
  assert.deepEqual(db.nodes[childId].tags, ['书单']);
  assert.equal(getLinkedReferences(db, tagRoot.id).length, 1);
});

test('promoteNodeToRoot converts any child subtree into a top-level page preserving properties', () => {
  let { db, node: journal } = ensureJournalNode(createEmptyDB(), '2026-12-20');
  const propRes = createPropertyDef(db, { name: '状态', type: 'select' });
  db = propRes.db;

  db = importMarkdownIntoRoot(
    db,
    journal.id,
    '- 新项目灵感\n  - 子思路 1\n  - 子思路 2\n',
    createId,
  );
  const targetId = db.nodes[journal.id].children[0];
  const child1Id = db.nodes[targetId].children[0];
  db = setNodeProperty(db, targetId, propRes.propertyDef.id, '进行中');

  const promoted = promoteNodeToRoot(db, targetId);
  assert.equal(promoted.error, undefined);
  assert.ok(promoted.referenceNode);
  db = promoted.db;

  assert.equal(db.nodes[targetId].parentId, null);
  assert.equal(db.nodes[targetId].rootId, targetId);
  assert.equal(db.nodes[targetId].normalizedTitle, '新项目灵感');
  assert.equal(db.nodes[targetId].properties[propRes.propertyDef.id], '进行中');
  assert.equal(db.nodes[child1Id].rootId, targetId);
  // Original journal retains a page reference node at the exact same position
  assert.equal(db.nodes[journal.id].children.length, 1);
  const refId = db.nodes[journal.id].children[0];
  assert.equal(refId, promoted.referenceNode!.id);
  assert.equal(db.nodes[refId].parentId, journal.id);
  assert.equal(db.nodes[refId].rootId, journal.id);
  assert.equal(db.nodes[refId].content, '[[新项目灵感]]');
  assert.ok(db.nodes[refId].refs.includes('新项目灵感'));
  const linked = getLinkedReferences(db, targetId);
  assert.equal(linked.length, 1);
  assert.equal(linked[0].sourceRoot.id, journal.id);

  // Promoting a nested child node between siblings preserves exact sibling order and rootId
  const nestedRes = ensureRootNode(db, '工作日志');
  db = nestedRes.db;
  db = importMarkdownIntoRoot(
    db,
    nestedRes.node.id,
    '- 今日事项\n  - 前置项\n  - 架构设计\n    - 模块拆分\n  - 后置项\n',
    createId,
  );
  const parentGroupId = db.nodes[nestedRes.node.id].children[0];
  const [beforeId, nestedTargetId, afterId] = db.nodes[parentGroupId].children;
  const nestedPromoted = promoteNodeToRoot(db, nestedTargetId);
  assert.equal(nestedPromoted.error, undefined);
  assert.ok(nestedPromoted.referenceNode);
  db = nestedPromoted.db;

  assert.deepEqual(db.nodes[parentGroupId].children, [
    beforeId,
    nestedPromoted.referenceNode!.id,
    afterId,
  ]);
  assert.equal(nestedPromoted.referenceNode!.parentId, parentGroupId);
  assert.equal(nestedPromoted.referenceNode!.rootId, nestedRes.node.id);
  assert.equal(nestedPromoted.referenceNode!.content, '[[架构设计]]');

  // Renaming the promoted page updates the left-behind reference link automatically
  const renamed = renameRootNode(db, nestedTargetId, '系统架构设计');
  assert.equal(renamed.error, undefined);
  db = renamed.db;
  assert.equal(db.nodes[nestedPromoted.referenceNode!.id].content, '[[系统架构设计]]');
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

test('GTD workflow, scheduling, buckets, and gentle parent-child cascade', () => {
  let { db, node: root } = ensureRootNode(createEmptyDB(), 'GTD Test');
  db = importMarkdownIntoRoot(
    db,
    root.id,
    [
      '- DOING Ship release',
      '  - DONE Already finished step',
      '  - TODO Active subtask',
      '  - Plain context note',
    ].join('\n'),
    createId,
  );

  const parentId = db.nodes[root.id].children[0];
  const [doneChildId, todoChildId, noteChildId] = db.nodes[parentId].children;

  assert.deepEqual(getSubtaskProgress(db, parentId), { total: 2, done: 1, noteCount: 1 });

  db = updateNodeTaskMeta(db, parentId, {
    scheduled: '2026-12-19',
    deadline: '2026-12-22',
    priority: 'high',
  });
  const buckets = getGtdTasks(db, '2026-12-19');
  assert.equal(buckets.today.length, 1);
  assert.equal(buckets.doing.length, 1);
  assert.equal(buckets.inbox.length, 0);

  const canceledDb = setNodeTaskStatus(db, parentId, 'CANCELED');
  assert.equal(parseTodoPrefix(canceledDb.nodes[todoChildId].content).status, 'CANCELED');
  assert.equal(parseTodoPrefix(canceledDb.nodes[doneChildId].content).status, 'DONE');
  assert.equal(canceledDb.nodes[noteChildId].content, 'Plain context note');

  const doneDb = setNodeTaskStatus(db, parentId, 'DONE');
  assert.equal(parseTodoPrefix(doneDb.nodes[todoChildId].content).status, 'DONE');
  assert.equal(doneDb.nodes[noteChildId].content, 'Plain context note');

  // Cycle check
  let cycleDb = setNodeTaskStatus(db, noteChildId, null);
  cycleDb = cycleNodeTaskStatus(cycleDb, noteChildId);
  assert.equal(parseTodoPrefix(cycleDb.nodes[noteChildId].content).status, 'TODO');
});

test('parseHeadingPrefix recognizes # through ###### headings and ignores tags', () => {
  assert.deepEqual(parseHeadingPrefix('# 一级标题'), {
    level: 1,
    markerLength: 2,
    rest: '一级标题',
  });
  assert.deepEqual(parseHeadingPrefix('#标签 不是标题'), {
    level: null,
    markerLength: 0,
    rest: '#标签 不是标题',
  });
});

test('unified deleteNode, Trash listing, restoreNode, purgeNode, and merge noise protection', () => {
  let db = createEmptyDB();
  const today = '2026-12-20';
  const yesterday = '2026-12-19';

  const todayRes = ensureJournalNode(db, today);
  db = todayRes.db;
  const oldJournalRes = ensureJournalNode(db, yesterday);
  db = oldJournalRes.db;
  db = updateNodeContent(db, oldJournalRes.node.children[0], 'Yesterday note');

  const noteRes = ensureRootNode(db, 'Research Notes');
  db = noteRes.db;
  db = importMarkdownIntoRoot(
    db,
    noteRes.node.id,
    '- Section A\n  - Detail A1\n- Section B\n',
    createId,
  );

  // Today's journal cannot be deleted
  const blockedToday = deleteNode(db, todayRes.node.id, undefined, { todayDate: today });
  assert.ok(blockedToday.error);

  // Historical journal CAN be deleted
  const delOld = deleteNode(db, oldJournalRes.node.id, undefined, { todayDate: today });
  assert.equal(delOld.error, undefined);
  db = delOld.db;
  assert.ok(db.nodes[oldJournalRes.node.id].deletedAt);

  // Delete child subtree
  const [secAId, secBId] = db.nodes[noteRes.node.id].children;
  const [detailA1Id] = db.nodes[secAId].children;
  db = deleteNode(db, secAId).db;
  assert.ok(db.nodes[secAId].deletedAt);
  assert.ok(db.nodes[detailA1Id].deletedAt);
  assert.deepEqual(db.nodes[noteRes.node.id].children, [secBId]);

  const trash = getTrashItems(db);
  assert.equal(trash.roots.length, 1);
  assert.equal(trash.children.length, 1);
  assert.equal(trash.children[0].descendantCount, 1);
  assert.equal(trash.totalCount, 2);

  // Restore child subtree
  const restoredChild = restoreNode(db, secAId);
  assert.equal(restoredChild.error, undefined);
  db = restoredChild.db;
  assert.equal(db.nodes[secAId].deletedAt, null);
  assert.equal(db.nodes[detailA1Id].deletedAt, null);

  // Delete root page, recreate same name, restore -> auto-disambiguates
  db = deleteNode(db, noteRes.node.id, undefined, { todayDate: today }).db;
  const recreated = ensureRootNode(db, 'Research Notes');
  db = recreated.db;
  const restoredRoot = restoreNode(db, noteRes.node.id);
  assert.equal(restoredRoot.error, undefined);
  db = restoredRoot.db;
  assert.equal(db.nodes[noteRes.node.id].content, 'Research Notes (恢复)');

  // Backspace merge must not pollute Trash
  const c1 = recreated.node.children[0];
  db = updateNodeContent(db, c1, 'Hello');
  const sp = splitNode(db, c1, 5);
  db = updateNodeContent(sp.db, sp.focusNodeId!, ' World');
  const merged = mergeNodeWithPrev(db, sp.focusNodeId!, [c1, sp.focusNodeId!]);
  db = merged.db;
  assert.equal(getTrashItems(db).children.length, 0);

  // Purge & emptyTrash
  db = purgeNode(db, oldJournalRes.node.id);
  assert.equal(db.nodes[oldJournalRes.node.id], undefined);
  db = deleteNode(db, recreated.node.id, undefined, { todayDate: today }).db;
  db = emptyTrash(db);
  assert.equal(getTrashItems(db).totalCount, 0);
});

test('Supertag schema inheritance and unified multi-dimensional query (Filter/Sort/Group)', () => {
  let db = createSeedDB();

  // Verify Supertag #读书 inherits schemaPropertyIds onto tagged journal child node
  const allNodes = Object.values(db.nodes);
  const readingTagNode = allNodes.find((n) => n.parentId === null && n.normalizedTitle === '读书')!;
  assert.ok(readingTagNode.schemaPropertyIds && readingTagNode.schemaPropertyIds.length === 3);

  const bookChild = allNodes.find(
    (n) => n.parentId !== null && n.content.includes('设计心理学'),
  )!;
  const effectiveProps = getEffectivePropertyIdsForNode(db, bookChild);
  for (const pid of readingTagNode.schemaPropertyIds!) {
    assert.ok(effectiveProps.includes(pid));
  }

  // Tag Aggregation View on #读书 aggregates BOTH top-level Book Page AND Journal Child Block
  const tagView = getTagAggregationView(db, readingTagNode);
  const tagGroups = queryTableRows(db, tagView, { excludeRootId: readingTagNode.id });
  const tagRows = tagGroups[0].rows;
  assert.equal(tagRows.length, 2);
  assert.ok(tagRows.some((r) => r.isRoot && r.displayTitle === '思考，快与慢'));
  assert.ok(tagRows.some((r) => !r.isRoot && r.displayTitle.includes('设计心理学')));

  // Sort & Group on All Pages view
  const allPagesView = {
    ...getDefaultAllPagesView(db),
    groupBy: 'prop_category',
    sorts: [{ field: '$title', direction: 'asc' as const }],
  };
  const grouped = queryTableRows(db, allPagesView);
  assert.ok(grouped.length >= 2);

  // Filter inheritance derives properties and tags cleanly
  const customViewRes = createViewNode(db, {
    name: '进行中的项目',
    scope: 'all',
    filters: [
      { id: 'f1', field: '$tags', operator: 'contains', value: '项目' },
      { id: 'f2', field: 'prop_stage', operator: 'eq', value: '进行中' },
    ],
  });
  db = customViewRes.db;
  const derived = deriveInitialFieldsFromFilters(db, customViewRes.view.filters);
  assert.deepEqual(derived.tags, ['项目']);
  assert.equal(derived.properties.prop_stage, '进行中');

  // Deleting a propertyDef cleans up nodes, schemas, and view nodes uniformly
  db = deletePropertyDef(db, 'prop_rating');
  assert.equal(db.propertyDefs.prop_rating, undefined);
  assert.equal(db.nodes[bookChild.id].properties.prop_rating, undefined);
  assert.ok(!db.nodes[readingTagNode.id].schemaPropertyIds?.includes('prop_rating'));
  const readingViewNode = Object.values(db.nodes).find(
    (n) => !n.deletedAt && n.viewConfig && n.content === '读书清单',
  );
  assert.ok(readingViewNode);
  assert.ok(!readingViewNode.viewConfig!.columns.some((c) => c.field === 'prop_rating'));
  assert.ok(!readingViewNode.viewConfig!.sorts.some((s) => s.field === 'prop_rating'));
});

test('LWW multi-device sync merges concurrent offline edits, sibling additions, deletes, and options', () => {
  const baseRes = ensureRootNode(createEmptyDB(), 'Shared Project');
  const propRes = createPropertyDef(baseRes.db, {
    id: 'prop_tag_opt',
    name: '阶段',
    type: 'select',
  });
  let base = propRes.db;
  const rootId = baseRes.node.id;
  const sharedChildId = base.nodes[rootId].children[0];
  base = updateNodeContent(base, sharedChildId, 'Initial line');

  // Clone base to two independent offline devices
  let deviceA = structuredClone(base);
  let deviceB = structuredClone(base);

  // Device A edits sharedChild at T+10 and adds a new child A2 + select option "设计"
  deviceA = updateNodeContent(deviceA, sharedChildId, 'Edited by A');
  deviceA.nodes[sharedChildId].updatedAt = base.nodes[sharedChildId].updatedAt + 10;
  const addA = createChildNode(deviceA, rootId, 'Added offline on PC');
  deviceA = addA.db;
  deviceA = setNodeProperty(deviceA, addA.focusNodeId!, 'prop_tag_opt', '设计');

  // Device B edits sharedChild later at T+50 and adds its own child B2 + select option "开发"
  deviceB = updateNodeContent(deviceB, sharedChildId, 'Edited later by Phone');
  deviceB.nodes[sharedChildId].updatedAt = base.nodes[sharedChildId].updatedAt + 50;
  const addB = createChildNode(deviceB, rootId, 'Added offline on Phone');
  deviceB = addB.db;
  deviceB = setNodeProperty(deviceB, addB.focusNodeId!, 'prop_tag_opt', '开发');

  // Merge A <- B and B <- A: both devices must converge identically
  const mergedAB = mergeInwardDB(deviceA, deviceB);
  const mergedBA = mergeInwardDB(deviceB, deviceA);

  assert.equal(mergedAB.db.nodes[sharedChildId].content, 'Edited later by Phone');
  assert.equal(mergedBA.db.nodes[sharedChildId].content, 'Edited later by Phone');

  // Both concurrently added siblings must exist in root.children on both devices!
  assert.ok(mergedAB.db.nodes[rootId].children.includes(addA.focusNodeId!));
  assert.ok(mergedAB.db.nodes[rootId].children.includes(addB.focusNodeId!));
  assert.deepEqual(
    [...mergedAB.db.nodes[rootId].children].sort(),
    [...mergedBA.db.nodes[rootId].children].sort(),
  );

  // Both select options ("设计" and "开发") must survive merge
  const optLabels = (mergedAB.db.propertyDefs.prop_tag_opt.options ?? []).map((o) => o.label);
  assert.ok(optLabels.includes('设计'));
  assert.ok(optLabels.includes('开发'));

  // Delta round-trip: deleting addA on Device A propagates cleanly via delta to Device B
  const since = Date.now() - 1;
  let deviceAAfterDelete = deleteNode(mergedAB.db, addA.focusNodeId!).db;
  deviceAAfterDelete.nodes[addA.focusNodeId!].updatedAt = since + 100;
  deviceAAfterDelete.nodes[addA.focusNodeId!].deletedAt = since + 100;
  deviceAAfterDelete.nodes[rootId].updatedAt = since + 100;

  const delta = computeDeltaSince(deviceAAfterDelete, since);
  const applied = applySyncDelta(mergedBA.db, delta);
  assert.ok(applied.db.nodes[addA.focusNodeId!].deletedAt);
  assert.ok(!applied.db.nodes[rootId].children.includes(addA.focusNodeId!));
});

test('views are unified InwardNodes with universal favoriting, inline embedding, and legacy migration', () => {
  let db = createSeedDB();
  const viewNodes = getAllViewNodes(db);
  assert.equal(viewNodes[0].id, DEFAULT_TASKS_VIEW_ID);
  assert.equal(viewNodes[1].id, DEFAULT_ALL_PAGES_VIEW_ID);
  assert.equal(getDefaultTasksView(db).groupBy, '$status');

  // Default favorites contain Tasks & All Pages view nodes
  const initialFavs = getFavoritedNodes(db);
  assert.deepEqual(
    initialFavs.map((n) => n.id),
    [DEFAULT_TASKS_VIEW_ID, DEFAULT_ALL_PAGES_VIEW_ID],
  );

  // Any node (page, journal, or child block) can be favorited!
  const projectPage = Object.values(db.nodes).find(
    (n) => n.parentId === null && n.content === '产品规划',
  )!;
  const firstChildId = projectPage.children[0];
  db = toggleNodeFavorite(db, projectPage.id).db;
  db = toggleNodeFavorite(db, firstChildId).db;
  const favIds = getFavoritedNodes(db).map((n) => n.id);
  assert.ok(favIds.includes(projectPage.id));
  assert.ok(favIds.includes(firstChildId));

  // Pure view nodes are excluded from All Pages (scope: 'roots') to prevent self-pollution,
  // while scope: 'views' lists all view nodes.
  const allPageRows = queryTableRows(db, getDefaultAllPagesView(db))[0].rows;
  assert.ok(!allPageRows.some((r) => Boolean(r.node.viewConfig)));
  assert.ok(allPageRows.some((r) => r.node.id === projectPage.id));

  // Built-in system view nodes are protected from deletion; custom view nodes go to Trash & restore
  const sysDel = deleteNode(db, DEFAULT_TASKS_VIEW_ID);
  assert.ok(sysDel.error);
  const readingViewNode = viewNodes.find((n) => n.content === '读书清单')!;
  db = deleteNode(db, readingViewNode.id).db;
  assert.ok(db.nodes[readingViewNode.id].deletedAt);
  db = restoreNode(db, readingViewNode.id).db;
  assert.equal(db.nodes[readingViewNode.id].deletedAt, null);

  // Inline embedded view node inside an outline page
  const inlineRes = createViewNode(db, {
    name: '项目内嵌任务',
    scope: 'tasks',
    parentId: projectPage.id,
  });
  db = inlineRes.db;
  assert.equal(inlineRes.node.parentId, projectPage.id);
  assert.equal(inlineRes.node.rootId, projectPage.id);
  const inlineView = nodeToDatabaseView(db, inlineRes.node)!;
  assert.ok(inlineView.filters.some((f) => f.field === '$tags' && f.value === '任务'));
  // System tags inside $tags filter query views on demand without any separate $kind/scope field
  const viewsOnlyRes = createViewNode(db, {
    name: '所有视图清单',
    filters: [{ id: 'f_v', field: '$tags', operator: 'contains', value: '视图' }],
  });
  const listedViews = queryTableRows(viewsOnlyRes.db, viewsOnlyRes.view)[0].rows;
  assert.ok(listedViews.some((r) => r.node.id === DEFAULT_TASKS_VIEW_ID));
  assert.ok(!listedViews.some((r) => r.node.id === viewsOnlyRes.node.id));
  // Relevant vs other property partitioning prevents column explosion
  const blankRes = createViewNode(db, { name: '读书动态视图' });
  const filteredBookDb = updateNodeViewConfig(blankRes.db, blankRes.node.id, {
    filters: [{ id: 'f_b', field: '$tags', operator: 'contains', value: '读书' }],
  });
  const bookView = nodeToDatabaseView(filteredBookDb, filteredBookDb.nodes[blankRes.node.id])!;
  assert.ok(bookView.columns.some((c) => c.field === 'prop_author' && c.visible));
  const bookRows = queryTableRows(filteredBookDb, bookView)[0].rows;
  const part = getRelevantPropertyIdsForView(filteredBookDb, bookView, bookRows);
  assert.ok(part.relevantIds.includes('prop_author'));
  // Unrelated tag template properties (e.g. #读书's author/rating) must NOT leak into 所有页面 columns
  const allPagesView = getDefaultAllPagesView(db);
  const allPagesRows = queryTableRows(db, allPagesView)[0].rows;
  const allPagesPart = getRelevantPropertyIdsForView(db, allPagesView, allPagesRows);
  assert.equal(allPagesPart.relevantIds.includes('prop_author'), false);
  assert.equal(allPagesPart.relevantIds.includes('prop_rating'), false);
  assert.equal(allPagesPart.relevantIds.includes('prop_category'), false);
  // deriveInitialFieldsFromFilters strips system tags from user tags
  const derivedTasks = deriveInitialFieldsFromFilters(
    db,
    getDefaultTasksView(db).filters,
  );
  assert.equal(derivedTasks.systemTag, '任务');
  assert.deepEqual(derivedTasks.tags, []);
  // Updating viewConfig updates the node itself
  db = updateNodeViewConfig(db, inlineRes.node.id, { groupBy: '$priority' });
  assert.equal(db.nodes[inlineRes.node.id].viewConfig?.groupBy, '$priority');

  // Legacy db.views snapshot migrates cleanly into db.nodes and translates legacy scope/$kind into $tags filter
  const migrated = normalizeInwardDB({
    version: 2,
    nodes: {},
    propertyDefs: {},
    views: {
      view_legacy: {
        id: 'view_legacy',
        name: '旧版自定义视图',
        scope: 'roots',
        layout: 'table',
        favorited: true,
        filters: [],
        sorts: [],
        groupBy: null,
        columns: [{ field: '$title', visible: true }],
        createdAt: 100,
        updatedAt: 200,
      },
    },
  });
  assert.ok(migrated.nodes[DEFAULT_TASKS_VIEW_ID]?.viewConfig);
  assert.ok(migrated.nodes[DEFAULT_ALL_PAGES_VIEW_ID]?.viewConfig);
  assert.equal(migrated.nodes.view_legacy?.content, '旧版自定义视图');
  assert.equal(migrated.nodes.view_legacy?.favorited, true);
  assert.ok(
    migrated.nodes.view_legacy?.viewConfig?.filters.some(
      (f) => f.field === '$tags' && f.value === '页面',
    ),
  );
});

test('Supertag inheritance, cycle protection, polymorphic aggregation, and system tag custom templates', () => {
  let db = createSeedDB();

  // 1. All 6 system tag nodes exist; only Tasks and All Pages are favorited by default
  for (const id of Object.values(SYSTEM_TAG_NODE_IDS)) {
    assert.ok(db.nodes[id], `missing system tag node ${id}`);
    assert.equal(db.nodes[id].isSystem, true);
  }
  assert.deepEqual(
    getFavoritedNodes(db).map((n) => n.id),
    [DEFAULT_TASKS_VIEW_ID, DEFAULT_ALL_PAGES_VIEW_ID],
  );

  // 2. Adding a custom template property to system tag `任务` propagates to all tasks and auto-surfaces column
  const estProp = createPropertyDef(db, { id: 'prop_est_min', name: '预计耗时', type: 'number' });
  db = estProp.db;
  db = setNodeSchemaProperties(db, DEFAULT_TASKS_VIEW_ID, ['prop_est_min']);
  const anyTaskNode = Object.values(db.nodes).find(
    (n) => !n.deletedAt && n.parentId !== null && parseTodoPrefix(n.content).status !== null,
  )!;
  assert.ok(getEffectivePropertyIdsForNode(db, anyTaskNode).includes('prop_est_min'));
  assert.ok(
    getDefaultTasksView(db).columns.some((c) => c.field === 'prop_est_min' && c.visible),
  );

  // 3. Multi-level user Supertag inheritance: Rust书 -> 技术书 -> 读书
  const readingTag = Object.values(db.nodes).find(
    (n) => n.parentId === null && n.content === '读书',
  )!;
  const techBookRes = ensureRootNode(db, '技术书');
  db = techBookRes.db;
  const langProp = createPropertyDef(db, { id: 'prop_lang', name: '语言', type: 'text' });
  db = langProp.db;
  db = setNodeSchemaProperties(db, techBookRes.node.id, ['prop_lang']);
  db = setNodeExtendsTags(db, techBookRes.node.id, [readingTag.id]);

  const rustBookRes = ensureRootNode(db, 'Rust书');
  db = rustBookRes.db;
  db = setNodeExtendsTags(db, rustBookRes.node.id, [techBookRes.node.id]);

  // Cycle protection: 读书 cannot extend Rust书 or itself
  assert.equal(wouldCreateTagCycle(db, readingTag.id, rustBookRes.node.id), true);
  assert.equal(wouldCreateTagCycle(db, readingTag.id, readingTag.id), true);
  db = setNodeExtendsTags(db, readingTag.id, [rustBookRes.node.id]);
  assert.deepEqual(db.nodes[readingTag.id].extendsTagIds ?? [], []);

  // Ancestor resolution & schema inheritance (default base `标签` included automatically)
  assert.deepEqual(getTagAncestorIds(db, rustBookRes.node.id), [
    techBookRes.node.id,
    readingTag.id,
    SYSTEM_TAG_NODE_IDS['标签'],
  ]);
  const rustSchema = getEffectiveSchemaForTagNode(db, rustBookRes.node.id);
  assert.ok(rustSchema.allPropertyIds.includes('prop_lang'));
  assert.ok(rustSchema.allPropertyIds.includes('prop_author'));
  assert.ok(rustSchema.allPropertyIds.includes('prop_rating'));

  // A note tagged ONLY #Rust书 inherits all ancestor properties AND appears polymorphically in #读书 table
  const journal = Object.values(db.nodes).find((n) => n.parentId === null && n.isJournal)!;
  const noteRes = createChildNode(db, journal.id, '精读《Rust 程序设计语言》 #Rust书');
  db = noteRes.db;
  const noteNode = db.nodes[noteRes.focusNodeId!]!;
  const noteEffProps = getEffectivePropertyIdsForNode(db, noteNode);
  assert.ok(noteEffProps.includes('prop_lang'));
  assert.ok(noteEffProps.includes('prop_author'));

  const readingAggRows = queryTableRows(db, getTagAggregationView(db, readingTag), {
    excludeRootId: readingTag.id,
  })[0].rows;
  assert.ok(readingAggRows.some((r) => r.node.id === noteNode.id));

  // Extending a user tag (#Bug) from system tag `任务` inherits `预计耗时` and aggregates into `任务` view
  const bugTagRes = ensureRootNode(db, 'Bug');
  db = bugTagRes.db;
  db = setNodeExtendsTags(db, bugTagRes.node.id, [DEFAULT_TASKS_VIEW_ID]);
  const bugNoteRes = createChildNode(db, journal.id, '修复表头对齐细节 #Bug');
  db = bugNoteRes.db;
  const bugNote = db.nodes[bugNoteRes.focusNodeId!]!;
  assert.ok(getEffectivePropertyIdsForNode(db, bugNote).includes('prop_est_min'));
  const taskViewGroups = queryTableRows(db, getDefaultTasksView(db));
  const allTaskRows = taskViewGroups.flatMap((g) => g.rows);
  assert.ok(allTaskRows.some((r) => r.node.id === bugNote.id));

  // 4. Logseq-style default `标签` root inheritance:
  // Every built-in tag (任务/所有页面/节点/日记/视图) & user tag inherits from `标签` (`__tag_tag__`)
  const rootTagId = SYSTEM_TAG_NODE_IDS['标签'];
  assert.deepEqual(getTagAncestorIds(db, rootTagId), []);
  assert.equal(wouldCreateTagCycle(db, rootTagId, readingTag.id), true);
  assert.ok(getTagAncestorIds(db, DEFAULT_TASKS_VIEW_ID).includes(rootTagId));
  assert.ok(getTagAncestorIds(db, DEFAULT_ALL_PAGES_VIEW_ID).includes(rootTagId));
  assert.ok(getTagAncestorIds(db, readingTag.id).includes(rootTagId));
  // Root `标签` owns the core metadata built-in fields, while `任务` owns task-exclusive fields
  const rootSchema = getEffectiveSchemaForTagNode(db, rootTagId);
  assert.deepEqual(
    rootSchema.builtInFields.map((b) => b.field),
    ['$tags', '$root', '$backlinks', '$children', '$updatedAt', '$createdAt'],
  );
  const tasksSchema = getEffectiveSchemaForTagNode(db, DEFAULT_TASKS_VIEW_ID);
  assert.deepEqual(
    tasksSchema.builtInFields
      .filter((b) => b.fromTagId === DEFAULT_TASKS_VIEW_ID)
      .map((b) => b.field),
    ['$status', '$priority', '$scheduled', '$deadline', '$duration', '$startedAt', '$endedAt'],
  );

  // Adding a template property on `标签` propagates to BOTH built-in tags and user tags
  const domainProp = createPropertyDef(db, { id: 'prop_domain', name: '领域', type: 'text' });
  db = domainProp.db;
  db = setNodeSchemaProperties(db, rootTagId, ['prop_domain']);
  assert.ok(getEffectiveSchemaForTagNode(db, DEFAULT_TASKS_VIEW_ID).allPropertyIds.includes('prop_domain'));
  assert.ok(getEffectiveSchemaForTagNode(db, readingTag.id).allPropertyIds.includes('prop_domain'));
  assert.ok(getEffectivePropertyIdsForNode(db, noteNode).includes('prop_domain'));

  // `标签` aggregation table lists ALL built-in tags + user tags, NOT non-tag instances like `思考，快与慢`
  const tagViewNode = db.nodes[rootTagId]!;
  const tagView = nodeToDatabaseView(db, tagViewNode)!;
  const tagViewRowIds = queryTableRows(db, tagView)
    .flatMap((g) => g.rows)
    .map((r) => r.node.id);
  assert.ok(tagViewRowIds.includes(DEFAULT_TASKS_VIEW_ID));
  assert.ok(tagViewRowIds.includes(DEFAULT_ALL_PAGES_VIEW_ID));
  assert.ok(tagViewRowIds.includes(SYSTEM_TAG_NODE_IDS['节点']));
  assert.ok(tagViewRowIds.includes(SYSTEM_TAG_NODE_IDS['日记']));
  assert.ok(tagViewRowIds.includes(SYSTEM_TAG_NODE_IDS['视图']));
  assert.ok(tagViewRowIds.includes(readingTag.id));
  const bookInstance = Object.values(db.nodes).find(
    (n) => n.parentId === null && n.content === '思考，快与慢',
  )!;
  assert.equal(tagViewRowIds.includes(bookInstance.id), false);
  assert.equal(isTagNode(db, db.nodes[DEFAULT_TASKS_VIEW_ID]), true);
  assert.equal(isTagNode(db, db.nodes[rootTagId]), true);
  assert.equal(isTagNode(db, readingTag), true);
  assert.equal(isTagNode(db, bookInstance), false);
  // Direct parent tag display: show direct parents only (no redundant root `标签` when explicit parent exists)
  assert.deepEqual(getDirectParentTagNodes(db, rootTagId), []);
  assert.deepEqual(
    getDirectParentTagNodes(db, DEFAULT_TASKS_VIEW_ID).map((n) => n.id),
    [rootTagId],
  );
  assert.deepEqual(
    getDirectParentTagNodes(db, readingTag.id).map((n) => n.id),
    [rootTagId],
  );
  assert.deepEqual(
    getDirectParentTagNodes(db, techBookRes.node.id).map((n) => n.id),
    [readingTag.id],
  );
  assert.deepEqual(getDirectParentTagNodes(db, bookInstance.id), []);

  // 5. True Multiple Inheritance: a single tag extending multiple parent tags simultaneously
  const projectTag = Object.values(db.nodes).find(
    (n) => n.parentId === null && n.content === '项目',
  )!;
  const openSourceBookRes = ensureRootNode(db, '开源书');
  db = openSourceBookRes.db;
  db = setNodeExtendsTags(db, openSourceBookRes.node.id, [
    readingTag.id,
    projectTag.id,
    DEFAULT_TASKS_VIEW_ID,
  ]);
  assert.deepEqual(
    getDirectParentTagNodes(db, openSourceBookRes.node.id).map((n) => n.id),
    [readingTag.id, projectTag.id, DEFAULT_TASKS_VIEW_ID],
  );
  const multiSchema = getEffectiveSchemaForTagNode(db, openSourceBookRes.node.id);
  assert.ok(multiSchema.allPropertyIds.includes('prop_author')); // from 读书
  assert.ok(multiSchema.allPropertyIds.includes('prop_category')); // from 项目
  assert.ok(multiSchema.allPropertyIds.includes('prop_est_min')); // from 任务
  assert.ok(multiSchema.allPropertyIds.includes('prop_domain')); // from default 标签
  assert.ok(multiSchema.builtInFields.some((b) => b.field === '$status')); // built-in from 任务
  // No duplicate property IDs (e.g. prop_stage is on both 读书 & 项目)
  assert.equal(multiSchema.allPropertyIds.length, new Set(multiSchema.allPropertyIds).size);

  const multiNoteRes = createChildNode(db, journal.id, '编写《Inward 架构实战》 #开源书');
  db = multiNoteRes.db;
  const multiNoteId = multiNoteRes.focusNodeId!;
  assert.ok(
    queryTableRows(db, getTagAggregationView(db, readingTag), { excludeRootId: readingTag.id })[0].rows.some(
      (r) => r.node.id === multiNoteId,
    ),
  );
  assert.ok(
    queryTableRows(db, getTagAggregationView(db, projectTag), { excludeRootId: projectTag.id })[0].rows.some(
      (r) => r.node.id === multiNoteId,
    ),
  );
  assert.ok(
    queryTableRows(db, getDefaultTasksView(db))
      .flatMap((g) => g.rows)
      .some((r) => r.node.id === multiNoteId),
  );
});

test('normalizeInwardDB safely sanitizes corrupted/partial snapshots and legacy $kind filters', () => {
  const sanitized = normalizeInwardDB({
    version: 2,
    nodes: {
      broken_null: null,
      legacy_page: {
        id: 'legacy_page',
        parentId: null,
        content: '旧页面',
      },
      legacy_view: {
        id: 'legacy_view',
        parentId: null,
        rootId: 'legacy_view',
        content: '旧任务视图',
        viewConfig: {
          scope: 'all',
          layout: 'table',
          filters: [null, { id: 'f1', field: '$kind', operator: 'eq', value: '任务' }],
          sorts: [null],
          groupBy: '$kind',
          columns: [null, { field: '$kind', visible: true }, { field: '$title', visible: true }],
        },
      },
    },
    propertyDefs: {},
  });

  assert.equal(sanitized.nodes.broken_null, undefined);
  assert.deepEqual(sanitized.nodes.legacy_page?.children, []);
  assert.deepEqual(sanitized.nodes.legacy_page?.tags, []);
  assert.equal(sanitized.nodes.legacy_page?.rootId, 'legacy_page');
  assert.equal(sanitized.nodes.legacy_view?.viewConfig?.filters.length, 1);
  assert.equal(sanitized.nodes.legacy_view?.viewConfig?.filters[0].field, '$tags');
  assert.equal(sanitized.nodes.legacy_view?.viewConfig?.groupBy, '$tags');
  assert.ok(sanitized.nodes[DEFAULT_TASKS_VIEW_ID]?.isSystem);
});

test('structured child tags stay out of edit content and survive edits, renames, promotes, and markdown round-trip', () => {
  let { db, node: journal } = ensureJournalNode(createEmptyDB(), '2026-12-20');
  const bookTagRes = ensureRootNode(db, '读书');
  db = bookTagRes.db;

  const childRes = createChildNode(db, journal.id, 'TODO 精读《设计心理学》');
  db = childRes.db;
  const childId = childRes.focusNodeId!;

  // Adding a tag keeps content completely clean
  db = addNodeTag(db, childId, '读书');
  assert.equal(db.nodes[childId].content, 'TODO 精读《设计心理学》');
  assert.deepEqual(db.nodes[childId].tags, ['读书']);

  // Editing text and toggling TODO preserves structured tags
  db = updateNodeContent(db, childId, 'TODO 精读《设计心理学》第二章');
  assert.deepEqual(db.nodes[childId].tags, ['读书']);
  db = toggleNodeTodo(db, childId);
  assert.deepEqual(db.nodes[childId].tags, ['读书']);

  // Markdown export & import round-trips child tags via `tags::`
  const md = exportRootToMarkdown(db, journal.id);
  assert.ok(md.includes('tags:: 读书'));
  const importedRoot = ensureRootNode(createEmptyDB(), 'Imported');
  const importedDb = importMarkdownIntoRoot(importedRoot.db, importedRoot.node.id, md, createId);
  const importedChild = importedDb.nodes[importedRoot.node.id].children
    .map((cid) => importedDb.nodes[cid])
    .find((n) => n.content.includes('设计心理学'))!;
  assert.ok(importedChild);
  assert.equal(importedChild.content.includes('#读书'), false);
  assert.deepEqual(importedChild.tags, ['读书']);

  // Renaming the tag root rewrites structured tags on child nodes
  const renamed = renameRootNode(db, bookTagRes.node.id, '书单');
  assert.equal(renamed.error, undefined);
  db = renamed.db;
  assert.deepEqual(db.nodes[childId].tags, ['书单']);

  // Promoting preserves structured tags
  const promoted = promoteNodeToRoot(db, childId);
  assert.equal(promoted.error, undefined);
  assert.deepEqual(promoted.rootNode?.tags, ['书单']);

  // Lifting manually typed inline #tags preserves headings, TODO prefixes, and inline code
  const inlineRes = createChildNode(db, journal.id, 'TODO 整理 `#代码` 笔记 #项目 #急');
  db = inlineRes.db;
  const liftedDb = liftNodeInlineTags(db, inlineRes.focusNodeId!);
  const liftedNode = liftedDb.nodes[inlineRes.focusNodeId!];
  assert.equal(liftedNode.content, 'TODO 整理 `#代码` 笔记');
  assert.deepEqual(liftedNode.tags, ['项目', '急']);
  assert.equal(stripInlineTagsFromContent('# 一级标题').cleaned, '# 一级标题');

  // Removing tag cleans structured tags cleanly
  const afterRemove = removeNodeTag(liftedDb, inlineRes.focusNodeId!, '项目');
  assert.deepEqual(afterRemove.nodes[inlineRes.focusNodeId!].tags, ['急']);
});

test('progressive Ctrl+A upward selection, batch delete, and lossless subtree copy/cut/paste', () => {
  // Build tree:
  // Page
  // ├── A
  // │   ├── A1
  // │   │   ├── A1a
  // │   │   └── A1b
  // │   └── A2
  // └── B
  //     └── B1 (sole child)
  let { db, node: page } = ensureRootNode(createEmptyDB(), 'Outline Test');
  const aId = page.children[0];
  db = updateNodeContent(db, aId, 'A');
  const a1Res = createChildNode(db, aId, 'A1');
  db = a1Res.db;
  const a1Id = a1Res.focusNodeId!;
  const a1aRes = createChildNode(db, a1Id, 'A1a');
  db = a1aRes.db;
  const a1aId = a1aRes.focusNodeId!;
  const a1bRes = createChildNode(db, a1Id, 'A1b');
  db = a1bRes.db;
  const a1bId = a1bRes.focusNodeId!;
  const a2Res = createChildNode(db, aId, 'A2');
  db = a2Res.db;
  const a2Id = a2Res.focusNodeId!;
  const bRes = createChildNode(db, page.id, 'B');
  db = bRes.db;
  const bId = bRes.focusNodeId!;
  const b1Res = createChildNode(db, bId, 'B1');
  db = b1Res.db;
  const b1Id = b1Res.focusNodeId!;

  // 1) Upward escalation from A1a -> [A1a] -> [A1a, A1b] -> [A1] -> [A1, A2] -> [A] -> [A, B] -> ceiling
  let sel = expandSelectionUpward(db, [], a1aId, page.id);
  assert.deepEqual(sel, [a1aId]);
  sel = expandSelectionUpward(db, sel, a1aId, page.id);
  assert.deepEqual(sel, [a1aId, a1bId]);
  sel = expandSelectionUpward(db, sel, a1aId, page.id);
  assert.deepEqual(sel, [a1Id]);
  sel = expandSelectionUpward(db, sel, a1aId, page.id);
  assert.deepEqual(sel, [a1Id, a2Id]);
  sel = expandSelectionUpward(db, sel, a1aId, page.id);
  assert.deepEqual(sel, [aId]);
  sel = expandSelectionUpward(db, sel, a1aId, page.id);
  assert.deepEqual(sel, [aId, bId]);
  // Ceiling stays at [A, B]
  sel = expandSelectionUpward(db, sel, a1aId, page.id);
  assert.deepEqual(sel, [aId, bId]);

  // 2) Single-child branch skips redundant sibling step: [B1] -> [B] -> [A, B]
  let singleSel = expandSelectionUpward(db, [], b1Id, page.id);
  assert.deepEqual(singleSel, [b1Id]);
  singleSel = expandSelectionUpward(db, singleSel, b1Id, page.id);
  assert.deepEqual(singleSel, [bId]);
  singleSel = expandSelectionUpward(db, singleSel, b1Id, page.id);
  assert.deepEqual(singleSel, [aId, bId]);

  // 3) Zoomed scope boundary: scopeRootId = A never escapes into [A] or [A, B]
  let zoomSel = expandSelectionUpward(db, [], a1aId, aId);
  assert.deepEqual(zoomSel, [a1aId]);
  zoomSel = expandSelectionUpward(db, zoomSel, a1aId, aId);
  assert.deepEqual(zoomSel, [a1aId, a1bId]);
  zoomSel = expandSelectionUpward(db, zoomSel, a1aId, aId);
  assert.deepEqual(zoomSel, [a1Id]);
  zoomSel = expandSelectionUpward(db, zoomSel, a1aId, aId);
  assert.deepEqual(zoomSel, [a1Id, a2Id]);
  zoomSel = expandSelectionUpward(db, zoomSel, a1aId, aId);
  assert.deepEqual(zoomSel, [a1Id, a2Id]);

  // 4) Lossless serialize + paste into another page with tags, custom properties, and task metadata
  const propRes = createPropertyDef(db, { name: '评分', type: 'number' });
  db = propRes.db;
  db = addNodeTag(db, a1Id, '重点');
  db = setNodeProperty(db, a1Id, propRes.propertyDef.id, 9.5);
  db = updateNodeTaskMeta(db, a1aId, { scheduled: '2026-12-25', priority: 'high' });

  const payload = serializeNodesToPayload(db, [a1Id, a2Id]);
  const md = exportNodesToMarkdown(db, [a1Id, a2Id]);
  assert.ok(md.includes('- A1'));
  assert.ok(md.includes('tags:: 重点'));
  assert.ok(md.includes('SCHEDULED: <2026-12-25>'));

  const targetPageRes = ensureRootNode(db, 'Paste Target');
  db = targetPageRes.db;
  const targetPageId = targetPageRes.node.id;

  const pasteRes = insertNodeSubtrees(db, {
    parentId: targetPageId,
    subtrees: payload.nodes,
    propertyDefs: payload.propertyDefs,
  });
  db = pasteRes.db;
  assert.equal(pasteRes.insertedIds.length, 2);
  // Fresh UUIDs & untouched empty placeholder replaced cleanly
  assert.equal(db.nodes[targetPageId].children.length, 2);
  const pastedA1 = db.nodes[pasteRes.insertedIds[0]];
  assert.notEqual(pastedA1.id, a1Id);
  assert.equal(pastedA1.content, 'A1');
  assert.deepEqual(pastedA1.tags, ['重点']);
  assert.equal(pastedA1.properties[propRes.propertyDef.id], 9.5);
  assert.equal(pastedA1.children.length, 2);
  const pastedA1a = db.nodes[pastedA1.children[0]];
  assert.equal(pastedA1a.scheduled, '2026-12-25');
  assert.equal(pastedA1a.priority, 'high');

  // 5) Markdown outline paste parser (2-space, 4-space, tags::, metadata, multi-line $$...$$ math)
  const parsedFromMd = parseMarkdownToSubtrees(
    '- 第一项 #项目\n    - 子项一\n      tags:: 重点, 读书\n      SCHEDULED: <2026-12-30>\n- 第二项',
  );
  assert.equal(parsedFromMd.length, 2);
  assert.equal(parsedFromMd[0].children.length, 1);
  assert.deepEqual(parsedFromMd[0].children[0].tags, ['重点', '读书']);
  assert.equal(parsedFromMd[0].children[0].scheduled, '2026-12-30');

  const parsedMultiLineMath = parseMarkdownToSubtrees(
    '$$\n\\begin{aligned}\n  a &= b + c \\\\\n  d &= e + f\n\\end{aligned}\n$$',
  );
  assert.equal(parsedMultiLineMath.length, 1);
  assert.equal(parsedMultiLineMath[0].children.length, 0);
  assert.ok(parsedMultiLineMath[0].content.includes('\\begin{aligned}'));
  assert.ok(parsedMultiLineMath[0].content.includes('\\end{aligned}'));

  // Replace selected blocks in-place via insertNodeSubtrees(replaceIds)
  const replaceRes = insertNodeSubtrees(db, {
    replaceIds: [a1Id, a2Id],
    subtrees: parsedFromMd,
  });
  db = replaceRes.db;
  assert.equal(db.nodes[aId].children.length, 2);
  assert.equal(db.nodes[db.nodes[aId].children[0]].content, '第一项');
  assert.deepEqual(db.nodes[db.nodes[aId].children[0]].tags, ['项目']);
  assert.ok(db.nodes[a1Id].deletedAt);
  assert.ok(db.nodes[a2Id].deletedAt);

  // 6) Batch delete all top-level blocks on page leaves 0 children (hover-reveal +添加节点 in UI)
  const delAllRes = deleteNodes(db, [aId, bId]);
  db = delAllRes.db;
  assert.equal(delAllRes.deletedCount, 2);
  assert.ok(db.nodes[aId].deletedAt);
  assert.ok(db.nodes[bId].deletedAt);
  assert.equal(db.nodes[page.id].children.length, 0);

  // Deleting a sole empty child node on a normal page removes it cleanly without polluting Trash
  const emptyChildRes = createChildNode(db, page.id, '');
  db = emptyChildRes.db;
  const emptyId = emptyChildRes.focusNodeId!;
  assert.equal(db.nodes[page.id].children.length, 1);
  const delEmptyRes = deleteNode(db, emptyId);
  db = delEmptyRes.db;
  assert.equal(db.nodes[page.id].children.length, 0);
  assert.equal(db.nodes[emptyId], undefined);

  // Setting a scheduled date on any task (e.g. WAITING) transitions status to DOING (下一步)
  const taskRes = createChildNode(db, page.id, 'WAITING 等设计稿');
  db = taskRes.db;
  const taskId = taskRes.focusNodeId!;
  db = updateNodeTaskMeta(db, taskId, { scheduled: '2026-12-22' });
  assert.equal(parseTodoPrefix(db.nodes[taskId].content).status, 'DOING');

  // Default all-pages system node is named 「页面」
  const seed = createSeedDB();
  assert.equal(seed.nodes[DEFAULT_ALL_PAGES_VIEW_ID]?.content, '页面');
});

test('sync uses deterministic journal IDs and auto-deduplicates legacy duplicate journals', () => {
  // 1) Two fresh offline devices opening the same day share identical deterministic journal ID
  const devA = ensureJournalNode(createEmptyDB(), '2026-12-20');
  const devB = ensureJournalNode(createEmptyDB(), '2026-12-20');
  assert.equal(devA.node.id, 'journal_2026-12-20');
  assert.equal(devB.node.id, 'journal_2026-12-20');

  const dbA = createChildNode(devA.db, devA.node.id, '来自电脑的记录').db;
  const dbB = createChildNode(devB.db, devB.node.id, '来自手机的记录').db;
  const mergedDeterministic = mergeInwardDB(dbA, dbB);
  const journalsDet = Object.values(mergedDeterministic.db.nodes).filter(
    (n) => !n.deletedAt && n.parentId === null && n.isJournal && n.journalDate === '2026-12-20',
  );
  assert.equal(journalsDet.length, 1);
  const detTexts = journalsDet[0].children.map((id) => mergedDeterministic.db.nodes[id]?.content);
  assert.ok(detTexts.includes('来自电脑的记录'));
  assert.ok(detTexts.includes('来自手机的记录'));

  // 2) Legacy random-ID duplicate journals for the same date auto-deduplicate and preserve all content
  const legacyA = ensureRootNode(createEmptyDB(), '2026-12-20', {
    isJournal: true,
    journalDate: '2026-12-20',
    id: 'legacy_a',
    firstChildId: 'legacy_a_empty',
  });
  const legacyB = ensureRootNode(createEmptyDB(), '2026-12-20', {
    isJournal: true,
    journalDate: '2026-12-20',
    id: 'legacy_b',
    firstChildId: 'legacy_b_empty',
  });
  const legacyADb = createChildNode(legacyA.db, legacyA.node.id, '旧电脑条目').db;
  const legacyBDb = createChildNode(legacyB.db, legacyB.node.id, '旧手机条目').db;

  const deduped = mergeInwardDB(legacyADb, legacyBDb);
  const activeJournals = Object.values(deduped.db.nodes).filter(
    (n) => !n.deletedAt && n.parentId === null && n.isJournal && n.journalDate === '2026-12-20',
  );
  assert.equal(activeJournals.length, 1);
  const survivor = activeJournals[0];
  const contents = survivor.children.map((id) => deduped.db.nodes[id]?.content);
  assert.deepEqual(contents.sort(), ['旧手机条目', '旧电脑条目']);
  for (const cid of survivor.children) {
    assert.equal(deduped.db.nodes[cid]?.parentId, survivor.id);
    assert.equal(deduped.db.nodes[cid]?.rootId, survivor.id);
  }
});

test('markdown image tokenization and local asset reference extraction', () => {
  const tokens = tokenizeInline(
    '架构图 ![系统架构|420](assets/a1b2c3d4e5f6.png) 与外链 ![|240](https://example.com/pic.jpg) 及 [[首页]] $x^2$',
  );
  const images = tokens.filter((t) => t.type === 'image');
  assert.equal(images.length, 2);
  assert.equal(images[0].alt, '系统架构');
  assert.equal(images[0].width, 420);
  assert.equal(images[0].src, 'assets/a1b2c3d4e5f6.png');
  assert.equal(images[1].alt, '');
  assert.equal(images[1].width, 240);
  assert.equal(images[1].src, 'https://example.com/pic.jpg');
  assert.equal(formatImageMarkdown('架构', 'assets/a.png', 360), '![架构|360](assets/a.png)');
  assert.equal(formatImageMarkdown('', 'assets/a.png', 360), '![|360](assets/a.png)');
  assert.equal(formatImageMarkdown('架构', 'assets/a.png', null), '![架构](assets/a.png)');
  assert.ok(tokens.some((t) => t.type === 'page-link' && t.title === '首页'));
  assert.ok(tokens.some((t) => t.type === 'math-inline' && t.formula === 'x^2'));

  assert.equal(isLocalAssetSrc('assets/a1b2c3d4e5f6.png'), true);
  assert.equal(isLocalAssetSrc('./assets/abc_123.webp'), true);
  assert.equal(isLocalAssetSrc('https://example.com/a.png'), false);
  assert.equal(isLocalAssetSrc('assets/../secret.png'), false);
  assert.equal(parseLocalAssetId('assets/a1b2c3d4e5f6.png'), 'a1b2c3d4e5f6.png');
  assert.equal(parseLocalAssetId('https://example.com/a.png'), null);

  assert.deepEqual(
    extractAssetIds('![a](assets/img1.png) ![b](https://a.com/x.png) ![c](assets/img1.png) ![d](assets/img2.jpg)'),
    ['img1.png', 'img2.jpg'],
  );

  // collectReferencedAssetIds ignores soft-deleted nodes
  const rootRes = ensureRootNode(createEmptyDB(), '图片测试');
  let db = createChildNode(rootRes.db, rootRes.node.id, '![图1](assets/keep1.png)').db;
  const delChild = createChildNode(db, rootRes.node.id, '![图2](assets/drop2.png)');
  db = deleteNode(delChild.db, delChild.focusNodeId!).db;
  assert.deepEqual(collectReferencedAssetIds(db), ['keep1.png']);
});

test('Emacs org-cycle local and global 3-state visibility cycling', () => {
  // 3-level tree: root -> A -> A1 -> A1a, plus leaf B
  let { db, node: root } = ensureRootNode(createEmptyDB(), 'Org Cycle');
  const aId = root.children[0];
  db = updateNodeContent(db, aId, 'A');
  const a1Res = createChildNode(db, aId, 'A1');
  db = a1Res.db;
  const a1Id = a1Res.focusNodeId!;
  const a1aRes = createChildNode(db, a1Id, 'A1a');
  db = a1aRes.db;
  const bRes = createChildNode(db, root.id, 'B');
  db = bRes.db;
  const bId = bRes.focusNodeId!;

  // Leaf node is a no-op
  assert.equal(orgCycleNode(db, bId).state, 'noop');

  // Local cycle on A (starting expanded): folded -> children -> subtree -> folded
  let res = orgCycleNode(db, aId);
  db = res.db;
  assert.equal(res.state, 'folded');
  assert.equal(db.nodes[aId].collapsed, true);

  res = orgCycleNode(db, aId);
  db = res.db;
  assert.equal(res.state, 'children');
  assert.equal(db.nodes[aId].collapsed, false);
  assert.equal(db.nodes[a1Id].collapsed, true);

  res = orgCycleNode(db, aId);
  db = res.db;
  assert.equal(res.state, 'subtree');
  assert.equal(db.nodes[aId].collapsed, false);
  assert.equal(db.nodes[a1Id].collapsed, false);

  res = orgCycleNode(db, aId);
  db = res.db;
  assert.equal(res.state, 'folded');
  assert.equal(db.nodes[aId].collapsed, true);

  // Local cycle on A1 (only leaf child A1a): alternates folded <-> subtree
  db = orgCycleNode(db, aId).db; // children (A1 is folded)
  let a1Cycle = orgCycleNode(db, a1Id);
  db = a1Cycle.db;
  assert.equal(a1Cycle.state, 'subtree');
  assert.equal(db.nodes[a1Id].collapsed, false);
  a1Cycle = orgCycleNode(db, a1Id);
  db = a1Cycle.db;
  assert.equal(a1Cycle.state, 'folded');
  assert.equal(db.nodes[a1Id].collapsed, true);

  // Global cycle on 3-level tree: reset to all expanded first
  db = orgCycleGlobal(db, [root.id]).db;
  assert.equal(db.nodes[aId].collapsed, false);
  assert.equal(db.nodes[a1Id].collapsed, false);

  let gRes = orgCycleGlobal(db, [root.id]);
  db = gRes.db;
  assert.equal(gRes.state, 'overview');
  assert.equal(db.nodes[aId].collapsed, true);

  gRes = orgCycleGlobal(db, [root.id]);
  db = gRes.db;
  assert.equal(gRes.state, 'contents');
  assert.equal(db.nodes[aId].collapsed, false);
  assert.equal(db.nodes[a1Id].collapsed, true);

  gRes = orgCycleGlobal(db, [root.id]);
  db = gRes.db;
  assert.equal(gRes.state, 'all');
  assert.equal(db.nodes[aId].collapsed, false);
  assert.equal(db.nodes[a1Id].collapsed, false);

  // 2-level tree skips 'contents' and alternates overview <-> all
  let { db: db2, node: r2 } = ensureRootNode(createEmptyDB(), 'Two Level');
  const xId = r2.children[0];
  db2 = updateNodeContent(db2, xId, 'X');
  db2 = createChildNode(db2, xId, 'X1').db;

  let g2 = orgCycleGlobal(db2, [r2.id]);
  db2 = g2.db;
  assert.equal(g2.state, 'overview');
  assert.equal(db2.nodes[xId].collapsed, true);

  g2 = orgCycleGlobal(db2, [r2.id]);
  db2 = g2.db;
  assert.equal(g2.state, 'all');
  assert.equal(db2.nodes[xId].collapsed, false);
});

test('mergeInwardDB preserves local collapsed view state across identical-timestamp and newer remote merges', () => {
  let { db: base, node: root } = ensureRootNode(createEmptyDB(), 'Fold Sync');
  const parentId = root.children[0];
  base = updateNodeContent(base, parentId, 'Parent');
  base = createChildNode(base, parentId, 'Child').db;

  // Device A collapses the parent locally (updatedAt unchanged), Device B has remote collapsed: false
  const remoteSnapshot = JSON.parse(JSON.stringify(base)) as typeof base;
  const localFolded = toggleCollapse(base, parentId);
  assert.equal(localFolded.nodes[parentId].collapsed, true);

  const sameTsMerge = mergeInwardDB(localFolded, remoteSnapshot);
  assert.equal(sameTsMerge.db.nodes[parentId].collapsed, true);
  assert.equal(sameTsMerge.changedLocal, false);
  assert.equal(sameTsMerge.changedRemote, false);

  // Even when remote edits content with a newer updatedAt while remote remains expanded,
  // local collapsed state is preserved
  const remoteEdited = updateNodeContent(remoteSnapshot, parentId, 'Parent Edited Remotely');
  remoteEdited.nodes[parentId] = {
    ...remoteEdited.nodes[parentId],
    updatedAt: localFolded.nodes[parentId].updatedAt + 5000,
    collapsed: false,
  };
  const newerMerge = mergeInwardDB(localFolded, remoteEdited);
  assert.equal(newerMerge.db.nodes[parentId].content, 'Parent Edited Remotely');
  assert.equal(newerMerge.db.nodes[parentId].collapsed, true);
});

test('sync does not resurrect or keep redundant journal_init empty placeholder nodes', () => {
  // 1) Deleted journal_init placeholder must NOT be resurrected when another device opens the day fresh
  const devAInit = ensureJournalNode(createEmptyDB(), '2026-12-28');
  let dbA = createChildNode(devAInit.db, devAInit.node.id, '今日正文').db;
  dbA = deleteNode(dbA, 'journal_init_2026-12-28').db;

  const devBInit = ensureJournalNode(createEmptyDB(), '2026-12-28');
  const merged1 = mergeInwardDB(devBInit.db, dbA);
  const j1 = merged1.db.nodes['journal_2026-12-28'];
  assert.equal(j1.children.length, 1);
  assert.equal(merged1.db.nodes[j1.children[0]]?.content, '今日正文');
  assert.ok(merged1.db.nodes['journal_init_2026-12-28']?.deletedAt);

  // 2) Legacy untouched journal_init with a newer timestamp must NOT overwrite an edited journal_init
  let editedA = ensureJournalNode(createEmptyDB(), '2026-12-28').db;
  editedA = updateNodeContent(editedA, 'journal_init_2026-12-28', '早间计划');
  const staleFreshB = ensureJournalNode(createEmptyDB(), '2026-12-28').db;
  staleFreshB.nodes['journal_init_2026-12-28'] = {
    ...staleFreshB.nodes['journal_init_2026-12-28'],
    updatedAt: editedA.nodes['journal_init_2026-12-28'].updatedAt + 60_000,
  };
  const merged2 = mergeInwardDB(editedA, staleFreshB);
  assert.equal(merged2.db.nodes['journal_init_2026-12-28']?.content, '早间计划');

  // 3) Two offline devices scaffold the same day and add real notes via createChildNode -> redundant init pruned
  const offA = createChildNode(
    ensureJournalNode(createEmptyDB(), '2026-12-28').db,
    'journal_2026-12-28',
    '电脑记录',
  ).db;
  const offB = createChildNode(
    ensureJournalNode(createEmptyDB(), '2026-12-28').db,
    'journal_2026-12-28',
    '手机记录',
  ).db;
  const merged3 = mergeInwardDB(offA, offB);
  const j3Texts = merged3.db.nodes['journal_2026-12-28'].children.map(
    (id) => merged3.db.nodes[id]?.content,
  );
  assert.deepEqual(j3Texts.sort(), ['手机记录', '电脑记录']);

  // 4) Two completely empty journals keep the single journal_init placeholder so the day remains editable
  const emptyA = ensureJournalNode(createEmptyDB(), '2026-12-28').db;
  const emptyB = ensureJournalNode(createEmptyDB(), '2026-12-28').db;
  const mergedEmpty = mergeInwardDB(emptyA, emptyB);
  assert.deepEqual(mergedEmpty.db.nodes['journal_2026-12-28'].children, ['journal_init_2026-12-28']);

  // 5) User-created empty blocks (non-journal_init ID) alongside real notes are preserved
  const withUserEmpty = createChildNode(offA, 'journal_2026-12-28', '').db;
  const mergedUserEmpty = mergeInwardDB(withUserEmpty, offB);
  const j5Texts = mergedUserEmpty.db.nodes['journal_2026-12-28'].children.map(
    (id) => mergedUserEmpty.db.nodes[id]?.content,
  );
  assert.deepEqual(j5Texts.sort(), ['', '手机记录', '电脑记录']);

  // 6) Non-empty journal_init_* (edited on mobile) ALWAYS survives empty tombstone from desktop
  const mobileEdited = updateNodeContent(
    ensureJournalNode(createEmptyDB(), '2026-12-28').db,
    'journal_init_2026-12-28',
    '手机第一条笔记',
  );
  const desktopPruned = ensureJournalNode(createEmptyDB(), '2026-12-28').db;
  desktopPruned.nodes['journal_init_2026-12-28'] = {
    ...desktopPruned.nodes['journal_init_2026-12-28'],
    deletedAt: mobileEdited.nodes['journal_init_2026-12-28'].updatedAt + 60_000,
    updatedAt: mobileEdited.nodes['journal_init_2026-12-28'].updatedAt + 60_000,
  };
  const mergedFirstNode = mergeInwardDB(desktopPruned, mobileEdited);
  assert.equal(mergedFirstNode.db.nodes['journal_init_2026-12-28']?.content, '手机第一条笔记');
  assert.equal(mergedFirstNode.db.nodes['journal_init_2026-12-28']?.deletedAt, null);
});

test('minute-level task schedule, reminder offset calculation, markdown round-trip, and overdue checks', () => {
  assert.equal(combineDateAndTime('2026-12-30', '14:30'), '2026-12-30 14:30');
  assert.equal(combineDateAndTime('2026-12-30', ''), '2026-12-30');

  let { db, node: page } = ensureRootNode(createEmptyDB(), '日程测试');
  const taskRes = createChildNode(db, page.id, 'TODO 下午开会');
  db = taskRes.db;
  const taskId = db.nodes[page.id].children.at(-1)!;

  // Setting a minute-level scheduled time auto-defaults reminderOffset to 0 (on time)
  db = updateNodeTaskMeta(db, taskId, { scheduled: '2026-12-30 14:30' });
  assert.equal(db.nodes[taskId].scheduled, '2026-12-30 14:30');
  assert.equal(db.nodes[taskId].reminderOffset, 0);

  // Explicit 15-minute early reminder
  db = updateNodeTaskMeta(db, taskId, { reminderOffset: 15 });
  const triggerAt = computeReminderTimestamp(
    db.nodes[taskId].scheduled,
    db.nodes[taskId].reminderOffset,
  );
  assert.equal(triggerAt, new Date(2026, 11, 30, 14, 15, 0, 0).getTime());

  // Overdue precision down to the minute
  assert.equal(isScheduleOverdue('2026-12-30 14:30', new Date(2026, 11, 30, 14, 29, 0)), false);
  assert.equal(isScheduleOverdue('2026-12-30 14:30', new Date(2026, 11, 30, 14, 31, 0)), true);

  // GTD today bucket includes minute-level tasks scheduled for today
  const gtd = getGtdTasks(db, '2026-12-30');
  assert.equal(gtd.today.some((t) => t.node.id === taskId), true);

  // Markdown export/import round-trip preserves <YYYY-MM-DD HH:mm> and reminder::
  const md = exportRootToMarkdown(db, page.id);
  assert.ok(md.includes('SCHEDULED: <2026-12-30 14:30>'));
  assert.ok(md.includes('reminder:: 15'));
  const parsed = parseMarkdownToSubtrees(md.split('\n').slice(1).join('\n'));
  const importedTask = parsed.find((n) => n.content.includes('下午开会'));
  assert.equal(importedTask?.scheduled, '2026-12-30 14:30');
  assert.equal(importedTask?.reminderOffset, 15);

  // Date-only scheduled task has no reminder timestamp without an explicit time
  assert.equal(computeReminderTimestamp('2026-12-30', 0), null);

  // Clearing the time back to date-only automatically turns off the reminder
  db = updateNodeTaskMeta(db, taskId, { scheduled: '2026-12-30' });
  assert.equal(db.nodes[taskId].scheduled, '2026-12-30');
  assert.equal(db.nodes[taskId].reminderOffset, null);

  // Enabling a reminder on a date-only task explicitly fills 09:00 so time is visible
  db = updateNodeTaskMeta(db, taskId, { reminderOffset: 15 });
  assert.equal(db.nodes[taskId].scheduled, '2026-12-30 09:00');
  assert.equal(db.nodes[taskId].reminderOffset, 15);

  // Adding a time after clearing back to date-only auto-defaults reminderOffset to 0
  db = updateNodeTaskMeta(db, taskId, { scheduled: '2026-12-30' });
  assert.equal(db.nodes[taskId].reminderOffset, null);
  db = updateNodeTaskMeta(db, taskId, { scheduled: '2026-12-30 16:00' });
  assert.equal(db.nodes[taskId].reminderOffset, 0);
});

test('pruneEmptyPastJournals removes empty past dates without polluting Trash and preserves meaningful ones', () => {
  let db = createEmptyDB();
  db = ensureJournalNode(db, '2026-12-30').db; // today -> must stay even if empty
  db = ensureJournalNode(db, '2026-12-29').db; // empty past -> should be pruned
  const withNote = ensureJournalNode(db, '2026-12-28');
  db = createChildNode(withNote.db, withNote.node.id, '重要笔记').db; // past with content -> keep
  const favEmpty = ensureJournalNode(db, '2026-12-27');
  db = toggleNodeFavorite(favEmpty.db, favEmpty.node.id).db; // favorited -> keep
  db = ensureJournalNode(db, '2026-12-26').db; // backlinked -> keep
  const refPage = ensureRootNode(db, '索引页');
  db = createChildNode(refPage.db, refPage.node.id, '参考 [[2026-12-26]]').db;

  const pruned = pruneEmptyPastJournals(db, '2026-12-30');
  assert.deepEqual(pruned.prunedIds, ['journal_2026-12-29']);
  assert.ok(pruned.db.nodes['journal_2026-12-29']?.deletedAt);
  assert.equal(pruned.db.nodes['journal_2026-12-29']?.autoPruned, true);
  assert.equal(pruned.db.nodes['journal_2026-12-30']?.deletedAt, null);
  assert.equal(pruned.db.nodes['journal_2026-12-28']?.deletedAt, null);
  assert.equal(pruned.db.nodes['journal_2026-12-27']?.deletedAt, null);
  assert.equal(pruned.db.nodes['journal_2026-12-26']?.deletedAt, null);

  // Auto-pruned empty journals must NOT pollute Recycle Bin
  const trash = getTrashItems(pruned.db);
  assert.equal(trash.totalCount, 0);
});

test('task start/pause timer accumulates duration, enforces single-focus, auto-stops on completion, and round-trips via markdown', () => {
  let { db, node: page } = ensureRootNode(createEmptyDB(), '计时测试');
  db = createChildNode(db, page.id, 'TODO 任务A').db;
  const taskA = db.nodes[page.id].children.at(-1)!;
  db = createChildNode(db, page.id, 'TODO 任务B').db;
  const taskB = db.nodes[page.id].children.at(-1)!;

  // Start A at t=1000, pause at t=66000 -> 65s (1m 5s), and auto-promotes TODO -> DOING
  db = startNodeTimer(db, taskA, 1000);
  assert.equal(parseTodoPrefix(db.nodes[taskA].content).status, 'DOING');
  assert.equal(db.nodes[taskA].timerStartedAt, 1000);
  assert.equal(getNodeTrackedMs(db.nodes[taskA], 11000), 10000);
  db = pauseNodeTimer(db, taskA, 66000);
  assert.equal(db.nodes[taskA].timerStartedAt, null);
  assert.equal(db.nodes[taskA].trackedMs, 65000);
  assert.equal(formatTrackedDuration(65000), '1m');
  assert.equal(formatTrackedDuration(65000, { showSeconds: true }), '01:05');

  // Resume A at t=100000, then start B at t=130000 -> A auto-pauses with 65s + 30s = 95s
  db = toggleNodeTimer(db, taskA, 100000);
  db = startNodeTimer(db, taskB, 130000);
  assert.equal(db.nodes[taskA].timerStartedAt, null);
  assert.equal(db.nodes[taskA].trackedMs, 95000);
  assert.equal(db.nodes[taskB].timerStartedAt, 130000);

  // Completing B via setNodeTaskStatus settles running timer and stops it
  db = setNodeTaskStatus(db, taskB, 'DONE');
  assert.equal(db.nodes[taskB].timerStartedAt, null);
  assert.ok((db.nodes[taskB].trackedMs ?? 0) >= 0);

  // Default tasks view exposes $duration, $startedAt, $endedAt fields
  const taskRows = queryTableRows(db, getDefaultTasksView(db)).flatMap((g) => g.rows);
  const rowA = taskRows.find((r) => r.node.id === taskA);
  assert.ok(rowA);
  assert.equal(getRowFieldValue(db, rowA, '$duration'), 95000);
  assert.equal(getRowFieldValue(db, rowA, '$startedAt'), 1000);
  assert.equal(getRowFieldValue(db, rowA, '$endedAt'), 130000);
  assert.deepEqual(db.nodes[taskA].timeLogs, [
    { start: 1000, end: 66000 },
    { start: 100000, end: 130000 },
  ]);

  // Markdown export & import round-trips duration:: and time-logs::
  const md = exportRootToMarkdown(db, page.id);
  assert.ok(md.includes('duration:: 1m 35s'));
  assert.ok(md.includes('time-logs::'));
  const parsed = parseMarkdownToSubtrees(md.split('\n').slice(1).join('\n'));
  const importedA = parsed.find((n) => n.content.includes('任务A'));
  assert.equal(importedA?.trackedMs, 95000);
  assert.deepEqual(importedA?.timeLogs, [
    { start: 1000, end: 66000 },
    { start: 100000, end: 130000 },
  ]);

  // Deleting a single timeLog entry subtracts its duration and updates bounds
  db = deleteNodeTimeLog(db, taskA, 0);
  assert.equal(db.nodes[taskA].trackedMs, 30000);
  assert.deepEqual(db.nodes[taskA].timeLogs, [{ start: 100000, end: 130000 }]);
  assert.deepEqual(getNodeTimeBounds(db.nodes[taskA]), { startedAt: 100000, endedAt: 130000 });

  // Reset clears trackedMs, timerStartedAt, and timeLogs
  db = resetNodeTimer(db, taskA);
  assert.equal(db.nodes[taskA].trackedMs, 0);
  assert.equal(db.nodes[taskA].timerStartedAt, null);
  assert.deepEqual(db.nodes[taskA].timeLogs, []);
});

test('05b: concurrent moveNodeToTarget at identical PureCtx.now converges symmetrically', () => {
  let seq = 0;
  const baseCtx = { now: 1000, today: '2026-06-01', nextId: () => `base_${++seq}` };
  let base = createEmptyDB();
  const left = ensureRootNode(base, 'Left', undefined, baseCtx);
  base = left.db;
  const right = ensureRootNode(base, 'Right', undefined, baseCtx);
  base = right.db;
  const other = ensureRootNode(base, 'Other', undefined, baseCtx);
  base = other.db;
  const movingId = left.node.children[0];

  const devA = moveNodeToTarget(base, movingId, right.node.id, 'inside', {
    now: 2000,
    today: '2026-06-01',
    nextId: () => 'ph_a',
  }).db;
  const devB = moveNodeToTarget(base, movingId, other.node.id, 'inside', {
    now: 2000,
    today: '2026-06-01',
    nextId: () => 'ph_b',
  }).db;

  const ab = mergeInwardDB(devA, devB, { now: 3000 });
  const ba = mergeInwardDB(devB, devA, { now: 3000 });

  assert.equal(ab.db.nodes[movingId].parentId, ba.db.nodes[movingId].parentId);
  assert.equal(ab.db.nodes[movingId].rootId, ba.db.nodes[movingId].rootId);
  assert.deepEqual(ab.db.nodes[left.node.id].children, ba.db.nodes[left.node.id].children);
  assert.deepEqual(ab.db.nodes[right.node.id].children, ba.db.nodes[right.node.id].children);
  assert.deepEqual(ab.db.nodes[other.node.id].children, ba.db.nodes[other.node.id].children);
  assert.ok(ab.db.nodes[left.node.id].children.length >= 1);
});
