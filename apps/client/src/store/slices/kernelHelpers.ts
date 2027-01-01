import {
  DEFAULT_ALL_PAGES_VIEW_ID,
  DEFAULT_TASKS_VIEW_ID,
  SYSTEM_TAG_NODE_IDS,
  createId,
  extractBlockRefs,
  extractPageRefs,
  stripInlineTagsFromContent,
  type InwardDB,
  type InwardNode,
  type PropertyDef,
  type SerializedNodeSubtree,
} from '@inward/core';
import type { TxOptions } from '@inward/kernel';
import { clientKernel, isKernelInitialized } from '../../kernel/clientKernel';
import { computeAncestorIdSet } from './selectionSlice';
import type { InwardState, StoreGet, StoreSet } from './types';

export const HISTORY_SENTINEL = {} as InwardDB;

let lastKnownCursorOffset = 0;

export function trackCursorOffset(offset: number): void {
  lastKnownCursorOffset = offset;
}

export function getLastKnownCursorOffset(): number {
  return lastKnownCursorOffset;
}

export function syncHistoryIndicators(): { past: InwardDB[]; future: InwardDB[] } {
  if (!isKernelInitialized()) return { past: [], future: [] };
  return {
    past: clientKernel.canUndo() ? [HISTORY_SENTINEL] : [],
    future: clientKernel.canRedo() ? [HISTORY_SENTINEL] : [],
  };
}

export function buildTxOptions(
  state: InwardState,
  extra?: {
    focusBlockId?: string;
    cursorOffset?: number;
    recordHistory?: boolean;
    triggerSync?: boolean;
    forceEditing?: boolean;
    batchId?: string;
  },
): TxOptions {
  const nextEditing =
    extra?.forceEditing !== undefined ? extra.forceEditing : state.isEditingBlock;
  const nextBlockId = extra?.focusBlockId ?? state.activeBlockId;
  return {
    source: 'user',
    recordHistory: extra?.recordHistory,
    triggerSync: extra?.triggerSync ?? false,
    batchId: extra?.batchId,
    meta: {
      before: {
        blockId: state.activeBlockId,
        cursorOffset: lastKnownCursorOffset,
        isEditing: state.isEditingBlock,
      },
      after: {
        blockId: nextBlockId,
        cursorOffset:
          extra?.cursorOffset ??
          (nextBlockId === state.activeBlockId ? lastKnownCursorOffset : 99999),
        isEditing: nextEditing,
      },
    },
  };
}

export function syncStoreAfterKernelWrite(
  set: StoreSet,
  get: StoreGet,
  extra?: {
    focusBlockId?: string;
    cursorOffset?: number;
    forceEditing?: boolean;
  },
): void {
  if (!isKernelInitialized()) return;
  const resolvedDb = clientKernel.getDB();
  const prevState = get();
  const nextSeq = (prevState.cursorRequest?.seq ?? 0) + 1;
  const nextEditing =
    extra?.forceEditing !== undefined ? extra.forceEditing : prevState.isEditingBlock;
  const nextBlockId = extra?.focusBlockId ?? prevState.activeBlockId;

  set({
    db: resolvedDb,
    ...syncHistoryIndicators(),
    ...(nextBlockId
      ? { activeAncestorIds: computeAncestorIdSet(resolvedDb, nextBlockId) }
      : {}),
    ...(extra?.focusBlockId
      ? {
          activeBlockId: extra.focusBlockId,
          isEditingBlock: nextEditing,
          ...(nextEditing
            ? {
                cursorRequest: {
                  blockId: extra.focusBlockId,
                  offset:
                    extra.cursorOffset ??
                    (extra.focusBlockId === prevState.activeBlockId
                      ? lastKnownCursorOffset
                      : 99999),
                  seq: nextSeq,
                },
              }
            : {}),
        }
      : {}),
  });
}

export function liftInlineTagsViaKernel(nodeId: string): void {
  if (!isKernelInitialized()) return;
  const node = clientKernel.getNode(nodeId);
  if (!node || node.deletedAt || node.parentId === null) return;
  const { cleaned, tags: inlineTags } = stripInlineTagsFromContent(node.content);
  if (inlineTags.length === 0 && cleaned === node.content) return;
  const batchId = `lift:${nodeId}:${Date.now()}`;
  if (cleaned !== node.content) {
    clientKernel.nodes.updateContent(nodeId, cleaned, {
      recordHistory: false,
      triggerSync: false,
      batchId,
    });
  }
  for (const tag of inlineTags) {
    clientKernel.schema.addNodeTag(nodeId, tag, {
      recordHistory: false,
      triggerSync: false,
      batchId,
    });
  }
}

/**
 * Ensures system default views ("任务" & "所有页面") exist in the database
 * without importing `@inward/core` write functions.
 */
export function ensureDefaultSystemViewsInDb(db: InwardDB, now: number): InwardDB {
  const hasTasks = Boolean(db.nodes[DEFAULT_TASKS_VIEW_ID] && !db.nodes[DEFAULT_TASKS_VIEW_ID].deletedAt);
  const hasAllPages = Boolean(db.nodes[DEFAULT_ALL_PAGES_VIEW_ID] && !db.nodes[DEFAULT_ALL_PAGES_VIEW_ID].deletedAt);
  if (hasTasks && hasAllPages) return db;

  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  if (!hasTasks) {
    nextNodes[DEFAULT_TASKS_VIEW_ID] = {
      id: DEFAULT_TASKS_VIEW_ID,
      rootId: DEFAULT_TASKS_VIEW_ID,
      parentId: null,
      content: '任务',
      children: [],
      collapsed: false,
      isJournal: false,
      isSystem: true,
      favorited: true,
      tags: ['视图'],
      refs: ['视图'],
      nodeRefs: [],
      properties: {},
      viewConfig: {
        layout: 'table',
        filters: [{ id: 'f_tasks_tag', field: '$tags', operator: 'contains', value: '任务' }],
        sorts: [{ field: '$updatedAt', direction: 'desc' }],
        groupBy: '$status',
        columns: [
          { field: '$title', visible: true },
          { field: '$status', visible: true },
          { field: '$priority', visible: true },
          { field: '$scheduled', visible: true },
          { field: '$deadline', visible: true },
          { field: '$tags', visible: true },
        ],
      },
      createdAt: now,
      updatedAt: now,
    };
  }
  if (!hasAllPages) {
    nextNodes[DEFAULT_ALL_PAGES_VIEW_ID] = {
      id: DEFAULT_ALL_PAGES_VIEW_ID,
      rootId: DEFAULT_ALL_PAGES_VIEW_ID,
      parentId: null,
      content: '所有页面',
      children: [],
      collapsed: false,
      isJournal: false,
      isSystem: true,
      favorited: true,
      tags: ['视图'],
      refs: ['视图'],
      nodeRefs: [],
      properties: {},
      viewConfig: {
        layout: 'table',
        filters: [{ id: 'f_all_pages_tag', field: '$tags', operator: 'contains', value: '页面' }],
        sorts: [{ field: '$updatedAt', direction: 'desc' }],
        groupBy: null,
        columns: [
          { field: '$title', visible: true },
          { field: '$tags', visible: true },
          { field: '$updatedAt', visible: true },
        ],
      },
      createdAt: now,
      updatedAt: now,
    };
  }
  return { ...db, nodes: nextNodes };
}

/**
 * Soft-deletes empty past journal nodes (preserving today and protected IDs).
 */
export function pruneEmptyPastJournalsInDb(
  db: InwardDB,
  todayStr: string,
  now: number,
  protectedIds?: Set<string>,
): InwardDB {
  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  let changed = false;

  for (const node of Object.values(db.nodes)) {
    if (
      node.deletedAt ||
      node.parentId !== null ||
      !node.isJournal ||
      !node.journalDate ||
      node.journalDate >= todayStr ||
      node.favorited ||
      protectedIds?.has(node.id)
    ) {
      continue;
    }

    const hasMeaningfulChild = node.children.some((cid) => {
      const child = db.nodes[cid];
      if (!child || child.deletedAt) return false;
      return (
        child.content.trim().length > 0 ||
        child.children.length > 0 ||
        child.tags.length > 0 ||
        Object.keys(child.properties || {}).length > 0 ||
        Boolean(child.viewConfig)
      );
    });
    if (hasMeaningfulChild) continue;

    nextNodes[node.id] = {
      ...node,
      deletedAt: now,
      autoPruned: true,
      updatedAt: now,
    };
    for (const cid of node.children) {
      const child = nextNodes[cid];
      if (child && !child.deletedAt) {
        nextNodes[cid] = {
          ...child,
          deletedAt: now,
          autoPruned: true,
          updatedAt: now,
        };
      }
    }
    changed = true;
  }

  return changed ? { ...db, nodes: nextNodes } : db;
}

export interface InsertSubtreesParams {
  replaceIds?: string[];
  parentId?: string;
  insertIndex?: number;
  subtrees: SerializedNodeSubtree[];
  propertyDefs?: Record<string, PropertyDef>;
}

/**
 * Pure DB helper for inserting or replacing serialized node subtrees inside `clientKernel.tx`.
 */
export function insertSubtreesInDb(
  db: InwardDB,
  params: InsertSubtreesParams,
  now: number,
): { db: InwardDB; insertedIds: string[]; focusNodeId?: string; cursorOffset?: number } {
  const { replaceIds, subtrees, propertyDefs } = params;
  if (subtrees.length === 0) return { db, insertedIds: [] };

  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  const nextPropDefs: Record<string, PropertyDef> = {
    ...db.propertyDefs,
    ...(propertyDefs ?? {}),
  };

  let targetParentId = params.parentId;
  let insertIdx = params.insertIndex;

  if (replaceIds && replaceIds.length > 0) {
    const first = nextNodes[replaceIds[0]];
    if (!first || first.deletedAt || !first.parentId) {
      return { db, insertedIds: [] };
    }
    targetParentId = first.parentId;
    const parent = nextNodes[targetParentId];
    if (!parent || parent.deletedAt) return { db, insertedIds: [] };

    insertIdx = parent.children.indexOf(replaceIds[0]);
    const replaceSet = new Set(replaceIds);
    const softDeleteSubtree = (id: string) => {
      const n = nextNodes[id];
      if (!n || n.deletedAt) return;
      nextNodes[id] = { ...n, deletedAt: now, updatedAt: now };
      for (const cid of n.children) softDeleteSubtree(cid);
    };
    for (const rid of replaceIds) softDeleteSubtree(rid);
    nextNodes[targetParentId] = {
      ...parent,
      children: parent.children.filter((cid) => !replaceSet.has(cid)),
      updatedAt: now,
    };
  }

  if (!targetParentId) return { db, insertedIds: [] };
  const parent = nextNodes[targetParentId];
  if (!parent || parent.deletedAt) return { db, insertedIds: [] };

  const rootId = parent.parentId === null ? parent.id : parent.rootId;
  const insertedIds: string[] = [];
  let lastInsertedId: string | undefined;

  const materialize = (sub: SerializedNodeSubtree, pId: string): string => {
    const id = createId();
    const childIds = (sub.children ?? []).map((c) => materialize(c, id));
    const tags = sub.tags ?? [];
    const content = sub.content ?? '';
    nextNodes[id] = {
      id,
      rootId,
      parentId: pId,
      content,
      children: childIds,
      collapsed: Boolean(sub.collapsed),
      isJournal: false,
      tags: [...tags],
      refs: Array.from(new Set([...extractPageRefs(content), ...tags.map((t) => t.toLowerCase())])),
      nodeRefs: extractBlockRefs(content),
      scheduled: sub.scheduled,
      deadline: sub.deadline,
      priority: sub.priority,
      reminderOffset: sub.reminderOffset,
      trackedMs: sub.trackedMs,
      timeLogs: sub.timeLogs,
      properties: sub.properties ? { ...sub.properties } : {},
      viewConfig: sub.viewConfig,
      createdAt: now,
      updatedAt: now,
    };
    lastInsertedId = id;
    return id;
  };

  for (const sub of subtrees) {
    insertedIds.push(materialize(sub, targetParentId));
  }

  const nextChildren = [...parent.children];
  if (insertIdx !== undefined && insertIdx >= 0 && insertIdx <= nextChildren.length) {
    nextChildren.splice(insertIdx, 0, ...insertedIds);
  } else {
    nextChildren.push(...insertedIds);
  }

  nextNodes[targetParentId] = {
    ...parent,
    collapsed: false,
    children: nextChildren,
    updatedAt: now,
  };

  const focusNodeId = lastInsertedId ?? insertedIds[0];
  const cursorOffset = focusNodeId ? (nextNodes[focusNodeId]?.content.length ?? 0) : 0;

  return {
    db: { ...db, nodes: nextNodes, propertyDefs: nextPropDefs },
    insertedIds,
    focusNodeId,
    cursorOffset,
  };
}

/**
 * Helper to create a new child node object cleanly.
 */
export function buildNewChildNode(
  rootId: string,
  parentId: string,
  content: string,
  now: number,
): InwardNode {
  return {
    id: createId(),
    rootId,
    parentId,
    content,
    children: [],
    collapsed: false,
    isJournal: false,
    tags: [],
    refs: extractPageRefs(content),
    nodeRefs: extractBlockRefs(content),
    properties: {},
    createdAt: now,
    updatedAt: now,
  };
}

export function isSystemTagNodeId(id: string): boolean {
  return (Object.values(SYSTEM_TAG_NODE_IDS) as string[]).includes(id);
}
