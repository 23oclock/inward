import type { InwardDB, InwardNode, NodeOperationResult } from '../../types.ts';
import {
  extractBlockRefs,
  extractPageRefs,
  extractTags,
  normalizeTitle,
  parseHeadingPrefix,
  parseTodoPrefix,
  splitWikiLinkTarget,
  stripInlineTagsFromContent,
} from '../../parser.ts';
import { resolveCtx, type PureCtx } from '../../fp.ts';
import {
  escapeRegExp,
  mergeRefsWithTags,
  mergeStructuredTags,
  rewriteSubtreeRootId,
} from '../internal.ts';
import { findRootNodeByTitle, isJournalNode, makeChildNode } from './predicates.ts';

/**
 * Lift any inline `#tag` tokens out of a child node's content into `node.tags`
 * so editing the node stays free of inline `#tag` syntax noise.
 */
export function liftNodeInlineTags(
  db: InwardDB,
  nodeId: string,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.parentId === null) return db;
  const { cleaned, tags: inlineTags } = stripInlineTagsFromContent(node.content);
  if (inlineTags.length === 0 && cleaned === node.content) return db;
  const nextTags = Array.from(new Set([...node.tags, ...inlineTags]));
  const nextRefs = mergeRefsWithTags(cleaned, nextTags);
  const { now } = resolveCtx(ctx);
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
        updatedAt: now,
      },
    },
  };
}

export function toggleNodeFavorite(
  db: InwardDB,
  nodeId: string,
  forceValue?: boolean,
  ctx?: Partial<PureCtx>,
): { db: InwardDB; favorited: boolean } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return { db, favorited: false };
  const nextFav = forceValue !== undefined ? forceValue : !Boolean(node.favorited);
  const { now } = resolveCtx(ctx);
  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [nodeId]: {
          ...node,
          favorited: nextFav,
          updatedAt: now,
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
  ctx?: Partial<PureCtx>,
): { db: InwardDB; fullWidth: boolean } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return { db, fullWidth: false };
  const nextWide = forceValue !== undefined ? forceValue : !Boolean(node.fullWidth);
  const { now } = resolveCtx(ctx);
  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [nodeId]: {
          ...node,
          fullWidth: nextWide,
          updatedAt: now,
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
  ctx?: Partial<PureCtx>,
): { db: InwardDB; node: InwardNode } {
  const trimmed = title.trim();
  const existing = findRootNodeByTitle(db, trimmed);
  if (existing) {
    return { db, node: existing };
  }

  const resolved = resolveCtx(ctx);
  const ts = options?.initialTimestamp ?? resolved.now;
  const rootId =
    options?.id && !db.nodes[options.id] ? options.id : resolved.nextId();
  const firstChildId =
    options?.firstChildId && !db.nodes[options.firstChildId]
      ? options.firstChildId
      : resolved.nextId();
  const firstChild = makeChildNode(rootId, rootId, '', ts, firstChildId, resolved);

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
  dateStr?: string,
  ctx?: Partial<PureCtx>,
): { db: InwardDB; node: InwardNode } {
  const resolved = resolveCtx(ctx);
  const targetDate = dateStr ?? resolved.today;
  const existing = Object.values(db.nodes).find(
    (n) => !n.deletedAt && n.parentId === null && n.isJournal && n.journalDate === targetDate,
  );
  if (existing) return { db, node: existing };

  // Deterministic IDs & low initial timestamp prevent duplicate journals or empty placeholders overwriting real edits
  return ensureRootNode(
    db,
    targetDate,
    {
      isJournal: true,
      journalDate: targetDate,
      id: `journal_${targetDate}`,
      firstChildId: `journal_init_${targetDate}`,
      initialTimestamp: 1,
    },
    resolved,
  );
}

/**
 * Rename a top-level page/tag node and automatically rewrite all [[Old Title]],
 * [[Old Title|Alias]], and #OldTitle references across all active nodes.
 */
export function renameRootNode(
  db: InwardDB,
  rootId: string,
  newTitle: string,
  ctx?: Partial<PureCtx>,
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

  const { now } = resolveCtx(ctx);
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

/**
 * Promote any child node (with its subtree and properties) into a standalone top-level root node (Page),
 * leaving a page reference (`[[PageTitle]]`) at its original position in the parent's children.
 */
export function promoteNodeToRoot(
  db: InwardDB,
  nodeId: string,
  ctx?: Partial<PureCtx>,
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

  const resolved = resolveCtx(ctx);
  const now = resolved.now;
  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  const refContent =
    cleanTitle.includes('[') || cleanTitle.includes(']')
      ? `[[${nodeId}]]`
      : `[[${cleanTitle}]]`;

  let referenceNode: InwardNode | undefined;
  const oldParent = nextNodes[node.parentId];
  if (oldParent) {
    const refNode = makeChildNode(oldParent.rootId, oldParent.id, refContent, now, undefined, resolved);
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
    const firstChild = makeChildNode(nodeId, nodeId, '', now, undefined, resolved);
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
  ctx?: Partial<PureCtx>,
): NodeOperationResult {
  const parent = db.nodes[parentId];
  if (!parent || parent.deletedAt) return { db };

  const resolved = resolveCtx(ctx);
  const now = resolved.now;
  const child = makeChildNode(parent.rootId, parentId, content, now, undefined, resolved);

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
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.content === content) return db;

  const { now } = resolveCtx(ctx);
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
    fieldUpdatedAt: {
      ...(node.fieldUpdatedAt ?? {}),
      content: now,
    },
  };

  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: updated,
    },
  };
}
