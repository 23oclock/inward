import {
  DEFAULT_ALL_PAGES_VIEW_ID,
  DEFAULT_TASKS_VIEW_ID,
  getJournalNodes,
  getTodayDateString,
  type InwardDB,
} from '@inward/core';
import type { InwardKernel, TxOptions } from '@inward/kernel';
import type { NavigationSliceActions, StoreGet, StoreSet } from './types';

export type ViewMode = 'journals' | 'page';

export interface RightSidebarItem {
  id: string;
  nodeId: string;
  collapsed: boolean;
}

export interface NavLocation {
  viewMode: ViewMode;
  activePageId: string | null;
  zoomedBlockId: string | null;
}

export interface NavigationSliceState {
  viewMode: ViewMode;
  activePageId: string | null;
  zoomedBlockId: string | null;
  navHistory: NavLocation[];
  navIndex: number;
  rightSidebarOpen: boolean;
  rightSidebarItems: RightSidebarItem[];
}

export const MAX_NAV_HISTORY = 50;

export function sameLocation(a: NavLocation | undefined, b: NavLocation): boolean {
  return (
    Boolean(a) &&
    a!.viewMode === b.viewMode &&
    a!.activePageId === b.activePageId &&
    a!.zoomedBlockId === b.zoomedBlockId
  );
}

export function createInitialNavigationState(): NavigationSliceState {
  return {
    viewMode: 'journals',
    activePageId: null,
    zoomedBlockId: null,
    navHistory: [],
    navIndex: -1,
    rightSidebarOpen: false,
    rightSidebarItems: [],
  };
}

export function buildPushNavPatch(
  state: Pick<NavigationSliceState, 'navHistory' | 'navIndex'>,
  loc: NavLocation,
): Partial<Pick<NavigationSliceState, 'navHistory' | 'navIndex'>> {
  if (sameLocation(state.navHistory[state.navIndex], loc)) {
    return {};
  }
  const base = state.navHistory.slice(0, state.navIndex + 1);
  const next = [...base, loc].slice(-MAX_NAV_HISTORY);
  return {
    navHistory: next,
    navIndex: next.length - 1,
  };
}

/**
 * Reconciles navigation state after a kernel transaction (undo/redo/sync)
 * when the currently viewed page or zoomed block no longer exists.
 */
export function reconcileNavigationWithDB(
  state: Pick<NavigationSliceState, 'viewMode' | 'activePageId' | 'zoomedBlockId'>,
  db: InwardDB,
): Partial<Pick<NavigationSliceState, 'viewMode' | 'activePageId' | 'zoomedBlockId'>> {
  const pageInvalid =
    state.viewMode === 'page' &&
    state.activePageId !== null &&
    (!db.nodes[state.activePageId] || Boolean(db.nodes[state.activePageId].deletedAt));

  if (pageInvalid) {
    return {
      viewMode: 'journals',
      activePageId: getJournalNodes(db)[0]?.id ?? null,
      zoomedBlockId: null,
    };
  }

  const zoomInvalid =
    state.zoomedBlockId !== null &&
    (!db.nodes[state.zoomedBlockId] || Boolean(db.nodes[state.zoomedBlockId].deletedAt));

  return zoomInvalid ? { zoomedBlockId: null } : {};
}

export interface NavigationSliceDeps {
  kernel: InwardKernel;
  isKernelReady: () => boolean;
  buildTxOptions: (state: ReturnType<StoreGet>, extra?: { recordHistory?: boolean }) => TxOptions;
  syncAfterWrite: () => void;
  computeAncestorIdSet: (db: InwardDB, nodeId: string | null) => Set<string>;
}

export function createNavigationSlice(
  set: StoreSet,
  get: StoreGet,
  deps: NavigationSliceDeps,
): NavigationSliceState & NavigationSliceActions {
  const { kernel, isKernelReady, buildTxOptions, syncAfterWrite, computeAncestorIdSet } = deps;
  const pushNavState = (loc: NavLocation) => buildPushNavPatch(get(), loc);
  const getDb = () => (isKernelReady() ? kernel.getDB() : get().db);

  return {
    ...createInitialNavigationState(),

    setRightSidebarOpen: (rightSidebarOpen) => set({ rightSidebarOpen }),

    openInRightSidebar: (nodeId) => {
      const db = getDb();
      const node = db.nodes[nodeId];
      if (!node || node.deletedAt) return;
      const existing = get().rightSidebarItems.find((item) => item.nodeId === nodeId);
      if (existing) {
        set({
          rightSidebarOpen: true,
          rightSidebarItems: [
            { ...existing, collapsed: false },
            ...get().rightSidebarItems.filter((i) => i.id !== existing.id),
          ],
        });
        return;
      }
      const newItem: RightSidebarItem = {
        id: `sb_${nodeId}`,
        nodeId,
        collapsed: false,
      };
      set({
        rightSidebarOpen: true,
        rightSidebarItems: [newItem, ...get().rightSidebarItems],
      });
    },

    openPageTitleInRightSidebar: (title) => {
      const trimmed = title.trim();
      if (!trimmed || !isKernelReady()) return;
      const res = kernel.nodes.ensureRoot(
        trimmed,
        buildTxOptions(get(), { recordHistory: true }),
      );
      if (res.created) {
        syncAfterWrite();
      }
      get().openInRightSidebar(res.node.id);
    },

    closeRightSidebarItem: (itemId) => {
      const next = get().rightSidebarItems.filter((i) => i.id !== itemId);
      set({
        rightSidebarItems: next,
        ...(next.length === 0 ? { rightSidebarOpen: false } : {}),
      });
    },

    toggleRightSidebarItem: (itemId) => {
      set({
        rightSidebarItems: get().rightSidebarItems.map((i) =>
          i.id === itemId ? { ...i, collapsed: !i.collapsed } : i,
        ),
      });
    },

    openJournals: () => {
      if (!isKernelReady()) return;
      const todayRes = kernel.nodes.ensureJournal(
        getTodayDateString(),
        buildTxOptions(get(), { recordHistory: false }),
      );
      if (todayRes.created) {
        syncAfterWrite();
      }
      const loc: NavLocation = {
        viewMode: 'journals',
        activePageId: todayRes.node.id,
        zoomedBlockId: null,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        activeBlockId: null,
        activeAncestorIds: new Set(),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        mobileComposerMode: { kind: 'create' },
        isEditingBlock: false,
      });
    },

    openTasks: () => {
      get().openPageById(DEFAULT_TASKS_VIEW_ID);
    },

    openAllPages: (viewId) => {
      get().openPageById(viewId ?? DEFAULT_ALL_PAGES_VIEW_ID);
    },

    openPageById: (rootId, focusNodeId) => {
      const db = getDb();
      const root = db.nodes[rootId];
      if (!root || root.deletedAt) return;
      if (root.parentId !== null) {
        get().zoomToBlock(rootId);
        return;
      }
      const activeChildren = root.children.filter((cid) => {
        const c = db.nodes[cid];
        return Boolean(c && !c.deletedAt);
      });
      const soleEmptyChildId =
        !focusNodeId &&
        !root.viewConfig &&
        activeChildren.length === 1 &&
        db.nodes[activeChildren[0]]?.content === '' &&
        (db.nodes[activeChildren[0]]?.children.length ?? 0) === 0
          ? activeChildren[0]
          : undefined;
      const autoFocusId = focusNodeId ?? soleEmptyChildId;
      const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
      const loc: NavLocation = {
        viewMode: 'page',
        activePageId: rootId,
        zoomedBlockId: null,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        mobileComposerMode: { kind: 'create' },
        ...(autoFocusId
          ? {
              activeBlockId: autoFocusId,
              activeAncestorIds: computeAncestorIdSet(db, autoFocusId),
              isEditingBlock: true,
              cursorRequest: {
                blockId: autoFocusId,
                offset: focusNodeId ? 99999 : 0,
                seq: nextSeq,
              },
            }
          : {
              activeBlockId: null,
              activeAncestorIds: new Set(),
              isEditingBlock: false,
            }),
      });
    },

    openPageByTitle: (title) => {
      const trimmed = title.trim();
      if (!trimmed || !isKernelReady()) return;
      const res = kernel.nodes.ensureRoot(
        trimmed,
        buildTxOptions(get(), { recordHistory: true }),
      );
      if (res.created) {
        syncAfterWrite();
      }
      const latestDb = kernel.getDB();
      const root = latestDb.nodes[res.node.id] ?? res.node;
      const activeChildren = root.children.filter((cid) => {
        const c = latestDb.nodes[cid];
        return Boolean(c && !c.deletedAt);
      });
      const firstEmptyId =
        !root.viewConfig &&
        (res.created ||
          (activeChildren.length === 1 &&
            latestDb.nodes[activeChildren[0]]?.content === '' &&
            (latestDb.nodes[activeChildren[0]]?.children.length ?? 0) === 0))
          ? activeChildren[0]
          : undefined;
      const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
      const loc: NavLocation = {
        viewMode: 'page',
        activePageId: res.node.id,
        zoomedBlockId: null,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        mobileComposerMode: { kind: 'create' },
        ...(firstEmptyId
          ? {
              activeBlockId: firstEmptyId,
              activeAncestorIds: computeAncestorIdSet(latestDb, firstEmptyId),
              isEditingBlock: true,
              cursorRequest: { blockId: firstEmptyId, offset: 0, seq: nextSeq },
            }
          : {
              activeBlockId: null,
              activeAncestorIds: new Set(),
              isEditingBlock: false,
            }),
      });
    },

    zoomToBlock: (nodeId) => {
      if (!nodeId) {
        const loc: NavLocation = {
          viewMode: get().viewMode,
          activePageId: get().activePageId,
          zoomedBlockId: null,
        };
        set({
          ...loc,
          ...pushNavState(loc),
          activeBlockId: null,
          activeAncestorIds: new Set(),
          selectedBlockIds: [],
          selectedBlockIdSet: new Set(),
          isEditingBlock: false,
        });
        return;
      }
      const db = getDb();
      const node = db.nodes[nodeId];
      if (!node || node.deletedAt) return;
      if (node.parentId === null) {
        get().openPageById(node.id);
        return;
      }
      const loc: NavLocation = {
        viewMode: 'page',
        activePageId: node.rootId,
        zoomedBlockId: nodeId,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        activeBlockId: null,
        activeAncestorIds: new Set(),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        isEditingBlock: false,
      });
    },

    goBack: () => {
      const { navHistory, navIndex } = get();
      const db = getDb();
      let targetIdx = navIndex - 1;
      while (targetIdx >= 0) {
        const loc = navHistory[targetIdx];
        const rootOk =
          !loc.activePageId ||
          (db.nodes[loc.activePageId] && !db.nodes[loc.activePageId].deletedAt);
        const zoomOk =
          !loc.zoomedBlockId ||
          (db.nodes[loc.zoomedBlockId] && !db.nodes[loc.zoomedBlockId].deletedAt);
        if (rootOk && zoomOk) {
          set({
            ...loc,
            navIndex: targetIdx,
            activeBlockId: null,
            activeAncestorIds: new Set(),
            selectedBlockIds: [],
            selectedBlockIdSet: new Set(),
            isEditingBlock: false,
          });
          return;
        }
        targetIdx--;
      }
    },

    goForward: () => {
      const { navHistory, navIndex } = get();
      const db = getDb();
      let targetIdx = navIndex + 1;
      while (targetIdx < navHistory.length) {
        const loc = navHistory[targetIdx];
        const rootOk =
          !loc.activePageId ||
          (db.nodes[loc.activePageId] && !db.nodes[loc.activePageId].deletedAt);
        const zoomOk =
          !loc.zoomedBlockId ||
          (db.nodes[loc.zoomedBlockId] && !db.nodes[loc.zoomedBlockId].deletedAt);
        if (rootOk && zoomOk) {
          set({
            ...loc,
            navIndex: targetIdx,
            activeBlockId: null,
            activeAncestorIds: new Set(),
            selectedBlockIds: [],
            selectedBlockIdSet: new Set(),
            isEditingBlock: false,
          });
          return;
        }
        targetIdx++;
      }
    },
  };
}
