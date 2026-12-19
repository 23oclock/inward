import { create } from 'zustand';
import {
  type InwardDB,
  type TaskPriority,
  type TodoStatus,
  IndexedDBStorageAdapter,
  createChildBlock,
  createId,
  createSeedDB,
  cycleBlockTaskStatus,
  deleteBlock,
  ensureJournalPage,
  ensurePage,
  getAncestors,
  getJournalPages,
  getTodayDateString,
  getVisibleFlatBlocks,
  importMarkdownIntoPage,
  indentBlock,
  mergeBlockWithPrev,
  moveBlockDown,
  moveBlockToTarget,
  moveBlockUp,
  outdentBlock,
  renamePage,
  setBlockTaskStatus,
  splitBlock,
  toggleBlockTodo,
  toggleCollapse,
  updateBlockContent,
  updateBlockTaskMeta,
} from '@inward/core';

export type ViewMode = 'journals' | 'tasks' | 'page' | 'all-pages';
export type DeviceOverride = 'auto' | 'desktop' | 'mobile';

export interface RightSidebarItem {
  id: string;
  type: 'page' | 'block';
  targetId: string;
  collapsed: boolean;
}

export interface NavLocation {
  viewMode: ViewMode;
  activePageId: string | null;
  zoomedBlockId: string | null;
}

function sameLocation(a: NavLocation | undefined, b: NavLocation): boolean {
  return (
    Boolean(a) &&
    a!.viewMode === b.viewMode &&
    a!.activePageId === b.activePageId &&
    a!.zoomedBlockId === b.zoomedBlockId
  );
}

const storage = new IndexedDBStorageAdapter();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let lastTypingBlockId: string | null = null;
let lastTypingHistoryTime = 0;
let lastKnownCursorOffset = 0;

export function trackCursorOffset(offset: number) {
  lastKnownCursorOffset = offset;
}

function computeAncestorIdSet(db: InwardDB, blockId: string | null): Set<string> {
  if (!blockId) return new Set();
  return new Set(getAncestors(db, blockId).map((b) => b.id));
}

function scheduleSave(db: InwardDB) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void storage.save(db);
  }, 800);
}

interface InwardState {
  db: InwardDB;
  ready: boolean;
  past: InwardDB[];
  future: InwardDB[];

  viewMode: ViewMode;
  activePageId: string | null;
  zoomedBlockId: string | null;
  navHistory: NavLocation[];
  navIndex: number;
  activeBlockId: string | null;
  activeAncestorIds: Set<string>;
  isEditingBlock: boolean;
  cursorRequest: { blockId: string; offset: number; seq: number } | null;

  deviceOverride: DeviceOverride;
  searchOpen: boolean;
  exportOpen: boolean;
  rightSidebarOpen: boolean;
  rightSidebarItems: RightSidebarItem[];
  draggedBlockId: string | null;
  toastMessage: string | null;

  init: () => Promise<void>;
  setDeviceOverride: (mode: DeviceOverride) => void;
  setSearchOpen: (open: boolean) => void;
  setExportOpen: (open: boolean) => void;
  setRightSidebarOpen: (open: boolean) => void;
  openInRightSidebar: (type: 'page' | 'block', targetId: string) => void;
  openPageTitleInRightSidebar: (title: string) => void;
  closeRightSidebarItem: (itemId: string) => void;
  toggleRightSidebarItem: (itemId: string) => void;
  showToast: (msg: string) => void;

  openJournals: () => void;
  openTasks: () => void;
  openAllPages: () => void;
  openPageById: (pageId: string, focusBlockId?: string) => void;
  openPageByTitle: (title: string) => void;
  renamePageTitle: (pageId: string, newTitle: string) => boolean;
  addChildToBlock: (parentBlockId: string) => void;
  zoomToBlock: (blockId: string | null) => void;
  goBack: () => void;
  goForward: () => void;
  selectBlock: (blockId: string | null) => void;
  startEditingBlock: (blockId: string, cursorOffset?: number) => void;
  stopEditingBlock: () => void;
  setActiveBlock: (blockId: string | null, cursorOffset?: number) => void;

  updateBlock: (blockId: string, content: string) => void;
  getCurrentVisibleOrder: () => string[];
  split: (blockId: string, cursorOffset: number) => void;
  mergeWithPrev: (blockId: string) => void;
  indent: (blockId: string, cursorOffset?: number) => void;
  outdent: (blockId: string, cursorOffset?: number) => void;
  moveUp: (blockId: string, cursorOffset?: number) => void;
  moveDown: (blockId: string, cursorOffset?: number) => void;
  setDraggedBlockId: (blockId: string | null) => void;
  dropBlock: (
    sourceBlockId: string,
    targetBlockId: string,
    position: 'before' | 'after' | 'inside',
  ) => void;
  toggleCollapseBlock: (blockId: string) => void;
  toggleTodo: (blockId: string) => void;
  cycleTaskStatus: (blockId: string) => void;
  setTaskStatus: (blockId: string, status: TodoStatus | null) => void;
  updateTaskMeta: (
    blockId: string,
    meta: {
      scheduled?: string | null;
      deadline?: string | null;
      priority?: TaskPriority | null;
    },
  ) => void;
  quickAddTask: (
    text: string,
    options?: { status?: TodoStatus; scheduled?: string | null; deadline?: string | null; priority?: TaskPriority | null },
  ) => void;
  removeBlock: (blockId: string) => void;
  insertWikiLink: (blockId: string) => void;
  insertMath: (blockId: string) => void;
  importMarkdownToActivePage: (markdown: string) => void;
  restoreFromJson: (jsonText: string) => boolean;

  undo: () => void;
  redo: () => void;
  resetDemoData: () => void;
}

const MAX_HISTORY = 60;
const MAX_NAV_HISTORY = 50;

export const useInwardStore = create<InwardState>((set, get) => {
  const pushNavState = (loc: NavLocation) => {
    const { navHistory, navIndex } = get();
    if (sameLocation(navHistory[navIndex], loc)) {
      return {};
    }
    const base = navHistory.slice(0, navIndex + 1);
    const next = [...base, loc].slice(-MAX_NAV_HISTORY);
    return {
      navHistory: next,
      navIndex: next.length - 1,
    };
  };

  const commit = (
    nextDb: InwardDB,
    extra?: {
      focusBlockId?: string;
      cursorOffset?: number;
      recordHistory?: boolean;
      forceEditing?: boolean;
    },
  ) => {
    const prevDb = get().db;
    if (nextDb === prevDb && !extra?.focusBlockId) return;

    const recordHistory = extra?.recordHistory !== false;
    const nextPast =
      recordHistory && nextDb !== prevDb
        ? [...get().past.slice(-(MAX_HISTORY - 1)), prevDb]
        : get().past;

    const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
    const nextEditing =
      extra?.forceEditing !== undefined ? extra.forceEditing : get().isEditingBlock;

    const nextBlockId = extra?.focusBlockId ?? get().activeBlockId;
    const shouldRecomputeAncestors =
      extra?.focusBlockId !== undefined ||
      nextDb.blocks !== prevDb.blocks;

    set({
      db: nextDb,
      past: nextPast,
      future: recordHistory && nextDb !== prevDb ? [] : get().future,
      ...(shouldRecomputeAncestors && nextBlockId
        ? { activeAncestorIds: computeAncestorIdSet(nextDb, nextBlockId) }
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
                      (extra.focusBlockId === get().activeBlockId
                        ? lastKnownCursorOffset
                        : 99999),
                    seq: nextSeq,
                  },
                }
              : {}),
          }
        : {}),
    });

    if (nextDb !== prevDb) {
      scheduleSave(nextDb);
    }
  };

  return {
    db: createSeedDB(),
    ready: false,
    past: [],
    future: [],

    viewMode: 'journals',
    activePageId: null,
    zoomedBlockId: null,
    navHistory: [],
    navIndex: -1,
    activeBlockId: null,
    activeAncestorIds: new Set<string>(),
    isEditingBlock: false,
    cursorRequest: null,

    deviceOverride: 'auto',
    searchOpen: false,
    exportOpen: false,
    rightSidebarOpen: false,
    rightSidebarItems: [],
    draggedBlockId: null,
    toastMessage: null,

    init: async () => {
      const loaded = await storage.load();
      let db = loaded && Object.keys(loaded.pages).length > 0 ? loaded : createSeedDB();
      const todayRes = ensureJournalPage(db, getTodayDateString());
      db = todayRes.db;
      await storage.save(db);
      const initialLoc: NavLocation = {
        viewMode: 'journals',
        activePageId: todayRes.page.id,
        zoomedBlockId: null,
      };
      set({
        db,
        ready: true,
        ...initialLoc,
        navHistory: [initialLoc],
        navIndex: 0,
      });
    },

    setDeviceOverride: (deviceOverride) => set({ deviceOverride }),
    setSearchOpen: (searchOpen) => set({ searchOpen }),
    setExportOpen: (exportOpen) => set({ exportOpen }),
    setRightSidebarOpen: (rightSidebarOpen) => set({ rightSidebarOpen }),
    openInRightSidebar: (type, targetId) => {
      const existing = get().rightSidebarItems.find(
        (item) => item.type === type && item.targetId === targetId,
      );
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
        id: `${type}_${targetId}`,
        type,
        targetId,
        collapsed: false,
      };
      set({
        rightSidebarOpen: true,
        rightSidebarItems: [newItem, ...get().rightSidebarItems],
      });
    },
    openPageTitleInRightSidebar: (title) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      const res = ensurePage(get().db, trimmed);
      if (res.db !== get().db) {
        commit(res.db, { recordHistory: true });
      }
      get().openInRightSidebar('page', res.page.id);
    },
    closeRightSidebarItem: (itemId) => {
      const next = get().rightSidebarItems.filter((i) => i.id !== itemId);
      set({
        rightSidebarItems: next,
        rightSidebarOpen: next.length > 0 ? get().rightSidebarOpen : false,
      });
    },
    toggleRightSidebarItem: (itemId) => {
      set({
        rightSidebarItems: get().rightSidebarItems.map((i) =>
          i.id === itemId ? { ...i, collapsed: !i.collapsed } : i,
        ),
      });
    },
    showToast: (msg) => {
      set({ toastMessage: msg });
      setTimeout(() => {
        if (get().toastMessage === msg) {
          set({ toastMessage: null });
        }
      }, 2200);
    },

    openJournals: () => {
      const todayRes = ensureJournalPage(get().db, getTodayDateString());
      if (todayRes.db !== get().db) {
        commit(todayRes.db, { recordHistory: false });
      }
      const loc: NavLocation = {
        viewMode: 'journals',
        activePageId: todayRes.page.id,
        zoomedBlockId: null,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        activeBlockId: null,
        activeAncestorIds: new Set(),
        isEditingBlock: false,
      });
    },

    openTasks: () => {
      const loc: NavLocation = {
        viewMode: 'tasks',
        activePageId: get().activePageId,
        zoomedBlockId: null,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        activeBlockId: null,
        activeAncestorIds: new Set(),
        isEditingBlock: false,
      });
    },

    openAllPages: () => {
      const loc: NavLocation = {
        viewMode: 'all-pages',
        activePageId: get().activePageId,
        zoomedBlockId: null,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        activeBlockId: null,
        activeAncestorIds: new Set(),
        isEditingBlock: false,
      });
    },

    openPageById: (pageId, focusBlockId) => {
      const page = get().db.pages[pageId];
      if (!page || page.deletedAt) return;
      const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
      const loc: NavLocation = {
        viewMode: 'page',
        activePageId: pageId,
        zoomedBlockId: null,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        ...(focusBlockId
          ? {
              activeBlockId: focusBlockId,
              activeAncestorIds: computeAncestorIdSet(get().db, focusBlockId),
              isEditingBlock: true,
              cursorRequest: { blockId: focusBlockId, offset: 99999, seq: nextSeq },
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
      if (!trimmed) return;
      const res = ensurePage(get().db, trimmed);
      if (res.db !== get().db) {
        commit(res.db, { recordHistory: true });
      }
      const loc: NavLocation = {
        viewMode: 'page',
        activePageId: res.page.id,
        zoomedBlockId: null,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        activeBlockId: null,
        activeAncestorIds: new Set(),
        isEditingBlock: false,
      });
    },

    renamePageTitle: (pageId, newTitle) => {
      const res = renamePage(get().db, pageId, newTitle);
      if (res.error) {
        get().showToast(res.error);
        return false;
      }
      if (res.db !== get().db) {
        commit(res.db, { recordHistory: true });
        get().showToast('页面标题已更新，双链已同步');
      }
      return true;
    },

    addChildToBlock: (parentBlockId) => {
      const res = createChildBlock(get().db, parentBlockId);
      commit(res.db, {
        focusBlockId: res.focusBlockId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
      });
    },

    zoomToBlock: (blockId) => {
      if (!blockId) {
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
          isEditingBlock: false,
        });
        return;
      }
      const block = get().db.blocks[blockId];
      if (!block || block.deletedAt) return;
      const loc: NavLocation = {
        viewMode: 'page',
        activePageId: block.pageId,
        zoomedBlockId: blockId,
      };
      set({
        ...loc,
        ...pushNavState(loc),
        activeBlockId: null,
        activeAncestorIds: new Set(),
        isEditingBlock: false,
      });
    },

    goBack: () => {
      const { navHistory, navIndex, db } = get();
      let targetIdx = navIndex - 1;
      while (targetIdx >= 0) {
        const loc = navHistory[targetIdx];
        const pageOk = !loc.activePageId || (db.pages[loc.activePageId] && !db.pages[loc.activePageId].deletedAt);
        const blockOk = !loc.zoomedBlockId || (db.blocks[loc.zoomedBlockId] && !db.blocks[loc.zoomedBlockId].deletedAt);
        if (pageOk && blockOk) {
          set({
            ...loc,
            navIndex: targetIdx,
            activeBlockId: null,
            activeAncestorIds: new Set(),
            isEditingBlock: false,
          });
          return;
        }
        targetIdx--;
      }
    },

    goForward: () => {
      const { navHistory, navIndex, db } = get();
      let targetIdx = navIndex + 1;
      while (targetIdx < navHistory.length) {
        const loc = navHistory[targetIdx];
        const pageOk = !loc.activePageId || (db.pages[loc.activePageId] && !db.pages[loc.activePageId].deletedAt);
        const blockOk = !loc.zoomedBlockId || (db.blocks[loc.zoomedBlockId] && !db.blocks[loc.zoomedBlockId].deletedAt);
        if (pageOk && blockOk) {
          set({
            ...loc,
            navIndex: targetIdx,
            activeBlockId: null,
            activeAncestorIds: new Set(),
            isEditingBlock: false,
          });
          return;
        }
        targetIdx++;
      }
    },

    selectBlock: (blockId) => {
      set({
        activeBlockId: blockId,
        activeAncestorIds: computeAncestorIdSet(get().db, blockId),
        isEditingBlock: false,
      });
    },

    startEditingBlock: (blockId, cursorOffset) => {
      const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
      set({
        activeBlockId: blockId,
        activeAncestorIds: computeAncestorIdSet(get().db, blockId),
        isEditingBlock: true,
        cursorRequest: {
          blockId,
          offset: cursorOffset ?? 99999,
          seq: nextSeq,
        },
      });
    },

    stopEditingBlock: () => {
      set({ isEditingBlock: false });
    },

    setActiveBlock: (blockId, cursorOffset) => {
      if (!blockId) {
        set({
          activeBlockId: null,
          activeAncestorIds: new Set(),
          isEditingBlock: false,
        });
        return;
      }
      const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
      set({
        activeBlockId: blockId,
        activeAncestorIds: computeAncestorIdSet(get().db, blockId),
        isEditingBlock: true,
        ...(cursorOffset !== undefined
          ? { cursorRequest: { blockId, offset: cursorOffset, seq: nextSeq } }
          : {}),
      });
    },

    updateBlock: (blockId, content) => {
      const nextDb = updateBlockContent(get().db, blockId, content);
      const now = Date.now();
      const shouldSnapshot =
        lastTypingBlockId !== blockId || now - lastTypingHistoryTime > 1000;
      if (shouldSnapshot) {
        lastTypingBlockId = blockId;
        lastTypingHistoryTime = now;
      }
      commit(nextDb, { recordHistory: shouldSnapshot });
    },

    getCurrentVisibleOrder: () => {
      const { db, viewMode, activePageId, zoomedBlockId } = get();
      if (viewMode === 'journals') {
        return getJournalPages(db).flatMap((p) =>
          getVisibleFlatBlocks(db, p.rootBlockIds),
        );
      }
      if (viewMode === 'page' && activePageId) {
        const page = db.pages[activePageId];
        if (!page) return [];
        if (zoomedBlockId && db.blocks[zoomedBlockId]) {
          return getVisibleFlatBlocks(db, db.blocks[zoomedBlockId].children);
        }
        return getVisibleFlatBlocks(db, page.rootBlockIds);
      }
      return [];
    },

    split: (blockId, cursorOffset) => {
      lastTypingBlockId = null;
      const res = splitBlock(get().db, blockId, cursorOffset);
      commit(res.db, {
        focusBlockId: res.focusBlockId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
      });
    },

    mergeWithPrev: (blockId) => {
      lastTypingBlockId = null;
      const visibleOrder = get().getCurrentVisibleOrder();
      const res = mergeBlockWithPrev(get().db, blockId, visibleOrder);
      commit(res.db, {
        focusBlockId: res.focusBlockId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
      });
    },

    indent: (blockId, cursorOffset) => {
      const res = indentBlock(get().db, blockId);
      commit(res.db, {
        focusBlockId: res.focusBlockId,
        cursorOffset,
      });
    },

    outdent: (blockId, cursorOffset) => {
      const res = outdentBlock(get().db, blockId, get().zoomedBlockId);
      commit(res.db, {
        focusBlockId: res.focusBlockId,
        cursorOffset,
      });
    },

    moveUp: (blockId, cursorOffset) => {
      const res = moveBlockUp(get().db, blockId);
      commit(res.db, {
        focusBlockId: res.focusBlockId,
        cursorOffset,
      });
    },

    moveDown: (blockId, cursorOffset) => {
      const res = moveBlockDown(get().db, blockId);
      commit(res.db, {
        focusBlockId: res.focusBlockId,
        cursorOffset,
      });
    },

    setDraggedBlockId: (draggedBlockId) => set({ draggedBlockId }),

    dropBlock: (sourceBlockId, targetBlockId, position) => {
      lastTypingBlockId = null;
      const res = moveBlockToTarget(get().db, sourceBlockId, targetBlockId, position);
      set({ draggedBlockId: null });
      if (res.db !== get().db) {
        commit(res.db);
      }
    },

    toggleCollapseBlock: (blockId) => {
      const nextDb = toggleCollapse(get().db, blockId);
      commit(nextDb, { recordHistory: false });
    },

    toggleTodo: (blockId) => {
      const nextDb = toggleBlockTodo(get().db, blockId);
      commit(nextDb);
    },

    cycleTaskStatus: (blockId) => {
      const nextDb = cycleBlockTaskStatus(get().db, blockId);
      commit(nextDb);
    },

    setTaskStatus: (blockId, status) => {
      const nextDb = setBlockTaskStatus(get().db, blockId, status);
      commit(nextDb);
    },

    updateTaskMeta: (blockId, meta) => {
      const nextDb = updateBlockTaskMeta(get().db, blockId, meta);
      commit(nextDb);
    },

    quickAddTask: (text, options) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const todayStr = getTodayDateString();
      const todayRes = ensureJournalPage(get().db, todayStr);
      let nextDb = todayRes.db;
      const page = nextDb.pages[todayRes.page.id];
      const status: TodoStatus = options?.status ?? 'TODO';
      const newId = createId();
      const now = Date.now();
      const content = `${status} ${trimmed}`;

      // Append to today's journal root blocks (reuse if the only root block is empty)
      const firstRoot =
        page.rootBlockIds.length === 1 ? nextDb.blocks[page.rootBlockIds[0]] : null;
      let targetId = newId;
      if (firstRoot && !firstRoot.deletedAt && firstRoot.content.trim() === '' && firstRoot.children.length === 0) {
        targetId = firstRoot.id;
        nextDb = updateBlockContent(nextDb, targetId, content);
      } else {
        nextDb = {
          ...nextDb,
          pages: {
            ...nextDb.pages,
            [page.id]: {
              ...page,
              rootBlockIds: [...page.rootBlockIds, newId],
              updatedAt: now,
            },
          },
          blocks: {
            ...nextDb.blocks,
            [newId]: {
              id: newId,
              pageId: page.id,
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
        nextDb = updateBlockContent(nextDb, newId, content);
      }

      if (options?.scheduled !== undefined || options?.deadline !== undefined || options?.priority !== undefined) {
        nextDb = updateBlockTaskMeta(nextDb, targetId, {
          scheduled: options.scheduled,
          deadline: options.deadline,
          priority: options.priority,
        });
      }

      commit(nextDb);
      get().showToast('已添加任务到今日日记');
    },

    removeBlock: (blockId) => {
      lastTypingBlockId = null;
      const visibleOrder = get().getCurrentVisibleOrder();
      const res = deleteBlock(get().db, blockId, visibleOrder);
      commit(res.db, {
        focusBlockId: res.focusBlockId,
        cursorOffset: res.cursorOffset,
      });
    },

    insertWikiLink: (blockId) => {
      const block = get().db.blocks[blockId];
      if (!block) return;
      const nextContent = `${block.content}[[]]`;
      const nextDb = updateBlockContent(get().db, blockId, nextContent);
      commit(nextDb, {
        focusBlockId: blockId,
        cursorOffset: nextContent.length - 2,
        forceEditing: true,
      });
    },

    insertMath: (blockId) => {
      const block = get().db.blocks[blockId];
      if (!block) return;
      const nextContent = `${block.content}$$`;
      const nextDb = updateBlockContent(get().db, blockId, nextContent);
      commit(nextDb, {
        focusBlockId: blockId,
        cursorOffset: nextContent.length - 1,
        forceEditing: true,
      });
    },

    importMarkdownToActivePage: (markdown) => {
      const pageId = get().activePageId;
      if (!pageId) return;
      const nextDb = importMarkdownIntoPage(get().db, pageId, markdown, createId);
      commit(nextDb);
      get().showToast('已导入 Markdown 到当前页面');
    },

    restoreFromJson: (jsonText) => {
      try {
        const parsed = JSON.parse(jsonText) as Partial<InwardDB>;
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          !parsed.pages ||
          typeof parsed.pages !== 'object' ||
          !parsed.blocks ||
          typeof parsed.blocks !== 'object'
        ) {
          get().showToast('备份文件格式不正确');
          return false;
        }
        const restored: InwardDB = {
          version: typeof parsed.version === 'number' ? parsed.version : 1,
          pages: parsed.pages,
          blocks: parsed.blocks,
        };
        const todayRes = ensureJournalPage(restored, getTodayDateString());
        const initialLoc: NavLocation = {
          viewMode: 'journals',
          activePageId: todayRes.page.id,
          zoomedBlockId: null,
        };
        commit(todayRes.db);
        set({
          ...initialLoc,
          navHistory: [initialLoc],
          navIndex: 0,
          activeBlockId: null,
          activeAncestorIds: new Set(),
          isEditingBlock: false,
        });
        get().showToast(
          `已恢复 ${Object.keys(todayRes.db.pages).length} 个页面`,
        );
        return true;
      } catch {
        get().showToast('JSON 解析失败，请检查备份文件');
        return false;
      }
    },

    undo: () => {
      const { past, db, future } = get();
      if (past.length === 0) return;
      const prev = past[past.length - 1];
      set({
        db: prev,
        past: past.slice(0, -1),
        future: [db, ...future.slice(0, MAX_HISTORY - 1)],
      });
      scheduleSave(prev);
      get().showToast('已撤销');
    },

    redo: () => {
      const { past, db, future } = get();
      if (future.length === 0) return;
      const next = future[0];
      set({
        db: next,
        past: [...past, db],
        future: future.slice(1),
      });
      scheduleSave(next);
      get().showToast('已重做');
    },

    resetDemoData: () => {
      const fresh = createSeedDB();
      const todayRes = ensureJournalPage(fresh, getTodayDateString());
      const initialLoc: NavLocation = {
        viewMode: 'journals',
        activePageId: todayRes.page.id,
        zoomedBlockId: null,
      };
      commit(todayRes.db);
      set({
        ...initialLoc,
        navHistory: [initialLoc],
        navIndex: 0,
        activeBlockId: null,
        activeAncestorIds: new Set(),
        isEditingBlock: false,
      });
      get().showToast('已重置示例数据');
    },
  };
});
