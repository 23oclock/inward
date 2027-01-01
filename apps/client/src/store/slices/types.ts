import type {
  DatabaseView,
  DatabaseViewScope,
  InwardClipboardPayload,
  InwardDB,
  PropertyDef,
  PropertyType,
  PropertyValue,
  SelectOption,
  TaskPriority,
  TodoStatus,
} from '@inward/core';
import type { CustomShortcutsMap, ShortcutId } from '../../utils/shortcuts';
import type { SyncConfig } from '../../utils/syncClient';
import type {
  NavLocation,
  NavigationSliceState,
  RightSidebarItem,
  ViewMode,
} from './navigationSlice';
import type {
  CursorRequest,
  SelectionMeta,
  SelectionSliceState,
} from './selectionSlice';
import type {
  MobileComposerMode,
  SettingsTab,
  ToastAction,
  UiSliceState,
} from './uiSlice';

export type {
  CursorRequest,
  MobileComposerMode,
  NavLocation,
  RightSidebarItem,
  SelectionMeta,
  SettingsTab,
  ToastAction,
  ViewMode,
};

export interface SyncSliceState {
  syncConfig: SyncConfig;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  lastSyncError: string | null;
}

export interface SyncSliceActions {
  updateSyncConfig: (next: SyncConfig) => void;
  syncNow: (showFeedback?: boolean) => Promise<void>;
}

export interface UiSliceActions {
  setVimMode: (enabled: boolean) => void;
  setVimSubMode: (mode: 'normal' | 'insert' | 'visual') => void;
  setOrgCycleMode: (enabled: boolean) => void;
  setFullWidth: (enabled: boolean) => void;
  setDraggedBlockId: (nodeId: string | null) => void;
  setSearchOpen: (open: boolean) => void;
  setExportOpen: (open: boolean) => void;
  setTrashOpen: (open: boolean) => void;
  setSyncOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setUpdateOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean, tab?: SettingsTab) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  setCustomShortcut: (id: ShortcutId, binding: string) => void;
  resetCustomShortcut: (id: ShortcutId) => void;
  resetAllShortcuts: () => void;
  showToast: (msg: string, action?: ToastAction, durationMs?: number) => void;
  dismissToast: () => void;
}

export interface NavigationSliceActions {
  setRightSidebarOpen: (open: boolean) => void;
  openInRightSidebar: (nodeId: string) => void;
  openPageTitleInRightSidebar: (title: string) => void;
  closeRightSidebarItem: (itemId: string) => void;
  toggleRightSidebarItem: (itemId: string) => void;
  openJournals: () => void;
  openTasks: () => void;
  openAllPages: (viewId?: string) => void;
  openPageById: (rootId: string, focusNodeId?: string) => void;
  openPageByTitle: (title: string) => void;
  zoomToBlock: (nodeId: string | null) => void;
  goBack: () => void;
  goForward: () => void;
}

export interface SelectionSliceActions {
  getCurrentVisibleOrder: () => string[];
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
}

export interface DocumentSliceActions {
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
  toggleFavoriteNode: (nodeId: string) => void;
  toggleFullWidthNode: (nodeId: string) => void;
  toggleViewModeForNode: (nodeId: string) => void;
  renamePageTitle: (rootId: string, newTitle: string) => boolean;
  promoteToPage: (nodeId: string) => boolean;
  addChildToBlock: (parentId: string) => void;
  updateBlock: (nodeId: string, content: string) => void;
  split: (nodeId: string, cursorOffset: number) => void;
  mergeWithPrev: (nodeId: string) => void;
  indent: (nodeId: string, cursorOffset?: number) => void;
  outdent: (nodeId: string, cursorOffset?: number) => void;
  moveUp: (nodeId: string, cursorOffset?: number) => void;
  moveDown: (nodeId: string, cursorOffset?: number) => void;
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
  resetDemoData: () => void;
  seedSamplePastJournals: () => void;
}

export interface InwardState
  extends NavigationSliceState,
    SelectionSliceState,
    UiSliceState,
    SyncSliceState,
    UiSliceActions,
    SyncSliceActions,
    NavigationSliceActions,
    SelectionSliceActions,
    DocumentSliceActions {
  db: InwardDB;
  ready: boolean;
  persistFailed: boolean;
  past: InwardDB[];
  future: InwardDB[];
  customShortcuts: CustomShortcutsMap;
  init: () => Promise<void>;
  undo: () => void;
  redo: () => void;
}

export type StoreSet = (
  partial:
    | Partial<InwardState>
    | ((state: InwardState) => Partial<InwardState>),
) => void;

export type StoreGet = () => InwardState;
