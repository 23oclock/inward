import type {
  Block,
  BlockOperationResult,
  GtdTaskBuckets,
  GtdTaskItem,
  InwardDB,
  LinkedReferenceGroup,
  Page,
  SearchResult,
  TaskPriority,
  TodoStatus,
} from './types.ts';
import {
  cycleGtdStatus,
  extractBlockRefs,
  extractPageRefs,
  extractTags,
  normalizeTitle,
  parseTodoPrefix,
  setTaskStatusInContent,
  splitWikiLinkTarget,
  toggleTodoStatus,
} from './parser.ts';

export function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getTodayDateString(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatJournalDisplayTitle(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${dateStr} ${weekdays[dt.getDay()]}`;
}

export function createEmptyDB(): InwardDB {
  return {
    version: 1,
    pages: {},
    blocks: {},
  };
}

export function findPageByTitle(db: InwardDB, title: string): Page | undefined {
  const target = normalizeTitle(title);
  return Object.values(db.pages).find(
    (p) => !p.deletedAt && p.normalizedTitle === target,
  );
}

export function ensurePage(
  db: InwardDB,
  title: string,
  options?: { isJournal?: boolean; journalDate?: string },
): { db: InwardDB; page: Page } {
  const trimmed = title.trim();
  const existing = findPageByTitle(db, trimmed);
  if (existing) {
    return { db, page: existing };
  }

  const now = Date.now();
  const pageId = createId();
  const firstBlockId = createId();

  const firstBlock: Block = {
    id: firstBlockId,
    pageId,
    parentId: null,
    children: [],
    content: '',
    collapsed: false,
    refs: [],
    tags: [],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  const page: Page = {
    id: pageId,
    title: trimmed,
    normalizedTitle: normalizeTitle(trimmed),
    isJournal: Boolean(options?.isJournal),
    journalDate: options?.journalDate,
    rootBlockIds: [firstBlockId],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  return {
    db: {
      ...db,
      pages: { ...db.pages, [pageId]: page },
      blocks: { ...db.blocks, [firstBlockId]: firstBlock },
    },
    page,
  };
}

export function ensureJournalPage(
  db: InwardDB,
  dateStr = getTodayDateString(),
): { db: InwardDB; page: Page } {
  const existing = Object.values(db.pages).find(
    (p) => !p.deletedAt && p.isJournal && p.journalDate === dateStr,
  );
  if (existing) return { db, page: existing };

  return ensurePage(db, dateStr, { isJournal: true, journalDate: dateStr });
}

export function renamePage(
  db: InwardDB,
  pageId: string,
  newTitle: string,
): { db: InwardDB; error?: string } {
  const page = db.pages[pageId];
  if (!page || page.deletedAt) return { db, error: '页面不存在' };
  if (page.isJournal) return { db, error: '日记日期标题不可修改' };

  const trimmed = newTitle.trim();
  if (!trimmed) return { db, error: '页面标题不能为空' };
  if (trimmed === page.title) return { db };

  const nextNorm = normalizeTitle(trimmed);
  const conflict = Object.values(db.pages).find(
    (p) => !p.deletedAt && p.id !== pageId && p.normalizedTitle === nextNorm,
  );
  if (conflict) {
    return { db, error: `已存在同名页面「${conflict.title}」` };
  }

  const now = Date.now();
  const oldNorm = page.normalizedTitle;
  const nextBlocks: Record<string, Block> = { ...db.blocks };

  // Rewrite [[Old Title]] and [[Old Title|Alias]] references across all blocks
  for (const b of Object.values(db.blocks)) {
    if (b.deletedAt || !b.refs.includes(oldNorm)) continue;
    const rewritten = b.content.replace(/\[\[([^\[\]]+)\]\]/g, (full, inner) => {
      const { target, alias } = splitWikiLinkTarget(inner);
      if (normalizeTitle(target) !== oldNorm) return full;
      return alias ? `[[${trimmed}|${alias}]]` : `[[${trimmed}]]`;
    });
    if (rewritten !== b.content) {
      nextBlocks[b.id] = {
        ...b,
        content: rewritten,
        refs: extractPageRefs(rewritten),
        blockRefs: extractBlockRefs(rewritten),
        tags: extractTags(rewritten),
        updatedAt: now,
      };
    }
  }

  return {
    db: {
      ...db,
      pages: {
        ...db.pages,
        [pageId]: {
          ...page,
          title: trimmed,
          normalizedTitle: nextNorm,
          updatedAt: now,
        },
      },
      blocks: nextBlocks,
    },
  };
}

export function createChildBlock(
  db: InwardDB,
  parentBlockId: string,
): BlockOperationResult {
  const parent = db.blocks[parentBlockId];
  if (!parent || parent.deletedAt) return { db };
  const now = Date.now();
  const newId = createId();
  const newBlock: Block = {
    id: newId,
    pageId: parent.pageId,
    parentId: parent.id,
    children: [],
    content: '',
    collapsed: false,
    refs: [],
    blockRefs: [],
    tags: [],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  return {
    db: {
      ...db,
      blocks: {
        ...db.blocks,
        [parent.id]: {
          ...parent,
          collapsed: false,
          children: [newId, ...parent.children],
          updatedAt: now,
        },
        [newId]: newBlock,
      },
    },
    focusBlockId: newId,
    cursorOffset: 0,
  };
}

export function getJournalPages(db: InwardDB): Page[] {
  return Object.values(db.pages)
    .filter((p) => !p.deletedAt && p.isJournal)
    .sort((a, b) => (b.journalDate || '').localeCompare(a.journalDate || ''));
}

export function getAllNonJournalPages(db: InwardDB): Page[] {
  return Object.values(db.pages)
    .filter((p) => !p.deletedAt && !p.isJournal)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getAllActivePages(db: InwardDB): Page[] {
  return Object.values(db.pages)
    .filter((p) => !p.deletedAt)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function updateBlockContent(
  db: InwardDB,
  blockId: string,
  content: string,
): InwardDB {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt || block.content === content) return db;

  const now = Date.now();
  const nextBlock: Block = {
    ...block,
    content,
    refs: extractPageRefs(content),
    blockRefs: extractBlockRefs(content),
    tags: extractTags(content),
    updatedAt: now,
  };

  // Keep db.pages reference stable during typing so page-list views don't re-render
  return {
    ...db,
    blocks: { ...db.blocks, [blockId]: nextBlock },
  };
}

function getSiblingList(db: InwardDB, block: Block): string[] {
  if (block.parentId) {
    return db.blocks[block.parentId]?.children ?? [];
  }
  return db.pages[block.pageId]?.rootBlockIds ?? [];
}

function setSiblingList(
  db: InwardDB,
  pageId: string,
  parentId: string | null,
  nextList: string[],
  now: number,
): InwardDB {
  if (parentId) {
    const parent = db.blocks[parentId];
    if (!parent) return db;
    return {
      ...db,
      blocks: {
        ...db.blocks,
        [parentId]: { ...parent, children: nextList, updatedAt: now },
      },
    };
  }

  const page = db.pages[pageId];
  if (!page) return db;
  return {
    ...db,
    pages: {
      ...db.pages,
      [pageId]: { ...page, rootBlockIds: nextList, updatedAt: now },
    },
  };
}

/**
 * Enter key behavior (Logseq-style):
 * - If cursor is at the end and block has expanded children, insert as first child.
 * - Otherwise split content at cursorOffset and insert as next sibling.
 */
export function splitBlock(
  db: InwardDB,
  blockId: string,
  cursorOffset: number,
): BlockOperationResult {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return { db };

  const now = Date.now();
  const safeOffset = Math.max(0, Math.min(cursorOffset, block.content.length));
  const before = block.content.slice(0, safeOffset);
  const after = block.content.slice(safeOffset);
  const newId = createId();

  // Case 1: at end of a block with visible children -> insert as first child
  if (
    safeOffset === block.content.length &&
    block.children.length > 0 &&
    !block.collapsed
  ) {
    const newBlock: Block = {
      id: newId,
      pageId: block.pageId,
      parentId: block.id,
      children: [],
      content: '',
      collapsed: false,
      refs: [],
      tags: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };

    return {
      db: {
        ...db,
        blocks: {
          ...db.blocks,
          [block.id]: {
            ...block,
            children: [newId, ...block.children],
            updatedAt: now,
          },
          [newId]: newBlock,
        },
      },
      focusBlockId: newId,
      cursorOffset: 0,
    };
  }

  // Case 2: split into next sibling
  const siblings = getSiblingList(db, block);
  const idx = siblings.indexOf(blockId);
  if (idx === -1) return { db };

  const updatedCurrent: Block = {
    ...block,
    content: before,
    refs: extractPageRefs(before),
    tags: extractTags(before),
    updatedAt: now,
  };

  const newBlock: Block = {
    id: newId,
    pageId: block.pageId,
    parentId: block.parentId,
    children: [],
    content: after,
    collapsed: false,
    refs: extractPageRefs(after),
    tags: extractTags(after),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  const nextSiblings = [
    ...siblings.slice(0, idx + 1),
    newId,
    ...siblings.slice(idx + 1),
  ];

  let nextDb: InwardDB = {
    ...db,
    blocks: {
      ...db.blocks,
      [blockId]: updatedCurrent,
      [newId]: newBlock,
    },
  };
  nextDb = setSiblingList(nextDb, block.pageId, block.parentId, nextSiblings, now);

  return {
    db: nextDb,
    focusBlockId: newId,
    cursorOffset: 0,
  };
}

/**
 * Tab key: make block the last child of its previous sibling.
 */
export function indentBlock(
  db: InwardDB,
  blockId: string,
): BlockOperationResult {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return { db };

  const siblings = getSiblingList(db, block);
  const idx = siblings.indexOf(blockId);
  if (idx <= 0) return { db }; // Cannot indent first sibling

  const prevSiblingId = siblings[idx - 1];
  const prevSibling = db.blocks[prevSiblingId];
  if (!prevSibling || prevSibling.deletedAt) return { db };

  const now = Date.now();
  const nextSiblings = siblings.filter((id) => id !== blockId);

  let nextDb = setSiblingList(db, block.pageId, block.parentId, nextSiblings, now);
  nextDb = {
    ...nextDb,
    blocks: {
      ...nextDb.blocks,
      [prevSiblingId]: {
        ...nextDb.blocks[prevSiblingId],
        collapsed: false,
        children: [...nextDb.blocks[prevSiblingId].children, blockId],
        updatedAt: now,
      },
      [blockId]: {
        ...nextDb.blocks[blockId],
        parentId: prevSiblingId,
        updatedAt: now,
      },
    },
  };

  return { db: nextDb, focusBlockId: blockId };
}

/**
 * Shift+Tab key: move block up one level, right after its parent.
 * Any following siblings under the old parent become children of this block
 * so the linear document order is strictly preserved (Workflowy / Logseq rule).
 */
export function outdentBlock(
  db: InwardDB,
  blockId: string,
  stopAtRootId?: string | null,
): BlockOperationResult {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt || !block.parentId) return { db };
  if (stopAtRootId && block.parentId === stopAtRootId) return { db };

  const parent = db.blocks[block.parentId];
  if (!parent) return { db };

  const idxInParent = parent.children.indexOf(blockId);
  if (idxInParent === -1) return { db };

  const now = Date.now();
  const keptParentChildren = parent.children.slice(0, idxInParent);
  const adoptedFollowingSiblings = parent.children.slice(idxInParent + 1);

  const grandSiblings = getSiblingList(db, parent);
  const parentIdx = grandSiblings.indexOf(parent.id);
  if (parentIdx === -1) return { db };

  const nextGrandSiblings = [
    ...grandSiblings.slice(0, parentIdx + 1),
    blockId,
    ...grandSiblings.slice(parentIdx + 1),
  ];

  const nextBlocks: Record<string, Block> = {
    ...db.blocks,
    [parent.id]: {
      ...parent,
      children: keptParentChildren,
      updatedAt: now,
    },
    [blockId]: {
      ...block,
      parentId: parent.parentId,
      children: [...block.children, ...adoptedFollowingSiblings],
      collapsed: adoptedFollowingSiblings.length > 0 ? false : block.collapsed,
      updatedAt: now,
    },
  };

  for (const sibId of adoptedFollowingSiblings) {
    const sib = nextBlocks[sibId];
    if (sib) {
      nextBlocks[sibId] = {
        ...sib,
        parentId: blockId,
        updatedAt: now,
      };
    }
  }

  let nextDb: InwardDB = {
    ...db,
    blocks: nextBlocks,
  };
  nextDb = setSiblingList(
    nextDb,
    block.pageId,
    parent.parentId,
    nextGrandSiblings,
    now,
  );

  return { db: nextDb, focusBlockId: blockId };
}

export function moveBlockUp(
  db: InwardDB,
  blockId: string,
): BlockOperationResult {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return { db };

  const siblings = getSiblingList(db, block);
  const idx = siblings.indexOf(blockId);
  if (idx <= 0) return { db };

  const next = [...siblings];
  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
  return {
    db: setSiblingList(db, block.pageId, block.parentId, next, Date.now()),
    focusBlockId: blockId,
  };
}

export function moveBlockDown(
  db: InwardDB,
  blockId: string,
): BlockOperationResult {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return { db };

  const siblings = getSiblingList(db, block);
  const idx = siblings.indexOf(blockId);
  if (idx === -1 || idx >= siblings.length - 1) return { db };

  const next = [...siblings];
  [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
  return {
    db: setSiblingList(db, block.pageId, block.parentId, next, Date.now()),
    focusBlockId: blockId,
  };
}

function isDescendantOf(db: InwardDB, candidateId: string, ancestorId: string): boolean {
  let cur = db.blocks[candidateId];
  const seen = new Set<string>();
  while (cur && cur.parentId && !seen.has(cur.parentId)) {
    if (cur.parentId === ancestorId) return true;
    seen.add(cur.parentId);
    cur = db.blocks[cur.parentId];
  }
  return false;
}

/**
 * Drag-and-drop move: move sourceBlockId before, after, or inside targetBlockId.
 * Supports moving across levels and even across pages (e.g. Right Sidebar -> Main View).
 */
export function moveBlockToTarget(
  db: InwardDB,
  sourceBlockId: string,
  targetBlockId: string,
  position: 'before' | 'after' | 'inside',
): BlockOperationResult {
  if (sourceBlockId === targetBlockId) return { db };
  const source = db.blocks[sourceBlockId];
  const target = db.blocks[targetBlockId];
  if (!source || source.deletedAt || !target || target.deletedAt) return { db };
  if (isDescendantOf(db, targetBlockId, sourceBlockId)) return { db };

  const now = Date.now();

  // 1. Remove from old parent/page list
  const oldSiblings = getSiblingList(db, source).filter((id) => id !== sourceBlockId);
  let nextDb = setSiblingList(db, source.pageId, source.parentId, oldSiblings, now);

  // Ensure old page never ends up with 0 root blocks
  const oldPage = nextDb.pages[source.pageId];
  if (oldPage && oldPage.rootBlockIds.length === 0) {
    const placeholderId = createId();
    nextDb = {
      ...nextDb,
      pages: {
        ...nextDb.pages,
        [oldPage.id]: { ...oldPage, rootBlockIds: [placeholderId], updatedAt: now },
      },
      blocks: {
        ...nextDb.blocks,
        [placeholderId]: {
          id: placeholderId,
          pageId: oldPage.id,
          parentId: null,
          children: [],
          content: '',
          collapsed: false,
          refs: [],
          blockRefs: [],
          tags: [],
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        },
      },
    };
  }

  // 2. Insert at target position
  const newParentId = position === 'inside' ? target.id : target.parentId;
  const newPageId = target.pageId;

  if (position === 'inside') {
    const latestTarget = nextDb.blocks[target.id];
    const nextChildren = [...latestTarget.children.filter((id) => id !== sourceBlockId), sourceBlockId];
    nextDb = {
      ...nextDb,
      blocks: {
        ...nextDb.blocks,
        [target.id]: {
          ...latestTarget,
          collapsed: false,
          children: nextChildren,
          updatedAt: now,
        },
      },
    };
  } else {
    const targetSiblings = getSiblingList(nextDb, target).filter((id) => id !== sourceBlockId);
    const targetIdx = targetSiblings.indexOf(targetBlockId);
    if (targetIdx === -1) return { db };
    const insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
    const nextSiblings = [
      ...targetSiblings.slice(0, insertIdx),
      sourceBlockId,
      ...targetSiblings.slice(insertIdx),
    ];
    nextDb = setSiblingList(nextDb, newPageId, newParentId, nextSiblings, now);
  }

  // 3. Update source parentId and subtree pageId if moved across pages
  const subtreeIds: string[] = [];
  collectSubtreeIds(nextDb, sourceBlockId, subtreeIds);
  const nextBlocks = { ...nextDb.blocks };
  for (const id of subtreeIds) {
    const b = nextBlocks[id];
    if (!b) continue;
    nextBlocks[id] = {
      ...b,
      pageId: newPageId,
      ...(id === sourceBlockId ? { parentId: newParentId } : {}),
      updatedAt: now,
    };
  }

  return {
    db: { ...nextDb, blocks: nextBlocks },
    focusBlockId: sourceBlockId,
  };
}

export function toggleCollapse(db: InwardDB, blockId: string): InwardDB {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt || block.children.length === 0) return db;
  return {
    ...db,
    blocks: {
      ...db.blocks,
      [blockId]: {
        ...block,
        collapsed: !block.collapsed,
        updatedAt: Date.now(),
      },
    },
  };
}

const ACTIVE_TASK_STATUSES = new Set<TodoStatus>([
  'TODO',
  'DOING',
  'WAITING',
  'SOMEDAY',
]);

function cascadeTaskStatusToDescendants(
  db: InwardDB,
  parentId: string,
  targetStatus: 'DONE' | 'CANCELED',
  now: number,
): InwardDB {
  const parent = db.blocks[parentId];
  if (!parent || parent.children.length === 0) return db;

  const descendantIds: string[] = [];
  for (const cid of parent.children) {
    collectSubtreeIds(db, cid, descendantIds);
  }

  let nextDb = db;
  for (const id of descendantIds) {
    const b = nextDb.blocks[id];
    if (!b || b.deletedAt) continue;
    const { status } = parseTodoPrefix(b.content);
    // Only cascade to active subtasks; preserve plain notes, DONE, and CANCELED history
    if (!status || !ACTIVE_TASK_STATUSES.has(status)) continue;
    const nextContent = setTaskStatusInContent(b.content, targetStatus);
    nextDb = updateBlockContent(nextDb, id, nextContent);
    nextDb = {
      ...nextDb,
      blocks: {
        ...nextDb.blocks,
        [id]: {
          ...nextDb.blocks[id],
          completedAt: now,
        },
      },
    };
  }
  return nextDb;
}

export function toggleBlockTodo(db: InwardDB, blockId: string): InwardDB {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return db;
  const now = Date.now();
  const nextContent = toggleTodoStatus(block.content);
  const { status } = parseTodoPrefix(nextContent);
  let nextDb = updateBlockContent(db, blockId, nextContent);
  nextDb = {
    ...nextDb,
    blocks: {
      ...nextDb.blocks,
      [blockId]: {
        ...nextDb.blocks[blockId],
        completedAt: status === 'DONE' ? now : null,
      },
    },
  };
  if (status === 'DONE') {
    nextDb = cascadeTaskStatusToDescendants(nextDb, blockId, 'DONE', now);
  }
  return nextDb;
}

export function cycleBlockTaskStatus(db: InwardDB, blockId: string): InwardDB {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return db;
  const now = Date.now();
  const nextContent = cycleGtdStatus(block.content);
  const { status } = parseTodoPrefix(nextContent);
  let nextDb = updateBlockContent(db, blockId, nextContent);
  nextDb = {
    ...nextDb,
    blocks: {
      ...nextDb.blocks,
      [blockId]: {
        ...nextDb.blocks[blockId],
        completedAt: status === 'DONE' ? now : null,
      },
    },
  };
  if (status === 'DONE') {
    nextDb = cascadeTaskStatusToDescendants(nextDb, blockId, 'DONE', now);
  }
  return nextDb;
}

export function setBlockTaskStatus(
  db: InwardDB,
  blockId: string,
  nextStatus: TodoStatus | null,
): InwardDB {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return db;
  const now = Date.now();
  const nextContent = setTaskStatusInContent(block.content, nextStatus);
  let nextDb = updateBlockContent(db, blockId, nextContent);
  nextDb = {
    ...nextDb,
    blocks: {
      ...nextDb.blocks,
      [blockId]: {
        ...nextDb.blocks[blockId],
        completedAt:
          nextStatus === 'DONE' || nextStatus === 'CANCELED' ? now : null,
      },
    },
  };
  if (nextStatus === 'DONE' || nextStatus === 'CANCELED') {
    nextDb = cascadeTaskStatusToDescendants(nextDb, blockId, nextStatus, now);
  }
  return nextDb;
}

export function getSubtaskProgress(
  db: InwardDB,
  blockId: string,
): { total: number; done: number; noteCount: number } {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt || block.children.length === 0) {
    return { total: 0, done: 0, noteCount: 0 };
  }
  const descendantIds: string[] = [];
  for (const cid of block.children) {
    collectSubtreeIds(db, cid, descendantIds);
  }
  let total = 0;
  let done = 0;
  let noteCount = 0;
  for (const id of descendantIds) {
    const b = db.blocks[id];
    if (!b || b.deletedAt) continue;
    const { status } = parseTodoPrefix(b.content);
    if (status) {
      if (status !== 'CANCELED') {
        total++;
        if (status === 'DONE') done++;
      }
    } else if (b.content.trim()) {
      noteCount++;
    }
  }
  return { total, done, noteCount };
}

export function updateBlockTaskMeta(
  db: InwardDB,
  blockId: string,
  meta: {
    scheduled?: string | null;
    deadline?: string | null;
    priority?: TaskPriority | null;
  },
): InwardDB {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return db;

  let nextDb = db;
  const { status } = parseTodoPrefix(block.content);
  const settingSchedule = Boolean(meta.scheduled);
  const hasAnyMeta = Boolean(meta.scheduled || meta.deadline || meta.priority);

  if (settingSchedule && (!status || status === 'TODO' || status === 'SOMEDAY')) {
    // Assigning a scheduled date promotes a plain/TODO/SOMEDAY block to DOING
    nextDb = updateBlockContent(
      db,
      blockId,
      setTaskStatusInContent(block.content, 'DOING'),
    );
  } else if (!status && hasAnyMeta) {
    nextDb = updateBlockContent(
      db,
      blockId,
      setTaskStatusInContent(block.content, 'TODO'),
    );
  }

  const latest = nextDb.blocks[blockId];
  return {
    ...nextDb,
    blocks: {
      ...nextDb.blocks,
      [blockId]: {
        ...latest,
        scheduled: meta.scheduled !== undefined ? meta.scheduled : latest.scheduled,
        deadline: meta.deadline !== undefined ? meta.deadline : latest.deadline,
        priority: meta.priority !== undefined ? meta.priority : latest.priority,
        updatedAt: Date.now(),
      },
    },
  };
}

const PRIORITY_RANK: Record<TaskPriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export function getGtdTasks(
  db: InwardDB,
  todayStr = getTodayDateString(),
): GtdTaskBuckets {
  const buckets: GtdTaskBuckets = {
    inbox: [],
    today: [],
    doing: [],
    waiting: [],
    scheduled: [],
    someday: [],
    done: [],
    canceled: [],
    all: [],
  };

  const hasActiveTaskAncestor = (blockId: string): boolean => {
    const ancestors = getAncestors(db, blockId);
    return ancestors.some((a) => {
      const { status } = parseTodoPrefix(a.content);
      return Boolean(status && ACTIVE_TASK_STATUSES.has(status));
    });
  };

  for (const block of Object.values(db.blocks)) {
    if (block.deletedAt) continue;
    const { status, rest } = parseTodoPrefix(block.content);
    if (!status) continue;
    const page = db.pages[block.pageId];
    if (!page || page.deletedAt) continue;

    const scheduled = block.scheduled || null;
    const deadline = block.deadline || null;
    const isOverdue =
      status !== 'DONE' &&
      status !== 'CANCELED' &&
      status !== 'SOMEDAY' &&
      Boolean(
        (scheduled && scheduled < todayStr) || (deadline && deadline < todayStr),
      );

    const item: GtdTaskItem = {
      block,
      page,
      status,
      text: rest.trim(),
      isOverdue,
    };

    buckets.all.push(item);

    if (status === 'DONE') {
      buckets.done.push(item);
      continue;
    }

    if (status === 'CANCELED') {
      buckets.canceled.push(item);
      continue;
    }

    const isDueOrScheduledToday =
      (scheduled && scheduled <= todayStr) || (deadline && deadline <= todayStr);
    const nestedUnderActiveTask = hasActiveTaskAncestor(block.id);

    // Subtasks tucked under an active parent task stay collapsed under their parent
    // unless explicitly scheduled/due today so urgent subtasks still surface.
    if (nestedUnderActiveTask && !isDueOrScheduledToday) {
      continue;
    }

    if (status === 'SOMEDAY') {
      buckets.someday.push(item);
      continue;
    }

    if (status === 'DOING') {
      buckets.doing.push(item);
    }
    if (status === 'WAITING') {
      buckets.waiting.push(item);
    }

    const isFuture =
      (scheduled && scheduled > todayStr) || (deadline && deadline > todayStr);

    if (isDueOrScheduledToday) {
      buckets.today.push(item);
    } else if (isFuture) {
      buckets.scheduled.push(item);
    } else if (status === 'TODO') {
      buckets.inbox.push(item);
    }
  }

  const sortActive = (a: GtdTaskItem, b: GtdTaskItem) => {
    if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
    const pa = a.block.priority ? PRIORITY_RANK[a.block.priority] : 3;
    const pb = b.block.priority ? PRIORITY_RANK[b.block.priority] : 3;
    if (pa !== pb) return pa - pb;
    const da = a.block.deadline || a.block.scheduled || '9999-99-99';
    const dbDate = b.block.deadline || b.block.scheduled || '9999-99-99';
    if (da !== dbDate) return da.localeCompare(dbDate);
    return b.block.updatedAt - a.block.updatedAt;
  };

  buckets.inbox.sort(sortActive);
  buckets.today.sort(sortActive);
  buckets.doing.sort(sortActive);
  buckets.waiting.sort(sortActive);
  buckets.someday.sort(sortActive);
  buckets.scheduled.sort((a, b) => {
    const da = a.block.scheduled || a.block.deadline || '9999-99-99';
    const dbDate = b.block.scheduled || b.block.deadline || '9999-99-99';
    return da.localeCompare(dbDate) || sortActive(a, b);
  });
  const sortFinished = (a: GtdTaskItem, b: GtdTaskItem) =>
    (b.block.completedAt ?? b.block.updatedAt) -
    (a.block.completedAt ?? a.block.updatedAt);
  buckets.done.sort(sortFinished);
  buckets.canceled.sort(sortFinished);

  return buckets;
}

function collectSubtreeIds(db: InwardDB, blockId: string, out: string[]): void {
  const b = db.blocks[blockId];
  if (!b) return;
  out.push(blockId);
  for (const cid of b.children) {
    collectSubtreeIds(db, cid, out);
  }
}

export function deleteBlock(
  db: InwardDB,
  blockId: string,
  visibleOrder?: string[],
): BlockOperationResult {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return { db };

  const page = db.pages[block.pageId];
  if (!page) return { db };

  // Never leave a page with zero blocks; clear content instead
  if (
    block.parentId === null &&
    page.rootBlockIds.length === 1 &&
    page.rootBlockIds[0] === blockId
  ) {
    return {
      db: updateBlockContent(db, blockId, ''),
      focusBlockId: blockId,
      cursorOffset: 0,
    };
  }

  const now = Date.now();
  const siblings = getSiblingList(db, block);
  const nextSiblings = siblings.filter((id) => id !== blockId);

  let focusBlockId: string | undefined;
  if (visibleOrder) {
    const pos = visibleOrder.indexOf(blockId);
    if (pos > 0) focusBlockId = visibleOrder[pos - 1];
    else if (pos === 0 && visibleOrder.length > 1) focusBlockId = visibleOrder[1];
  }

  const toDelete: string[] = [];
  collectSubtreeIds(db, blockId, toDelete);

  let nextDb = setSiblingList(db, block.pageId, block.parentId, nextSiblings, now);
  const nextBlocks = { ...nextDb.blocks };
  for (const id of toDelete) {
    if (nextBlocks[id]) {
      nextBlocks[id] = { ...nextBlocks[id], deletedAt: now, updatedAt: now };
    }
  }
  nextDb = { ...nextDb, blocks: nextBlocks };

  const prevBlock = focusBlockId ? nextDb.blocks[focusBlockId] : undefined;
  return {
    db: nextDb,
    focusBlockId,
    cursorOffset: prevBlock ? prevBlock.content.length : 0,
  };
}

/**
 * Backspace at cursor 0: merge with previous visible block if possible.
 */
export function mergeBlockWithPrev(
  db: InwardDB,
  blockId: string,
  visibleOrder: string[],
): BlockOperationResult {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return { db };

  const idx = visibleOrder.indexOf(blockId);
  if (idx <= 0) {
    // At very top of view: if empty and has siblings, delete; else do nothing
    if (block.content === '' && block.children.length === 0) {
      return deleteBlock(db, blockId, visibleOrder);
    }
    return { db };
  }

  const prevId = visibleOrder[idx - 1];
  const prevBlock = db.blocks[prevId];
  if (!prevBlock || prevBlock.deletedAt) return { db };

  // If current block has children, only allow merge if empty? Safer: don't destroy children
  if (block.children.length > 0) {
    return { db };
  }

  const mergeOffset = prevBlock.content.length;
  const mergedContent = prevBlock.content + block.content;

  let nextDb = updateBlockContent(db, prevId, mergedContent);
  const del = deleteBlock(nextDb, blockId, visibleOrder);
  return {
    db: del.db,
    focusBlockId: prevId,
    cursorOffset: mergeOffset,
  };
}

export function getVisibleFlatBlocks(
  db: InwardDB,
  rootBlockIds: string[],
): string[] {
  const result: string[] = [];
  const walk = (ids: string[]) => {
    for (const id of ids) {
      const b = db.blocks[id];
      if (!b || b.deletedAt) continue;
      result.push(id);
      if (!b.collapsed && b.children.length > 0) {
        walk(b.children);
      }
    }
  };
  walk(rootBlockIds);
  return result;
}

export function getAncestors(db: InwardDB, blockId: string): Block[] {
  const ancestors: Block[] = [];
  let current = db.blocks[blockId];
  const seen = new Set<string>();
  while (current && current.parentId && !seen.has(current.parentId)) {
    seen.add(current.parentId);
    const parent = db.blocks[current.parentId];
    if (!parent || parent.deletedAt) break;
    ancestors.unshift(parent);
    current = parent;
  }
  return ancestors;
}

export function getLinkedReferences(
  db: InwardDB,
  pageId: string,
): LinkedReferenceGroup[] {
  const targetPage = db.pages[pageId];
  if (!targetPage || targetPage.deletedAt) return [];

  const targetNorm = targetPage.normalizedTitle;
  const groups = new Map<string, LinkedReferenceGroup>();

  for (const block of Object.values(db.blocks)) {
    if (block.deletedAt) continue;
    if (block.pageId === pageId) continue;
    if (!block.refs.includes(targetNorm)) continue;

    const sourcePage = db.pages[block.pageId];
    if (!sourcePage || sourcePage.deletedAt) continue;

    let group = groups.get(sourcePage.id);
    if (!group) {
      group = { sourcePage, items: [] };
      groups.set(sourcePage.id, group);
    }
    group.items.push({
      block,
      ancestors: getAncestors(db, block.id),
    });
  }

  return Array.from(groups.values()).sort(
    (a, b) => b.sourcePage.updatedAt - a.sourcePage.updatedAt,
  );
}

export function getBlockReferences(db: InwardDB, targetBlockId: string): Block[] {
  return Object.values(db.blocks).filter(
    (b) =>
      !b.deletedAt &&
      b.id !== targetBlockId &&
      (b.blockRefs?.includes(targetBlockId) || b.content.includes(`[[${targetBlockId}]]`)),
  );
}

export function searchBlocksForRef(
  db: InwardDB,
  query: string,
  excludeBlockId?: string,
  limit = 5,
): Array<{ block: Block; page: Page }> {
  const q = query.trim().toLowerCase();
  const matches: Array<{ block: Block; page: Page }> = [];
  const activeBlocks = Object.values(db.blocks)
    .filter((b) => !b.deletedAt && b.id !== excludeBlockId && b.content.trim().length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  for (const block of activeBlocks) {
    if (q && !block.content.toLowerCase().includes(q)) continue;
    const page = db.pages[block.pageId];
    if (!page || page.deletedAt) continue;
    matches.push({ block, page });
    if (matches.length >= limit) break;
  }
  return matches;
}

export function searchAll(db: InwardDB, query: string): SearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const results: SearchResult[] = [];
  const pages = Object.values(db.pages).filter((p) => !p.deletedAt);

  for (const page of pages) {
    if (page.normalizedTitle.includes(q)) {
      results.push({
        type: 'page',
        page,
        snippet: page.isJournal
          ? formatJournalDisplayTitle(page.journalDate || page.title)
          : page.title,
      });
    }
  }

  for (const block of Object.values(db.blocks)) {
    if (block.deletedAt || !block.content.trim()) continue;
    if (block.content.toLowerCase().includes(q)) {
      const page = db.pages[block.pageId];
      if (!page || page.deletedAt) continue;
      results.push({
        type: 'block',
        page,
        block,
        snippet: block.content.slice(0, 120),
      });
    }
  }

  return results.slice(0, 30);
}
