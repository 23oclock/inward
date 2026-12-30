import { create } from 'zustand';
import {
  type SyncConfig,
  executeSync,
  loadSyncConfig,
  saveSyncConfig,
} from '../utils/syncClient';
import {
  loadFullWidth,
  loadOrgCycleMode,
  loadVimMode,
  saveFullWidth,
  saveOrgCycleMode,
  saveVimMode,
} from '../utils/uiPrefs';
import {
  type CustomShortcutsMap,
  type ShortcutId,
  loadCustomShortcuts,
  saveCustomShortcuts,
} from '../utils/shortcuts';
import { createAdaptiveStorageAdapter } from '../utils/nativeStorage';
import {
  clearCachedClipboardBlocks,
  getCachedClipboardBlocks,
  writeBlocksToClipboard,
} from '../utils/blockClipboard';
import {
  type DatabaseView,
  type DatabaseViewScope,
  type InwardClipboardPayload,
  type InwardDB,
  type PropertyDef,
  type PropertyType,
  type PropertyValue,
  type SelectOption,
  type SerializedNodeSubtree,
  type TaskPriority,
  type TodoStatus,
  DEFAULT_ALL_PAGES_VIEW_ID,
  DEFAULT_TASKS_VIEW_ID,
  addNodeTag,
  createChildNode,
  createEmptyDB,
  createId,
  deleteNodeTimeLog,
  createPropertyDef,
  createSeedDB,
  createViewNode,
  cycleNodeTaskStatus,
  deleteNode,
  deleteNodes,
  deletePropertyDef,
  emptyTrash,
  ensureJournalNode,
  ensureRootNode,
  ensureSystemViewNodes,
  expandSelectionUpward,
  exportNodesToMarkdown,
  findTagNodeByName,
  getAncestors,
  getJournalNodes,
  getTodayDateString,
  getVisibleFlatNodes,
  importMarkdownIntoRoot,
  indentNode,
  insertNodeSubtrees,
  liftNodeInlineTags,
  makeChildNode,
  mergeInwardDB,
  mergeNodeWithPrev,
  moveNodeDown,
  moveNodeToTarget,
  moveNodeUp,
  normalizeInwardDB,
  normalizeSelectedBlockIds,
  orgCycleGlobal,
  orgCycleNode,
  outdentNode,
  parseMarkdownToSubtrees,
  promoteNodeToRoot,
  pruneEmptyPastJournals,
  purgeNode,
  removeNodeProperty,
  removeNodeTag,
  renameRootNode,
  restoreNode,
  resetNodeTimer,
  serializeNodesToPayload,
  setNodeExtendsTags,
  setNodeProperty,
  setNodeSchemaProperties,
  setNodeTaskStatus,
  setTaskStatusInContent,
  splitNode,
  toggleCollapse,
  toggleNodeFavorite,
  toggleNodeFullWidth,
  toggleNodeTimer,
  toggleNodeTodo,
  toggleNodeViewConfig,
  updateNodeContent,
  updateNodeTaskMeta,
  updateNodeViewConfig,
  updatePropertyDef,
} from '@inward/core';

export type ViewMode = 'journals' | 'page';
export type ToastAction = { label: string; onClick: () => void };
export type MobileComposerMode =
  | { kind: 'create' }
  | { kind: 'edit'; nodeId: string }
  | { kind: 'reply'; parentId: string }
  | { kind: 'insertAfter'; afterNodeId: string }
  | { kind: 'menu'; nodeId: string };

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

function sameLocation(a: NavLocation | undefined, b: NavLocation): boolean {
  return (
    Boolean(a) &&
    a!.viewMode === b.viewMode &&
    a!.activePageId === b.activePageId &&
    a!.zoomedBlockId === b.zoomedBlockId
  );
}

const storage = createAdaptiveStorageAdapter();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let lastTypingNodeId: string | null = null;
let lastTypingHistoryTime = 0;
let lastKnownCursorOffset = 0;

export function trackCursorOffset(offset: number) {
  lastKnownCursorOffset = offset;
}

function computeAncestorIdSet(db: InwardDB, nodeId: string | null): Set<string> {
  if (!nodeId) return new Set();
  return new Set(
    getAncestors(db, nodeId)
      .filter((n) => n.parentId !== null)
      .map((n) => n.id),
  );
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
  selectedBlockIds: string[];
  selectedBlockIdSet: Set<string>;
  selectionAnchorId: string | null;
  selectionFocusId: string | null;
  isEditingBlock: boolean;
  cursorRequest: { blockId: string; offset: number; seq: number } | null;

  searchOpen: boolean;
  exportOpen: boolean;
  trashOpen: boolean;
  syncOpen: boolean;
  shortcutsOpen: boolean;
  updateOpen: boolean;
  customShortcuts: CustomShortcutsMap;
  syncConfig: SyncConfig;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  lastSyncError: string | null;
  rightSidebarOpen: boolean;
  rightSidebarItems: RightSidebarItem[];
  draggedBlockId: string | null;
  mobileComposerMode: MobileComposerMode;
  clipboardBadge: { count: number; mode: 'copy' | 'cut' } | null;
  vimMode: boolean;
  vimSubMode: 'normal' | 'insert' | 'visual';
  orgCycleMode: boolean;
  fullWidth: boolean;
  toastMessage: string | null;
  toastAction: ToastAction | null;

  init: () => Promise<void>;
  setVimMode: (enabled: boolean) => void;
  setVimSubMode: (mode: 'normal' | 'insert' | 'visual') => void;
  setOrgCycleMode: (enabled: boolean) => void;
  setFullWidth: (enabled: boolean) => void;
  orgCycleBlock: (nodeId: string) => void;
  orgCycleGlobalView: (explicitRootIds?: string[]) => void;
  toggleJournalCollapsed: (journalId: string) => void;
  toggleAllJournalsCollapsed: () => boolean;
  insertEmptySiblingAndEdit: (anchorNodeId: string, position: 'before' | 'after') => void;
  vimCutBlock: (nodeId: string) => void;
  vimYankBlock: (nodeId: string) => void;
  vimPasteBlocks: (anchorNodeId: string | null, position: 'after' | 'before') => boolean;
  vimChangeBlock: (nodeId: string) => void;
  vimSetAllCollapsed: (collapsed: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  setExportOpen: (open: boolean) => void;
  setTrashOpen: (open: boolean) => void;
  setSyncOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setUpdateOpen: (open: boolean) => void;
  setCustomShortcut: (id: ShortcutId, binding: string) => void;
  resetCustomShortcut: (id: ShortcutId) => void;
  resetAllShortcuts: () => void;
  updateSyncConfig: (next: SyncConfig) => void;
  syncNow: (showFeedback?: boolean) => Promise<void>;
  setRightSidebarOpen: (open: boolean) => void;
  openInRightSidebar: (nodeId: string) => void;
  openPageTitleInRightSidebar: (title: string) => void;
  closeRightSidebarItem: (itemId: string) => void;
  toggleRightSidebarItem: (itemId: string) => void;
  showToast: (msg: string, action?: ToastAction, durationMs?: number) => void;
  dismissToast: () => void;

  openJournals: () => void;
  openTasks: () => void;
  openAllPages: (viewId?: string) => void;
  toggleFavoriteNode: (nodeId: string) => void;
  toggleFullWidthNode: (nodeId: string) => void;
  toggleViewModeForNode: (nodeId: string) => void;
  openPageById: (rootId: string, focusNodeId?: string) => void;
  openPageByTitle: (title: string) => void;
  renamePageTitle: (rootId: string, newTitle: string) => boolean;
  promoteToPage: (nodeId: string) => boolean;
  addChildToBlock: (parentId: string) => void;
  zoomToBlock: (nodeId: string | null) => void;
  goBack: () => void;
  goForward: () => void;
  selectBlock: (nodeId: string | null) => void;
  startEditingBlock: (nodeId: string, cursorOffset?: number) => void;
  stopEditingBlock: () => void;
  setActiveBlock: (nodeId: string | null, cursorOffset?: number) => void;
  expandBlockSelection: (anchorBlockId?: string) => string[];
  setSelectedBlocks: (
    ids: string[],
    anchorId?: string | null,
    focusId?: string | null,
  ) => void;
  toggleBlockInSelection: (nodeId: string) => void;
  selectBlockRangeTo: (targetId: string) => void;
  extendBlockSelectionByStep: (direction: 'up' | 'down') => void;
  indentSelectedBlocks: () => void;
  outdentSelectedBlocks: () => void;
  moveSelectedBlocksUp: () => void;
  moveSelectedBlocksDown: () => void;
  batchAddTagToNodes: (nodeIds: string[], tag: string) => number;
  batchDeleteNodes: (nodeIds: string[]) => { deletedCount: number; skippedCount: number };
  clearBlockSelection: () => void;
  copySelectedBlocks: (directClipboardData?: DataTransfer | null) => number;
  cutSelectedBlocks: (directClipboardData?: DataTransfer | null) => number;
  deleteSelectedBlocks: (options?: { silentToast?: boolean }) => number;
  pasteNodesIntoSelection: (input: {
    payload: InwardClipboardPayload | null;
    plainText: string;
  }) => boolean;
  pasteNodesAtEditingBlock: (
    blockId: string,
    input: {
      payload: InwardClipboardPayload | null;
      plainText: string;
      selectionFrom: number;
      selectionTo: number;
      docLength: number;
    },
  ) => boolean;

  updateBlock: (nodeId: string, content: string) => void;
  getCurrentVisibleOrder: () => string[];
  split: (nodeId: string, cursorOffset: number) => void;
  mergeWithPrev: (nodeId: string) => void;
  indent: (nodeId: string, cursorOffset?: number) => void;
  outdent: (nodeId: string, cursorOffset?: number) => void;
  moveUp: (nodeId: string, cursorOffset?: number) => void;
  moveDown: (nodeId: string, cursorOffset?: number) => void;
  setDraggedBlockId: (nodeId: string | null) => void;
  setMobileComposerMode: (mode: MobileComposerMode) => void;
  clearMobileClipboard: () => void;
  mobileCopyNode: (nodeId: string) => void;
  mobileCutNode: (nodeId: string) => void;
  pasteCachedBlocksAt: (
    target:
      | { kind: 'before'; nodeId: string }
      | { kind: 'after'; nodeId: string }
      | { kind: 'child'; parentId: string }
      | { kind: 'page' },
  ) => boolean;
  createChildUnderParentWithFields: (
    parentId: string,
    content: string,
    init?: {
      tags?: string[];
      status?: TodoStatus;
      scheduled?: string | null;
      deadline?: string | null;
      priority?: TaskPriority | null;
      properties?: Record<string, PropertyValue>;
    },
  ) => string | null;
  createSiblingAfterWithFields: (
    afterNodeId: string,
    content: string,
    init?: {
      tags?: string[];
      status?: TodoStatus;
      scheduled?: string | null;
      deadline?: string | null;
      priority?: TaskPriority | null;
      properties?: Record<string, PropertyValue>;
    },
  ) => string | null;
  dropBlock: (
    sourceId: string,
    targetId: string,
    position: 'before' | 'after' | 'inside',
  ) => void;
  toggleCollapseBlock: (nodeId: string) => void;
  toggleTodo: (nodeId: string) => void;
  cycleTaskStatus: (nodeId: string) => void;
  setTaskStatus: (nodeId: string, status: TodoStatus | null) => void;
  updateTaskMeta: (
    nodeId: string,
    meta: {
      scheduled?: string | null;
      deadline?: string | null;
      priority?: TaskPriority | null;
      reminderOffset?: number | null;
    },
  ) => void;
  toggleTaskTimer: (nodeId: string) => void;
  resetTaskTimer: (nodeId: string) => void;
  deleteTaskTimeLog: (nodeId: string, logIndex: number) => void;
  quickAddTask: (
    text: string,
    options?: {
      status?: TodoStatus;
      scheduled?: string | null;
      deadline?: string | null;
      priority?: TaskPriority | null;
      properties?: Record<string, PropertyValue>;
      tags?: string[];
    },
  ) => void;
  removeBlock: (nodeId: string, cleanedContent?: string) => void;
  removePage: (rootId: string) => boolean;
  restoreTrashedNode: (nodeId: string) => void;
  purgeTrashedNode: (nodeId: string) => void;
  emptyAllTrash: () => void;

  // Unified Node Properties, Supertag Templates & Multi-dimensional Views
  addPropertyDef: (
    name: string,
    type: PropertyType,
    options?: SelectOption[],
  ) => PropertyDef;
  editPropertyDef: (
    propId: string,
    patch: Partial<Pick<PropertyDef, 'name' | 'type' | 'options'>>,
  ) => void;
  removePropertyDef: (propId: string) => void;
  setNodeProp: (nodeId: string, propId: string, value: PropertyValue) => void;
  removeNodeProp: (nodeId: string, propId: string) => void;
  addTagToNode: (nodeId: string, tag: string) => void;
  removeTagFromNode: (nodeId: string, tag: string) => void;
  setTagSchemaProps: (rootNodeId: string, propertyIds: string[]) => void;
  setTagExtends: (rootNodeId: string, parentTagIds: string[]) => void;
  addParentTagByTitle: (rootNodeId: string, parentTitle: string) => void;

  createView: (input: {
    name: string;
    scope?: DatabaseViewScope;
    parentId?: string | null;
    afterNodeId?: string;
    layout?: 'table' | 'list';
    favorited?: boolean;
    filters?: DatabaseView['filters'];
    sorts?: DatabaseView['sorts'];
    groupBy?: string | null;
    columns?: DatabaseView['columns'];
  }) => DatabaseView;
  updateView: (
    viewId: string,
    patch: Partial<Omit<DatabaseView, 'id' | 'createdAt'>>,
    baseViewFallback?: DatabaseView,
  ) => void;
  removeView: (viewId: string) => void;
  createRootWithFields: (
    title: string,
    init?: { properties?: Record<string, PropertyValue>; tags?: string[] },
  ) => string | null;
  createChildInTodayWithFields: (
    content: string,
    init?: {
      properties?: Record<string, PropertyValue>;
      tags?: string[];
      status?: TodoStatus;
      priority?: TaskPriority;
      scheduled?: string;
    },
  ) => string | null;
  ingestQuickCaptures: (
    items: Array<{ id: string; content: string; journalDate: string; createdAt: number }>,
  ) => number;

  insertWikiLink: (nodeId: string) => void;
  insertMath: (nodeId: string) => void;
  importMarkdownToActivePage: (markdown: string) => void;
  restoreFromJson: (jsonText: string) => boolean;

  undo: () => void;
  redo: () => void;
  resetDemoData: () => void;
  seedSamplePastJournals: () => void;
}

const MAX_HISTORY = 60;
const MAX_NAV_HISTORY = 50;

export const useInwardStore = create<InwardState>((set, get) => {
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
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
      triggerSync?: boolean;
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
      extra?.focusBlockId !== undefined || nextDb.nodes !== prevDb.nodes;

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
      const sc = get().syncConfig;
      if (extra?.triggerSync !== false && sc.provider !== 'none' && sc.autoSync) {
        if (autoSyncTimer) clearTimeout(autoSyncTimer);
        autoSyncTimer = setTimeout(() => {
          void get().syncNow(false);
        }, 3000);
      }
    }
  };

  return {
    db: ensureSystemViewNodes(createEmptyDB()),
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
    selectedBlockIds: [],
    selectedBlockIdSet: new Set<string>(),
    selectionAnchorId: null,
    selectionFocusId: null,
    isEditingBlock: false,
    cursorRequest: null,

    searchOpen: false,
    exportOpen: false,
    trashOpen: false,
    syncOpen: false,
    shortcutsOpen: false,
    updateOpen: false,
    customShortcuts: loadCustomShortcuts(),
    syncConfig: loadSyncConfig(),
    syncStatus: 'idle',
    lastSyncError: null,
    rightSidebarOpen: false,
    rightSidebarItems: [],
    draggedBlockId: null,
    mobileComposerMode: { kind: 'create' },
    clipboardBadge: null,
    vimMode: loadVimMode(),
    vimSubMode: 'normal',
    orgCycleMode: loadOrgCycleMode(),
    fullWidth: loadFullWidth(),
    toastMessage: null,
    toastAction: null,

    init: async () => {
      try {
        const loaded = await storage.load();
        let db =
          loaded && loaded.version === 2 && Object.keys(loaded.nodes).length > 0
            ? normalizeInwardDB(loaded)
            : createEmptyDB();
        db = ensureSystemViewNodes(db);
        const todayStr = getTodayDateString();
        const todayRes = ensureJournalNode(db, todayStr);
        db = pruneEmptyPastJournals(todayRes.db, todayStr).db;
        await storage.save(db);
        const initialLoc: NavLocation = {
          viewMode: 'journals',
          activePageId: todayRes.node.id,
          zoomedBlockId: null,
        };
        set({
          db,
          ready: true,
          ...initialLoc,
          navHistory: [initialLoc],
          navIndex: 0,
        });
      } catch (err) {
        console.error('[Inward init failed]', err);
        const fallback = ensureSystemViewNodes(createEmptyDB());
        const todayRes = ensureJournalNode(fallback, getTodayDateString());
        const initialLoc: NavLocation = {
          viewMode: 'journals',
          activePageId: todayRes.node.id,
          zoomedBlockId: null,
        };
        // Note: intentionally do NOT overwrite storage on load error so user data stays safe
        set({
          db: todayRes.db,
          ready: true,
          ...initialLoc,
          navHistory: [initialLoc],
          navIndex: 0,
          toastMessage: '本地数据加载异常，已以安全模式打开（刷新可重试）',
        });
      }
    },

    setSearchOpen: (searchOpen) => set({ searchOpen }),
    setExportOpen: (exportOpen) => set({ exportOpen }),
    setTrashOpen: (trashOpen) => set({ trashOpen }),
    setSyncOpen: (syncOpen) => set({ syncOpen }),
    setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
    setUpdateOpen: (updateOpen) => set({ updateOpen }),
    setCustomShortcut: (id, binding) => {
      const next = { ...get().customShortcuts, [id]: binding };
      saveCustomShortcuts(next);
      set({ customShortcuts: next });
    },
    resetCustomShortcut: (id) => {
      const next = { ...get().customShortcuts };
      delete next[id];
      saveCustomShortcuts(next);
      set({ customShortcuts: next });
    },
    resetAllShortcuts: () => {
      saveCustomShortcuts({});
      set({ customShortcuts: {} });
      get().showToast('已恢复全部默认快捷键');
    },
    setVimMode: (enabled) => {
      saveVimMode(enabled);
      set({
        vimMode: enabled,
        vimSubMode: get().isEditingBlock ? 'insert' : 'normal',
      });
      get().showToast(enabled ? '已开启 Vim 模式（Esc 切回 Normal）' : '已关闭 Vim 模式');
    },
    setVimSubMode: (vimSubMode) => set({ vimSubMode }),
    setFullWidth: (enabled) => {
      saveFullWidth(enabled);
      set({ fullWidth: enabled });
    },
    insertEmptySiblingAndEdit: (anchorNodeId, position) => {
      const curDb = get().db;
      const anchor = curDb.nodes[anchorNodeId];
      if (!anchor || anchor.deletedAt) return;
      const now = Date.now();
      const targetParentId = anchor.parentId ?? anchor.id;
      const parent = curDb.nodes[targetParentId];
      if (!parent || parent.deletedAt) return;

      const created = makeChildNode(
        parent.parentId === null ? parent.id : parent.rootId,
        parent.id,
        '',
        now,
      );
      const nextChildren = [...parent.children];
      if (anchor.parentId === null) {
        if (position === 'before') nextChildren.unshift(created.id);
        else nextChildren.push(created.id);
      } else {
        const idx = nextChildren.indexOf(anchorNodeId);
        if (idx >= 0) {
          nextChildren.splice(position === 'before' ? idx : idx + 1, 0, created.id);
        } else {
          nextChildren.push(created.id);
        }
      }
      const nextDb: InwardDB = {
        ...curDb,
        nodes: {
          ...curDb.nodes,
          [parent.id]: {
            ...parent,
            collapsed: false,
            children: nextChildren,
            updatedAt: now,
          },
          [created.id]: created,
        },
      };
      set({ vimSubMode: 'insert' });
      commit(nextDb, { focusBlockId: created.id, cursorOffset: 0, forceEditing: true });
    },

    vimCutBlock: (nodeId) => {
      const state = get();
      const node = state.db.nodes[nodeId];
      if (!node || node.deletedAt || node.parentId === null || nodeId === state.zoomedBlockId) {
        return;
      }
      set({
        selectedBlockIds: [nodeId],
        selectedBlockIdSet: new Set([nodeId]),
      });
      state.cutSelectedBlocks();
      set({
        isEditingBlock: false,
        vimSubMode: 'normal',
      });
    },

    vimYankBlock: (nodeId) => {
      const db = get().db;
      const node = db.nodes[nodeId];
      if (!node || node.deletedAt) return;
      const plainText = exportNodesToMarkdown(db, [nodeId]);
      const payload = serializeNodesToPayload(db, [nodeId]);
      writeBlocksToClipboard(plainText, payload);
      get().showToast('已复制节点');
    },

    vimPasteBlocks: (anchorNodeId, position) => {
      const cached = getCachedClipboardBlocks();
      if (!cached || cached.payload.nodes.length === 0) {
        get().showToast('剪贴板为空（先用 dd 剪切或 yy 复制节点）');
        return false;
      }
      const { db, viewMode, activePageId, zoomedBlockId } = get();
      lastTypingNodeId = null;

      const anchor = anchorNodeId ? db.nodes[anchorNodeId] : undefined;
      let res;
      if (
        anchor &&
        !anchor.deletedAt &&
        anchor.parentId !== null &&
        anchor.id !== zoomedBlockId
      ) {
        const isEmpty =
          anchor.content === '' &&
          anchor.children.length === 0 &&
          anchor.tags.length === 0 &&
          Object.keys(anchor.properties || {}).length === 0;
        if (isEmpty) {
          res = insertNodeSubtrees(db, {
            replaceIds: [anchor.id],
            subtrees: cached.payload.nodes,
            propertyDefs: cached.payload.propertyDefs,
          });
        } else {
          const parent = db.nodes[anchor.parentId];
          const idx = parent ? parent.children.indexOf(anchor.id) : -1;
          res = insertNodeSubtrees(db, {
            parentId: anchor.parentId,
            insertIndex:
              idx >= 0 ? (position === 'before' ? idx : idx + 1) : undefined,
            subtrees: cached.payload.nodes,
            propertyDefs: cached.payload.propertyDefs,
          });
        }
      } else {
        const targetParentId =
          viewMode === 'page'
            ? zoomedBlockId ?? activePageId
            : activePageId ?? getJournalNodes(db)[0]?.id ?? null;
        if (!targetParentId) return false;
        res = insertNodeSubtrees(db, {
          parentId: targetParentId,
          subtrees: cached.payload.nodes,
          propertyDefs: cached.payload.propertyDefs,
        });
      }

      if (res.insertedIds.length === 0) return false;
      const firstId = res.insertedIds[0];
      commit(res.db);
      set({
        activeBlockId: firstId,
        activeAncestorIds: computeAncestorIdSet(res.db, firstId),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        selectionAnchorId: null,
        selectionFocusId: null,
        isEditingBlock: false,
        vimSubMode: 'normal',
      });
      get().showToast(
        res.insertedIds.length === 1
          ? '已粘贴节点'
          : `已粘贴 ${res.insertedIds.length} 个节点`,
      );
      return true;
    },

    vimChangeBlock: (nodeId) => {
      const node = get().db.nodes[nodeId];
      if (!node || node.deletedAt) return;
      get().updateBlock(nodeId, '');
      get().startEditingBlock(nodeId, 0);
    },

    vimSetAllCollapsed: (collapsed) => {
      const state = get();
      const { db, viewMode, activePageId, zoomedBlockId } = state;
      const rootIds =
        viewMode === 'journals'
          ? getJournalNodes(db).map((j) => j.id)
          : zoomedBlockId
            ? [zoomedBlockId]
            : activePageId
              ? [activePageId]
              : [];
      if (rootIds.length === 0) return;

      const now = Date.now();
      const nextNodes = { ...db.nodes };
      let changed = false;

      const visit = (id: string, isRootLevel: boolean) => {
        const n = nextNodes[id];
        if (!n || n.deletedAt) return;
        if (!isRootLevel && (n.children.length > 0 || Boolean(n.viewConfig))) {
          if (n.collapsed !== collapsed) {
            nextNodes[id] = { ...n, collapsed, updatedAt: now };
            changed = true;
          }
        }
        for (const cid of n.children) {
          visit(cid, false);
        }
      };

      for (const rid of rootIds) {
        visit(rid, true);
      }

      if (changed) {
        commit({ ...db, nodes: nextNodes }, { recordHistory: false, triggerSync: false });
      }
      state.showToast(collapsed ? '已全部折叠' : '已全部展开');
    },

    setOrgCycleMode: (enabled) => {
      saveOrgCycleMode(enabled);
      set({ orgCycleMode: enabled });
      get().showToast(
        enabled
          ? '已开启 Org Cycle 模式（非编辑态 Tab 局部循环 / Shift+Tab 全局循环）'
          : '已关闭 Org Cycle 模式',
      );
    },

    orgCycleBlock: (nodeId) => {
      const state = get();
      const res = orgCycleNode(state.db, nodeId);
      if (res.state === 'noop') return;
      commit(res.db, { recordHistory: false, triggerSync: false });
      const label =
        res.state === 'folded'
          ? 'Org Cycle：已折叠'
          : res.state === 'children'
            ? 'Org Cycle：仅展开子节点'
            : 'Org Cycle：已展开整棵子树';
      state.showToast(label);
    },

    orgCycleGlobalView: (explicitRootIds) => {
      const state = get();
      const { db, viewMode, activePageId, zoomedBlockId } = state;
      const rootIds =
        explicitRootIds && explicitRootIds.length > 0
          ? explicitRootIds
          : viewMode === 'journals'
            ? getJournalNodes(db).map((j) => j.id)
            : zoomedBlockId
              ? [zoomedBlockId]
              : activePageId
                ? [activePageId]
                : [];
      if (rootIds.length === 0) return;

      const res = orgCycleGlobal(db, rootIds);
      if (res.state === 'noop') return;
      commit(res.db, { recordHistory: false, triggerSync: false });

      const activeId = get().activeBlockId;
      if (activeId) {
        const visible = get().getCurrentVisibleOrder();
        const visibleSet = new Set(visible);
        if (!visibleSet.has(activeId)) {
          let cur: string | null = res.db.nodes[activeId]?.parentId ?? null;
          const seen = new Set<string>();
          while (cur && !seen.has(cur)) {
            seen.add(cur);
            if (visibleSet.has(cur)) {
              get().selectBlock(cur);
              break;
            }
            cur = res.db.nodes[cur]?.parentId ?? null;
          }
        }
      }

      const label =
        res.state === 'overview'
          ? 'Org Cycle：总览（仅一级）'
          : res.state === 'contents'
            ? 'Org Cycle：目录（展开两层）'
            : 'Org Cycle：已全部展开';
      state.showToast(label);
    },

    toggleJournalCollapsed: (journalId) => {
      const db = get().db;
      const node = db.nodes[journalId];
      if (!node || node.deletedAt) return;
      commit(
        {
          ...db,
          nodes: {
            ...db.nodes,
            [journalId]: { ...node, collapsed: !node.collapsed },
          },
        },
        { recordHistory: false, triggerSync: false },
      );
    },

    toggleAllJournalsCollapsed: () => {
      const db = get().db;
      const journals = getJournalNodes(db);
      if (journals.length === 0) return false;
      const shouldCollapse = journals.some((j) => !j.collapsed);
      const nextNodes = { ...db.nodes };
      let changed = false;
      for (const j of journals) {
        if (Boolean(j.collapsed) !== shouldCollapse) {
          nextNodes[j.id] = { ...j, collapsed: shouldCollapse };
          changed = true;
        }
      }
      if (changed) {
        commit({ ...db, nodes: nextNodes }, { recordHistory: false, triggerSync: false });
      }
      get().showToast(shouldCollapse ? '已折叠全部日期' : '已展开全部日期');
      return shouldCollapse;
    },

    updateSyncConfig: (next) => {
      saveSyncConfig(next);
      set({ syncConfig: next, lastSyncError: null });
    },

    syncNow: async (showFeedback = false) => {
      const state = get();
      const cfg = state.syncConfig;
      if (cfg.provider === 'none') {
        if (showFeedback) state.showToast('请先配置同步方式');
        return;
      }
      if (state.syncStatus === 'syncing') return;

      set({ syncStatus: 'syncing', lastSyncError: null });
      try {
        const res = await executeSync(get().db, cfg);
        const updatedCfg: SyncConfig = { ...cfg, lastSyncedAt: res.syncedAt };
        saveSyncConfig(updatedCfg);

        // Re-merge with latest local state so edits typed during the async network round-trip are never lost
        const latestLocal = get().db;
        const finalMerged = res.changedLocal
          ? mergeInwardDB(latestLocal, res.db)
          : { db: latestLocal, changedLocal: false, changedRemote: false, mergedCount: 0 };

        if (res.changedLocal || finalMerged.changedLocal) {
          const todayStr = getTodayDateString();
          const ensuredDb = ensureJournalNode(
            ensureSystemViewNodes(finalMerged.db),
            todayStr,
          ).db;
          const latestState = get();
          const protectedIds =
            latestState.viewMode === 'page' && latestState.activePageId
              ? new Set([latestState.activePageId])
              : undefined;
          const safeDb = pruneEmptyPastJournals(ensuredDb, todayStr, protectedIds).db;
          set({
            db: safeDb,
            syncConfig: updatedCfg,
            syncStatus: 'synced',
          });
          scheduleSave(safeDb);
        } else {
          set({
            syncConfig: updatedCfg,
            syncStatus: 'synced',
          });
        }
        if (showFeedback) {
          get().showToast(res.summary);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '同步失败';
        set({ syncStatus: 'error', lastSyncError: msg });
        if (showFeedback) {
          get().showToast(msg);
        }
      }
    },
    setRightSidebarOpen: (rightSidebarOpen) => set({ rightSidebarOpen }),

    openInRightSidebar: (nodeId) => {
      const node = get().db.nodes[nodeId];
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
      if (!trimmed) return;
      const res = ensureRootNode(get().db, trimmed);
      if (res.db !== get().db) {
        commit(res.db, { recordHistory: true });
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

    showToast: (msg, action, durationMs) => {
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      set({ toastMessage: msg, toastAction: action ?? null });
      toastTimer = setTimeout(() => {
        toastTimer = null;
        if (get().toastMessage === msg) {
          set({ toastMessage: null, toastAction: null });
        }
      }, durationMs ?? (action ? 5000 : 2400));
    },

    dismissToast: () => {
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      set({ toastMessage: null, toastAction: null });
    },

    openJournals: () => {
      const todayRes = ensureJournalNode(get().db, getTodayDateString());
      if (todayRes.db !== get().db) {
        commit(todayRes.db, { recordHistory: false });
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

    toggleFavoriteNode: (nodeId) => {
      const res = toggleNodeFavorite(get().db, nodeId);
      if (res.db === get().db) return;
      commit(res.db, { recordHistory: false });
      get().showToast(res.favorited ? '已收藏到左侧栏' : '已取消收藏');
    },

    toggleFullWidthNode: (nodeId) => {
      const res = toggleNodeFullWidth(get().db, nodeId);
      if (res.db === get().db) return;
      commit(res.db, { recordHistory: false });
    },

    toggleViewModeForNode: (nodeId) => {
      const res = toggleNodeViewConfig(get().db, nodeId);
      if (res.db === get().db) return;
      commit(res.db);
      get().showToast(res.enabled ? '已开启视图表格' : '已关闭视图表格');
    },

    openPageById: (rootId, focusNodeId) => {
      const root = get().db.nodes[rootId];
      if (!root || root.deletedAt) return;
      // If called with a non-root node ID, zoom directly into it!
      if (root.parentId !== null) {
        get().zoomToBlock(rootId);
        return;
      }
      const activeChildren = root.children.filter((cid) => {
        const c = get().db.nodes[cid];
        return Boolean(c && !c.deletedAt);
      });
      const soleEmptyChildId =
        !focusNodeId &&
        !root.viewConfig &&
        activeChildren.length === 1 &&
        get().db.nodes[activeChildren[0]]?.content === '' &&
        (get().db.nodes[activeChildren[0]]?.children.length ?? 0) === 0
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
              activeAncestorIds: computeAncestorIdSet(get().db, autoFocusId),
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
      if (!trimmed) return;
      const res = ensureRootNode(get().db, trimmed);
      const isNewlyCreated = res.db !== get().db;
      if (isNewlyCreated) {
        commit(res.db, { recordHistory: true });
      }
      const latestDb = get().db;
      const root = latestDb.nodes[res.node.id] ?? res.node;
      const activeChildren = root.children.filter((cid) => {
        const c = latestDb.nodes[cid];
        return Boolean(c && !c.deletedAt);
      });
      const firstEmptyId =
        !root.viewConfig &&
        (isNewlyCreated ||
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

    renamePageTitle: (rootId, newTitle) => {
      const res = renameRootNode(get().db, rootId, newTitle);
      if (res.error) {
        get().showToast(res.error);
        return false;
      }
      if (res.db !== get().db) {
        commit(res.db, { recordHistory: true });
        get().showToast('标题已更新，双链与标签已同步');
      }
      return true;
    },

    promoteToPage: (nodeId) => {
      const res = promoteNodeToRoot(get().db, nodeId);
      if (res.error) {
        get().showToast(res.error);
        return false;
      }
      commit(res.db);
      if (res.rootNode) {
        const loc: NavLocation = {
          viewMode: 'page',
          activePageId: res.rootNode.id,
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
        get().showToast(`已提升为独立页面「${res.rootNode.content}」，原位置已保留页面引用`);
      }
      return true;
    },

    addChildToBlock: (parentId) => {
      const res = createChildNode(get().db, parentId);
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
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
      const node = get().db.nodes[nodeId];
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
      const { navHistory, navIndex, db } = get();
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
      const { navHistory, navIndex, db } = get();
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

    selectBlock: (nodeId) => {
      const prevActiveId = get().activeBlockId;
      if (prevActiveId && prevActiveId !== nodeId && get().isEditingBlock) {
        const lifted = liftNodeInlineTags(get().db, prevActiveId);
        if (lifted !== get().db) commit(lifted, { recordHistory: false });
      }
      set({
        activeBlockId: nodeId,
        activeAncestorIds: computeAncestorIdSet(get().db, nodeId),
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
        const lifted = liftNodeInlineTags(get().db, prevActiveId);
        if (lifted !== get().db) commit(lifted, { recordHistory: false });
      }
      const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
      set({
        activeBlockId: nodeId,
        activeAncestorIds: computeAncestorIdSet(get().db, nodeId),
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
        const lifted = liftNodeInlineTags(get().db, prevActiveId);
        if (lifted !== get().db) commit(lifted, { recordHistory: false });
      }
      set({ isEditingBlock: false, vimSubMode: 'normal' });
    },

    setActiveBlock: (nodeId, cursorOffset) => {
      const prevActiveId = get().activeBlockId;
      if (prevActiveId && prevActiveId !== nodeId && get().isEditingBlock) {
        const lifted = liftNodeInlineTags(get().db, prevActiveId);
        if (lifted !== get().db) commit(lifted, { recordHistory: false });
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
      const nextSeq = (get().cursorRequest?.seq ?? 0) + 1;
      set({
        activeBlockId: nodeId,
        activeAncestorIds: computeAncestorIdSet(get().db, nodeId),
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
      const state = get();
      if (state.activeBlockId && state.isEditingBlock) {
        const lifted = liftNodeInlineTags(state.db, state.activeBlockId);
        if (lifted !== state.db) commit(lifted, { recordHistory: false });
      }
      const latest = get();
      const db = latest.db;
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
      } else if (effectiveAnchor && db.nodes[effectiveAnchor] && !db.nodes[effectiveAnchor].deletedAt) {
        scopeRootId = db.nodes[effectiveAnchor].rootId;
      } else if (latest.selectedBlockIds.length > 0 && db.nodes[latest.selectedBlockIds[0]]) {
        scopeRootId = db.nodes[latest.selectedBlockIds[0]].rootId;
      } else if (latest.viewMode === 'page') {
        scopeRootId = latest.zoomedBlockId ?? latest.activePageId;
      } else {
        scopeRootId = latest.activePageId ?? getJournalNodes(db)[0]?.id ?? null;
      }

      const nextSelected = expandSelectionUpward(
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

      if (nextSelected.length === 0) {
        return [];
      }

      set({
        selectedBlockIds: nextSelected,
        selectedBlockIdSet: new Set(nextSelected),
        selectionAnchorId: nextSelected[0],
        selectionFocusId: nextSelected[nextSelected.length - 1],
        isEditingBlock: false,
        activeBlockId: nextSelected[0],
        activeAncestorIds:
          nextSelected.length === 1
            ? computeAncestorIdSet(db, nextSelected[0])
            : new Set(),
      });
      return nextSelected;
    },

    setSelectedBlocks: (ids, anchorId, focusId) => {
      const state = get();
      if (state.activeBlockId && state.isEditingBlock) {
        const lifted = liftNodeInlineTags(state.db, state.activeBlockId);
        if (lifted !== state.db) commit(lifted, { recordHistory: false });
      }
      const db = get().db;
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
          normalized.length === 1
            ? computeAncestorIdSet(db, normalized[0])
            : new Set(),
        isEditingBlock: false,
      });
    },

    toggleBlockInSelection: (nodeId) => {
      const state = get();
      const node = state.db.nodes[nodeId];
      if (!node || node.deletedAt || node.parentId === null) return;
      if (state.activeBlockId && state.isEditingBlock) {
        const lifted = liftNodeInlineTags(state.db, state.activeBlockId);
        if (lifted !== state.db) commit(lifted, { recordHistory: false });
      }
      const db = get().db;
      const cur = normalizeSelectedBlockIds(db, state.selectedBlockIds);
      const exists = cur.includes(nodeId);
      const nextRaw = exists
        ? cur.filter((id) => id !== nodeId)
        : [...cur, nodeId];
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
        activeAncestorIds:
          next.length === 1 ? computeAncestorIdSet(db, next[0]) : new Set(),
        isEditingBlock: false,
      });
    },

    selectBlockRangeTo: (targetId) => {
      const state = get();
      const target = state.db.nodes[targetId];
      if (!target || target.deletedAt || target.parentId === null) return;
      if (state.activeBlockId && state.isEditingBlock) {
        const lifted = liftNodeInlineTags(state.db, state.activeBlockId);
        if (lifted !== state.db) commit(lifted, { recordHistory: false });
      }
      const db = get().db;
      const visibleOrder = get().getCurrentVisibleOrder();
      const anchor =
        state.selectionAnchorId ??
        state.selectedBlockIds[0] ??
        state.activeBlockId ??
        targetId;
      const aIdx = visibleOrder.indexOf(anchor);
      const tIdx = visibleOrder.indexOf(targetId);

      let rawSlice: string[];
      if (aIdx >= 0 && tIdx >= 0) {
        const start = Math.min(aIdx, tIdx);
        const end = Math.max(aIdx, tIdx);
        rawSlice = visibleOrder.slice(start, end + 1);
      } else {
        rawSlice = [targetId];
      }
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
      const db = state.db;
      const visibleOrder = get().getCurrentVisibleOrder();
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
      const start = Math.min(anchorIdx, nextIdx);
      const end = Math.max(anchorIdx, nextIdx);
      const next = normalizeSelectedBlockIds(db, visibleOrder.slice(start, end + 1));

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
        activeAncestorIds:
          next.length === 1 ? computeAncestorIdSet(db, next[0]) : new Set(),
        isEditingBlock: false,
      });
    },

    indentSelectedBlocks: () => {
      const { db, selectedBlockIds } = get();
      const normalized = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalized.length === 0) return;
      lastTypingNodeId = null;
      let nextDb = db;
      for (const id of normalized) {
        nextDb = indentNode(nextDb, id).db;
      }
      if (nextDb !== db) {
        commit(nextDb);
      }
    },

    outdentSelectedBlocks: () => {
      const { db, selectedBlockIds, zoomedBlockId } = get();
      const normalized = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalized.length === 0) return;
      lastTypingNodeId = null;
      let nextDb = db;
      for (let i = normalized.length - 1; i >= 0; i--) {
        nextDb = outdentNode(nextDb, normalized[i], zoomedBlockId).db;
      }
      if (nextDb !== db) {
        commit(nextDb);
      }
    },

    moveSelectedBlocksUp: () => {
      const { db, selectedBlockIds } = get();
      const normalized = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalized.length === 0) return;
      lastTypingNodeId = null;
      let nextDb = db;
      for (const id of normalized) {
        nextDb = moveNodeUp(nextDb, id).db;
      }
      if (nextDb !== db) {
        commit(nextDb);
      }
    },

    moveSelectedBlocksDown: () => {
      const { db, selectedBlockIds } = get();
      const normalized = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalized.length === 0) return;
      lastTypingNodeId = null;
      let nextDb = db;
      for (let i = normalized.length - 1; i >= 0; i--) {
        nextDb = moveNodeDown(nextDb, normalized[i]).db;
      }
      if (nextDb !== db) {
        commit(nextDb);
      }
    },

    batchAddTagToNodes: (nodeIds, tag) => {
      const clean = tag.trim().replace(/^#+/, '');
      if (!clean || nodeIds.length === 0) return 0;
      lastTypingNodeId = null;
      let nextDb = get().db;
      let count = 0;
      for (const id of nodeIds) {
        const n = nextDb.nodes[id];
        if (!n || n.deletedAt) continue;
        const updated = addNodeTag(nextDb, id, clean);
        if (updated !== nextDb) {
          nextDb = updated;
          count++;
        }
      }
      if (count > 0) {
        commit(nextDb);
        get().showToast(`已为 ${count} 项添加标签 #${clean}`);
      }
      return count;
    },

    batchDeleteNodes: (nodeIds) => {
      if (nodeIds.length === 0) return { deletedCount: 0, skippedCount: 0 };
      lastTypingNodeId = null;
      const state = get();
      let nextDb = state.db;
      const rootIds: string[] = [];
      const childIds: string[] = [];

      for (const id of nodeIds) {
        const n = nextDb.nodes[id];
        if (!n || n.deletedAt) continue;
        if (n.parentId === null) rootIds.push(id);
        else childIds.push(id);
      }

      let deletedCount = 0;
      let skippedCount = 0;

      if (childIds.length > 0) {
        const res = deleteNodes(nextDb, childIds);
        nextDb = res.db;
        deletedCount += res.deletedCount;
      }

      const today = getTodayDateString();
      for (const rid of rootIds) {
        const res = deleteNode(nextDb, rid, undefined, { todayDate: today });
        if (res.error) {
          skippedCount++;
        } else if (res.db !== nextDb) {
          nextDb = res.db;
          deletedCount++;
        }
      }

      if (nextDb !== state.db) {
        commit(nextDb);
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
      const { db, selectedBlockIds } = get();
      const normalized = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalized.length === 0) return 0;

      const plainText = exportNodesToMarkdown(db, normalized);
      const payload = serializeNodesToPayload(db, normalized);
      writeBlocksToClipboard(plainText, payload, directClipboardData);
      set({ clipboardBadge: { count: normalized.length, mode: 'copy' } });
      get().showToast(
        normalized.length === 1 ? '已复制节点' : `已复制 ${normalized.length} 个节点`,
      );
      return normalized.length;
    },

    cutSelectedBlocks: (directClipboardData) => {
      const { db, selectedBlockIds } = get();
      const normalized = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalized.length === 0) return 0;

      const plainText = exportNodesToMarkdown(db, normalized);
      const payload = serializeNodesToPayload(db, normalized);
      writeBlocksToClipboard(plainText, payload, directClipboardData);

      lastTypingNodeId = null;
      const res = deleteNodes(db, normalized, get().getCurrentVisibleOrder());
      const focusNode = res.focusNodeId ? res.db.nodes[res.focusNodeId] : undefined;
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
      commit(res.db, isMobileViewport
        ? undefined
        : {
            focusBlockId: res.focusNodeId,
            cursorOffset: res.cursorOffset,
            forceEditing: focusIsEmptyPlaceholder,
          });
      if (isMobileViewport || !res.focusNodeId) {
        set({ activeBlockId: null, activeAncestorIds: new Set() });
      }
      get().showToast(
        normalized.length === 1 ? '已剪切节点' : `已剪切 ${normalized.length} 个节点`,
      );
      return normalized.length;
    },

    deleteSelectedBlocks: (options) => {
      const { db, selectedBlockIds } = get();
      const normalized = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalized.length === 0) return 0;

      lastTypingNodeId = null;
      const res = deleteNodes(db, normalized, get().getCurrentVisibleOrder());
      const focusNode = res.focusNodeId ? res.db.nodes[res.focusNodeId] : undefined;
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
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
        forceEditing: focusIsEmptyPlaceholder,
      });
      if (!res.focusNodeId) {
        set({ activeBlockId: null, activeAncestorIds: new Set() });
      }
      if (!options?.silentToast && res.deletedCount > 0) {
        get().showToast(
          res.deletedCount === 1
            ? '已删除节点'
            : `已删除 ${res.deletedCount} 个节点`,
          { label: '立即恢复', onClick: () => get().undo() },
        );
      }
      return res.deletedCount;
    },

    pasteNodesIntoSelection: ({ payload, plainText }) => {
      const subtrees: SerializedNodeSubtree[] = payload?.nodes?.length
        ? payload.nodes
        : parseMarkdownToSubtrees(plainText);
      if (subtrees.length === 0) return false;

      const state = get();
      const { db, selectedBlockIds, activeBlockId, viewMode, activePageId, zoomedBlockId } =
        state;
      lastTypingNodeId = null;

      // Case 1: Replace currently block-selected nodes in-place
      const normalizedSelected = normalizeSelectedBlockIds(db, selectedBlockIds);
      if (normalizedSelected.length > 0) {
        const res = insertNodeSubtrees(db, {
          replaceIds: normalizedSelected,
          subtrees,
          propertyDefs: payload?.propertyDefs,
        });
        if (res.insertedIds.length === 0) return false;

        commit(res.db);
        set({
          selectedBlockIds: res.insertedIds,
          selectedBlockIdSet: new Set(res.insertedIds),
          activeBlockId: res.insertedIds[0],
          activeAncestorIds:
            res.insertedIds.length === 1
              ? computeAncestorIdSet(res.db, res.insertedIds[0])
              : new Set(),
          isEditingBlock: false,
        });
        get().showToast(
          res.insertedIds.length === 1
            ? '已粘贴节点'
            : `已粘贴 ${res.insertedIds.length} 个节点`,
        );
        return true;
      }

      // Case 2: Insert relative to a focused non-editing block, or append to current page/journal
      const activeNode = activeBlockId ? db.nodes[activeBlockId] : undefined;
      let res;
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
          res = insertNodeSubtrees(db, {
            replaceIds: [activeNode.id],
            subtrees,
            propertyDefs: payload?.propertyDefs,
          });
        } else {
          const parent = db.nodes[activeNode.parentId];
          const idx = parent ? parent.children.indexOf(activeNode.id) : -1;
          res = insertNodeSubtrees(db, {
            parentId: activeNode.parentId,
            insertIndex: idx >= 0 ? idx + 1 : undefined,
            subtrees,
            propertyDefs: payload?.propertyDefs,
          });
        }
      } else {
        const targetParentId =
          viewMode === 'page'
            ? zoomedBlockId ?? activePageId
            : activePageId ?? getJournalNodes(db)[0]?.id ?? null;
        if (!targetParentId) return false;
        res = insertNodeSubtrees(db, {
          parentId: targetParentId,
          subtrees,
          propertyDefs: payload?.propertyDefs,
        });
      }

      if (res.insertedIds.length === 0) return false;

      set({
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
      });
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
      });
      get().showToast(
        res.insertedIds.length === 1
          ? '已粘贴节点'
          : `已粘贴 ${res.insertedIds.length} 个节点`,
      );
      return true;
    },

    pasteNodesAtEditingBlock: (
      blockId,
      { payload, plainText, selectionFrom, selectionTo, docLength },
    ) => {
      const subtrees: SerializedNodeSubtree[] = payload?.nodes?.length
        ? payload.nodes
        : parseMarkdownToSubtrees(plainText);
      if (subtrees.length === 0) return false;

      const state = get();
      const db = state.db;
      const block = db.nodes[blockId];
      if (!block || block.deletedAt) return false;

      lastTypingNodeId = null;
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
        const res = insertNodeSubtrees(db, {
          parentId: blockId,
          insertIndex: 0,
          subtrees,
          propertyDefs: payload?.propertyDefs,
        });
        if (res.insertedIds.length === 0) return false;
        commit(res.db, {
          focusBlockId: res.focusNodeId,
          cursorOffset: res.cursorOffset,
          forceEditing: true,
        });
        return true;
      }

      // 2) Empty block or entire block text selected: replace block in-place
      if (isEmptyBlock || isFullTextSelected) {
        const res = insertNodeSubtrees(db, {
          replaceIds: [blockId],
          subtrees,
          propertyDefs: payload?.propertyDefs,
        });
        if (res.insertedIds.length === 0) return false;
        commit(res.db, {
          focusBlockId: res.focusNodeId,
          cursorOffset: res.cursorOffset,
          forceEditing: true,
        });
        return true;
      }

      const parent = block.parentId ? db.nodes[block.parentId] : undefined;
      if (!parent || parent.deletedAt) return false;
      const blockIdx = parent.children.indexOf(blockId);

      // 3) External plain multi-line text (no structured payload & no bullet syntax):
      //    merge first line at cursor and insert remaining lines as sibling blocks below
      const hasBullets = /^\s*[-*+]\s/m.test(plainText);
      if (!payload && !hasBullets && subtrees.length > 1) {
        const before = block.content.slice(0, selectionFrom);
        const after = block.content.slice(selectionTo);
        let nextDb = updateNodeContent(db, blockId, before + subtrees[0].content);
        nextDb = liftNodeInlineTags(nextDb, blockId);

        if (subtrees[0].children.length > 0) {
          const childRes = insertNodeSubtrees(nextDb, {
            parentId: blockId,
            subtrees: subtrees[0].children,
          });
          nextDb = childRes.db;
        }

        const tailSubtrees = subtrees.slice(1).map((s, idx, arr) =>
          idx === arr.length - 1 ? { ...s, content: s.content + after } : s,
        );
        const tailRes = insertNodeSubtrees(nextDb, {
          parentId: parent.id,
          insertIndex: blockIdx >= 0 ? blockIdx + 1 : undefined,
          subtrees: tailSubtrees,
        });
        const lastId = tailRes.insertedIds[tailRes.insertedIds.length - 1];
        const lastNode = lastId ? tailRes.db.nodes[lastId] : undefined;
        const cursorBeforeAfter = lastNode
          ? Math.max(0, lastNode.content.length - after.length)
          : 0;
        commit(tailRes.db, {
          focusBlockId: lastId ?? blockId,
          cursorOffset: cursorBeforeAfter,
          forceEditing: true,
        });
        return true;
      }

      // 4) Structured payload or Markdown bullets pasted inside a non-empty block:
      //    insert before if cursor is at 0, otherwise right after current block
      const insertIndex =
        blockIdx >= 0
          ? selectionFrom === 0 && selectionTo === 0
            ? blockIdx
            : blockIdx + 1
          : undefined;
      const res = insertNodeSubtrees(db, {
        parentId: parent.id,
        insertIndex,
        subtrees,
        propertyDefs: payload?.propertyDefs,
      });
      if (res.insertedIds.length === 0) return false;
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
      });
      return true;
    },

    updateBlock: (nodeId, content) => {
      const now = Date.now();
      const shouldPushHistory =
        lastTypingNodeId !== nodeId || now - lastTypingHistoryTime > 1000;
      lastTypingNodeId = nodeId;
      lastTypingHistoryTime = now;

      const nextDb = updateNodeContent(get().db, nodeId, content);
      commit(nextDb, { recordHistory: shouldPushHistory });
    },

    getCurrentVisibleOrder: () => {
      const { db, viewMode, activePageId, zoomedBlockId } = get();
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

    split: (nodeId, cursorOffset) => {
      lastTypingNodeId = null;
      const res = splitNode(get().db, nodeId, cursorOffset);
      const nextDb = liftNodeInlineTags(res.db, nodeId);
      commit(nextDb, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
      });
    },

    mergeWithPrev: (nodeId) => {
      lastTypingNodeId = null;
      const visibleOrder = get().getCurrentVisibleOrder();
      const res = mergeNodeWithPrev(get().db, nodeId, visibleOrder);
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
      });
    },

    indent: (nodeId, cursorOffset) => {
      lastTypingNodeId = null;
      const res = indentNode(get().db, nodeId, cursorOffset);
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
      });
    },

    outdent: (nodeId, cursorOffset) => {
      lastTypingNodeId = null;
      const res = outdentNode(
        get().db,
        nodeId,
        get().zoomedBlockId,
        cursorOffset,
      );
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
      });
    },

    moveUp: (nodeId, cursorOffset) => {
      lastTypingNodeId = null;
      const res = moveNodeUp(get().db, nodeId, cursorOffset);
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
      });
    },

    moveDown: (nodeId, cursorOffset) => {
      lastTypingNodeId = null;
      const res = moveNodeDown(get().db, nodeId, cursorOffset);
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
      });
    },

    setDraggedBlockId: (draggedBlockId) => set({ draggedBlockId }),

    setMobileComposerMode: (mobileComposerMode) =>
      set({
        mobileComposerMode,
        ...(mobileComposerMode.kind === 'edit'
          ? {
              activeBlockId: mobileComposerMode.nodeId,
              activeAncestorIds: computeAncestorIdSet(get().db, mobileComposerMode.nodeId),
              isEditingBlock: false,
            }
          : mobileComposerMode.kind === 'reply'
            ? {
                activeBlockId: mobileComposerMode.parentId,
                activeAncestorIds: computeAncestorIdSet(get().db, mobileComposerMode.parentId),
                isEditingBlock: false,
              }
            : mobileComposerMode.kind === 'menu'
              ? {
                  activeBlockId: mobileComposerMode.nodeId,
                  activeAncestorIds: computeAncestorIdSet(get().db, mobileComposerMode.nodeId),
                  isEditingBlock: false,
                }
              : {}),
      }),

    clearMobileClipboard: () => {
      clearCachedClipboardBlocks();
      set({ clipboardBadge: null });
    },

    mobileCopyNode: (nodeId) => {
      const db = get().db;
      const node = db.nodes[nodeId];
      if (!node || node.deletedAt || node.parentId === null) return;
      const plainText = exportNodesToMarkdown(db, [nodeId]);
      const payload = serializeNodesToPayload(db, [nodeId]);
      writeBlocksToClipboard(plainText, payload);
      set({ clipboardBadge: { count: 1, mode: 'copy' } });
      get().showToast('已复制节点');
    },

    mobileCutNode: (nodeId) => {
      const state = get();
      const db = state.db;
      const node = db.nodes[nodeId];
      if (!node || node.deletedAt || node.parentId === null || nodeId === state.zoomedBlockId) {
        return;
      }
      const plainText = exportNodesToMarkdown(db, [nodeId]);
      const payload = serializeNodesToPayload(db, [nodeId]);
      writeBlocksToClipboard(plainText, payload);

      lastTypingNodeId = null;
      const res = deleteNodes(db, [nodeId], state.getCurrentVisibleOrder());
      commit(res.db);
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
      const cached = getCachedClipboardBlocks();
      if (!cached || cached.payload.nodes.length === 0) {
        get().clearMobileClipboard();
        get().showToast('剪贴板为空，请重新复制或剪切');
        return false;
      }

      const state = get();
      const { db, viewMode, activePageId, zoomedBlockId } = state;
      lastTypingNodeId = null;
      let res;

      if (target.kind === 'before' || target.kind === 'after') {
        const anchor = db.nodes[target.nodeId];
        if (!anchor || anchor.deletedAt) {
          get().showToast('未找到可粘贴的目标位置');
          return false;
        }
        if (anchor.parentId !== null && anchor.id !== zoomedBlockId) {
          const parent = db.nodes[anchor.parentId];
          const idx = parent ? parent.children.indexOf(anchor.id) : -1;
          res = insertNodeSubtrees(db, {
            parentId: anchor.parentId,
            insertIndex:
              idx >= 0 ? (target.kind === 'before' ? idx : idx + 1) : undefined,
            subtrees: cached.payload.nodes,
            propertyDefs: cached.payload.propertyDefs,
          });
        } else {
          res = insertNodeSubtrees(db, {
            parentId: anchor.id,
            ...(target.kind === 'before' ? { insertIndex: 0 } : {}),
            subtrees: cached.payload.nodes,
            propertyDefs: cached.payload.propertyDefs,
          });
        }
      } else if (target.kind === 'child') {
        const parent = db.nodes[target.parentId];
        if (!parent || parent.deletedAt) {
          get().showToast('未找到可粘贴的目标位置');
          return false;
        }
        const baseDb = parent.collapsed
          ? {
              ...db,
              nodes: {
                ...db.nodes,
                [parent.id]: { ...parent, collapsed: false },
              },
            }
          : db;
        res = insertNodeSubtrees(baseDb, {
          parentId: parent.id,
          subtrees: cached.payload.nodes,
          propertyDefs: cached.payload.propertyDefs,
        });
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
        res = insertNodeSubtrees(db, {
          parentId: targetParentId,
          subtrees: cached.payload.nodes,
          propertyDefs: cached.payload.propertyDefs,
        });
      }

      if (res.insertedIds.length === 0) {
        get().showToast('未找到可粘贴的目标位置');
        return false;
      }
      const firstId = res.insertedIds[0];
      commit(res.db);
      set({
        activeBlockId: firstId,
        activeAncestorIds: computeAncestorIdSet(res.db, firstId),
        isEditingBlock: false,
        mobileComposerMode: { kind: 'create' },
      });
      get().showToast(
        res.insertedIds.length === 1
          ? '已粘贴节点'
          : `已粘贴 ${res.insertedIds.length} 个节点`,
      );
      if (get().clipboardBadge?.mode === 'cut') {
        get().clearMobileClipboard();
      }
      return true;
    },

    createChildUnderParentWithFields: (parentId, content, init) => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const curDb = get().db;
      const parent = curDb.nodes[parentId];
      if (!parent || parent.deletedAt) return null;

      let nextDb = curDb;
      const finalContent = init?.status
        ? setTaskStatusInContent(trimmed, init.status)
        : trimmed;
      const now = Date.now();
      const targetRootId = parent.parentId === null ? parent.id : parent.rootId;

      // Replace a single untouched empty placeholder on a root page cleanly
      const activeChildren = parent.children.filter((cid) => {
        const c = nextDb.nodes[cid];
        return Boolean(c && !c.deletedAt);
      });
      const soleChild =
        parent.parentId === null && activeChildren.length === 1
          ? nextDb.nodes[activeChildren[0]]
          : null;
      let targetId: string;

      if (
        soleChild &&
        soleChild.content.trim() === '' &&
        soleChild.children.length === 0 &&
        soleChild.tags.length === 0 &&
        Object.keys(soleChild.properties || {}).length === 0
      ) {
        if (soleChild.id.startsWith('journal_init_')) {
          const created = makeChildNode(targetRootId, parent.id, finalContent, now);
          targetId = created.id;
          nextDb = {
            ...nextDb,
            nodes: {
              ...nextDb.nodes,
              [soleChild.id]: {
                ...soleChild,
                deletedAt: now,
                autoPruned: true,
                updatedAt: now,
              },
              [parent.id]: {
                ...parent,
                collapsed: false,
                children: parent.children.map((cid) => (cid === soleChild.id ? created.id : cid)),
                updatedAt: now,
              },
              [created.id]: created,
            },
          };
        } else {
          targetId = soleChild.id;
          nextDb = updateNodeContent(nextDb, targetId, finalContent);
        }
      } else {
        const created = makeChildNode(targetRootId, parent.id, finalContent, now);
        targetId = created.id;
        nextDb = {
          ...nextDb,
          nodes: {
            ...nextDb.nodes,
            [parent.id]: {
              ...parent,
              collapsed: false,
              children: [...parent.children, created.id],
              updatedAt: now,
            },
            [created.id]: created,
          },
        };
      }

      nextDb = liftNodeInlineTags(nextDb, targetId);
      if (init?.tags) {
        for (const t of init.tags) {
          nextDb = addNodeTag(nextDb, targetId, t);
        }
      }
      if (
        init?.scheduled !== undefined ||
        init?.deadline !== undefined ||
        init?.priority !== undefined
      ) {
        nextDb = updateNodeTaskMeta(nextDb, targetId, {
          scheduled: init.scheduled,
          deadline: init.deadline,
          priority: init.priority,
        });
      }
      if (init?.properties) {
        for (const [pid, val] of Object.entries(init.properties)) {
          nextDb = setNodeProperty(nextDb, targetId, pid, val);
        }
      }

      commit(nextDb);
      return targetId;
    },

    createSiblingAfterWithFields: (afterNodeId, content, init) => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const curDb = get().db;
      const anchor = curDb.nodes[afterNodeId];
      if (!anchor || anchor.deletedAt) return null;
      if (!anchor.parentId) {
        return get().createChildUnderParentWithFields(anchor.id, trimmed, init);
      }
      const parent = curDb.nodes[anchor.parentId];
      if (!parent || parent.deletedAt) return null;

      const finalContent = init?.status
        ? setTaskStatusInContent(trimmed, init.status)
        : trimmed;
      const now = Date.now();
      const created = makeChildNode(anchor.rootId, parent.id, finalContent, now);
      const insertIdx = parent.children.indexOf(afterNodeId);
      const nextChildren = [...parent.children];
      if (insertIdx >= 0) {
        nextChildren.splice(insertIdx + 1, 0, created.id);
      } else {
        nextChildren.push(created.id);
      }

      let nextDb: InwardDB = {
        ...curDb,
        nodes: {
          ...curDb.nodes,
          [parent.id]: {
            ...parent,
            collapsed: false,
            children: nextChildren,
            updatedAt: now,
          },
          [created.id]: created,
        },
      };

      nextDb = liftNodeInlineTags(nextDb, created.id);
      if (init?.tags) {
        for (const t of init.tags) {
          nextDb = addNodeTag(nextDb, created.id, t);
        }
      }
      if (
        init?.scheduled !== undefined ||
        init?.deadline !== undefined ||
        init?.priority !== undefined
      ) {
        nextDb = updateNodeTaskMeta(nextDb, created.id, {
          scheduled: init.scheduled,
          deadline: init.deadline,
          priority: init.priority,
        });
      }
      if (init?.properties) {
        for (const [pid, val] of Object.entries(init.properties)) {
          nextDb = setNodeProperty(nextDb, created.id, pid, val);
        }
      }

      commit(nextDb);
      return created.id;
    },

    dropBlock: (sourceId, targetId, position) => {
      lastTypingNodeId = null;
      const res = moveNodeToTarget(get().db, sourceId, targetId, position);
      set({ draggedBlockId: null });
      commit(res.db, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
      });
    },

    toggleCollapseBlock: (nodeId) => {
      const nextDb = toggleCollapse(get().db, nodeId);
      commit(nextDb, { recordHistory: false, triggerSync: false });
    },

    toggleTodo: (nodeId) => {
      lastTypingNodeId = null;
      const prevLen = get().db.nodes[nodeId]?.content.length ?? 0;
      const nextDb = toggleNodeTodo(get().db, nodeId);
      const nextLen = nextDb.nodes[nodeId]?.content.length ?? 0;
      const adjustedCursor = Math.max(0, lastKnownCursorOffset + (nextLen - prevLen));
      commit(nextDb, {
        ...(get().activeBlockId === nodeId && get().isEditingBlock
          ? { focusBlockId: nodeId, cursorOffset: adjustedCursor }
          : {}),
      });
    },

    cycleTaskStatus: (nodeId) => {
      lastTypingNodeId = null;
      const prevLen = get().db.nodes[nodeId]?.content.length ?? 0;
      const nextDb = cycleNodeTaskStatus(get().db, nodeId);
      const nextLen = nextDb.nodes[nodeId]?.content.length ?? 0;
      const adjustedCursor = Math.max(0, lastKnownCursorOffset + (nextLen - prevLen));
      commit(nextDb, {
        ...(get().activeBlockId === nodeId && get().isEditingBlock
          ? { focusBlockId: nodeId, cursorOffset: adjustedCursor }
          : {}),
      });
    },

    setTaskStatus: (nodeId, status) => {
      lastTypingNodeId = null;
      const nextDb = setNodeTaskStatus(get().db, nodeId, status);
      commit(nextDb);
    },

    updateTaskMeta: (nodeId, meta) => {
      lastTypingNodeId = null;
      const nextDb = updateNodeTaskMeta(get().db, nodeId, meta);
      commit(nextDb);
    },

    toggleTaskTimer: (nodeId) => {
      lastTypingNodeId = null;
      const nextDb = toggleNodeTimer(get().db, nodeId);
      commit(nextDb);
    },

    resetTaskTimer: (nodeId) => {
      lastTypingNodeId = null;
      const nextDb = resetNodeTimer(get().db, nodeId);
      commit(nextDb);
    },

    deleteTaskTimeLog: (nodeId, logIndex) => {
      lastTypingNodeId = null;
      const nextDb = deleteNodeTimeLog(get().db, nodeId, logIndex);
      commit(nextDb);
    },

    quickAddTask: (text, options) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const todayRes = ensureJournalNode(get().db, getTodayDateString());
      let nextDb = todayRes.db;
      const status = options?.status ?? 'TODO';
      const content = setTaskStatusInContent(trimmed, status);

      const journal = nextDb.nodes[todayRes.node.id];
      const firstChildId = journal.children[0];
      const firstChild = firstChildId ? nextDb.nodes[firstChildId] : null;
      let targetId: string;

      if (
        firstChild &&
        !firstChild.deletedAt &&
        firstChild.content.trim() === '' &&
        firstChild.children.length === 0 &&
        firstChild.tags.length === 0 &&
        Object.keys(firstChild.properties || {}).length === 0
      ) {
        targetId = firstChild.id;
        nextDb = updateNodeContent(nextDb, targetId, content);
      } else {
        const now = Date.now();
        const created = makeChildNode(journal.id, journal.id, content, now);
        targetId = created.id;
        nextDb = {
          ...nextDb,
          nodes: {
            ...nextDb.nodes,
            [journal.id]: {
              ...journal,
              children: [created.id, ...journal.children],
              updatedAt: now,
            },
            [created.id]: created,
          },
        };
      }

      nextDb = liftNodeInlineTags(nextDb, targetId);
      if (options?.tags) {
        for (const t of options.tags) {
          nextDb = addNodeTag(nextDb, targetId, t);
        }
      }

      if (
        options?.scheduled !== undefined ||
        options?.deadline !== undefined ||
        options?.priority !== undefined
      ) {
        nextDb = updateNodeTaskMeta(nextDb, targetId, {
          scheduled: options.scheduled,
          deadline: options.deadline,
          priority: options.priority,
        });
      }
      if (options?.properties) {
        for (const [pid, val] of Object.entries(options.properties)) {
          nextDb = setNodeProperty(nextDb, targetId, pid, val);
        }
      }

      commit(nextDb);
      get().showToast('已添加任务到今日日记');
    },

    removeBlock: (nodeId, cleanedContent) => {
      lastTypingNodeId = null;
      const state = get();
      const orig = state.db.nodes[nodeId];
      if (!orig || orig.deletedAt) return;
      if (orig.parentId === null) {
        state.removePage(nodeId);
        return;
      }

      const workingDb =
        cleanedContent !== undefined && cleanedContent !== orig.content
          ? updateNodeContent(state.db, nodeId, cleanedContent)
          : state.db;

      const visibleOrder = state.getCurrentVisibleOrder();
      const res = deleteNode(workingDb, nodeId, visibleOrder);
      if (res.db === workingDb) return;

      const cleanedSidebar = state.rightSidebarItems.filter((item) => {
        const n = res.db.nodes[item.nodeId];
        return Boolean(n && !n.deletedAt);
      });

      let nextZoomedBlockId = state.zoomedBlockId;
      if (nextZoomedBlockId && res.db.nodes[nextZoomedBlockId]?.deletedAt) {
        const oldZoom = state.db.nodes[nextZoomedBlockId];
        const parentId = oldZoom?.parentId ?? null;
        nextZoomedBlockId =
          parentId &&
          res.db.nodes[parentId] &&
          !res.db.nodes[parentId].deletedAt &&
          res.db.nodes[parentId].parentId !== null
            ? parentId
            : null;
      }

      const deletedHasMeaningful = (() => {
        const deletedAt = res.db.nodes[nodeId]?.deletedAt;
        if (!deletedAt) return false;
        const queue = [nodeId];
        const seen = new Set<string>();
        while (queue.length > 0) {
          const curId = queue.pop()!;
          if (seen.has(curId)) continue;
          seen.add(curId);
          const cur = res.db.nodes[curId];
          if (!cur || cur.deletedAt !== deletedAt) continue;
          if (cur.content.trim().length > 0 || Object.keys(cur.properties || {}).length > 0) {
            return true;
          }
          for (const cid of cur.children) queue.push(cid);
        }
        return false;
      })();

      commit(res.db, {
        focusBlockId:
          nextZoomedBlockId !== state.zoomedBlockId ? undefined : res.focusNodeId,
        cursorOffset: res.cursorOffset,
      });

      const patch: Partial<InwardState> = {};
      if (cleanedSidebar.length !== state.rightSidebarItems.length) {
        patch.rightSidebarItems = cleanedSidebar;
        if (cleanedSidebar.length === 0) patch.rightSidebarOpen = false;
      }
      if (nextZoomedBlockId !== state.zoomedBlockId) {
        patch.zoomedBlockId = nextZoomedBlockId;
        patch.activeBlockId = null;
        patch.activeAncestorIds = new Set();
        patch.isEditingBlock = false;
      }
      if (Object.keys(patch).length > 0) {
        set(patch);
      }

      if (deletedHasMeaningful) {
        get().showToast('节点已移至回收站', {
          label: '立即恢复',
          onClick: () => get().undo(),
        });
      }
    },

    removePage: (rootId) => {
      lastTypingNodeId = null;
      const state = get();
      const res = deleteNode(state.db, rootId);
      if (res.error) {
        get().showToast(res.error);
        return false;
      }

      const cleanedSidebar = state.rightSidebarItems.filter((item) => {
        const n = res.db.nodes[item.nodeId];
        return Boolean(n && !n.deletedAt && n.rootId !== rootId);
      });

      commit(res.db);

      const viewingDeletedRoot =
        state.viewMode === 'page' && state.activePageId === rootId;
      const activeDeleted = Boolean(
        state.activeBlockId && res.db.nodes[state.activeBlockId]?.deletedAt,
      );

      if (viewingDeletedRoot) {
        const journals = getJournalNodes(res.db);
        const loc: NavLocation = {
          viewMode: 'journals',
          activePageId: journals[0]?.id ?? null,
          zoomedBlockId: null,
        };
        set({
          ...loc,
          ...pushNavState(loc),
          activeBlockId: null,
          activeAncestorIds: new Set(),
          isEditingBlock: false,
          rightSidebarItems: cleanedSidebar,
          ...(cleanedSidebar.length === 0 ? { rightSidebarOpen: false } : {}),
        });
      } else {
        set({
          ...(activeDeleted
            ? {
                activeBlockId: null,
                activeAncestorIds: new Set(),
                isEditingBlock: false,
              }
            : {}),
          ...(cleanedSidebar.length !== state.rightSidebarItems.length
            ? {
                rightSidebarItems: cleanedSidebar,
                ...(cleanedSidebar.length === 0 ? { rightSidebarOpen: false } : {}),
              }
            : {}),
        });
      }

      get().showToast('页面已移至回收站', {
        label: '立即恢复',
        onClick: () => get().undo(),
      });
      return true;
    },

    restoreTrashedNode: (nodeId) => {
      const res = restoreNode(get().db, nodeId);
      if (res.error) {
        get().showToast(res.error);
        return;
      }
      commit(res.db);
      const isRoot = res.restoredNode?.parentId === null;
      get().showToast(
        isRoot
          ? `已恢复页面「${res.restoredNode?.content ?? ''}」`
          : '已恢复节点到原页面',
      );
    },

    purgeTrashedNode: (nodeId) => {
      const nextDb = purgeNode(get().db, nodeId);
      if (nextDb === get().db) return;
      commit(nextDb);
      get().showToast('已彻底删除');
    },

    emptyAllTrash: () => {
      commit(emptyTrash(get().db));
      get().showToast('已清空回收站');
    },

    // --- Properties, Supertags & Multi-dimensional Views ---
    addPropertyDef: (name, type, options) => {
      const res = createPropertyDef(get().db, { name, type, options });
      if (res.db !== get().db) {
        commit(res.db);
      }
      return res.propertyDef;
    },

    editPropertyDef: (propId, patch) => {
      const nextDb = updatePropertyDef(get().db, propId, patch);
      commit(nextDb);
    },

    removePropertyDef: (propId) => {
      const nextDb = deletePropertyDef(get().db, propId);
      commit(nextDb);
      get().showToast('已删除属性定义');
    },

    setNodeProp: (nodeId, propId, value) => {
      const nextDb = setNodeProperty(get().db, nodeId, propId, value);
      commit(nextDb);
    },

    removeNodeProp: (nodeId, propId) => {
      const nextDb = removeNodeProperty(get().db, nodeId, propId);
      commit(nextDb);
    },

    addTagToNode: (nodeId, tag) => {
      const nextDb = addNodeTag(get().db, nodeId, tag);
      commit(nextDb);
    },

    removeTagFromNode: (nodeId, tag) => {
      const nextDb = removeNodeTag(get().db, nodeId, tag);
      commit(nextDb);
    },

    setTagSchemaProps: (rootNodeId, propertyIds) => {
      const nextDb = setNodeSchemaProperties(get().db, rootNodeId, propertyIds);
      commit(nextDb);
      get().showToast('标签属性模板已更新');
    },

    setTagExtends: (rootNodeId, parentTagIds) => {
      const nextDb = setNodeExtendsTags(get().db, rootNodeId, parentTagIds);
      commit(nextDb);
      get().showToast('标签继承关系已更新');
    },

    addParentTagByTitle: (rootNodeId, parentTitle) => {
      const clean = parentTitle.trim().replace(/^#+/, '');
      if (!clean) return;
      const curDb = get().db;
      const target = curDb.nodes[rootNodeId];
      if (!target || target.deletedAt || target.parentId !== null) return;
      let nextDb = curDb;
      let parentNode = findTagNodeByName(nextDb, clean);
      if (!parentNode) {
        const created = ensureRootNode(nextDb, clean);
        nextDb = created.db;
        parentNode = created.node;
      }
      if (parentNode.id === rootNodeId) {
        get().showToast('不能继承自身');
        return;
      }
      const existing = target.extendsTagIds ?? [];
      if (existing.includes(parentNode.id)) return;
      const updated = setNodeExtendsTags(nextDb, rootNodeId, [...existing, parentNode.id]);
      if (
        (updated.nodes[rootNodeId]?.extendsTagIds?.length ?? 0) === existing.length &&
        updated === nextDb
      ) {
        get().showToast('无法继承该标签（会产生循环继承）');
        return;
      }
      commit(updated);
      get().showToast('标签继承关系已更新');
    },

    createView: (input) => {
      const res = createViewNode(get().db, input);
      commit(res.db);
      return res.view;
    },

    updateView: (viewId, patch, baseViewFallback) => {
      const nextDb = updateNodeViewConfig(get().db, viewId, patch, baseViewFallback);
      commit(nextDb, { recordHistory: false });
    },

    removeView: (viewId) => {
      get().removePage(viewId);
    },

    createRootWithFields: (title, init) => {
      const trimmed = title.trim();
      if (!trimmed) return null;
      const res = ensureRootNode(get().db, trimmed);
      let nextDb = res.db;
      const rootId = res.node.id;
      if (init?.tags) {
        for (const t of init.tags) {
          nextDb = addNodeTag(nextDb, rootId, t);
        }
      }
      if (init?.properties) {
        for (const [pid, val] of Object.entries(init.properties)) {
          nextDb = setNodeProperty(nextDb, rootId, pid, val);
        }
      }
      commit(nextDb);
      return rootId;
    },

    createChildInTodayWithFields: (content, init) => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const todayRes = ensureJournalNode(get().db, getTodayDateString());
      let nextDb = todayRes.db;
      const finalContent = init?.status
        ? setTaskStatusInContent(trimmed, init.status)
        : trimmed;

      const journal = nextDb.nodes[todayRes.node.id];
      const activeChildren = journal.children.filter((cid) => {
        const c = nextDb.nodes[cid];
        return Boolean(c && !c.deletedAt);
      });
      const soleChild =
        activeChildren.length === 1 ? nextDb.nodes[activeChildren[0]] : null;
      let targetId: string;

      if (
        soleChild &&
        soleChild.content.trim() === '' &&
        soleChild.children.length === 0 &&
        soleChild.tags.length === 0 &&
        Object.keys(soleChild.properties || {}).length === 0
      ) {
        if (soleChild.id.startsWith('journal_init_')) {
          const now = Date.now();
          const created = makeChildNode(journal.id, journal.id, finalContent, now);
          targetId = created.id;
          nextDb = {
            ...nextDb,
            nodes: {
              ...nextDb.nodes,
              [soleChild.id]: {
                ...soleChild,
                deletedAt: now,
                autoPruned: true,
                updatedAt: now,
              },
              [journal.id]: {
                ...journal,
                children: journal.children.map((cid) => (cid === soleChild.id ? created.id : cid)),
                updatedAt: now,
              },
              [created.id]: created,
            },
          };
        } else {
          targetId = soleChild.id;
          nextDb = updateNodeContent(nextDb, targetId, finalContent);
        }
      } else {
        const now = Date.now();
        const created = makeChildNode(journal.id, journal.id, finalContent, now);
        targetId = created.id;
        nextDb = {
          ...nextDb,
          nodes: {
            ...nextDb.nodes,
            [journal.id]: {
              ...journal,
              children: [...journal.children, created.id],
              updatedAt: now,
            },
            [created.id]: created,
          },
        };
      }

      nextDb = liftNodeInlineTags(nextDb, targetId);
      if (init?.tags) {
        for (const t of init.tags) {
          nextDb = addNodeTag(nextDb, targetId, t);
        }
      }

      if (init?.scheduled !== undefined || init?.priority !== undefined) {
        nextDb = updateNodeTaskMeta(nextDb, targetId, {
          scheduled: init.scheduled,
          priority: init.priority,
        });
      }
      if (init?.properties) {
        for (const [pid, val] of Object.entries(init.properties)) {
          nextDb = setNodeProperty(nextDb, targetId, pid, val);
        }
      }

      commit(nextDb);
      return targetId;
    },

    ingestQuickCaptures: (items) => {
      if (!items || items.length === 0) return 0;
      let nextDb = get().db;
      let insertedCount = 0;

      for (const item of items) {
        const trimmed = (item.content || '').trim();
        if (!trimmed) continue;
        const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(item.journalDate || '')
          ? item.journalDate
          : getTodayDateString();
        const ensured = ensureJournalNode(nextDb, dateStr);
        nextDb = ensured.db;
        const journal = nextDb.nodes[ensured.node.id];
        if (!journal) continue;

        const activeChildren = journal.children.filter((cid) => {
          const c = nextDb.nodes[cid];
          return Boolean(c && !c.deletedAt);
        });
        const soleChild =
          activeChildren.length === 1 ? nextDb.nodes[activeChildren[0]] : null;
        const now = item.createdAt > 0 ? item.createdAt : Date.now();
        let targetId: string;

        if (
          soleChild &&
          soleChild.content.trim() === '' &&
          soleChild.children.length === 0 &&
          soleChild.tags.length === 0 &&
          Object.keys(soleChild.properties || {}).length === 0
        ) {
          if (soleChild.id.startsWith('journal_init_')) {
            const created = makeChildNode(journal.id, journal.id, trimmed, now);
            targetId = created.id;
            nextDb = {
              ...nextDb,
              nodes: {
                ...nextDb.nodes,
                [soleChild.id]: {
                  ...soleChild,
                  deletedAt: now,
                  autoPruned: true,
                  updatedAt: now,
                },
                [journal.id]: {
                  ...journal,
                  children: journal.children.map((cid) => (cid === soleChild.id ? created.id : cid)),
                  updatedAt: Math.max(journal.updatedAt, now),
                },
                [created.id]: created,
              },
            };
          } else {
            targetId = soleChild.id;
            nextDb = updateNodeContent(nextDb, targetId, trimmed);
          }
        } else {
          const created = makeChildNode(journal.id, journal.id, trimmed, now);
          targetId = created.id;
          nextDb = {
            ...nextDb,
            nodes: {
              ...nextDb.nodes,
              [journal.id]: {
                ...journal,
                children: [...journal.children, created.id],
                updatedAt: Math.max(journal.updatedAt, now),
              },
              [created.id]: created,
            },
          };
        }

        nextDb = liftNodeInlineTags(nextDb, targetId);
        insertedCount += 1;
      }

      if (insertedCount > 0) {
        commit(nextDb);
      }
      return insertedCount;
    },

    insertWikiLink: (nodeId) => {
      const node = get().db.nodes[nodeId];
      if (!node) return;
      const nextContent = `${node.content}[[]]`;
      const nextDb = updateNodeContent(get().db, nodeId, nextContent);
      commit(nextDb, {
        focusBlockId: nodeId,
        cursorOffset: nextContent.length - 2,
        forceEditing: true,
      });
    },

    insertMath: (nodeId) => {
      const node = get().db.nodes[nodeId];
      if (!node) return;
      const nextContent = `${node.content}$$`;
      const nextDb = updateNodeContent(get().db, nodeId, nextContent);
      commit(nextDb, {
        focusBlockId: nodeId,
        cursorOffset: nextContent.length - 1,
        forceEditing: true,
      });
    },

    importMarkdownToActivePage: (markdown) => {
      const rootId = get().activePageId;
      if (!rootId) return;
      const nextDb = importMarkdownIntoRoot(get().db, rootId, markdown, createId);
      commit(nextDb);
      get().showToast('已导入 Markdown 到当前页面');
    },

    restoreFromJson: (jsonText) => {
      try {
        const parsed = JSON.parse(jsonText) as Partial<InwardDB>;
        if (!parsed || typeof parsed !== 'object' || !parsed.nodes || typeof parsed.nodes !== 'object') {
          get().showToast('备份文件格式不正确（需要 Inward v2 JSON 备份）');
          return false;
        }
        const restored = normalizeInwardDB(parsed);
        const todayRes = ensureJournalNode(restored, getTodayDateString());
        const initialLoc: NavLocation = {
          viewMode: 'journals',
          activePageId: todayRes.node.id,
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
        get().showToast(`已恢复 ${Object.keys(todayRes.db.nodes).length} 个节点`);
        return true;
      } catch {
        get().showToast('JSON 解析失败，请检查备份文件');
        return false;
      }
    },

    undo: () => {
      const { past, db, future, viewMode, activePageId, zoomedBlockId, activeBlockId } =
        get();
      if (past.length === 0) return;
      const prev = past[past.length - 1];
      const pageInvalid =
        viewMode === 'page' &&
        activePageId &&
        (!prev.nodes[activePageId] || prev.nodes[activePageId].deletedAt);
      const zoomInvalid =
        zoomedBlockId &&
        (!prev.nodes[zoomedBlockId] || prev.nodes[zoomedBlockId].deletedAt);
      const activeInvalid =
        activeBlockId &&
        (!prev.nodes[activeBlockId] || prev.nodes[activeBlockId].deletedAt);

      set({
        db: prev,
        past: past.slice(0, -1),
        future: [db, ...future.slice(0, MAX_HISTORY - 1)],
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        ...(pageInvalid
          ? {
              viewMode: 'journals',
              activePageId: getJournalNodes(prev)[0]?.id ?? null,
              zoomedBlockId: null,
              activeBlockId: null,
              activeAncestorIds: new Set(),
              isEditingBlock: false,
            }
          : {
              ...(zoomInvalid ? { zoomedBlockId: null } : {}),
              ...(activeInvalid
                ? {
                    activeBlockId: null,
                    activeAncestorIds: new Set(),
                    isEditingBlock: false,
                  }
                : {}),
            }),
      });
      scheduleSave(prev);
      get().showToast('已撤销');
    },

    redo: () => {
      const { past, db, future, viewMode, activePageId, zoomedBlockId, activeBlockId } =
        get();
      if (future.length === 0) return;
      const next = future[0];
      const pageInvalid =
        viewMode === 'page' &&
        activePageId &&
        (!next.nodes[activePageId] || next.nodes[activePageId].deletedAt);
      const zoomInvalid =
        zoomedBlockId &&
        (!next.nodes[zoomedBlockId] || next.nodes[zoomedBlockId].deletedAt);
      const activeInvalid =
        activeBlockId &&
        (!next.nodes[activeBlockId] || next.nodes[activeBlockId].deletedAt);

      set({
        db: next,
        past: [...past, db],
        future: future.slice(1),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        ...(pageInvalid
          ? {
              viewMode: 'journals',
              activePageId: getJournalNodes(next)[0]?.id ?? null,
              zoomedBlockId: null,
              activeBlockId: null,
              activeAncestorIds: new Set(),
              isEditingBlock: false,
            }
          : {
              ...(zoomInvalid ? { zoomedBlockId: null } : {}),
              ...(activeInvalid
                ? {
                    activeBlockId: null,
                    activeAncestorIds: new Set(),
                    isEditingBlock: false,
                  }
                : {}),
            }),
      });
      scheduleSave(next);
      get().showToast('已重做');
    },

    resetDemoData: () => {
      const fresh = createSeedDB();
      const todayRes = ensureJournalNode(fresh, getTodayDateString());
      const initialLoc: NavLocation = {
        viewMode: 'journals',
        activePageId: todayRes.node.id,
        zoomedBlockId: null,
      };
      commit(todayRes.db);
      set({
        ...initialLoc,
        navHistory: [initialLoc],
        navIndex: 0,
        activeBlockId: null,
        activeAncestorIds: new Set(),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        isEditingBlock: false,
      });
      get().showToast('已重置示例数据');
    },

    seedSamplePastJournals: () => {
      const sampleDocs: Record<number, string> = {
        [-1]: '- 整理昨日阅读笔记与待办清单\n  - 梳理核心概念和行动项\n- DONE 晚间散步 30 分钟',
        [-2]: '- 周末复盘：本周重点推进事项\n  - 优化移动端单手操作体验\n  - 整理常用页面与标签结构\n- 读《设计心理学》第 3 章：头脑中的知识与外界的知识',
        [-3]: '- 灵感碎片：把日常记录与多维表格打通\n  - 所有任务自动聚合进任务视图\n- TODO 预约下周体检时间',
        [-4]: '- 晨间计划\n  - 完成周报初稿\n  - 同步各端笔记数据\n- 记录一条数学公式笔记 $E = mc^2$',
        [-5]: '- 尝试用大纲拆分复杂任务\n  - 第一步：列出所有子问题\n  - 第二步：逐个拆成可执行动作',
        [-6]: '- 上周回顾与下周目标设定\n  - 保持每日记录习惯，及时折叠归档历史日期',
      };

      let nextDb = get().db;
      for (const offset of [-1, -2, -3, -4, -5, -6]) {
        const dt = new Date();
        dt.setDate(dt.getDate() + offset);
        const dateStr = getTodayDateString(dt);
        const ensured = ensureJournalNode(nextDb, dateStr);
        nextDb = ensured.db;
        const jNode = nextDb.nodes[ensured.node.id];
        const hasRealContent = jNode.children.some((cid) => {
          const child = nextDb.nodes[cid];
          return Boolean(
            child && !child.deletedAt && (child.content.trim() !== '' || child.children.length > 0),
          );
        });
        if (!hasRealContent) {
          nextDb = importMarkdownIntoRoot(nextDb, jNode.id, sampleDocs[offset], createId);
        }
      }

      if (nextDb !== get().db) {
        commit(nextDb, { recordHistory: false, triggerSync: false });
      }
      get().showToast('已生成前 6 天示例日记');
    },
  };
});

// Always perform a clean full reload when the Zustand store module changes in dev mode
// instead of partial HMR that can desync React component trees and blank the canvas.
if (import.meta.hot) {
  import.meta.hot.accept(() => {
    window.location.reload();
  });
}
