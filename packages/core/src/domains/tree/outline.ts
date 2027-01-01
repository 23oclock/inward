import type { InwardDB, InwardNode, NodeOperationResult } from '../../types.ts';
import { extractBlockRefs } from '../../parser.ts';
import { resolveCtx, type PureCtx } from '../../fp.ts';
import {
  isDescendant,
  mergeRefsWithTags,
  mergeStructuredTags,
  rewriteSubtreeRootId,
} from '../internal.ts';
import { makeChildNode } from '../node/predicates.ts';
import { createChildNode } from '../node/root.ts';

/**
 * Enter key: split a non-root node at cursorOffset.
 * - If the node has expanded children and cursor is at the end, create a new first child.
 * - Otherwise insert a new sibling right below under node.parentId.
 */
export function splitNode(
  db: InwardDB,
  nodeId: string,
  cursorOffset: number,
  ctx?: Partial<PureCtx>,
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return { db };
  if (node.parentId === null) {
    return createChildNode(db, nodeId, '', ctx);
  }

  const parent = db.nodes[node.parentId];
  if (!parent || parent.deletedAt) return { db };

  const resolved = resolveCtx(ctx);
  const now = resolved.now;
  const safeOffset = Math.max(0, Math.min(cursorOffset, node.content.length));
  const before = node.content.slice(0, safeOffset);
  const after = node.content.slice(safeOffset);

  // If node has visible expanded children and cursor is at end, create a new first child
  if (node.children.length > 0 && !node.collapsed && safeOffset === node.content.length) {
    const newChild = makeChildNode(node.rootId, node.id, '', now, undefined, resolved);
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

  const newSibling = makeChildNode(node.rootId, parent.id, after, now, undefined, resolved);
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
  ctx?: Partial<PureCtx>,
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

  const { now } = resolveCtx(ctx);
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
  ctx?: Partial<PureCtx>,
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

  const { now } = resolveCtx(ctx);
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
  ctx?: Partial<PureCtx>,
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || !node.parentId) return { db };
  const parent = db.nodes[node.parentId];
  if (!parent || parent.deletedAt) return { db };

  const idx = parent.children.indexOf(nodeId);
  if (idx <= 0) return { db };

  const nextChildren = [...parent.children];
  [nextChildren[idx - 1], nextChildren[idx]] = [nextChildren[idx], nextChildren[idx - 1]];
  const { now } = resolveCtx(ctx);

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
  ctx?: Partial<PureCtx>,
): NodeOperationResult {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || !node.parentId) return { db };
  const parent = db.nodes[node.parentId];
  if (!parent || parent.deletedAt) return { db };

  const idx = parent.children.indexOf(nodeId);
  if (idx === -1 || idx >= parent.children.length - 1) return { db };

  const nextChildren = [...parent.children];
  [nextChildren[idx], nextChildren[idx + 1]] = [nextChildren[idx + 1], nextChildren[idx]];
  const { now } = resolveCtx(ctx);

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
  ctx?: Partial<PureCtx>,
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

  const resolved = resolveCtx(ctx);
  const now = resolved.now;
  const nextNodes: Record<string, InwardNode> = { ...db.nodes };

  // 1. Detach from old parent
  let nextOldChildren = oldParent.children.filter((id) => id !== sourceId);
  if (
    oldParent.parentId === null &&
    nextOldChildren.length === 0 &&
    source.rootId !== target.rootId
  ) {
    const placeholder = makeChildNode(oldParent.id, oldParent.id, '', now, undefined, resolved);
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
