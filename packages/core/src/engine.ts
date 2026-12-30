import type {
  GtdTaskBuckets,
  GtdTaskItem,
  InwardClipboardPayload,
  InwardDB,
  InwardNode,
  LinkedReferenceGroup,
  NodeOperationResult,
  PropertyDef,
  PropertyValue,
  SearchResult,
  SerializedNodeSubtree,
  TaskPriority,
  TaskTimeLog,
  TodoStatus,
  TrashSummary,
  TrashedNodeItem,
} from './types.ts';
import {
  cycleGtdStatus,
  extractBlockRefs,
  extractPageRefs,
  extractTags,
  normalizeTitle,
  parseHeadingPrefix,
  parseTodoPrefix,
  setTaskStatusInContent,
  splitWikiLinkTarget,
  stripInlineTagsFromContent,
  toggleTodoStatus,
} from './parser.ts';

function mergeStructuredTags(
  existingTags: string[],
  prevContent: string,
  nextContent: string,
): string[] {
  const prevInline = new Set(extractTags(prevContent));
  const structuredOnly = existingTags.filter((t) => !prevInline.has(t));
  const nextInline = extractTags(nextContent);
  return Array.from(new Set([...structuredOnly, ...nextInline]));
}

function mergeRefsWithTags(content: string, tags: string[]): string[] {
  return Array.from(new Set([...extractPageRefs(content), ...tags]));
}

/**
 * Lift any inline `#tag` tokens out of a child node's content into `node.tags`
 * so editing the node stays free of inline `#tag` syntax noise.
 */
export function liftNodeInlineTags(db: InwardDB, nodeId: string): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.parentId === null) return db;
  const { cleaned, tags: inlineTags } = stripInlineTagsFromContent(node.content);
  if (inlineTags.length === 0 && cleaned === node.content) return db;
  const nextTags = Array.from(new Set([...node.tags, ...inlineTags]));
  const nextRefs = mergeRefsWithTags(cleaned, nextTags);
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...node,
        content: cleaned,
        tags: nextTags,
        refs: nextRefs,
        nodeRefs: extractBlockRefs(cleaned),
        updatedAt: Date.now(),
      },
    },
  };
}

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

export function extractDatePart(value?: string | null): string {
  if (!value) return '';
  const m = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

export function extractTimePart(value?: string | null): string {
  if (!value) return '';
  const m = value.trim().match(/^\d{4}-\d{2}-\d{2}\s+(\d{2}:\d{2})$/);
  return m ? m[1] : '';
}

export function combineDateAndTime(
  datePart?: string | null,
  timePart?: string | null,
): string | null {
  const d = extractDatePart(datePart);
  if (!d) return null;
  const t = (timePart || '').trim();
  if (/^\d{2}:\d{2}$/.test(t)) {
    return `${d} ${t}`;
  }
  return d;
}

export function parseScheduleTimestamp(
  value?: string | null,
  defaultTimeIfDateOnly = '09:00',
): number | null {
  const d = extractDatePart(value);
  if (!d) return null;
  const [y, m, day] = d.split('-').map(Number);
  const t = extractTimePart(value) || defaultTimeIfDateOnly;
  const [hh, mm] = t.split(':').map(Number);
  if (
    !Number.isFinite(y) ||
    !Number.isFinite(m) ||
    !Number.isFinite(day) ||
    !Number.isFinite(hh) ||
    !Number.isFinite(mm)
  ) {
    return null;
  }
  return new Date(y, m - 1, day, hh, mm, 0, 0).getTime();
}

export function computeReminderTimestamp(
  scheduled?: string | null,
  reminderOffset?: number | null,
): number | null {
  if (typeof reminderOffset !== 'number' || !Number.isFinite(reminderOffset) || reminderOffset < 0) {
    return null;
  }
  if (!extractTimePart(scheduled)) {
    return null;
  }
  const baseMs = parseScheduleTimestamp(scheduled);
  if (baseMs === null) return null;
  return baseMs - reminderOffset * 60_000;
}

export function isScheduleOverdue(
  value?: string | null,
  now = new Date(),
): boolean {
  const d = extractDatePart(value);
  if (!d) return false;
  const t = extractTimePart(value);
  if (t) {
    const ts = parseScheduleTimestamp(value);
    return ts !== null && ts < now.getTime();
  }
  return d < getTodayDateString(now);
}

export function formatJournalDisplayTitle(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(y, m - 1, d);
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${dateStr} ${weekdays[dt.getDay()]}`;
}

export function createEmptyDB(): InwardDB {
  return {
    version: 2,
    nodes: {},
    propertyDefs: {},
  };
}

export function isRootNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && node.parentId === null);
}

export function isJournalNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && (node.isJournal || node.journalDate));
}

export function isViewNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && node.viewConfig);
}

export function isTaskNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && !node.viewConfig && parseTodoPrefix(node.content).status !== null);
}

export function isPageNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && node.parentId === null && !isJournalNode(node) && !isViewNode(node));
}

export function toggleNodeFavorite(
  db: InwardDB,
  nodeId: string,
  forceValue?: boolean,
): { db: InwardDB; favorited: boolean } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return { db, favorited: false };
  const nextFav = forceValue !== undefined ? forceValue : !Boolean(node.favorited);
  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [nodeId]: {
          ...node,
          favorited: nextFav,
          updatedAt: Date.now(),
        },
      },
    },
    favorited: nextFav,
  };
}

export function toggleNodeFullWidth(
  db: InwardDB,
  nodeId: string,
  forceValue?: boolean,
): { db: InwardDB; fullWidth: boolean } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return { db, fullWidth: false };
  const nextWide = forceValue !== undefined ? forceValue : !Boolean(node.fullWidth);
  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [nodeId]: {
          ...node,
          fullWidth: nextWide,
          updatedAt: Date.now(),
        },
      },
    },
    fullWidth: nextWide,
  };
}

export function getFavoritedNodes(db: InwardDB): InwardNode[] {
  const rank = (n: InwardNode): number => {
    if (n.id === '__tasks__') return 0;
    if (n.id === '__all_pages__') return 1;
    if (n.parentId === null && n.viewConfig) return 2;
    if (n.parentId === null && !isJournalNode(n)) return 3;
    if (isJournalNode(n)) return 4;
    return 5;
  };
  return Object.values(db.nodes)
    .filter((n) => !n.deletedAt && Boolean(n.favorited))
    .sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      return a.createdAt - b.createdAt;
    });
}

export function getNodeDisplayTitle(node: InwardNode): string {
  if (node.isJournal && node.journalDate) {
    return formatJournalDisplayTitle(node.journalDate);
  }
  return node.content;
}

export function makeChildNode(
  rootId: string,
  parentId: string,
  content = '',
  now = Date.now(),
  id = createId(),
): InwardNode {
  return {
    id,
    parentId,
    rootId,
    children: [],
    content,
    collapsed: false,
    refs: extractPageRefs(content),
    nodeRefs: extractBlockRefs(content),
    tags: extractTags(content),
    properties: {},
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

export function findRootNodeByTitle(
  db: InwardDB,
  title: string,
): InwardNode | undefined {
  const target = normalizeTitle(title);
  return Object.values(db.nodes).find(
    (n) => !n.deletedAt && n.parentId === null && n.normalizedTitle === target,
  );
}

export function ensureRootNode(
  db: InwardDB,
  title: string,
  options?: {
    isJournal?: boolean;
    journalDate?: string;
    id?: string;
    firstChildId?: string;
    initialTimestamp?: number;
  },
): { db: InwardDB; node: InwardNode } {
  const trimmed = title.trim();
  const existing = findRootNodeByTitle(db, trimmed);
  if (existing) {
    return { db, node: existing };
  }

  const now = Date.now();
  const ts = options?.initialTimestamp ?? now;
  const rootId =
    options?.id && !db.nodes[options.id] ? options.id : createId();
  const firstChildId =
    options?.firstChildId && !db.nodes[options.firstChildId]
      ? options.firstChildId
      : createId();
  const firstChild = makeChildNode(rootId, rootId, '', ts, firstChildId);

  const rootNode: InwardNode = {
    id: rootId,
    parentId: null,
    rootId,
    children: [firstChildId],
    content: trimmed,
    normalizedTitle: normalizeTitle(trimmed),
    isJournal: Boolean(options?.isJournal),
    journalDate: options?.journalDate,
    collapsed: false,
    refs: extractPageRefs(trimmed),
    nodeRefs: extractBlockRefs(trimmed),
    tags: extractTags(trimmed),
    properties: {},
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  };

  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [rootId]: rootNode,
        [firstChildId]: firstChild,
      },
    },
    node: rootNode,
  };
}

export function ensureJournalNode(
  db: InwardDB,
  dateStr = getTodayDateString(),
): { db: InwardDB; node: InwardNode } {
  const existing = Object.values(db.nodes).find(
    (n) => !n.deletedAt && n.parentId === null && n.isJournal && n.journalDate === dateStr,
  );
  if (existing) return { db, node: existing };

  // Deterministic IDs & low initial timestamp prevent duplicate journals or empty placeholders overwriting real edits
  return ensureRootNode(db, dateStr, {
    isJournal: true,
    journalDate: dateStr,
    id: `journal_${dateStr}`,
    firstChildId: `journal_init_${dateStr}`,
    initialTimestamp: 1,
  });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rename a top-level page/tag node and automatically rewrite all [[Old Title]],
 * [[Old Title|Alias]], and #OldTitle references across all active nodes.
 */
export function renameRootNode(
  db: InwardDB,
  rootId: string,
  newTitle: string,
): { db: InwardDB; error?: string } {
  const root = db.nodes[rootId];
  if (!root || root.deletedAt || root.parentId !== null) {
    return { db, error: '页面不存在' };
  }
  if (root.isJournal) return { db, error: '日记日期标题不可修改' };

  const trimmed = newTitle.trim();
  if (!trimmed) return { db, error: '标题不能为空' };
  if (trimmed === root.content) return { db };

  const nextNorm = normalizeTitle(trimmed);
  const conflict = Object.values(db.nodes).find(
    (n) => !n.deletedAt && n.parentId === null && n.id !== rootId && n.normalizedTitle === nextNorm,
  );
  if (conflict) {
    return { db, error: `已存在同名节点「${conflict.content}」` };
  }

  const now = Date.now();
  const oldNorm = root.normalizedTitle ?? normalizeTitle(root.content);
  const nextNodes: Record<string, InwardNode> = { ...db.nodes };

  // Tag replacement regex (only when new title has no whitespace, otherwise fall back to [[newTitle]])
  const tagSafe = !/\s/.test(trimmed);
  const tagPattern = new RegExp(
    `(^|\\s)#(${escapeRegExp(oldNorm)})(?=$|\\s|[^\\p{L}\\p{N}_/-])`,
    'giu',
  );

  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt || n.id === rootId) continue;
    const hasRef = n.refs.includes(oldNorm) || n.tags.includes(oldNorm);
    if (!hasRef) continue;

    let rewritten = n.content.replace(/\[\[([^\[\]]+)\]\]/g, (full, inner) => {
      const { target, alias } = splitWikiLinkTarget(inner);
      if (normalizeTitle(target) !== oldNorm) return full;
      return alias ? `[[${trimmed}|${alias}]]` : `[[${trimmed}]]`;
    });

    const hasInlineTag = extractTags(n.content).includes(oldNorm);
    if (hasInlineTag) {
      rewritten = rewritten.replace(tagPattern, (_full, lead: string) =>
        tagSafe ? `${lead}#${trimmed}` : `${lead}[[${trimmed}]]`,
      );
    }

    const nextStructuredTags = n.tags.includes(oldNorm)
      ? Array.from(new Set(n.tags.map((t) => (t === oldNorm ? nextNorm : t))))
      : n.tags;

    if (rewritten !== n.content || nextStructuredTags !== n.tags) {
      const mergedTags = mergeStructuredTags(nextStructuredTags, rewritten, rewritten);
      nextNodes[n.id] = {
        ...n,
        content: rewritten,
        refs: mergeRefsWithTags(rewritten, mergedTags),
        nodeRefs: extractBlockRefs(rewritten),
        tags: mergedTags,
        updatedAt: now,
      };
    }
  }

  const rootNextTags = Array.from(new Set([...root.tags, ...extractTags(trimmed)]));
  nextNodes[rootId] = {
    ...root,
    content: trimmed,
    normalizedTitle: nextNorm,
    refs: mergeRefsWithTags(trimmed, rootNextTags),
    nodeRefs: extractBlockRefs(trimmed),
    tags: rootNextTags,
    updatedAt: now,
  };

  return {
    db: { ...db, nodes: nextNodes },
  };
}

function rewriteSubtreeRootId(
  nodes: Record<string, InwardNode>,
  nodeId: string,
  newRootId: string,
  now: number,
  seen = new Set<string>(),
): void {
  if (seen.has(nodeId)) return;
  const n = nodes[nodeId];
  if (!n) return;
  seen.add(nodeId);
  nodes[nodeId] = { ...n, rootId: newRootId, updatedAt: now };
  for (const cid of n.children) {
    rewriteSubtreeRootId(nodes, cid, newRootId, now, seen);
  }
}

/**
 * Promote any child node (with its subtree and properties) into a standalone top-level root node (Page),
 * leaving a page reference (`[[PageTitle]]`) at its original position in the parent's children.
 */
export function promoteNodeToRoot(
  db: InwardDB,
  nodeId: string,
): { db: InwardDB; rootNode?: InwardNode; referenceNode?: InwardNode; error?: string } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return { db, error: '节点不存在' };
  if (node.parentId === null) return { db, rootNode: node };

  const withoutTodo = parseTodoPrefix(node.content).rest;
  const cleanTitle = parseHeadingPrefix(withoutTodo).rest.trim();
  if (!cleanTitle) return { db, error: '空节点无法提升为独立页面' };

  const norm = normalizeTitle(cleanTitle);
  const conflict = Object.values(db.nodes).find(
    (n) => !n.deletedAt && n.parentId === null && n.id !== nodeId && n.normalizedTitle === norm,
  );
  if (conflict) {
    return { db, error: `已存在同名页面「${conflict.content}」` };
  }

  const now = Date.now();
  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  const refContent =
    cleanTitle.includes('[') || cleanTitle.includes(']')
      ? `[[${nodeId}]]`
      : `[[${cleanTitle}]]`;

  let referenceNode: InwardNode | undefined;
  const oldParent = nextNodes[node.parentId];
  if (oldParent) {
    const refNode = makeChildNode(oldParent.rootId, oldParent.id, refContent, now);
    nextNodes[refNode.id] = refNode;
    referenceNode = refNode;

    const oldIndex = oldParent.children.indexOf(nodeId);
    let nextParentChildren: string[];
    if (oldIndex >= 0) {
      nextParentChildren = [];
      let inserted = false;
      for (let i = 0; i < oldParent.children.length; i++) {
        if (oldParent.children[i] === nodeId) {
          if (!inserted) {
            nextParentChildren.push(refNode.id);
            inserted = true;
          }
        } else {
          nextParentChildren.push(oldParent.children[i]);
        }
      }
    } else {
      nextParentChildren = [...oldParent.children, refNode.id];
    }

    nextNodes[oldParent.id] = {
      ...oldParent,
      children: nextParentChildren,
      updatedAt: now,
    };
  }

  let promotedChildren = [...node.children];
  if (promotedChildren.length === 0) {
    const firstChild = makeChildNode(nodeId, nodeId, '', now);
    nextNodes[firstChild.id] = firstChild;
    promotedChildren = [firstChild.id];
  }

  const promotedTags = Array.from(new Set([...node.tags, ...extractTags(cleanTitle)]));
  const promoted: InwardNode = {
    ...node,
    parentId: null,
    rootId: nodeId,
    content: cleanTitle,
    normalizedTitle: norm,
    children: promotedChildren,
    collapsed: false,
    refs: mergeRefsWithTags(cleanTitle, promotedTags),
    nodeRefs: extractBlockRefs(cleanTitle),
    tags: promotedTags,
    updatedAt: now,
  };
  nextNodes[nodeId] = promoted;

  for (const cid of promotedChildren) {
    rewriteSubtreeRootId(nextNodes, cid, nodeId, now);
  }

  return {
    db: { ...db, nodes: nextNodes },
    rootNode: nextNodes[nodeId],
    referenceNode,
  };
}

export function createChildNode(
  db: InwardDB,
  parentId: string,
  content = '',
): NodeOperationResult {
  const parent = db.nodes[parentId];
  if (!parent || parent.deletedAt) return { db };

  const now = Date.now();
  const child = makeChildNode(parent.rootId, parentId, content, now);

  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [parentId]: {
          ...parent,
          collapsed: false,
          children: [...parent.children, child.id],
          updatedAt: now,
        },
        [child.id]: child,
      },
    },
    focusNodeId: child.id,
    cursorOffset: content.length,
  };
}

export function getJournalNodes(db: InwardDB): InwardNode[] {
  return Object.values(db.nodes)
    .filter((n) => !n.deletedAt && n.parentId === null && n.isJournal)
    .sort((a, b) => (b.journalDate || '').localeCompare(a.journalDate || ''));
}

export function getNonJournalRootNodes(db: InwardDB): InwardNode[] {
  return Object.values(db.nodes)
    .filter((n) => !n.deletedAt && n.parentId === null && !isJournalNode(n) && !n.isSystem)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getAllActiveRootNodes(db: InwardDB): InwardNode[] {
  return Object.values(db.nodes)
    .filter((n) => !n.deletedAt && n.parentId === null)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function updateNodeContent(
  db: InwardDB,
  nodeId: string,
  content: string,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.content === content) return db;

  const now = Date.now();
  const nextTags = mergeStructuredTags(node.tags, node.content, content);
  const updated: InwardNode = {
    ...node,
    content,
    ...(node.parentId === null && !node.isJournal
      ? { normalizedTitle: normalizeTitle(content) }
      : {}),
    refs: mergeRefsWithTags(content, nextTags),
    nodeRefs: extractBlockRefs(content),
    tags: nextTags,
    updatedAt: now,
  };

  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: updated,
    },
  };
}

function isDescendant(
  db: InwardDB,
  ancestorId: string,
  candidateId: string,
): boolean {
  let cur = db.nodes[candidateId];
  const seen = new Set<string>();
  while (cur && cur.parentId && !seen.has(cur.parentId)) {
    if (cur.parentId === ancestorId) return true;
    seen.add(cur.parentId);
    cur = db.nodes[cur.parentId];
  }
  return false;
}

/**
 * Enter key: split a non-root node at cursorOffset.
 * - If the node has expanded children and cursor is at the end, create a new first child.
 * - Otherwise insert a new sibling right below under node.parentId.
 */
export function splitNode(
  db: InwardDB,
  nodeId: string,
  cursorOffset: number,
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return { db };
  if (node.parentId === null) {
    return createChildNode(db, nodeId);
  }

  const parent = db.nodes[node.parentId];
  if (!parent || parent.deletedAt) return { db };

  const now = Date.now();
  const safeOffset = Math.max(0, Math.min(cursorOffset, node.content.length));
  const before = node.content.slice(0, safeOffset);
  const after = node.content.slice(safeOffset);

  // If node has visible expanded children and cursor is at end, create a new first child
  if (node.children.length > 0 && !node.collapsed && safeOffset === node.content.length) {
    const newChild = makeChildNode(node.rootId, node.id, '', now);
    return {
      db: {
        ...db,
        nodes: {
          ...db.nodes,
          [node.id]: {
            ...node,
            children: [newChild.id, ...node.children],
            updatedAt: now,
          },
          [newChild.id]: newChild,
        },
      },
      focusNodeId: newChild.id,
      cursorOffset: 0,
    };
  }

  const newSibling = makeChildNode(node.rootId, parent.id, after, now);
  const idx = parent.children.indexOf(nodeId);
  const nextSiblings = [...parent.children];
  nextSiblings.splice(idx + 1, 0, newSibling.id);

  const splitTags = mergeStructuredTags(node.tags, node.content, before);
  const updatedNode: InwardNode = {
    ...node,
    content: before,
    refs: mergeRefsWithTags(before, splitTags),
    nodeRefs: extractBlockRefs(before),
    tags: splitTags,
    updatedAt: now,
  };

  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [parent.id]: {
          ...parent,
          children: nextSiblings,
          updatedAt: now,
        },
        [node.id]: updatedNode,
        [newSibling.id]: newSibling,
      },
    },
    focusNodeId: newSibling.id,
    cursorOffset: 0,
  };
}

/**
 * Tab: indent node to become the last child of its immediate previous sibling.
 */
export function indentNode(
  db: InwardDB,
  nodeId: string,
  cursorOffset?: number,
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || !node.parentId) return { db };

  const parent = db.nodes[node.parentId];
  if (!parent || parent.deletedAt) return { db };

  const idx = parent.children.indexOf(nodeId);
  if (idx <= 0) return { db };

  const prevSiblingId = parent.children[idx - 1];
  const prevSibling = db.nodes[prevSiblingId];
  if (!prevSibling || prevSibling.deletedAt) return { db };

  const now = Date.now();
  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [parent.id]: {
          ...parent,
          children: parent.children.filter((id) => id !== nodeId),
          updatedAt: now,
        },
        [prevSiblingId]: {
          ...prevSibling,
          collapsed: false,
          children: [...prevSibling.children, nodeId],
          updatedAt: now,
        },
        [nodeId]: {
          ...node,
          parentId: prevSiblingId,
          updatedAt: now,
        },
      },
    },
    focusNodeId: nodeId,
    cursorOffset: cursorOffset ?? node.content.length,
  };
}

/**
 * Shift+Tab: outdent node to become the next sibling of its current parent.
 * Direct children of a top-level root node or zoomed node cannot outdent.
 * Following siblings under the old parent are adopted as children to preserve document order.
 */
export function outdentNode(
  db: InwardDB,
  nodeId: string,
  zoomRootId?: string | null,
  cursorOffset?: number,
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || !node.parentId) return { db };

  if (zoomRootId && node.parentId === zoomRootId) {
    return { db };
  }

  const parent = db.nodes[node.parentId];
  if (!parent || parent.deletedAt || parent.parentId === null) {
    // Already a direct child of a top-level page root
    return { db };
  }

  const grandParent = db.nodes[parent.parentId];
  if (!grandParent || grandParent.deletedAt) return { db };

  const now = Date.now();
  const nodeIdx = parent.children.indexOf(nodeId);
  if (nodeIdx === -1) return { db };

  const keptParentChildren = parent.children.slice(0, nodeIdx);
  const adoptedFollowingSiblings = parent.children.slice(nodeIdx + 1);

  const parentIdx = grandParent.children.indexOf(parent.id);
  const nextGrandChildren = [...grandParent.children];
  nextGrandChildren.splice(parentIdx + 1, 0, nodeId);

  const nextNodes: Record<string, InwardNode> = {
    ...db.nodes,
    [grandParent.id]: {
      ...grandParent,
      children: nextGrandChildren,
      updatedAt: now,
    },
    [parent.id]: {
      ...parent,
      children: keptParentChildren,
      updatedAt: now,
    },
    [nodeId]: {
      ...node,
      parentId: grandParent.id,
      collapsed: adoptedFollowingSiblings.length > 0 ? false : node.collapsed,
      children: [...node.children, ...adoptedFollowingSiblings],
      updatedAt: now,
    },
  };

  for (const sibId of adoptedFollowingSiblings) {
    const sib = nextNodes[sibId];
    if (sib) {
      nextNodes[sibId] = { ...sib, parentId: nodeId, updatedAt: now };
    }
  }

  return {
    db: { ...db, nodes: nextNodes },
    focusNodeId: nodeId,
    cursorOffset: cursorOffset ?? node.content.length,
  };
}

export function moveNodeUp(
  db: InwardDB,
  nodeId: string,
  cursorOffset?: number,
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || !node.parentId) return { db };
  const parent = db.nodes[node.parentId];
  if (!parent || parent.deletedAt) return { db };

  const idx = parent.children.indexOf(nodeId);
  if (idx <= 0) return { db };

  const nextChildren = [...parent.children];
  [nextChildren[idx - 1], nextChildren[idx]] = [nextChildren[idx], nextChildren[idx - 1]];
  const now = Date.now();

  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [parent.id]: { ...parent, children: nextChildren, updatedAt: now },
      },
    },
    focusNodeId: nodeId,
    cursorOffset: cursorOffset ?? node.content.length,
  };
}

export function moveNodeDown(
  db: InwardDB,
  nodeId: string,
  cursorOffset?: number,
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || !node.parentId) return { db };
  const parent = db.nodes[node.parentId];
  if (!parent || parent.deletedAt) return { db };

  const idx = parent.children.indexOf(nodeId);
  if (idx === -1 || idx >= parent.children.length - 1) return { db };

  const nextChildren = [...parent.children];
  [nextChildren[idx], nextChildren[idx + 1]] = [nextChildren[idx + 1], nextChildren[idx]];
  const now = Date.now();

  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [parent.id]: { ...parent, children: nextChildren, updatedAt: now },
      },
    },
    focusNodeId: nodeId,
    cursorOffset: cursorOffset ?? node.content.length,
  };
}

export function moveNodeToTarget(
  db: InwardDB,
  sourceId: string,
  targetId: string,
  position: 'before' | 'after' | 'inside',
): NodeOperationResult {
  if (sourceId === targetId) return { db };
  const source = db.nodes[sourceId];
  const target = db.nodes[targetId];
  if (!source || source.deletedAt || !source.parentId || !target || target.deletedAt) {
    return { db };
  }
  if (isDescendant(db, sourceId, targetId)) return { db };
  if (position !== 'inside' && target.parentId === null) return { db };

  const oldParent = db.nodes[source.parentId];
  if (!oldParent) return { db };

  const now = Date.now();
  const nextNodes: Record<string, InwardNode> = { ...db.nodes };

  // 1. Detach from old parent
  let nextOldChildren = oldParent.children.filter((id) => id !== sourceId);
  if (
    oldParent.parentId === null &&
    nextOldChildren.length === 0 &&
    source.rootId !== target.rootId
  ) {
    const placeholder = makeChildNode(oldParent.id, oldParent.id, '', now);
    nextNodes[placeholder.id] = placeholder;
    nextOldChildren = [placeholder.id];
  }
  nextNodes[oldParent.id] = {
    ...oldParent,
    children: nextOldChildren,
    updatedAt: now,
  };

  // 2. Attach to new parent
  const newParentId = position === 'inside' ? targetId : target.parentId!;
  const newParent = nextNodes[newParentId];
  if (!newParent) return { db };

  const nextTargetChildren = [...newParent.children.filter((id) => id !== sourceId)];
  if (position === 'inside') {
    nextTargetChildren.push(sourceId);
  } else {
    const tIdx = nextTargetChildren.indexOf(targetId);
    const insertIdx = position === 'before' ? tIdx : tIdx + 1;
    nextTargetChildren.splice(insertIdx === -1 ? nextTargetChildren.length : insertIdx, 0, sourceId);
  }

  nextNodes[newParentId] = {
    ...newParent,
    collapsed: position === 'inside' ? false : newParent.collapsed,
    children: nextTargetChildren,
    updatedAt: now,
  };

  // 3. Update source parentId & subtree rootId if moved across roots
  nextNodes[sourceId] = {
    ...nextNodes[sourceId],
    parentId: newParentId,
    updatedAt: now,
  };
  if (source.rootId !== target.rootId) {
    rewriteSubtreeRootId(nextNodes, sourceId, target.rootId, now);
  }

  return {
    db: { ...db, nodes: nextNodes },
    focusNodeId: sourceId,
    cursorOffset: source.content.length,
  };
}

export function toggleCollapse(db: InwardDB, nodeId: string): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.children.length === 0) return db;
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: { ...node, collapsed: !node.collapsed },
    },
  };
}

export type OrgCycleNodeState = 'folded' | 'children' | 'subtree' | 'noop';
export type OrgCycleGlobalState = 'overview' | 'contents' | 'all' | 'noop';

function isCollapsibleNode(db: InwardDB, node: InwardNode | undefined): boolean {
  if (!node || node.deletedAt) return false;
  if (node.viewConfig) return true;
  return node.children.some((cid) => Boolean(db.nodes[cid] && !db.nodes[cid].deletedAt));
}

/**
 * Emacs org-cycle local 3-state visibility cycle for a single node:
 * FOLDED -> CHILDREN -> SUBTREE -> FOLDED.
 * Collapsible leaves without collapsible children alternate cleanly between FOLDED and SUBTREE.
 */
export function orgCycleNode(
  db: InwardDB,
  nodeId: string,
): { db: InwardDB; state: OrgCycleNodeState } {
  const node = db.nodes[nodeId];
  if (!node || !isCollapsibleNode(db, node)) {
    return { db, state: 'noop' };
  }

  const directChildren = node.children
    .map((cid) => db.nodes[cid])
    .filter((c): c is InwardNode => Boolean(c && !c.deletedAt));
  const collapsibleDirectChildren = directChildren.filter((c) => isCollapsibleNode(db, c));

  const descendants: InwardNode[] = [];
  let hasCollapsedDescendant = false;
  const seen = new Set<string>([nodeId]);
  const walkDescendants = (ids: string[]) => {
    for (const cid of ids) {
      if (seen.has(cid)) continue;
      seen.add(cid);
      const child = db.nodes[cid];
      if (!child || child.deletedAt) continue;
      descendants.push(child);
      if (isCollapsibleNode(db, child) && child.collapsed) {
        hasCollapsedDescendant = true;
      }
      if (child.children.length > 0) {
        walkDescendants(child.children);
      }
    }
  };
  walkDescendants(node.children);

  const nextNodes: Record<string, InwardNode> = { ...db.nodes };

  if (node.collapsed) {
    nextNodes[nodeId] = { ...node, collapsed: false };
    if (collapsibleDirectChildren.length > 0) {
      for (const child of collapsibleDirectChildren) {
        nextNodes[child.id] = { ...child, collapsed: true };
      }
      return { db: { ...db, nodes: nextNodes }, state: 'children' };
    }
    return { db: { ...db, nodes: nextNodes }, state: 'subtree' };
  }

  if (hasCollapsedDescendant) {
    nextNodes[nodeId] = { ...node, collapsed: false };
    for (const desc of descendants) {
      if (desc.collapsed) {
        nextNodes[desc.id] = { ...desc, collapsed: false };
      }
    }
    return { db: { ...db, nodes: nextNodes }, state: 'subtree' };
  }

  nextNodes[nodeId] = { ...node, collapsed: true };
  return { db: { ...db, nodes: nextNodes }, state: 'folded' };
}

/**
 * Emacs org-shifttab global 3-state visibility cycle across the given view roots:
 * OVERVIEW (level-1 folded) -> CONTENTS (level-1 expanded, deeper folded) -> SHOW ALL -> OVERVIEW.
 */
export function orgCycleGlobal(
  db: InwardDB,
  rootIds: string[],
): { db: InwardDB; state: OrgCycleGlobalState } {
  const depth1Collapsible: InwardNode[] = [];
  const deeperCollapsible: InwardNode[] = [];
  const seen = new Set<string>();

  const walk = (id: string, depth: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    const n = db.nodes[id];
    if (!n || n.deletedAt) return;
    if (depth >= 1 && isCollapsibleNode(db, n)) {
      if (depth === 1) depth1Collapsible.push(n);
      else deeperCollapsible.push(n);
    }
    for (const cid of n.children) {
      walk(cid, depth + 1);
    }
  };

  for (const rid of rootIds) {
    walk(rid, 0);
  }

  const allCollapsible = [...depth1Collapsible, ...deeperCollapsible];
  if (allCollapsible.length === 0) {
    return { db, state: 'noop' };
  }

  const allDepth1Folded =
    depth1Collapsible.length > 0 && depth1Collapsible.every((n) => n.collapsed);
  const anyCollapsed = allCollapsible.some((n) => n.collapsed);

  const nextNodes: Record<string, InwardNode> = { ...db.nodes };

  if (allDepth1Folded) {
    if (deeperCollapsible.length > 0) {
      for (const n of depth1Collapsible) {
        if (n.collapsed) nextNodes[n.id] = { ...n, collapsed: false };
      }
      for (const n of deeperCollapsible) {
        if (!n.collapsed) nextNodes[n.id] = { ...n, collapsed: true };
      }
      return { db: { ...db, nodes: nextNodes }, state: 'contents' };
    }
    for (const n of allCollapsible) {
      if (n.collapsed) nextNodes[n.id] = { ...n, collapsed: false };
    }
    return { db: { ...db, nodes: nextNodes }, state: 'all' };
  }

  if (anyCollapsed) {
    for (const n of allCollapsible) {
      if (n.collapsed) nextNodes[n.id] = { ...n, collapsed: false };
    }
    return { db: { ...db, nodes: nextNodes }, state: 'all' };
  }

  const targets = depth1Collapsible.length > 0 ? depth1Collapsible : allCollapsible;
  for (const n of targets) {
    if (!n.collapsed) nextNodes[n.id] = { ...n, collapsed: true };
  }
  return { db: { ...db, nodes: nextNodes }, state: 'overview' };
}

function cascadeTerminalStatusToActiveSubtasks(
  nodes: Record<string, InwardNode>,
  parentId: string,
  terminalStatus: 'DONE' | 'CANCELED',
  now: number,
  seen = new Set<string>(),
): void {
  const parent = nodes[parentId];
  if (!parent) return;
  for (const cid of parent.children) {
    if (seen.has(cid)) continue;
    seen.add(cid);
    const child = nodes[cid];
    if (!child || child.deletedAt) continue;

    const childStatus = parseTodoPrefix(child.content).status;
    if (
      childStatus === 'TODO' ||
      childStatus === 'DOING' ||
      childStatus === 'WAITING' ||
      childStatus === 'SOMEDAY'
    ) {
      const nextContent = setTaskStatusInContent(child.content, terminalStatus);
      const childTags = mergeStructuredTags(child.tags, child.content, nextContent);
      nodes[cid] = {
        ...child,
        content: nextContent,
        refs: mergeRefsWithTags(nextContent, childTags),
        nodeRefs: extractBlockRefs(nextContent),
        tags: childTags,
        ...settleRunningTimer(child, now),
        completedAt: terminalStatus === 'DONE' ? now : null,
        updatedAt: now,
      };
    }

    if (child.children.length > 0) {
      cascadeTerminalStatusToActiveSubtasks(nodes, cid, terminalStatus, now, seen);
    }
  }
}

export function getNodeTrackedMs(
  node: Pick<InwardNode, 'trackedMs' | 'timerStartedAt'> | undefined,
  nowMs = Date.now(),
): number {
  if (!node) return 0;
  const base = Math.max(0, node.trackedMs ?? 0);
  if (typeof node.timerStartedAt === 'number' && node.timerStartedAt > 0) {
    return base + Math.max(0, nowMs - node.timerStartedAt);
  }
  return base;
}

export function formatTrackedDuration(
  ms: number,
  options?: { showSeconds?: boolean },
): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (options?.showSeconds) {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }
  if (totalSec === 0) return '0s';
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin > 0 ? `${h}h ${remMin}m` : `${h}h`;
}

export function formatDurationMarkdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec === 0) return '';
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0) parts.push(`${s}s`);
  return parts.join(' ');
}

export function parseDurationMarkdown(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const mins = Number.parseInt(trimmed, 10);
    return mins > 0 ? mins * 60_000 : null;
  }
  let totalSec = 0;
  let matched = false;
  const regex = /(\d+)\s*(h|m|s)/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(trimmed)) !== null) {
    matched = true;
    const val = Number.parseInt(m[1], 10);
    const unit = m[2].toLowerCase();
    if (unit === 'h') totalSec += val * 3600;
    else if (unit === 'm') totalSec += val * 60;
    else if (unit === 's') totalSec += val;
  }
  if (!matched || totalSec <= 0) return null;
  return totalSec * 1000;
}

function settleRunningTimer(
  node: InwardNode,
  now: number,
): Partial<Pick<InwardNode, 'trackedMs' | 'timerStartedAt' | 'timeLogs'>> {
  if (typeof node.timerStartedAt === 'number' && node.timerStartedAt > 0) {
    const base = Math.max(0, node.trackedMs ?? 0);
    const elapsed = Math.max(0, now - node.timerStartedAt);
    if (elapsed >= 1000) {
      const nextLogs = [...(node.timeLogs ?? []), { start: node.timerStartedAt, end: now }];
      return { trackedMs: base + elapsed, timerStartedAt: null, timeLogs: nextLogs };
    }
    return { trackedMs: base + elapsed, timerStartedAt: null };
  }
  return {};
}

export function getNodeTimeBounds(
  node: Pick<InwardNode, 'timeLogs' | 'timerStartedAt' | 'completedAt'> | undefined,
): { startedAt: number | null; endedAt: number | null } {
  if (!node) return { startedAt: null, endedAt: null };
  let startedAt: number | null = null;
  let endedAt: number | null = null;
  for (const log of node.timeLogs ?? []) {
    if (startedAt === null || log.start < startedAt) startedAt = log.start;
    if (endedAt === null || log.end > endedAt) endedAt = log.end;
  }
  if (typeof node.timerStartedAt === 'number' && node.timerStartedAt > 0) {
    if (startedAt === null || node.timerStartedAt < startedAt) {
      startedAt = node.timerStartedAt;
    }
    // While actively running, there is no finalized end time yet
    endedAt = null;
  } else if (endedAt === null && typeof node.completedAt === 'number') {
    endedAt = node.completedAt;
  }
  return { startedAt, endedAt };
}

export function formatDateTimeShort(
  ts: number,
  referenceYear = new Date().getFullYear(),
  showSeconds = false,
): string {
  const dt = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = dt.getFullYear();
  const m = pad(dt.getMonth() + 1);
  const d = pad(dt.getDate());
  const hh = pad(dt.getHours());
  const mm = pad(dt.getMinutes());
  const timeStr = showSeconds ? `${hh}:${mm}:${pad(dt.getSeconds())}` : `${hh}:${mm}`;
  return y === referenceYear ? `${m}/${d} ${timeStr}` : `${y}/${m}/${d} ${timeStr}`;
}

export function formatTimeLogsMarkdown(logs: TaskTimeLog[]): string {
  const fmt = (ts: number) => {
    const dt = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  };
  return logs.map((l) => `${fmt(l.start)}--${fmt(l.end)}`).join(', ');
}

export function parseTimeLogsMarkdown(raw: string): TaskTimeLog[] {
  const logs: TaskTimeLog[] = [];
  const parts = raw.split(',');
  const re =
    /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})--(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/;
  for (const part of parts) {
    const m = part.trim().match(re);
    if (!m) continue;
    const start = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6]),
    ).getTime();
    const end = new Date(
      Number(m[7]),
      Number(m[8]) - 1,
      Number(m[9]),
      Number(m[10]),
      Number(m[11]),
      Number(m[12]),
    ).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      logs.push({ start, end });
    }
  }
  return logs;
}

export function startNodeTimer(
  db: InwardDB,
  nodeId: string,
  now = Date.now(),
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt) return db;
  if (typeof target.timerStartedAt === 'number' && target.timerStartedAt > 0) {
    return db;
  }

  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  // Single-focus: auto-pause any other currently running task timer
  for (const [id, n] of Object.entries(db.nodes)) {
    if (id !== nodeId && !n.deletedAt && typeof n.timerStartedAt === 'number' && n.timerStartedAt > 0) {
      nextNodes[id] = {
        ...n,
        ...settleRunningTimer(n, now),
        updatedAt: now,
      };
    }
  }

  const currentStatus = parseTodoPrefix(target.content).status;
  const shouldPromoteToDoing =
    currentStatus !== null &&
    currentStatus !== 'DOING' &&
    currentStatus !== 'DONE' &&
    currentStatus !== 'CANCELED';
  const nextContent = shouldPromoteToDoing
    ? setTaskStatusInContent(target.content, 'DOING')
    : target.content;
  const nextTags = shouldPromoteToDoing
    ? mergeStructuredTags(target.tags, target.content, nextContent)
    : target.tags;

  nextNodes[nodeId] = {
    ...target,
    ...(shouldPromoteToDoing
      ? {
          content: nextContent,
          refs: mergeRefsWithTags(nextContent, nextTags),
          nodeRefs: extractBlockRefs(nextContent),
          tags: nextTags,
        }
      : {}),
    trackedMs: Math.max(0, target.trackedMs ?? 0),
    timerStartedAt: now,
    updatedAt: now,
  };
  return { ...db, nodes: nextNodes };
}

export function pauseNodeTimer(
  db: InwardDB,
  nodeId: string,
  now = Date.now(),
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt) return db;
  if (typeof target.timerStartedAt !== 'number' || target.timerStartedAt <= 0) {
    return db;
  }
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...target,
        ...settleRunningTimer(target, now),
        updatedAt: now,
      },
    },
  };
}

export function toggleNodeTimer(
  db: InwardDB,
  nodeId: string,
  now = Date.now(),
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt) return db;
  if (typeof target.timerStartedAt === 'number' && target.timerStartedAt > 0) {
    return pauseNodeTimer(db, nodeId, now);
  }
  return startNodeTimer(db, nodeId, now);
}

export function resetNodeTimer(
  db: InwardDB,
  nodeId: string,
  now = Date.now(),
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt) return db;
  if (
    (target.trackedMs ?? 0) === 0 &&
    !target.timerStartedAt &&
    !(target.timeLogs && target.timeLogs.length > 0)
  ) {
    return db;
  }
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...target,
        trackedMs: 0,
        timerStartedAt: null,
        timeLogs: [],
        updatedAt: now,
      },
    },
  };
}

export function deleteNodeTimeLog(
  db: InwardDB,
  nodeId: string,
  logIndex: number,
  now = Date.now(),
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt || !target.timeLogs) return db;
  if (logIndex < 0 || logIndex >= target.timeLogs.length) return db;
  const removed = target.timeLogs[logIndex];
  const nextLogs = target.timeLogs.filter((_, i) => i !== logIndex);
  const removedMs = Math.max(0, removed.end - removed.start);
  const nextTrackedMs = Math.max(0, (target.trackedMs ?? 0) - removedMs);
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...target,
        timeLogs: nextLogs,
        trackedMs: nextTrackedMs,
        updatedAt: now,
      },
    },
  };
}

export function toggleNodeTodo(db: InwardDB, nodeId: string): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;
  const nextContent = toggleTodoStatus(node.content);
  const nextStatus = parseTodoPrefix(nextContent).status;
  const now = Date.now();
  const nextTags = mergeStructuredTags(node.tags, node.content, nextContent);
  const nextNodes: Record<string, InwardNode> = {
    ...db.nodes,
    [nodeId]: {
      ...node,
      content: nextContent,
      refs: mergeRefsWithTags(nextContent, nextTags),
      nodeRefs: extractBlockRefs(nextContent),
      tags: nextTags,
      ...(nextStatus === 'DONE' ? settleRunningTimer(node, now) : {}),
      completedAt: nextStatus === 'DONE' ? now : null,
      updatedAt: now,
    },
  };
  if (nextStatus === 'DONE') {
    cascadeTerminalStatusToActiveSubtasks(nextNodes, nodeId, 'DONE', now);
  }
  return { ...db, nodes: nextNodes };
}

export function cycleNodeTaskStatus(db: InwardDB, nodeId: string): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;
  const nextContent = cycleGtdStatus(node.content);
  const nextStatus = parseTodoPrefix(nextContent).status;
  const now = Date.now();
  const nextTags = mergeStructuredTags(node.tags, node.content, nextContent);
  const nextNodes: Record<string, InwardNode> = {
    ...db.nodes,
    [nodeId]: {
      ...node,
      content: nextContent,
      refs: mergeRefsWithTags(nextContent, nextTags),
      nodeRefs: extractBlockRefs(nextContent),
      tags: nextTags,
      ...(nextStatus === 'DONE' || nextStatus === 'CANCELED' || nextStatus === null
        ? settleRunningTimer(node, now)
        : {}),
      completedAt: nextStatus === 'DONE' ? now : null,
      updatedAt: now,
    },
  };
  if (nextStatus === 'DONE') {
    cascadeTerminalStatusToActiveSubtasks(nextNodes, nodeId, 'DONE', now);
  }
  return { ...db, nodes: nextNodes };
}

export function setNodeTaskStatus(
  db: InwardDB,
  nodeId: string,
  status: TodoStatus | null,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;
  const nextContent = setTaskStatusInContent(node.content, status);
  const now = Date.now();
  const nextTags = mergeStructuredTags(node.tags, node.content, nextContent);
  const nextNodes: Record<string, InwardNode> = {
    ...db.nodes,
    [nodeId]: {
      ...node,
      content: nextContent,
      refs: mergeRefsWithTags(nextContent, nextTags),
      nodeRefs: extractBlockRefs(nextContent),
      tags: nextTags,
      ...(status === 'DONE' || status === 'CANCELED' || status === null
        ? settleRunningTimer(node, now)
        : {}),
      completedAt: status === 'DONE' ? now : null,
      updatedAt: now,
    },
  };
  if (status === 'DONE' || status === 'CANCELED') {
    cascadeTerminalStatusToActiveSubtasks(nextNodes, nodeId, status, now);
  }
  return { ...db, nodes: nextNodes };
}

export function getSubtaskProgress(
  db: InwardDB,
  nodeId: string,
): { total: number; done: number; noteCount: number } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.children.length === 0) {
    return { total: 0, done: 0, noteCount: 0 };
  }
  let total = 0;
  let done = 0;
  let noteCount = 0;
  const seen = new Set<string>();
  const walk = (ids: string[]) => {
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const n = db.nodes[id];
      if (!n || n.deletedAt) continue;
      const st = parseTodoPrefix(n.content).status;
      if (st && st !== 'CANCELED') {
        total++;
        if (st === 'DONE') done++;
      } else if (!st && n.content.trim()) {
        noteCount++;
      }
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(node.children);
  return { total, done, noteCount };
}

export function updateNodeTaskMeta(
  db: InwardDB,
  nodeId: string,
  meta: {
    scheduled?: string | null;
    deadline?: string | null;
    priority?: TaskPriority | null;
    reminderOffset?: number | null;
  },
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;

  const now = Date.now();
  const currentStatus = parseTodoPrefix(node.content).status;
  let nextContent = node.content;
  if (meta.scheduled && currentStatus !== 'DOING') {
    nextContent = setTaskStatusInContent(node.content, 'DOING');
  } else if (!currentStatus && (meta.deadline || meta.priority)) {
    nextContent = setTaskStatusInContent(node.content, 'TODO');
  }

  let nextScheduled =
    meta.scheduled !== undefined ? meta.scheduled : (node.scheduled ?? null);
  let nextReminderOffset: number | null;
  if (meta.reminderOffset !== undefined) {
    nextReminderOffset = meta.reminderOffset;
    if (!nextScheduled) {
      nextReminderOffset = null;
    } else if (typeof nextReminderOffset === 'number' && !extractTimePart(nextScheduled)) {
      // Explicitly materialize default 09:00 so the reminder time is always visible
      nextScheduled = combineDateAndTime(nextScheduled, '09:00');
    }
  } else if (!nextScheduled || !extractTimePart(nextScheduled)) {
    nextReminderOffset = null;
  } else if (
    extractTimePart(nextScheduled) &&
    !extractTimePart(node.scheduled) &&
    (node.reminderOffset === undefined || node.reminderOffset === null)
  ) {
    nextReminderOffset = 0;
  } else {
    nextReminderOffset = node.reminderOffset ?? null;
  }

  const nextTags = mergeStructuredTags(node.tags, node.content, nextContent);
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...node,
        content: nextContent,
        refs: mergeRefsWithTags(nextContent, nextTags),
        nodeRefs: extractBlockRefs(nextContent),
        tags: nextTags,
        scheduled: nextScheduled,
        deadline: meta.deadline !== undefined ? meta.deadline : node.deadline ?? null,
        priority: meta.priority !== undefined ? meta.priority : node.priority ?? null,
        reminderOffset: nextReminderOffset,
        updatedAt: now,
      },
    },
  };
}

const PRIORITY_WEIGHT: Record<TaskPriority, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

function hasActiveTaskAncestor(db: InwardDB, node: InwardNode): boolean {
  let cur = node.parentId ? db.nodes[node.parentId] : undefined;
  const seen = new Set<string>();
  while (cur && !cur.deletedAt && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.parentId !== null) {
      const st = parseTodoPrefix(cur.content).status;
      if (st && st !== 'DONE' && st !== 'CANCELED') {
        return true;
      }
    }
    cur = cur.parentId ? db.nodes[cur.parentId] : undefined;
  }
  return false;
}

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

  for (const node of Object.values(db.nodes)) {
    if (node.deletedAt || node.parentId === null) continue;
    const { status, rest } = parseTodoPrefix(node.content);
    if (!status) continue;
    const root = db.nodes[node.rootId];
    if (!root || root.deletedAt) continue;

    const isOverdue = Boolean(
      status !== 'DONE' &&
        status !== 'CANCELED' &&
        (isScheduleOverdue(node.scheduled) || isScheduleOverdue(node.deadline)),
    );

    const item: GtdTaskItem = {
      node,
      root,
      status,
      text: rest.trim(),
      isOverdue,
    };

    const nestedUnderActiveTask = hasActiveTaskAncestor(db, node);
    buckets.all.push(item);

    if (status === 'DONE') {
      if (!nestedUnderActiveTask) buckets.done.push(item);
      continue;
    }
    if (status === 'CANCELED') {
      if (!nestedUnderActiveTask) buckets.canceled.push(item);
      continue;
    }

    const schedDate = extractDatePart(node.scheduled);
    const deadDate = extractDatePart(node.deadline);
    const dueTodayOrOverdue = Boolean(
      isOverdue || schedDate === todayStr || deadDate === todayStr,
    );
    const hasFutureSchedule = Boolean(
      (schedDate && schedDate > todayStr) || (deadDate && deadDate > todayStr),
    );

    if (dueTodayOrOverdue) {
      buckets.today.push(item);
    }
    if (hasFutureSchedule && !dueTodayOrOverdue) {
      buckets.scheduled.push(item);
    }

    if (nestedUnderActiveTask) continue;

    if (status === 'DOING') {
      buckets.doing.push(item);
    } else if (status === 'WAITING') {
      buckets.waiting.push(item);
    } else if (status === 'SOMEDAY') {
      buckets.someday.push(item);
    } else if (status === 'TODO' && !node.scheduled && !node.deadline) {
      buckets.inbox.push(item);
    }
  }

  const sortActive = (a: GtdTaskItem, b: GtdTaskItem) => {
    if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
    const pa = a.node.priority ? PRIORITY_WEIGHT[a.node.priority] : 0;
    const pb = b.node.priority ? PRIORITY_WEIGHT[b.node.priority] : 0;
    if (pa !== pb) return pb - pa;
    return b.node.updatedAt - a.node.updatedAt;
  };

  buckets.today.sort(sortActive);
  buckets.doing.sort(sortActive);
  buckets.waiting.sort(sortActive);
  buckets.someday.sort(sortActive);
  buckets.inbox.sort(sortActive);
  buckets.scheduled.sort((a, b) => {
    const da = a.node.scheduled || a.node.deadline || '9999-99-99';
    const dbDate = b.node.scheduled || b.node.deadline || '9999-99-99';
    return da.localeCompare(dbDate) || sortActive(a, b);
  });
  const sortFinished = (a: GtdTaskItem, b: GtdTaskItem) =>
    (b.node.completedAt ?? b.node.updatedAt) -
    (a.node.completedAt ?? a.node.updatedAt);
  buckets.done.sort(sortFinished);
  buckets.canceled.sort(sortFinished);

  return buckets;
}

function collectSubtreeIds(
  db: InwardDB,
  nodeId: string,
  out: string[],
  seen = new Set<string>(),
): void {
  if (seen.has(nodeId)) return;
  const n = db.nodes[nodeId];
  if (!n) return;
  seen.add(nodeId);
  out.push(nodeId);
  for (const cid of n.children) {
    collectSubtreeIds(db, cid, out, seen);
  }
}

function collectDeletedSubtreeIds(
  db: InwardDB,
  nodeId: string,
  deletedAt: number,
  out: string[],
  seen = new Set<string>(),
): void {
  if (seen.has(nodeId)) return;
  const n = db.nodes[nodeId];
  if (!n || n.deletedAt !== deletedAt) return;
  seen.add(nodeId);
  out.push(nodeId);
  for (const cid of n.children) {
    collectDeletedSubtreeIds(db, cid, deletedAt, out, seen);
  }
}

/**
 * Unified soft-delete for any node (top-level Page / Historical Journal / Tag, or child Block).
 * Today's journal root node is protected from deletion.
 */
export function deleteNode(
  db: InwardDB,
  nodeId: string,
  visibleOrder?: string[],
  options?: { todayDate?: string },
): NodeOperationResult & { error?: string } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return { db, error: '节点不存在' };

  const now = Date.now();

  // Case 1: Deleting a top-level root node (Page / Historical Journal / Tag / Custom View)
  if (node.parentId === null) {
    if (node.isSystem) {
      return { db, error: '系统内置视图不可删除' };
    }
    const today = options?.todayDate ?? getTodayDateString();
    if (isJournalNode(node) && node.journalDate === today) {
      return { db, error: '今日日记不可删除' };
    }

    const nextNodes: Record<string, InwardNode> = { ...db.nodes };
    for (const n of Object.values(db.nodes)) {
      if (n.rootId === nodeId && !n.deletedAt) {
        nextNodes[n.id] = { ...n, deletedAt: now, updatedAt: now };
      }
    }
    return { db: { ...db, nodes: nextNodes } };
  }

  // Case 2: Deleting a child node (including the sole/last child of any page or tag page)
  const parent = db.nodes[node.parentId];
  if (!parent || parent.deletedAt) return { db };

  let focusNodeId: string | undefined;
  if (visibleOrder) {
    const pos = visibleOrder.indexOf(nodeId);
    if (pos > 0) focusNodeId = visibleOrder[pos - 1];
    else if (pos === 0 && visibleOrder.length > 1) focusNodeId = visibleOrder[1];
  }

  const isEmptyLeaf = isUntouchedEmptyPlaceholder(node);
  const toDelete: string[] = [];
  collectSubtreeIds(db, nodeId, toDelete);

  const nextNodes: Record<string, InwardNode> = {
    ...db.nodes,
    [parent.id]: {
      ...parent,
      children: parent.children.filter((id) => id !== nodeId),
      updatedAt: now,
    },
  };
  if (isEmptyLeaf) {
    delete nextNodes[nodeId];
  } else {
    for (const id of toDelete) {
      if (nextNodes[id] && !nextNodes[id].deletedAt) {
        nextNodes[id] = { ...nextNodes[id], deletedAt: now, updatedAt: now };
      }
    }
  }

  const prevNode = focusNodeId ? nextNodes[focusNodeId] : undefined;
  return {
    db: { ...db, nodes: nextNodes },
    focusNodeId: prevNode ? focusNodeId : undefined,
    cursorOffset: prevNode ? prevNode.content.length : 0,
  };
}

/**
 * Backspace at cursor 0: merge with previous visible node without polluting Trash.
 */
export function mergeNodeWithPrev(
  db: InwardDB,
  nodeId: string,
  visibleOrder: string[],
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.parentId === null) return { db };

  const idx = visibleOrder.indexOf(nodeId);
  if (idx <= 0) {
    if (node.content === '' && node.children.length === 0) {
      return deleteNode(db, nodeId, visibleOrder);
    }
    return { db };
  }

  const prevId = visibleOrder[idx - 1];
  const prevNode = db.nodes[prevId];
  if (!prevNode || prevNode.deletedAt || prevNode.parentId === null) return { db };
  if (node.children.length > 0) return { db };

  const mergeOffset = prevNode.content.length;
  const mergedContent = prevNode.content + node.content;

  let nextDb = updateNodeContent(db, prevId, mergedContent);
  if (node.tags.length > 0) {
    const updatedPrev = nextDb.nodes[prevId];
    const mergedTags = Array.from(new Set([...updatedPrev.tags, ...node.tags]));
    nextDb = {
      ...nextDb,
      nodes: {
        ...nextDb.nodes,
        [prevId]: {
          ...updatedPrev,
          tags: mergedTags,
          refs: mergeRefsWithTags(updatedPrev.content, mergedTags),
        },
      },
    };
  }
  if (node.content !== '') {
    nextDb = updateNodeContent(nextDb, nodeId, '');
  }
  const del = deleteNode(nextDb, nodeId, visibleOrder);
  return {
    db: del.db,
    focusNodeId: prevId,
    cursorOffset: mergeOffset,
  };
}

export function pruneEmptyPastJournals(
  db: InwardDB,
  todayStr = getTodayDateString(),
  protectedIds?: Set<string>,
): { db: InwardDB; prunedIds: string[] } {
  const backlinkedTitles = new Set<string>();
  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt) continue;
    for (const ref of n.refs) {
      backlinkedTitles.add(ref);
    }
  }

  let nextNodes: Record<string, InwardNode> | null = null;
  const prunedIds: string[] = [];
  const now = Date.now();

  for (const j of Object.values(db.nodes)) {
    if (
      j.deletedAt ||
      j.parentId !== null ||
      !j.isJournal ||
      !j.journalDate ||
      j.journalDate >= todayStr
    ) {
      continue;
    }
    if (
      protectedIds?.has(j.id) ||
      j.favorited ||
      j.viewConfig ||
      j.tags.length > 0 ||
      Object.keys(j.properties || {}).length > 0 ||
      (j.normalizedTitle && backlinkedTitles.has(j.normalizedTitle))
    ) {
      continue;
    }

    const activeKids = j.children
      .map((cid) => db.nodes[cid])
      .filter((c): c is InwardNode => Boolean(c && !c.deletedAt));

    const hasMeaningfulChild = activeKids.some(
      (c) =>
        c.content.trim() !== '' ||
        c.children.length > 0 ||
        c.tags.length > 0 ||
        Boolean(c.viewConfig) ||
        Boolean(c.scheduled) ||
        Boolean(c.deadline) ||
        Boolean(c.priority) ||
        Object.keys(c.properties || {}).length > 0,
    );
    if (hasMeaningfulChild) continue;

    if (!nextNodes) nextNodes = { ...db.nodes };
    for (const child of activeKids) {
      nextNodes[child.id] = {
        ...child,
        deletedAt: now,
        autoPruned: true,
        updatedAt: Math.max(child.updatedAt, now),
      };
    }
    nextNodes[j.id] = {
      ...j,
      children: [],
      deletedAt: now,
      autoPruned: true,
      updatedAt: Math.max(j.updatedAt, now),
    };
    prunedIds.push(j.id);
  }

  if (!nextNodes) {
    return { db, prunedIds: [] };
  }
  return {
    db: { ...db, nodes: nextNodes },
    prunedIds,
  };
}

export function getTrashItems(db: InwardDB): TrashSummary {
  const roots: TrashedNodeItem[] = [];
  const children: TrashedNodeItem[] = [];

  for (const n of Object.values(db.nodes)) {
    if (!n.deletedAt || n.autoPruned) continue;
    if (
      n.id.startsWith('journal_init_') &&
      n.content.trim().length === 0 &&
      n.children.length === 0
    ) {
      continue;
    }

    if (n.parentId === null) {
      let meaningfulChildren = 0;
      for (const child of Object.values(db.nodes)) {
        if (
          child.id !== n.id &&
          child.rootId === n.id &&
          child.deletedAt === n.deletedAt &&
          child.content.trim().length > 0
        ) {
          meaningfulChildren++;
        }
      }
      roots.push({
        node: n,
        ownerRoot: null,
        descendantCount: meaningfulChildren,
        deletedAt: n.deletedAt,
      });
      continue;
    }

    const ownerRoot = db.nodes[n.rootId];
    if (!ownerRoot || ownerRoot.deletedAt) continue;

    const parent = db.nodes[n.parentId];
    if (parent && parent.deletedAt === n.deletedAt) continue;

    const subtreeIds: string[] = [];
    collectDeletedSubtreeIds(db, n.id, n.deletedAt, subtreeIds);
    const hasMeaningful = subtreeIds.some(
      (id) =>
        (db.nodes[id]?.content.trim().length ?? 0) > 0 ||
        Object.keys(db.nodes[id]?.properties || {}).length > 0,
    );
    if (!hasMeaningful) continue;

    children.push({
      node: n,
      ownerRoot,
      descendantCount: Math.max(0, subtreeIds.length - 1),
      deletedAt: n.deletedAt,
    });
  }

  roots.sort((a, b) => b.deletedAt - a.deletedAt);
  children.sort((a, b) => b.deletedAt - a.deletedAt);

  return {
    roots,
    children,
    totalCount: roots.length + children.length,
  };
}

export function restoreNode(
  db: InwardDB,
  nodeId: string,
): { db: InwardDB; restoredNode?: InwardNode; error?: string } {
  const node = db.nodes[nodeId];
  if (!node || !node.deletedAt) return { db, error: '节点不在回收站中' };

  const now = Date.now();
  const deletedAt = node.deletedAt;

  // Case 1: Restore top-level root node
  if (node.parentId === null) {
    if (node.isJournal && node.journalDate) {
      const conflict = Object.values(db.nodes).find(
        (n) =>
          !n.deletedAt &&
          n.parentId === null &&
          n.id !== nodeId &&
          n.isJournal &&
          n.journalDate === node.journalDate,
      );
      if (conflict) {
        return { db, error: `日期 ${node.journalDate} 的日记已存在，无法直接恢复` };
      }
    }

    let restoredTitle = node.content;
    let restoredNorm = node.normalizedTitle ?? normalizeTitle(node.content);
    if (!node.isJournal) {
      const hasConflict = (norm: string) =>
        Object.values(db.nodes).some(
          (n) => !n.deletedAt && n.parentId === null && n.id !== nodeId && n.normalizedTitle === norm,
        );
      if (hasConflict(restoredNorm)) {
        let suffix = 1;
        while (true) {
          const candidate =
            suffix === 1 ? `${node.content} (恢复)` : `${node.content} (恢复 ${suffix})`;
          const candNorm = normalizeTitle(candidate);
          if (!hasConflict(candNorm)) {
            restoredTitle = candidate;
            restoredNorm = candNorm;
            break;
          }
          suffix++;
        }
      }
    }

    const nextNodes: Record<string, InwardNode> = { ...db.nodes };
    for (const n of Object.values(db.nodes)) {
      if (n.rootId === nodeId && n.deletedAt === deletedAt) {
        nextNodes[n.id] = { ...n, deletedAt: null, updatedAt: now };
      }
    }

    let nextRootChildren = node.children.filter(
      (cid) => nextNodes[cid] && !nextNodes[cid].deletedAt,
    );
    if (nextRootChildren.length === 0) {
      const placeholder = makeChildNode(nodeId, nodeId, '', now);
      nextNodes[placeholder.id] = placeholder;
      nextRootChildren = [placeholder.id];
    }

    const restoredRoot: InwardNode = {
      ...nextNodes[nodeId],
      content: restoredTitle,
      normalizedTitle: restoredNorm,
      children: nextRootChildren,
      deletedAt: null,
      updatedAt: now,
    };
    nextNodes[nodeId] = restoredRoot;

    return { db: { ...db, nodes: nextNodes }, restoredNode: restoredRoot };
  }

  // Case 2: Restore child node subtree
  const ownerRoot = db.nodes[node.rootId];
  if (!ownerRoot || ownerRoot.deletedAt) {
    return { db, error: '所属页面也在回收站中，请先恢复页面' };
  }

  const subtreeIds: string[] = [];
  collectDeletedSubtreeIds(db, nodeId, deletedAt, subtreeIds);
  const subtreeSet = new Set(subtreeIds);

  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  for (const id of subtreeIds) {
    const b = nextNodes[id];
    if (!b) continue;
    nextNodes[id] = {
      ...b,
      children: b.children.filter(
        (cid) => subtreeSet.has(cid) || (nextNodes[cid] && !nextNodes[cid].deletedAt),
      ),
      deletedAt: null,
      updatedAt: now,
    };
  }

  const origParent = nextNodes[node.parentId];
  const attachParent =
    origParent && !origParent.deletedAt && origParent.rootId === ownerRoot.id
      ? origParent
      : nextNodes[ownerRoot.id];

  let nextParentChildren = [...attachParent.children];
  // If restoring directly onto ownerRoot that only has 1 untouched empty placeholder, replace it cleanly
  if (attachParent.parentId === null && nextParentChildren.length === 1) {
    const loneId = nextParentChildren[0];
    const lone = nextNodes[loneId];
    if (
      lone &&
      !lone.deletedAt &&
      lone.content === '' &&
      lone.children.length === 0 &&
      Object.keys(lone.properties || {}).length === 0
    ) {
      delete nextNodes[loneId];
      nextParentChildren = [];
    }
  }
  if (!nextParentChildren.includes(nodeId)) {
    nextParentChildren.push(nodeId);
  }

  nextNodes[attachParent.id] = {
    ...attachParent,
    collapsed: false,
    children: nextParentChildren,
    updatedAt: now,
  };
  nextNodes[nodeId] = {
    ...nextNodes[nodeId],
    parentId: attachParent.id,
  };

  return { db: { ...db, nodes: nextNodes }, restoredNode: nextNodes[nodeId] };
}

export function purgeNode(db: InwardDB, nodeId: string): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || !node.deletedAt) return db;

  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  if (node.parentId === null) {
    for (const n of Object.values(db.nodes)) {
      if (n.rootId === nodeId) {
        delete nextNodes[n.id];
      }
    }
    return { ...db, nodes: nextNodes };
  }

  const toPurge: string[] = [];
  const collectAnyDeleted = (id: string, seen = new Set<string>()) => {
    if (seen.has(id)) return;
    const n = nextNodes[id];
    if (!n || !n.deletedAt) return;
    seen.add(id);
    toPurge.push(id);
    for (const cid of n.children) collectAnyDeleted(cid, seen);
  };
  collectAnyDeleted(nodeId);
  for (const id of toPurge) {
    delete nextNodes[id];
  }
  return { ...db, nodes: nextNodes };
}

export function emptyTrash(db: InwardDB): InwardDB {
  const activeRootIds = new Set<string>();
  for (const n of Object.values(db.nodes)) {
    if (!n.deletedAt && n.parentId === null) {
      activeRootIds.add(n.id);
    }
  }
  const nextNodes: Record<string, InwardNode> = {};
  for (const [id, n] of Object.entries(db.nodes)) {
    if (!n.deletedAt && activeRootIds.has(n.rootId)) {
      nextNodes[id] = n;
    }
  }
  return { ...db, nodes: nextNodes };
}

export function getVisibleFlatNodes(
  db: InwardDB,
  childIds: string[],
): string[] {
  const result: string[] = [];
  const walk = (ids: string[]) => {
    for (const id of ids) {
      const n = db.nodes[id];
      if (!n || n.deletedAt) continue;
      result.push(id);
      if (!n.collapsed && n.children.length > 0) {
        walk(n.children);
      }
    }
  };
  walk(childIds);
  return result;
}

/**
 * Returns all ancestors from the owning top-level root down to node's immediate parent.
 */
export function getAncestors(db: InwardDB, nodeId: string): InwardNode[] {
  const ancestors: InwardNode[] = [];
  let current = db.nodes[nodeId];
  const seen = new Set<string>();
  while (current && current.parentId && !seen.has(current.parentId)) {
    seen.add(current.parentId);
    const parent = db.nodes[current.parentId];
    if (!parent || parent.deletedAt) break;
    ancestors.unshift(parent);
    current = parent;
  }
  return ancestors;
}

export function getLinkedReferences(
  db: InwardDB,
  rootId: string,
): LinkedReferenceGroup[] {
  const target = db.nodes[rootId];
  if (!target || target.deletedAt || target.parentId !== null) return [];

  const targetNorm = target.normalizedTitle ?? normalizeTitle(target.content);
  const groups = new Map<string, LinkedReferenceGroup>();

  for (const node of Object.values(db.nodes)) {
    if (node.deletedAt || node.parentId === null) continue;
    if (node.rootId === rootId) continue;
    if (!node.refs.includes(targetNorm)) continue;

    const sourceRoot = db.nodes[node.rootId];
    if (!sourceRoot || sourceRoot.deletedAt) continue;

    let group = groups.get(sourceRoot.id);
    if (!group) {
      group = { sourceRoot, items: [] };
      groups.set(sourceRoot.id, group);
    }
    const allAncestors = getAncestors(db, node.id);
    // Exclude sourceRoot itself from inline block breadcrumbs
    const blockAncestors = allAncestors.filter((a) => a.parentId !== null);
    group.items.push({
      node,
      ancestors: blockAncestors,
    });
  }

  return Array.from(groups.values()).sort(
    (a, b) => b.sourceRoot.updatedAt - a.sourceRoot.updatedAt,
  );
}

export function getNodeReferences(db: InwardDB, targetNodeId: string): InwardNode[] {
  return Object.values(db.nodes).filter(
    (n) =>
      !n.deletedAt &&
      n.id !== targetNodeId &&
      (n.nodeRefs.includes(targetNodeId) || n.content.includes(`[[${targetNodeId}]]`)),
  );
}

export function searchNodesForRef(
  db: InwardDB,
  query: string,
  excludeNodeId?: string,
  limit = 5,
): Array<{ node: InwardNode; root: InwardNode }> {
  const q = query.trim().toLowerCase();
  const matches: Array<{ node: InwardNode; root: InwardNode }> = [];
  const candidates = Object.values(db.nodes)
    .filter(
      (n) =>
        !n.deletedAt &&
        n.parentId !== null &&
        n.id !== excludeNodeId &&
        n.content.trim().length > 0,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);

  for (const node of candidates) {
    if (q && !node.content.toLowerCase().includes(q)) continue;
    const root = db.nodes[node.rootId];
    if (!root || root.deletedAt) continue;
    matches.push({ node, root });
    if (matches.length >= limit) break;
  }
  return matches;
}

export function searchAll(db: InwardDB, query: string): SearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const results: SearchResult[] = [];
  const activeNodes = Object.values(db.nodes).filter((n) => !n.deletedAt);

  for (const node of activeNodes) {
    if (node.parentId === null) {
      const norm = node.normalizedTitle ?? normalizeTitle(node.content);
      if (norm.includes(q)) {
        results.push({
          kind: 'root',
          root: node,
          node,
          snippet: getNodeDisplayTitle(node),
        });
      }
    }
  }

  for (const node of activeNodes) {
    if (node.parentId === null || !node.content.trim()) continue;
    if (node.content.toLowerCase().includes(q)) {
      const root = db.nodes[node.rootId];
      if (!root || root.deletedAt) continue;
      results.push({
        kind: 'node',
        root,
        node,
        snippet: node.content.slice(0, 120),
      });
    }
  }

  return results.slice(0, 30);
}

/**
 * Filter a list of candidate block IDs down to minimal, non-overlapping active non-root subtree roots.
 * When all selected blocks share a parent, their order follows the parent's `children` order.
 */
export function normalizeSelectedBlockIds(
  db: InwardDB,
  nodeIds: string[],
): string[] {
  const uniqueActive: string[] = [];
  const seen = new Set<string>();
  for (const id of nodeIds) {
    if (seen.has(id)) continue;
    const node = db.nodes[id];
    if (!node || node.deletedAt || node.parentId === null) continue;
    seen.add(id);
    uniqueActive.push(id);
  }
  if (uniqueActive.length <= 1) return uniqueActive;

  const idSet = new Set(uniqueActive);
  const minimal = uniqueActive.filter((id) => {
    let cur = db.nodes[id]?.parentId ?? null;
    const visited = new Set<string>();
    while (cur && !visited.has(cur)) {
      if (idSet.has(cur)) return false;
      visited.add(cur);
      cur = db.nodes[cur]?.parentId ?? null;
    }
    return true;
  });

  if (minimal.length <= 1) return minimal;

  const firstParentId = db.nodes[minimal[0]]?.parentId;
  if (
    firstParentId &&
    minimal.every((id) => db.nodes[id]?.parentId === firstParentId)
  ) {
    const parent = db.nodes[firstParentId];
    if (parent) {
      const minimalSet = new Set(minimal);
      return parent.children.filter((cid) => minimalSet.has(cid));
    }
  }

  return minimal;
}

/**
 * Progressive Ctrl+A upward outliner selection:
 * 1) No block selected -> current anchor block (or all children of scopeRootId if none/root)
 * 2) Subset of siblings -> all active siblings under the same parent
 * 3) All siblings under a non-scope parent -> step up to that parent block
 * 4) All direct children of scopeRootId -> stay at ceiling
 */
export function expandSelectionUpward(
  db: InwardDB,
  currentSelectedIds: string[],
  anchorBlockId: string | null,
  scopeRootId: string | null,
): string[] {
  const getActiveChildren = (parentId: string | null): string[] => {
    if (!parentId) return [];
    const parent = db.nodes[parentId];
    if (!parent || parent.deletedAt) return [];
    return parent.children.filter((cid) => {
      const c = db.nodes[cid];
      return Boolean(c && !c.deletedAt);
    });
  };

  let resolvedScopeId: string | null =
    scopeRootId && db.nodes[scopeRootId] && !db.nodes[scopeRootId].deletedAt
      ? scopeRootId
      : null;

  if (!resolvedScopeId && anchorBlockId) {
    const anchor = db.nodes[anchorBlockId];
    if (anchor && !anchor.deletedAt) {
      resolvedScopeId = anchor.rootId;
    }
  }

  const normalized = normalizeSelectedBlockIds(db, currentSelectedIds);

  if (!resolvedScopeId && normalized.length > 0) {
    resolvedScopeId = db.nodes[normalized[0]]?.rootId ?? null;
  }

  if (normalized.length === 0) {
    if (anchorBlockId) {
      const anchor = db.nodes[anchorBlockId];
      if (
        anchor &&
        !anchor.deletedAt &&
        anchor.parentId !== null &&
        anchorBlockId !== resolvedScopeId
      ) {
        return [anchorBlockId];
      }
    }
    return getActiveChildren(resolvedScopeId);
  }

  const firstParentId = db.nodes[normalized[0]]?.parentId ?? null;
  if (
    firstParentId &&
    normalized.every((id) => db.nodes[id]?.parentId === firstParentId)
  ) {
    const activeSiblings = getActiveChildren(firstParentId);
    if (normalized.length < activeSiblings.length) {
      return activeSiblings;
    }
    const parent = db.nodes[firstParentId];
    if (
      !parent ||
      parent.deletedAt ||
      firstParentId === resolvedScopeId ||
      parent.parentId === null
    ) {
      return activeSiblings;
    }
    return [firstParentId];
  }

  return getActiveChildren(resolvedScopeId);
}

/**
 * Atomically soft-delete one or more selected child subtrees (single timestamp, single undo step).
 * Preserves non-view root pages with an empty placeholder child when all their children are deleted.
 */
export function deleteNodes(
  db: InwardDB,
  nodeIds: string[],
  visibleOrder?: string[],
): NodeOperationResult & { deletedCount: number } {
  const normalized = normalizeSelectedBlockIds(db, nodeIds);
  if (normalized.length === 0) return { db, deletedCount: 0 };

  if (normalized.length === 1) {
    const res = deleteNode(db, normalized[0], visibleOrder);
    return {
      db: res.db,
      focusNodeId: res.focusNodeId,
      cursorOffset: res.cursorOffset,
      deletedCount: res.db === db ? 0 : 1,
    };
  }

  const now = Date.now();
  const toDelete: string[] = [];
  for (const id of normalized) {
    collectSubtreeIds(db, id, toDelete);
  }
  const toDeleteSet = new Set(toDelete);

  let focusNodeId: string | undefined;
  if (visibleOrder && visibleOrder.length > 0) {
    const positions = normalized
      .map((id) => visibleOrder.indexOf(id))
      .filter((p) => p >= 0);
    if (positions.length > 0) {
      const firstPos = Math.min(...positions);
      for (let i = firstPos - 1; i >= 0; i--) {
        if (!toDeleteSet.has(visibleOrder[i])) {
          focusNodeId = visibleOrder[i];
          break;
        }
      }
      if (!focusNodeId) {
        for (let i = firstPos + 1; i < visibleOrder.length; i++) {
          if (!toDeleteSet.has(visibleOrder[i])) {
            focusNodeId = visibleOrder[i];
            break;
          }
        }
      }
    }
  }

  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  const affectedParentIds = new Set<string>();
  const removedRootSet = new Set(normalized);

  for (const id of normalized) {
    const node = nextNodes[id];
    if (node?.parentId) {
      affectedParentIds.add(node.parentId);
    }
  }

  for (const parentId of affectedParentIds) {
    const parent = nextNodes[parentId];
    if (!parent || parent.deletedAt) continue;
    const remaining = parent.children.filter((cid) => !removedRootSet.has(cid));

    nextNodes[parentId] = {
      ...parent,
      children: remaining,
      updatedAt: now,
    };
  }

  for (const id of toDelete) {
    const n = nextNodes[id];
    if (!n || n.deletedAt) continue;
    if (removedRootSet.has(id) && isUntouchedEmptyPlaceholder(n)) {
      delete nextNodes[id];
    } else {
      nextNodes[id] = { ...n, deletedAt: now, updatedAt: now };
    }
  }

  if (!focusNodeId) {
    for (const parentId of affectedParentIds) {
      const p = nextNodes[parentId];
      if (p && !p.deletedAt && p.parentId !== null) {
        focusNodeId = p.id;
        break;
      }
    }
  }

  const focusNode = focusNodeId ? nextNodes[focusNodeId] : undefined;
  return {
    db: { ...db, nodes: nextNodes },
    focusNodeId,
    cursorOffset: focusNode ? focusNode.content.length : 0,
    deletedCount: normalized.length,
  };
}

/**
 * Serialize one or more selected block subtrees into a lossless clipboard payload
 * preserving hierarchy, tags, properties, task metadata, and embedded view configs.
 */
export function serializeNodesToPayload(
  db: InwardDB,
  nodeIds: string[],
): InwardClipboardPayload {
  const normalized = normalizeSelectedBlockIds(db, nodeIds);
  const usedPropDefs: Record<string, PropertyDef> = {};

  const walk = (id: string, seen = new Set<string>()): SerializedNodeSubtree | null => {
    if (seen.has(id)) return null;
    const node = db.nodes[id];
    if (!node || node.deletedAt) return null;
    seen.add(id);

    const props: Record<string, PropertyValue> = {};
    for (const [propId, val] of Object.entries(node.properties || {})) {
      if (val === null || val === undefined) continue;
      props[propId] = Array.isArray(val) ? [...val] : val;
      const def = db.propertyDefs[propId];
      if (def) {
        usedPropDefs[propId] = {
          ...def,
          ...(def.options ? { options: def.options.map((o) => ({ ...o })) } : {}),
        };
      }
    }

    const children: SerializedNodeSubtree[] = [];
    for (const cid of node.children) {
      const childSubtree = walk(cid, seen);
      if (childSubtree) children.push(childSubtree);
    }

    return {
      content: node.content,
      ...(node.collapsed ? { collapsed: true } : {}),
      ...(node.tags.length > 0 ? { tags: [...node.tags] } : {}),
      ...(node.scheduled ? { scheduled: node.scheduled } : {}),
      ...(node.deadline ? { deadline: node.deadline } : {}),
      ...(node.priority ? { priority: node.priority } : {}),
      ...(typeof node.reminderOffset === 'number' ? { reminderOffset: node.reminderOffset } : {}),
      ...(getNodeTrackedMs(node) > 0 ? { trackedMs: getNodeTrackedMs(node) } : {}),
      ...(node.timeLogs && node.timeLogs.length > 0
        ? { timeLogs: node.timeLogs.map((l) => ({ ...l })) }
        : {}),
      ...(Object.keys(props).length > 0 ? { properties: props } : {}),
      ...(node.viewConfig
        ? { viewConfig: JSON.parse(JSON.stringify(node.viewConfig)) }
        : {}),
      children,
    };
  };

  const nodes: SerializedNodeSubtree[] = [];
  for (const id of normalized) {
    const sub = walk(id);
    if (sub) nodes.push(sub);
  }

  return {
    format: 'inward-nodes-v1',
    nodes,
    ...(Object.keys(usedPropDefs).length > 0 ? { propertyDefs: usedPropDefs } : {}),
  };
}

function isUntouchedEmptyPlaceholder(node: InwardNode | undefined): boolean {
  if (!node || node.deletedAt) return false;
  return (
    node.content === '' &&
    node.children.length === 0 &&
    node.tags.length === 0 &&
    !node.scheduled &&
    !node.deadline &&
    !node.priority &&
    !node.viewConfig &&
    Object.keys(node.properties || {}).length === 0
  );
}

/**
 * Insert serialized node subtrees into a parent node at `insertIndex` (or replace `replaceIds` in-place).
 * Generates fresh IDs for every inserted node and lifts any inline `#tag` tokens into `node.tags`.
 */
export function insertNodeSubtrees(
  db: InwardDB,
  options: {
    parentId?: string;
    insertIndex?: number;
    replaceIds?: string[];
    subtrees: SerializedNodeSubtree[];
    propertyDefs?: Record<string, PropertyDef>;
    idGenerator?: () => string;
  },
): NodeOperationResult & { insertedIds: string[] } {
  const { subtrees } = options;
  if (!subtrees || subtrees.length === 0) {
    return { db, insertedIds: [] };
  }

  const idGen = options.idGenerator ?? createId;
  const now = Date.now();
  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  const nextPropertyDefs: Record<string, PropertyDef> = { ...db.propertyDefs };

  // Reconcile any property definitions referenced in the clipboard payload
  const propIdMap = new Map<string, string>();
  if (options.propertyDefs) {
    for (const [origId, def] of Object.entries(options.propertyDefs)) {
      if (nextPropertyDefs[origId]) {
        propIdMap.set(origId, origId);
        continue;
      }
      const normName = def.name.trim().toLowerCase();
      const existingByName = Object.values(nextPropertyDefs).find(
        (d) => d.name.trim().toLowerCase() === normName,
      );
      if (existingByName) {
        propIdMap.set(origId, existingByName.id);
      } else {
        const newPropId = idGen();
        nextPropertyDefs[newPropId] = {
          ...def,
          id: newPropId,
          createdAt: now,
          ...(def.options ? { options: def.options.map((o) => ({ ...o })) } : {}),
        };
        propIdMap.set(origId, newPropId);
      }
    }
  }

  const normalizedReplaceIds = options.replaceIds
    ? normalizeSelectedBlockIds(db, options.replaceIds)
    : [];

  let targetParentId = options.parentId ?? null;
  let targetInsertIndex = options.insertIndex;

  if (normalizedReplaceIds.length > 0) {
    const firstReplaced = nextNodes[normalizedReplaceIds[0]];
    if (!firstReplaced || !firstReplaced.parentId) {
      return { db, insertedIds: [] };
    }
    targetParentId = firstReplaced.parentId;
    const firstParent = nextNodes[targetParentId];
    if (!firstParent || firstParent.deletedAt) {
      return { db, insertedIds: [] };
    }

    const replaceSet = new Set(normalizedReplaceIds);
    const firstIdx = firstParent.children.indexOf(normalizedReplaceIds[0]);
    targetInsertIndex = firstIdx >= 0 ? firstIdx : firstParent.children.length;

    // Remove replaced nodes from their parents and soft-delete (or drop empty placeholders)
    const affectedParents = new Set<string>();
    for (const rid of normalizedReplaceIds) {
      const rn = nextNodes[rid];
      if (rn?.parentId) affectedParents.add(rn.parentId);
    }
    for (const pid of affectedParents) {
      const p = nextNodes[pid];
      if (!p) continue;
      nextNodes[pid] = {
        ...p,
        children: p.children.filter((cid) => !replaceSet.has(cid)),
        updatedAt: now,
      };
    }

    for (const rid of normalizedReplaceIds) {
      const rn = nextNodes[rid];
      if (!rn) continue;
      if (isUntouchedEmptyPlaceholder(rn)) {
        delete nextNodes[rid];
      } else {
        const subtreeIds: string[] = [];
        collectSubtreeIds(db, rid, subtreeIds);
        for (const sid of subtreeIds) {
          const sn = nextNodes[sid];
          if (sn && !sn.deletedAt) {
            nextNodes[sid] = { ...sn, deletedAt: now, updatedAt: now };
          }
        }
      }
    }
  }

  if (!targetParentId) return { db, insertedIds: [] };
  const targetParent = nextNodes[targetParentId];
  if (!targetParent || targetParent.deletedAt) return { db, insertedIds: [] };

  const targetRootId =
    targetParent.parentId === null ? targetParent.id : targetParent.rootId;

  // When appending to a root page that only has a single untouched empty placeholder, replace it cleanly
  let baseChildren = [...targetParent.children];
  if (
    normalizedReplaceIds.length === 0 &&
    targetInsertIndex === undefined &&
    targetParent.parentId === null &&
    baseChildren.length === 1 &&
    isUntouchedEmptyPlaceholder(nextNodes[baseChildren[0]])
  ) {
    delete nextNodes[baseChildren[0]];
    baseChildren = [];
  }

  const buildNode = (
    sub: SerializedNodeSubtree,
    parentId: string,
  ): string => {
    const id = idGen();
    const { cleaned, tags: inlineTags } = stripInlineTagsFromContent(sub.content);
    const mergedTags = Array.from(
      new Set([
        ...(sub.tags ?? []).map((t) => normalizeTitle(t)).filter(Boolean),
        ...inlineTags,
      ]),
    );
    const mappedProps: Record<string, PropertyValue> = {};
    if (sub.properties) {
      for (const [origPropId, val] of Object.entries(sub.properties)) {
        const resolvedId = propIdMap.get(origPropId) ?? origPropId;
        if (!nextPropertyDefs[resolvedId]) continue;
        mappedProps[resolvedId] = Array.isArray(val) ? [...val] : val;
      }
    }

    const childIds = (sub.children ?? []).map((child) => buildNode(child, id));
    const node: InwardNode = {
      id,
      parentId,
      rootId: targetRootId,
      children: childIds,
      content: cleaned,
      collapsed: Boolean(sub.collapsed),
      refs: mergeRefsWithTags(cleaned, mergedTags),
      nodeRefs: extractBlockRefs(cleaned),
      tags: mergedTags,
      properties: mappedProps,
      ...(sub.scheduled ? { scheduled: sub.scheduled } : {}),
      ...(sub.deadline ? { deadline: sub.deadline } : {}),
      ...(sub.priority ? { priority: sub.priority } : {}),
      ...(typeof sub.reminderOffset === 'number' ? { reminderOffset: sub.reminderOffset } : {}),
      ...(typeof sub.trackedMs === 'number' && sub.trackedMs > 0 ? { trackedMs: sub.trackedMs } : {}),
      ...(sub.timeLogs && sub.timeLogs.length > 0
        ? { timeLogs: sub.timeLogs.map((l) => ({ ...l })) }
        : {}),
      ...(sub.viewConfig
        ? { viewConfig: JSON.parse(JSON.stringify(sub.viewConfig)) }
        : {}),
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    nextNodes[id] = node;
    return id;
  };

  const insertedIds = subtrees.map((sub) => buildNode(sub, targetParentId));
  const clampedIdx =
    targetInsertIndex === undefined
      ? baseChildren.length
      : Math.max(0, Math.min(targetInsertIndex, baseChildren.length));
  baseChildren.splice(clampedIdx, 0, ...insertedIds);

  nextNodes[targetParentId] = {
    ...targetParent,
    collapsed: false,
    children: baseChildren,
    updatedAt: now,
  };

  const lastInsertedId = insertedIds[insertedIds.length - 1];
  const lastInserted = lastInsertedId ? nextNodes[lastInsertedId] : undefined;

  return {
    db: {
      ...db,
      nodes: nextNodes,
      propertyDefs: nextPropertyDefs,
    },
    insertedIds,
    focusNodeId: lastInsertedId,
    cursorOffset: lastInserted ? lastInserted.content.length : 0,
  };
}
