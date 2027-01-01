import type {
  InwardClipboardPayload,
  InwardDB,
  InwardNode,
  NodeOperationResult,
  PropertyDef,
  PropertyValue,
  SerializedNodeSubtree,
  TrashSummary,
  TrashedNodeItem,
} from '../../types.ts';
import {
  extractBlockRefs,
  normalizeTitle,
  stripInlineTagsFromContent,
} from '../../parser.ts';
import { resolveCtx, type PureCtx } from '../../fp.ts';
import {
  collectDeletedSubtreeIds,
  collectSubtreeIds,
  isUntouchedEmptyPlaceholder,
  mergeRefsWithTags,
} from '../internal.ts';
import { isJournalNode, makeChildNode } from '../node/predicates.ts';
import { updateNodeContent } from '../node/root.ts';
import { normalizeSelectedBlockIds } from '../tree/outline.ts';
import { getNodeTrackedMs } from '../task/timer.ts';

/**
 * Unified soft-delete for any node (top-level Page / Historical Journal / Tag, or child Block).
 * Today's journal root node is protected from deletion.
 */
export function deleteNode(
  db: InwardDB,
  nodeId: string,
  visibleOrder?: string[],
  options?: { todayDate?: string },
  ctx?: Partial<PureCtx>,
): NodeOperationResult & { error?: string } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return { db, error: '节点不存在' };

  const resolved = resolveCtx(ctx);
  const now = resolved.now;

  // Case 1: Deleting a top-level root node (Page / Historical Journal / Tag / Custom View)
  if (node.parentId === null) {
    if (node.isSystem) {
      return { db, error: '系统内置视图不可删除' };
    }
    const today = options?.todayDate ?? resolved.today;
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
  ctx?: Partial<PureCtx>,
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.parentId === null) return { db };

  const idx = visibleOrder.indexOf(nodeId);
  if (idx <= 0) {
    if (node.content === '' && node.children.length === 0) {
      return deleteNode(db, nodeId, visibleOrder, undefined, ctx);
    }
    return { db };
  }

  const prevId = visibleOrder[idx - 1];
  const prevNode = db.nodes[prevId];
  if (!prevNode || prevNode.deletedAt || prevNode.parentId === null) return { db };
  if (node.children.length > 0) return { db };

  const mergeOffset = prevNode.content.length;
  const mergedContent = prevNode.content + node.content;

  let nextDb = updateNodeContent(db, prevId, mergedContent, ctx);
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
    nextDb = updateNodeContent(nextDb, nodeId, '', ctx);
  }
  const del = deleteNode(nextDb, nodeId, visibleOrder, undefined, ctx);
  return {
    db: del.db,
    focusNodeId: prevId,
    cursorOffset: mergeOffset,
  };
}

export function pruneEmptyPastJournals(
  db: InwardDB,
  todayStr?: string,
  protectedIds?: Set<string>,
  ctx?: Partial<PureCtx>,
): { db: InwardDB; prunedIds: string[] } {
  const resolved = resolveCtx(ctx);
  const targetToday = todayStr ?? resolved.today;
  const backlinkedTitles = new Set<string>();
  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt) continue;
    for (const ref of n.refs) {
      backlinkedTitles.add(ref);
    }
  }

  let nextNodes: Record<string, InwardNode> | null = null;
  const prunedIds: string[] = [];
  const now = resolved.now;

  for (const j of Object.values(db.nodes)) {
    if (
      j.deletedAt ||
      j.parentId !== null ||
      !j.isJournal ||
      !j.journalDate ||
      j.journalDate >= targetToday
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
  ctx?: Partial<PureCtx>,
): { db: InwardDB; restoredNode?: InwardNode; error?: string } {
  const node = db.nodes[nodeId];
  if (!node || !node.deletedAt) return { db, error: '节点不在回收站中' };

  const resolved = resolveCtx(ctx);
  const now = resolved.now;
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
      const placeholder = makeChildNode(nodeId, nodeId, '', now, undefined, resolved);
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

/**
 * Atomically soft-delete one or more selected child subtrees (single timestamp, single undo step).
 * Preserves non-view root pages with an empty placeholder child when all their children are deleted.
 */
export function deleteNodes(
  db: InwardDB,
  nodeIds: string[],
  visibleOrder?: string[],
  ctx?: Partial<PureCtx>,
): NodeOperationResult & { deletedCount: number } {
  const normalized = normalizeSelectedBlockIds(db, nodeIds);
  if (normalized.length === 0) return { db, deletedCount: 0 };

  if (normalized.length === 1) {
    const res = deleteNode(db, normalized[0], visibleOrder, undefined, ctx);
    return {
      db: res.db,
      focusNodeId: res.focusNodeId,
      cursorOffset: res.cursorOffset,
      deletedCount: res.db === db ? 0 : 1,
    };
  }

  const { now } = resolveCtx(ctx);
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
  ctx?: Partial<PureCtx>,
): InwardClipboardPayload {
  const { now } = resolveCtx(ctx);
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

    const trackedMs = getNodeTrackedMs(node, now);
    return {
      content: node.content,
      ...(node.collapsed ? { collapsed: true } : {}),
      ...(node.tags.length > 0 ? { tags: [...node.tags] } : {}),
      ...(node.scheduled ? { scheduled: node.scheduled } : {}),
      ...(node.deadline ? { deadline: node.deadline } : {}),
      ...(node.priority ? { priority: node.priority } : {}),
      ...(typeof node.reminderOffset === 'number' ? { reminderOffset: node.reminderOffset } : {}),
      ...(trackedMs > 0 ? { trackedMs } : {}),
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
  ctx?: Partial<PureCtx>,
): NodeOperationResult & { insertedIds: string[] } {
  const { subtrees } = options;
  if (!subtrees || subtrees.length === 0) {
    return { db, insertedIds: [] };
  }

  const resolved = resolveCtx(ctx);
  const idGen = options.idGenerator ?? resolved.nextId;
  const now = resolved.now;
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
