import {
  exportNodesToMarkdown,
  getAncestors,
  getJournalNodes,
  getTodayDateString,
  getVisibleFlatNodes,
  normalizeSelectedBlockIds,
  parseMarkdownToSubtrees,
  serializeNodesToPayload,
  type InwardClipboardPayload,
  type InwardDB,
  type SerializedNodeSubtree,
} from '@inward/core';
import type { InwardKernel, TxOptions } from '@inward/kernel';
import type { InsertSubtreesParams } from './kernelHelpers';
import type { SelectionSliceActions, StoreGet, StoreSet } from './types';

export interface CursorRequest {
  blockId: string;
  offset: number;
  seq: number;
}

export interface SelectionMeta {
  blockId?: string | null;
  cursorOffset?: number;
  isEditing?: boolean;
}

export interface SelectionSliceState {
  activeBlockId: string | null;
  activeAncestorIds: Set<string>;
  selectedBlockIds: string[];
  selectedBlockIdSet: Set<string>;
  selectionAnchorId: string | null;
  selectionFocusId: string | null;
  isEditingBlock: boolean;
  cursorRequest: CursorRequest | null;
}

export function computeAncestorIdSet(db: InwardDB, nodeId: string | null): Set<string> {
  if (!nodeId) return new Set();
  return new Set(
    getAncestors(db, nodeId)
      .filter((n) => n.parentId !== null)
      .map((n) => n.id),
  );
}

export function createInitialSelectionState(): SelectionSliceState {
  return {
    activeBlockId: null,
    activeAncestorIds: new Set(),
    selectedBlockIds: [],
    selectedBlockIdSet: new Set(),
    selectionAnchorId: null,
    selectionFocusId: null,
    isEditingBlock: false,
    cursorRequest: null,
  };
}

/**
 * Reconciles selection/focus state after undo/redo/sync when targeted blocks
 * have been deleted or removed.
 */
export function reconcileSelectionWithDB(
  state: Pick<
    SelectionSliceState,
    'activeBlockId' | 'selectedBlockIds' | 'isEditingBlock' | 'cursorRequest'
  >,
  db: InwardDB,
  options?: { clearMultiSelection?: boolean },
): Partial<SelectionSliceState> {
  const patch: Partial<SelectionSliceState> = {};

  if (options?.clearMultiSelection) {
    patch.selectedBlockIds = [];
    patch.selectedBlockIdSet = new Set();
    patch.selectionAnchorId = null;
    patch.selectionFocusId = null;
  }

  const activeInvalid =
    state.activeBlockId !== null &&
    (!db.nodes[state.activeBlockId] || Boolean(db.nodes[state.activeBlockId].deletedAt));

  if (activeInvalid) {
    patch.activeBlockId = null;
    patch.activeAncestorIds = new Set();
    patch.isEditingBlock = false;
  } else if (state.activeBlockId) {
    patch.activeAncestorIds = computeAncestorIdSet(db, state.activeBlockId);
  }

  return patch;
}

/**
 * Restores focus/cursor position from opaque transaction metadata after undo/redo,
 * provided the target node still exists in `db`.
 */
export function restoreSelectionFromMeta(
  currentSeq: number,
  db: InwardDB,
  rawMeta: unknown,
): Partial<SelectionSliceState> {
  if (!rawMeta || typeof rawMeta !== 'object') return {};
  const meta = rawMeta as SelectionMeta;
  const blockId = meta.blockId;
  if (!blockId || !db.nodes[blockId] || db.nodes[blockId].deletedAt) return {};

  const isEditing = Boolean(meta.isEditing);
  return {
    activeBlockId: blockId,
    activeAncestorIds: computeAncestorIdSet(db, blockId),
    isEditingBlock: isEditing,
    ...(isEditing
      ? {
          cursorRequest: {
            blockId,
            offset: typeof meta.cursorOffset === 'number' ? meta.cursorOffset : 0,
            seq: currentSeq + 1,
          },
        }
      : {}),
  };
}

function expandSelectionUpwardReadOnly(
  db: InwardDB,
  selectedBlockIds: string[],
  anchorBlockId: string | null,
  scopeRootId: string | null,
): string[] {
  const normalized = normalizeSelectedBlockIds(db, selectedBlockIds);
  if (normalized.length === 0) {
    if (anchorBlockId && db.nodes[anchorBlockId] && !db.nodes[anchorBlockId].deletedAt) {
      if (db.nodes[anchorBlockId].parentId !== null && anchorBlockId !== scopeRootId) {
        return [anchorBlockId];
      }
    }
    if (scopeRootId && db.nodes[scopeRootId]) {
      return db.nodes[scopeRootId].children.filter((cid) => {
        const c = db.nodes[cid];
        return Boolean(c && !c.deletedAt);
      });
    }
    return [];
  }

  const first = db.nodes[normalized[0]];
  if (!first || !first.parentId) return normalized;
  const parent = db.nodes[first.parentId];
  if (!parent || parent.deletedAt) return normalized;

  const activeSiblings = parent.children.filter((cid) => {
    const c = db.nodes[cid];
    return Boolean(c && !c.deletedAt);
  });
  const selectedSet = new Set(normalized);
  const allSiblingsSelected = activeSiblings.every((sid) => selectedSet.has(sid));

  if (!allSiblingsSelected) {
    return activeSiblings;
  }
  if (parent.parentId !== null && parent.id !== scopeRootId) {
    return [parent.id];
  }
  return normalized;
}

function pickFallbackFocusAfterDelete(
  db: InwardDB,
  deletedIds: string[],
  visibleOrder: string[],
): { focusNodeId?: string; cursorOffset?: number } {
  const deletedSet = new Set(deletedIds);
  const firstIdx = visibleOrder.findIndex((id) => deletedSet.has(id));
  if (firstIdx > 0) {
    for (let i = firstIdx - 1; i >= 0; i--) {
      const cand = visibleOrder[i];
      if (!deletedSet.has(cand) && db.nodes[cand] && !db.nodes[cand].deletedAt) {
        return { focusNodeId: cand, cursorOffset: db.nodes[cand].content.length };
      }
    }
  }
  for (let i = Math.max(0, firstIdx); i < visibleOrder.length; i++) {
    const cand = visibleOrder[i];
    if (!deletedSet.has(cand) && db.nodes[cand] && !db.nodes[cand].deletedAt) {
      return { focusNodeId: cand, cursorOffset: 0 };
    }
  }
  return {};
}

export interface SelectionSliceDeps {
  kernel: InwardKernel;
  isKernelReady: () => boolean;
  buildTxOptions: (
    state: ReturnType<StoreGet>,
    extra?: { batchId?: string; focusBlockId?: string; cursorOffset?: number; forceEditing?: boolean },
  ) => TxOptions;
  syncAfterWrite: (extra?: {
    focusBlockId?: string;
    cursorOffset?: number;
    forceEditing?: boolean;
  }) => void;
  liftInlineTags: (nodeId: string) => void;
  insertSubtreesInDb: (
    db: InwardDB,
    params: InsertSubtreesParams,
    now: number,
  ) => { db: InwardDB; insertedIds: string[]; focusNodeId?: string; cursorOffset?: number };
  clipboard: {
    clearCached: () => void;
    getCached: () => { plainText: string; payload: InwardClipboardPayload } | null;
    writeBlocks: (
      plainText: string,
      payload: InwardClipboardPayload,
      directClipboardData?: DataTransfer | null,
    ) => void;
  };
}

export function createSelectionSlice(
  set: StoreSet,
  get: StoreGet,
  deps: SelectionSliceDeps,
): SelectionSliceState & SelectionSliceActions {
  const {
    kernel,
    isKernelReady,
    buildTxOptions,
    syncAfterWrite,
    liftInlineTags,
    insertSubtreesInDb,
    clipboard,
  } = deps;
  const getDb = () => (isKernelReady() ? kernel.getDB() : get().db);

  const flushActiveInlineTags = () => {
    const state = get();
    if (state.activeBlockId && state.isEditingBlock) {
      liftInlineTags(state.activeBlockId);
      syncAfterWrite();
    }
  };

  return {
    ...createInitialSelectionState(),

    getCurrentVisibleOrder: () => {
      const db = getDb();
      const { viewMode, activePageId, zoomedBlockId } = get();
      if (viewMode === 'journals') {
        const journals = getJournalNodes(db);
        const order: string[] = [];
        for (const j of journals) {
          order.push(...getVisibleFlatNodes(db, j.children));
        }
        return order;
      }
      if (viewMode === 'page') {
        if (zoomedBlockId && db.nodes[zoomedBlockId]) {
          return getVisibleFlatNodes(db, [zoomedBlockId]);
        }
        if (activePageId && db.nodes[activePageId]) {
          return getVisibleFlatNodes(db, db.nodes[activePageId].children);
        }
      }
      return [];
    },

    selectBlock: (nodeId) => {
      const prevActiveId = get().activeBlockId;
      if (prevActiveId && prevActiveId !== nodeId && get().isEditingBlock) {
        liftInlineTags(prevActiveId);
        syncAfterWrite();
      }
      const db = getDb();
      set({
        activeBlockId: nodeId,
        activeAncestorIds: computeAncestorIdSet(db, nodeId),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        selectionAnchorId: null,
        selectionFocusId: null,
        isEditingBlock: false,
        vimSubMode: 'normal',
      });
    },

    startEditingBlock: (nodeId, cursorOffset) => {
      const prevActiveId = get().activeBlockId;
      if (prevActiveId && prevActiveId !== nodeId && get().isEditingBlock) {
        liftInlineTags(prevActiveId);
        syncAfterWrite();
      }
      const db = getDb();
      const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
      set({
        activeBlockId: nodeId,
        activeAncestorIds: computeAncestorIdSet(db, nodeId),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        selectionAnchorId: null,
        selectionFocusId: null,
        isEditingBlock: true,
        vimSubMode: 'insert',
        cursorRequest: {
          blockId: nodeId,
          offset: cursorOffset ?? 99999,
          seq: nextSeq,
        },
      });
    },

    stopEditingBlock: () => {
      const prevActiveId = get().activeBlockId;
      if (prevActiveId && get().isEditingBlock) {
        liftInlineTags(prevActiveId);
        syncAfterWrite();
      }
      set({ isEditingBlock: false, vimSubMode: 'normal' });
    },

    setActiveBlock: (nodeId, cursorOffset) => {
      const prevActiveId = get().activeBlockId;
      if (prevActiveId && prevActiveId !== nodeId && get().isEditingBlock) {
        liftInlineTags(prevActiveId);
        syncAfterWrite();
      }
      if (!nodeId) {
        set({
          activeBlockId: null,
          activeAncestorIds: new Set(),
          selectedBlockIds: [],
          selectedBlockIdSet: new Set(),
          selectionAnchorId: null,
          selectionFocusId: null,
          isEditingBlock: false,
          vimSubMode: 'normal',
        });
        return;
      }
      const db = getDb();
      const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
      set({
        activeBlockId: nodeId,
        activeAncestorIds: computeAncestorIdSet(db, nodeId),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        selectionAnchorId: null,
        selectionFocusId: null,
        isEditingBlock: true,
        vimSubMode: 'insert',
        cursorRequest: {
          blockId: nodeId,
          offset: cursorOffset ?? 99999,
          seq: nextSeq,
        },
      });
    },

    expandBlockSelection: (anchorBlockId) => {
      flushActiveInlineTags();
      const latest = get();
      const db = getDb();
      const effectiveAnchor = anchorBlockId ?? latest.activeBlockId;

      const isUnderZoom = (nodeId: string | null): boolean => {
        if (!nodeId || !latest.zoomedBlockId) return false;
        if (nodeId === latest.zoomedBlockId) return true;
        return getAncestors(db, nodeId).some((a) => a.id === latest.zoomedBlockId);
      };

      let scopeRootId: string | null = null;
      if (
        latest.zoomedBlockId &&
        (!effectiveAnchor ||
          isUnderZoom(effectiveAnchor) ||
          (latest.selectedBlockIds.length > 0 && isUnderZoom(latest.selectedBlockIds[0])))
      ) {
        scopeRootId = latest.zoomedBlockId;
      } else if (
        effectiveAnchor &&
        db.nodes[effectiveAnchor] &&
        !db.nodes[effectiveAnchor].deletedAt
      ) {
        scopeRootId = db.nodes[effectiveAnchor].rootId;
      } else if (latest.selectedBlockIds.length > 0 && db.nodes[latest.selectedBlockIds[0]]) {
        scopeRootId = db.nodes[latest.selectedBlockIds[0]].rootId;
      } else if (latest.viewMode === 'page') {
        scopeRootId = latest.zoomedBlockId ?? latest.activePageId;
      } else {
        scopeRootId = latest.activePageId ?? getJournalNodes(db)[0]?.id ?? null;
      }

      const nextSelected = expandSelectionUpwardReadOnly(
        db,
        latest.selectedBlockIds,
        effectiveAnchor,
        scopeRootId,
      );

      if (typeof window !== 'undefined') {
        try {
          window.getSelection()?.removeAllRanges();
        } catch {
          // ignore
        }
      }

      if (nextSelected.length === 0) return [];

      set({
        selectedBlockIds: nextSelected,
        selectedBlockIdSet: new Set(nextSelected),
        selectionAnchorId: nextSelected[0],
        selectionFocusId: nextSelected[nextSelected.length - 1],
        isEditingBlock: false,
        activeBlockId: nextSelected[0],
        activeAncestorIds:
          nextSelected.length === 1 ? computeAncestorIdSet(db, nextSelected[0]) : new Set(),
      });
      return nextSelected;
    },

    setSelectedBlocks: (ids, anchorId, focusId) => {
      flushActiveInlineTags();
      const db = getDb();
      const normalized = normalizeSelectedBlockIds(db, ids);
      if (normalized.length === 0) {
        set({
          selectedBlockIds: [],
          selectedBlockIdSet: new Set(),
          selectionAnchorId: null,
          selectionFocusId: null,
          isEditingBlock: false,
        });
        return;
      }
      set({
        selectedBlockIds: normalized,
        selectedBlockIdSet: new Set(normalized),
        selectionAnchorId: anchorId !== undefined ? anchorId : normalized[0],
        selectionFocusId:
          focusId !== undefined ? focusId : normalized[normalized.length - 1],
        activeBlockId: normalized[0],
        activeAncestorIds:
          normalized.length === 1 ? computeAncestorIdSet(db, normalized[0]) : new Set(),
        isEditingBlock: false,
      });
    },

    toggleBlockInSelection: (nodeId) => {
      const db = getDb();
      const node = db.nodes[nodeId];
      if (!node || node.deletedAt || node.parentId === null) return;
      flushActiveInlineTags();
      const cur = normalizeSelectedBlockIds(db, get().selectedBlockIds);
      const exists = cur.includes(nodeId);
      const nextRaw = exists ? cur.filter((id) => id !== nodeId) : [...cur, nodeId];
      const next = normalizeSelectedBlockIds(db, nextRaw);
      if (typeof window !== 'undefined') {
        try {
          window.getSelection()?.removeAllRanges();
        } catch {
          // ignore
        }
      }
      set({
        selectedBlockIds: next,
        selectedBlockIdSet: new Set(next),
        selectionAnchorId: exists ? (next[next.length - 1] ?? null) : nodeId,
        selectionFocusId: exists ? (next[next.length - 1] ?? null) : nodeId,
        activeBlockId: next[0] ?? null,
        activeAncestorIds: next.length === 1 ? computeAncestorIdSet(db, next[0]) : new Set(),
        isEditingBlock: false,
      });
    },

    selectBlockRangeTo: (targetId) => {
      const db = getDb();
      const target = db.nodes[targetId];
      if (!target || target.deletedAt || target.parentId === null) return;
      flushActiveInlineTags();
      const state = get();
      const visibleOrder = state.getCurrentVisibleOrder();
      const anchor =
        state.selectionAnchorId ??
        state.selectedBlockIds[0] ??
        state.activeBlockId ??
        targetId;
      const aIdx = visibleOrder.indexOf(anchor);
      const tIdx = visibleOrder.indexOf(targetId);

      const rawSlice =
        aIdx >= 0 && tIdx >= 0
          ? visibleOrder.slice(Math.min(aIdx, tIdx), Math.max(aIdx, tIdx) + 1)
          : [targetId];
      const next = normalizeSelectedBlockIds(db, rawSlice);
      if (typeof window !== 'undefined') {
        try {
          window.getSelection()?.removeAllRanges();
        } catch {
          // ignore
        }
      }
      set({
        selectedBlockIds: next,
        selectedBlockIdSet: new Set(next),
        selectionAnchorId: anchor,
        selectionFocusId: targetId,
        activeBlockId: next[0] ?? targetId,
        activeAncestorIds:
          next.length === 1 ? computeAncestorIdSet(db, next[0]) : new Set(),
        isEditingBlock: false,
      });
    },

    extendBlockSelectionByStep: (direction) => {
      const state = get();
      const db = getDb();
      const visibleOrder = state.getCurrentVisibleOrder();
      if (visibleOrder.length === 0) return;

      const curSelected = normalizeSelectedBlockIds(db, state.selectedBlockIds);
      let anchor =
        curSelected.length > 0
          ? state.selectionAnchorId ?? curSelected[0] ?? state.activeBlockId ?? null
          : state.activeBlockId ?? null;
      if (!anchor || !visibleOrder.includes(anchor)) {
        anchor = visibleOrder[0];
      }
      const curFocus =
        curSelected.length > 0
          ? state.selectionFocusId ??
            (direction === 'down'
              ? curSelected[curSelected.length - 1]
              : curSelected[0])
          : anchor;
      const focusIdx = visibleOrder.indexOf(curFocus);
      const nextIdx =
        focusIdx < 0
          ? visibleOrder.indexOf(anchor)
          : Math.max(
              0,
              Math.min(visibleOrder.length - 1, focusIdx + (direction === 'down' ? 1 : -1)),
            );
      const nextFocus = visibleOrder[nextIdx];
      const anchorIdx = visibleOrder.indexOf(anchor);
      const next = normalizeSelectedBlockIds(
        db,
        visibleOrder.slice(Math.min(anchorIdx, nextIdx), Math.max(anchorIdx, nextIdx) + 1),
      );

      if (typeof window !== 'undefined') {
        try {
          window.getSelection()?.removeAllRanges();
        } catch {
          // ignore
        }
      }
      set({
        selectedBlockIds: next,
        selectedBlockIdSet: new Set(next),
        selectionAnchorId: anchor,
        selectionFocusId: nextFocus,
        activeBlockId: next[0] ?? null,
        activeAncestorIds: next.length === 1 ? computeAncestorIdSet(db, next[0]) : new Set(),
        isEditingBlock: false,
      });
    },

    indentSelectedBlocks: () => {
      if (!isKernelReady()) return;
      const db = getDb();
      const normalized = normalizeSelectedBlockIds(db, get().selectedBlockIds);
      if (normalized.length === 0) return;
      const batchId = `batch:indent:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      for (const id of normalized) {
        kernel.tree.indent(id, txOpts);
      }
      syncAfterWrite();
    },

    outdentSelectedBlocks: () => {
      if (!isKernelReady()) return;
      const db = getDb();
      const { selectedBlockIds, zoomedBlockId } = get();
      const normalized = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalized.length === 0) return;
      const batchId = `batch:outdent:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      for (let i = normalized.length - 1; i >= 0; i--) {
        const node = kernel.getNode(normalized[i]);
        if (zoomedBlockId && node?.parentId === zoomedBlockId) continue;
        kernel.tree.outdent(normalized[i], txOpts);
      }
      syncAfterWrite();
    },

    moveSelectedBlocksUp: () => {
      if (!isKernelReady()) return;
      const db = getDb();
      const normalized = normalizeSelectedBlockIds(db, get().selectedBlockIds);
      if (normalized.length === 0) return;
      const batchId = `batch:moveUp:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      for (const id of normalized) {
        kernel.tree.moveUp(id, txOpts);
      }
      syncAfterWrite();
    },

    moveSelectedBlocksDown: () => {
      if (!isKernelReady()) return;
      const db = getDb();
      const normalized = normalizeSelectedBlockIds(db, get().selectedBlockIds);
      if (normalized.length === 0) return;
      const batchId = `batch:moveDown:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      for (let i = normalized.length - 1; i >= 0; i--) {
        kernel.tree.moveDown(normalized[i], txOpts);
      }
      syncAfterWrite();
    },

    batchAddTagToNodes: (nodeIds, tag) => {
      if (!isKernelReady()) return 0;
      const clean = tag.trim().replace(/^#+/, '');
      if (!clean || nodeIds.length === 0) return 0;
      const batchId = `batch:addTag:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      let count = 0;
      for (const id of nodeIds) {
        const n = kernel.getNode(id);
        if (!n || n.deletedAt) continue;
        const res = kernel.schema.addNodeTag(id, clean, txOpts);
        if (res.ok) count++;
      }
      if (count > 0) {
        syncAfterWrite();
        get().showToast(`已为 ${count} 项添加标签 #${clean}`);
      }
      return count;
    },

    batchDeleteNodes: (nodeIds) => {
      if (!isKernelReady() || nodeIds.length === 0) {
        return { deletedCount: 0, skippedCount: 0 };
      }
      const db = getDb();
      const rootIds: string[] = [];
      const childIds: string[] = [];

      for (const id of nodeIds) {
        const n = db.nodes[id];
        if (!n || n.deletedAt) continue;
        if (n.parentId === null) rootIds.push(id);
        else childIds.push(id);
      }

      const batchId = `batch:delete:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      let deletedCount = 0;
      let skippedCount = 0;

      if (childIds.length > 0) {
        kernel.trash.deleteNodes(childIds, txOpts);
        deletedCount += childIds.length;
      }

      const today = getTodayDateString();
      for (const rid of rootIds) {
        const node = kernel.getNode(rid);
        if (!node || node.deletedAt) continue;
        if (node.isSystem || (node.isJournal && node.journalDate === today)) {
          skippedCount++;
          continue;
        }
        kernel.trash.deleteNode(rid, txOpts);
        const after = kernel.getNode(rid);
        if (after?.deletedAt) deletedCount++;
        else skippedCount++;
      }

      if (deletedCount > 0) {
        syncAfterWrite();
        const msg =
          skippedCount > 0
            ? `已删除 ${deletedCount} 项（${skippedCount} 项受保护已跳过）`
            : `已删除 ${deletedCount} 项`;
        get().showToast(msg, { label: '立即恢复', onClick: () => get().undo() });
      } else if (skippedCount > 0) {
        get().showToast('所选项目受保护，无法删除');
      }
      return { deletedCount, skippedCount };
    },

    clearBlockSelection: () => {
      set({
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        selectionAnchorId: null,
        selectionFocusId: null,
        activeBlockId: null,
        activeAncestorIds: new Set(),
        isEditingBlock: false,
        vimSubMode: 'normal',
      });
    },

    copySelectedBlocks: (directClipboardData) => {
      const db = getDb();
      const normalized = normalizeSelectedBlockIds(db, get().selectedBlockIds);
      if (normalized.length === 0) return 0;

      const plainText = exportNodesToMarkdown(db, normalized);
      const payload = serializeNodesToPayload(db, normalized);
      clipboard.writeBlocks(plainText, payload, directClipboardData);
      set({ clipboardBadge: { count: normalized.length, mode: 'copy' } });
      get().showToast(
        normalized.length === 1 ? '已复制节点' : `已复制 ${normalized.length} 个节点`,
      );
      return normalized.length;
    },

    cutSelectedBlocks: (directClipboardData) => {
      if (!isKernelReady()) return 0;
      const db = getDb();
      const normalized = normalizeSelectedBlockIds(db, get().selectedBlockIds);
      if (normalized.length === 0) return 0;

      const plainText = exportNodesToMarkdown(db, normalized);
      const payload = serializeNodesToPayload(db, normalized);
      clipboard.writeBlocks(plainText, payload, directClipboardData);

      const visibleOrder = get().getCurrentVisibleOrder();
      const fallback = pickFallbackFocusAfterDelete(db, normalized, visibleOrder);
      kernel.trash.deleteNodes(normalized, buildTxOptions(get()));
      const latestDb = kernel.getDB();

      const focusNode = fallback.focusNodeId ? latestDb.nodes[fallback.focusNodeId] : undefined;
      const focusIsEmptyPlaceholder = Boolean(
        focusNode &&
          focusNode.content === '' &&
          focusNode.children.length === 0 &&
          focusNode.parentId === focusNode.rootId,
      );

      const isMobileViewport =
        typeof window !== 'undefined' && window.innerWidth < 768;

      set({
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        isEditingBlock: false,
        ...(isMobileViewport ? { mobileComposerMode: { kind: 'create' as const } } : {}),
        clipboardBadge: { count: normalized.length, mode: 'cut' },
      });
      syncAfterWrite(
        isMobileViewport
          ? undefined
          : {
              focusBlockId: fallback.focusNodeId,
              cursorOffset: fallback.cursorOffset,
              forceEditing: focusIsEmptyPlaceholder,
            },
      );
      if (isMobileViewport || !fallback.focusNodeId) {
        set({ activeBlockId: null, activeAncestorIds: new Set() });
      }
      get().showToast(
        normalized.length === 1 ? '已剪切节点' : `已剪切 ${normalized.length} 个节点`,
      );
      return normalized.length;
    },

    deleteSelectedBlocks: (options) => {
      if (!isKernelReady()) return 0;
      const db = getDb();
      const normalized = normalizeSelectedBlockIds(db, get().selectedBlockIds);
      if (normalized.length === 0) return 0;

      const visibleOrder = get().getCurrentVisibleOrder();
      const fallback = pickFallbackFocusAfterDelete(db, normalized, visibleOrder);
      kernel.trash.deleteNodes(normalized, buildTxOptions(get()));
      const latestDb = kernel.getDB();

      const focusNode = fallback.focusNodeId ? latestDb.nodes[fallback.focusNodeId] : undefined;
      const focusIsEmptyPlaceholder = Boolean(
        focusNode &&
          focusNode.content === '' &&
          focusNode.children.length === 0 &&
          focusNode.parentId === focusNode.rootId,
      );

      set({
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        isEditingBlock: false,
      });
      syncAfterWrite({
        focusBlockId: fallback.focusNodeId,
        cursorOffset: fallback.cursorOffset,
        forceEditing: focusIsEmptyPlaceholder,
      });
      if (!fallback.focusNodeId) {
        set({ activeBlockId: null, activeAncestorIds: new Set() });
      }
      if (!options?.silentToast && normalized.length > 0) {
        get().showToast(
          normalized.length === 1
            ? '已删除节点'
            : `已删除 ${normalized.length} 个节点`,
          { label: '立即恢复', onClick: () => get().undo() },
        );
      }
      return normalized.length;
    },

    pasteNodesIntoSelection: ({ payload, plainText }) => {
      if (!isKernelReady()) return false;
      const subtrees: SerializedNodeSubtree[] = payload?.nodes?.length
        ? payload.nodes
        : parseMarkdownToSubtrees(plainText);
      if (subtrees.length === 0) return false;

      const state = get();
      const db = getDb();
      const { selectedBlockIds, activeBlockId, viewMode, activePageId, zoomedBlockId } = state;

      // Case 1: Replace currently block-selected nodes in-place
      const normalizedSelected = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalizedSelected.length > 0) {
        let insertedIds: string[] = [];
        kernel.tx(
          'paste:replaceSelection',
          (curDb, ctx) => {
            const res = insertSubtreesInDb(
              curDb,
              {
                replaceIds: normalizedSelected,
                subtrees,
                propertyDefs: payload?.propertyDefs,
              },
              ctx.now,
            );
            insertedIds = res.insertedIds;
            return res.db;
          },
          buildTxOptions(state),
        );
        if (insertedIds.length === 0) return false;
        const latestDb = kernel.getDB();
        syncAfterWrite();
        set({
          selectedBlockIds: insertedIds,
          selectedBlockIdSet: new Set(insertedIds),
          activeBlockId: insertedIds[0],
          activeAncestorIds:
            insertedIds.length === 1
              ? computeAncestorIdSet(latestDb, insertedIds[0])
              : new Set(),
          isEditingBlock: false,
        });
        get().showToast(
          insertedIds.length === 1 ? '已粘贴节点' : `已粘贴 ${insertedIds.length} 个节点`,
        );
        return true;
      }

      // Case 2: Insert relative to a focused non-editing block, or append to current page/journal
      const activeNode = activeBlockId ? db.nodes[activeBlockId] : undefined;
      let insertedIds: string[] = [];
      let focusNodeId: string | undefined;
      let cursorOffset: number | undefined;

      kernel.tx(
        'paste:insertIntoSelection',
        (curDb, ctx) => {
          let params: Parameters<typeof insertSubtreesInDb>[1] | null = null;
          if (
            activeNode &&
            !activeNode.deletedAt &&
            activeNode.parentId !== null &&
            activeNode.id !== zoomedBlockId
          ) {
            const isEmpty =
              activeNode.content === '' &&
              activeNode.children.length === 0 &&
              activeNode.tags.length === 0 &&
              Object.keys(activeNode.properties || {}).length === 0;
            if (isEmpty) {
              params = {
                replaceIds: [activeNode.id],
                subtrees,
                propertyDefs: payload?.propertyDefs,
              };
            } else {
              const parent = curDb.nodes[activeNode.parentId];
              const idx = parent ? parent.children.indexOf(activeNode.id) : -1;
              params = {
                parentId: activeNode.parentId,
                insertIndex: idx >= 0 ? idx + 1 : undefined,
                subtrees,
                propertyDefs: payload?.propertyDefs,
              };
            }
          } else {
            const targetParentId =
              viewMode === 'page'
                ? zoomedBlockId ?? activePageId
                : activePageId ?? getJournalNodes(curDb)[0]?.id ?? null;
            if (targetParentId) {
              params = {
                parentId: targetParentId,
                subtrees,
                propertyDefs: payload?.propertyDefs,
              };
            }
          }
          if (!params) return curDb;
          const res = insertSubtreesInDb(curDb, params, ctx.now);
          insertedIds = res.insertedIds;
          focusNodeId = res.focusNodeId;
          cursorOffset = res.cursorOffset;
          return res.db;
        },
        buildTxOptions(state),
      );

      if (insertedIds.length === 0) return false;

      set({
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
      });
      syncAfterWrite({
        focusBlockId: focusNodeId,
        cursorOffset,
        forceEditing: true,
      });
      get().showToast(
        insertedIds.length === 1 ? '已粘贴节点' : `已粘贴 ${insertedIds.length} 个节点`,
      );
      return true;
    },

    pasteNodesAtEditingBlock: (
      blockId,
      { payload, plainText, selectionFrom, selectionTo, docLength },
    ) => {
      if (!isKernelReady()) return false;
      const subtrees: SerializedNodeSubtree[] = payload?.nodes?.length
        ? payload.nodes
        : parseMarkdownToSubtrees(plainText);
      if (subtrees.length === 0) return false;

      const state = get();
      const db = getDb();
      const block = db.nodes[blockId];
      if (!block || block.deletedAt) return false;

      const isZoomRoot = blockId === state.zoomedBlockId || block.parentId === null;
      const isEmptyBlock =
        block.content === '' &&
        block.children.length === 0 &&
        block.tags.length === 0 &&
        !block.scheduled &&
        !block.deadline &&
        !block.priority &&
        !block.viewConfig &&
        Object.keys(block.properties || {}).length === 0;
      const isFullTextSelected =
        docLength > 0 && selectionFrom === 0 && selectionTo === docLength;

      // 1) Zoom root: insert as first children
      if (isZoomRoot) {
        let insertedIds: string[] = [];
        let focusNodeId: string | undefined;
        let cursorOffset: number | undefined;
        kernel.tx(
          'paste:zoomRoot',
          (curDb, ctx) => {
            const res = insertSubtreesInDb(
              curDb,
              {
                parentId: blockId,
                insertIndex: 0,
                subtrees,
                propertyDefs: payload?.propertyDefs,
              },
              ctx.now,
            );
            insertedIds = res.insertedIds;
            focusNodeId = res.focusNodeId;
            cursorOffset = res.cursorOffset;
            return res.db;
          },
          buildTxOptions(state),
        );
        if (insertedIds.length === 0) return false;
        syncAfterWrite({
          focusBlockId: focusNodeId,
          cursorOffset,
          forceEditing: true,
        });
        return true;
      }

      // 2) Empty block or entire block text selected: replace block in-place
      if (isEmptyBlock || isFullTextSelected) {
        let insertedIds: string[] = [];
        let focusNodeId: string | undefined;
        let cursorOffset: number | undefined;
        kernel.tx(
          'paste:replaceEditingBlock',
          (curDb, ctx) => {
            const res = insertSubtreesInDb(
              curDb,
              {
                replaceIds: [blockId],
                subtrees,
                propertyDefs: payload?.propertyDefs,
              },
              ctx.now,
            );
            insertedIds = res.insertedIds;
            focusNodeId = res.focusNodeId;
            cursorOffset = res.cursorOffset;
            return res.db;
          },
          buildTxOptions(state),
        );
        if (insertedIds.length === 0) return false;
        syncAfterWrite({
          focusBlockId: focusNodeId,
          cursorOffset,
          forceEditing: true,
        });
        return true;
      }

      const parent = block.parentId ? db.nodes[block.parentId] : undefined;
      if (!parent || parent.deletedAt) return false;
      const blockIdx = parent.children.indexOf(blockId);

      // 3) External plain multi-line text (no structured payload & no bullet syntax):
      const hasBullets = /^\s*[-*+]\s/m.test(plainText);
      if (!payload && !hasBullets && subtrees.length > 1) {
        const batchId = `paste:multiline:${Date.now()}`;
        const txOpts = buildTxOptions(state, { batchId });
        const before = block.content.slice(0, selectionFrom);
        const after = block.content.slice(selectionTo);
        kernel.nodes.updateContent(blockId, before + subtrees[0].content, txOpts);
        liftInlineTags(blockId);

        let lastId: string | undefined;
        kernel.tx(
          'paste:multilineTail',
          (curDb, ctx) => {
            let nextDb = curDb;
            if (subtrees[0].children.length > 0) {
              nextDb = insertSubtreesInDb(
                nextDb,
                { parentId: blockId, subtrees: subtrees[0].children },
                ctx.now,
              ).db;
            }
            const tailSubtrees = subtrees.slice(1).map((s, idx, arr) =>
              idx === arr.length - 1 ? { ...s, content: s.content + after } : s,
            );
            const tailRes = insertSubtreesInDb(
              nextDb,
              {
                parentId: parent.id,
                insertIndex: blockIdx >= 0 ? blockIdx + 1 : undefined,
                subtrees: tailSubtrees,
              },
              ctx.now,
            );
            lastId = tailRes.insertedIds[tailRes.insertedIds.length - 1];
            return tailRes.db;
          },
          txOpts,
        );

        const latestDb = kernel.getDB();
        const lastNode = lastId ? latestDb.nodes[lastId] : undefined;
        const cursorBeforeAfter = lastNode
          ? Math.max(0, lastNode.content.length - after.length)
          : 0;
        syncAfterWrite({
          focusBlockId: lastId ?? blockId,
          cursorOffset: cursorBeforeAfter,
          forceEditing: true,
        });
        return true;
      }

      // 4) Structured payload or Markdown bullets pasted inside a non-empty block
      const insertIndex =
        blockIdx >= 0
          ? selectionFrom === 0 && selectionTo === 0
            ? blockIdx
            : blockIdx + 1
          : undefined;
      let insertedIds: string[] = [];
      let focusNodeId: string | undefined;
      let cursorOffset: number | undefined;
      kernel.tx(
        'paste:atEditingBlock',
        (curDb, ctx) => {
          const res = insertSubtreesInDb(
            curDb,
            {
              parentId: parent.id,
              insertIndex,
              subtrees,
              propertyDefs: payload?.propertyDefs,
            },
            ctx.now,
          );
          insertedIds = res.insertedIds;
          focusNodeId = res.focusNodeId;
          cursorOffset = res.cursorOffset;
          return res.db;
        },
        buildTxOptions(state),
      );
      if (insertedIds.length === 0) return false;
      syncAfterWrite({
        focusBlockId: focusNodeId,
        cursorOffset,
        forceEditing: true,
      });
      return true;
    },

    setMobileComposerMode: (mobileComposerMode) => {
      const db = getDb();
      set({
        mobileComposerMode,
        ...(mobileComposerMode.kind === 'edit'
          ? {
              activeBlockId: mobileComposerMode.nodeId,
              activeAncestorIds: computeAncestorIdSet(db, mobileComposerMode.nodeId),
              isEditingBlock: false,
            }
          : mobileComposerMode.kind === 'reply'
            ? {
                activeBlockId: mobileComposerMode.parentId,
                activeAncestorIds: computeAncestorIdSet(db, mobileComposerMode.parentId),
                isEditingBlock: false,
              }
            : mobileComposerMode.kind === 'menu'
              ? {
                  activeBlockId: mobileComposerMode.nodeId,
                  activeAncestorIds: computeAncestorIdSet(db, mobileComposerMode.nodeId),
                  isEditingBlock: false,
                }
              : {}),
      });
    },

    clearMobileClipboard: () => {
      clipboard.clearCached();
      set({ clipboardBadge: null });
    },

    mobileCopyNode: (nodeId) => {
      const db = getDb();
      const node = db.nodes[nodeId];
      if (!node || node.deletedAt || node.parentId === null) return;
      const plainText = exportNodesToMarkdown(db, [nodeId]);
      const payload = serializeNodesToPayload(db, [nodeId]);
      clipboard.writeBlocks(plainText, payload);
      set({ clipboardBadge: { count: 1, mode: 'copy' } });
      get().showToast('已复制节点');
    },

    mobileCutNode: (nodeId) => {
      if (!isKernelReady()) return;
      const state = get();
      const db = getDb();
      const node = db.nodes[nodeId];
      if (!node || node.deletedAt || node.parentId === null || nodeId === state.zoomedBlockId) {
        return;
      }
      const plainText = exportNodesToMarkdown(db, [nodeId]);
      const payload = serializeNodesToPayload(db, [nodeId]);
      clipboard.writeBlocks(plainText, payload);

      kernel.trash.deleteNodes([nodeId], buildTxOptions(state));
      syncAfterWrite();
      set({
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        activeBlockId: null,
        activeAncestorIds: new Set(),
        isEditingBlock: false,
        mobileComposerMode: { kind: 'create' },
        clipboardBadge: { count: 1, mode: 'cut' },
      });
      get().showToast('已剪切节点');
    },

    pasteCachedBlocksAt: (target) => {
      if (!isKernelReady()) return false;
      const cached = clipboard.getCached();
      if (!cached || cached.payload.nodes.length === 0) {
        get().clearMobileClipboard();
        get().showToast('剪贴板为空，请重新复制或剪切');
        return false;
      }

      const state = get();
      const db = getDb();
      const { viewMode, activePageId, zoomedBlockId } = state;
      let params: Parameters<typeof insertSubtreesInDb>[1] | null = null;

      if (target.kind === 'before' || target.kind === 'after') {
        const anchor = db.nodes[target.nodeId];
        if (!anchor || anchor.deletedAt) {
          get().showToast('未找到可粘贴的目标位置');
          return false;
        }
        if (anchor.parentId !== null && anchor.id !== zoomedBlockId) {
          const parent = db.nodes[anchor.parentId];
          const idx = parent ? parent.children.indexOf(anchor.id) : -1;
          params = {
            parentId: anchor.parentId,
            insertIndex: idx >= 0 ? (target.kind === 'before' ? idx : idx + 1) : undefined,
            subtrees: cached.payload.nodes,
            propertyDefs: cached.payload.propertyDefs,
          };
        } else {
          params = {
            parentId: anchor.id,
            ...(target.kind === 'before' ? { insertIndex: 0 } : {}),
            subtrees: cached.payload.nodes,
            propertyDefs: cached.payload.propertyDefs,
          };
        }
      } else if (target.kind === 'child') {
        const parent = db.nodes[target.parentId];
        if (!parent || parent.deletedAt) {
          get().showToast('未找到可粘贴的目标位置');
          return false;
        }
        params = {
          parentId: parent.id,
          subtrees: cached.payload.nodes,
          propertyDefs: cached.payload.propertyDefs,
        };
      } else {
        const activeJournal =
          activePageId && db.nodes[activePageId] && !db.nodes[activePageId].deletedAt
            ? activePageId
            : null;
        const targetParentId =
          viewMode === 'page'
            ? zoomedBlockId ?? activePageId
            : activeJournal ?? getJournalNodes(db)[0]?.id ?? null;
        if (!targetParentId) {
          get().showToast('未找到可粘贴的目标位置');
          return false;
        }
        params = {
          parentId: targetParentId,
          subtrees: cached.payload.nodes,
          propertyDefs: cached.payload.propertyDefs,
        };
      }

      let insertedIds: string[] = [];
      kernel.tx(
        'paste:cachedBlocks',
        (curDb, ctx) => {
          const res = insertSubtreesInDb(curDb, params!, ctx.now);
          insertedIds = res.insertedIds;
          return res.db;
        },
        buildTxOptions(state),
      );

      if (insertedIds.length === 0) {
        get().showToast('未找到可粘贴的目标位置');
        return false;
      }
      const firstId = insertedIds[0];
      const latestDb = kernel.getDB();
      syncAfterWrite();
      set({
        activeBlockId: firstId,
        activeAncestorIds: computeAncestorIdSet(latestDb, firstId),
        isEditingBlock: false,
        mobileComposerMode: { kind: 'create' },
      });
      get().showToast(
        insertedIds.length === 1 ? '已粘贴节点' : `已粘贴 ${insertedIds.length} 个节点`,
      );
      if (get().clipboardBadge?.mode === 'cut') {
        get().clearMobileClipboard();
      }
      return true;
    },
  };
}
