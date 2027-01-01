import { create } from 'zustand';
import { NativeMigrationError } from '../utils/nativeStorage';
import { getJournalNodes, getTodayDateString, type InwardDB } from '@inward/core';
import {
  clientKernel,
  initClientKernel,
  isKernelInitialized,
} from '../kernel/clientKernel';
import { loadSyncConfig, saveSyncConfig } from '../utils/syncClient';
import { createDocumentActionsSlice } from './slices/documentActionsSlice';
import {
  buildTxOptions,
  ensureDefaultSystemViewsInDb,
  insertSubtreesInDb,
  liftInlineTagsViaKernel,
  pruneEmptyPastJournalsInDb,
  syncHistoryIndicators,
  syncStoreAfterKernelWrite,
  trackCursorOffset,
} from './slices/kernelHelpers';
import {
  clearCachedClipboardBlocks,
  getCachedClipboardBlocks,
  writeBlocksToClipboard,
} from '../utils/blockClipboard';
import {
  createNavigationSlice,
  reconcileNavigationWithDB,
} from './slices/navigationSlice';
import {
  computeAncestorIdSet,
  createSelectionSlice,
  reconcileSelectionWithDB,
  restoreSelectionFromMeta,
} from './slices/selectionSlice';
import { createSyncSlice } from './slices/syncSlice';
import type {
  InwardState,
  MobileComposerMode,
  NavLocation,
  RightSidebarItem,
  ToastAction,
  ViewMode,
} from './slices/types';
import { createUiSlice } from './slices/uiSlice';

export { trackCursorOffset };
export type {
  MobileComposerMode,
  NavLocation,
  RightSidebarItem,
  ToastAction,
  ViewMode,
};

let kernelListenersBound = false;

export async function flushLocalChanges() {
  if (!isKernelInitialized()) return;
  try {
    await clientKernel.flushPersist();
  } catch {
    // persist:error keeps the retry action visible, including during startup.
  }
}

export const useInwardStore = create<InwardState>((set, get) => ({
  db: ensureDefaultSystemViewsInDb(
    { version: 2, nodes: {}, propertyDefs: {} },
    Date.now(),
  ),
  ready: false,
  persistFailed: false,
  past: [],
  future: [],

  ...createNavigationSlice(set, get, {
    kernel: clientKernel,
    isKernelReady: isKernelInitialized,
    buildTxOptions,
    syncAfterWrite: () => syncStoreAfterKernelWrite(set, get),
    computeAncestorIdSet,
  }),
  ...createSelectionSlice(set, get, {
    kernel: clientKernel,
    isKernelReady: isKernelInitialized,
    buildTxOptions,
    syncAfterWrite: (extra) => syncStoreAfterKernelWrite(set, get, extra),
    liftInlineTags: liftInlineTagsViaKernel,
    insertSubtreesInDb,
    clipboard: {
      clearCached: clearCachedClipboardBlocks,
      getCached: getCachedClipboardBlocks,
      writeBlocks: writeBlocksToClipboard,
    },
  }),
  ...createUiSlice(set, get),
  ...createSyncSlice(set, get),
  ...createDocumentActionsSlice(set, get),

  init: async () => {
    try {
      await initClientKernel();

      if (!kernelListenersBound) {
        kernelListenersBound = true;

        clientKernel.events.on('persist:error', ({ error }) => {
          console.error('[Inward save failed]', error);
          set({ persistFailed: true });
        });
        clientKernel.events.on('persist:saved', () => {
          if (get().persistFailed) set({ persistFailed: false });
        });

        clientKernel.subscribe((db, tx) => {
          if (!tx) return;
          if (tx.source === 'user') {
            set({
              db,
              ...syncHistoryIndicators(),
            });
            return;
          }
          const state = get();
          const navPatch = reconcileNavigationWithDB(state, db);
          const selPatch = reconcileSelectionWithDB(state, db);
          set({
            db,
            ...syncHistoryIndicators(),
            ...navPatch,
            ...selPatch,
          });
        });

        clientKernel.sync.setPostSyncHook(() => {
          const todayStr = getTodayDateString();
          const latestState = get();
          const protectedIds =
            latestState.viewMode === 'page' && latestState.activePageId
              ? new Set([latestState.activePageId])
              : undefined;

          clientKernel.nodes.ensureJournal(todayStr, {
            source: 'sync',
            recordHistory: false,
            triggerSync: false,
          });
          clientKernel.tx(
            'sync:postProcess',
            (curDb, ctx) => {
              const withViews = ensureDefaultSystemViewsInDb(curDb, ctx.now);
              return pruneEmptyPastJournalsInDb(withViews, todayStr, ctx.now, protectedIds);
            },
            { source: 'sync', recordHistory: false, triggerSync: false },
          );
        });

        clientKernel.events.on('sync:completed', () => {
          const syncConfig = { ...loadSyncConfig(), lastSyncedAt: Date.now() };
          saveSyncConfig(syncConfig);
          set({
            db: clientKernel.getDB(),
            syncConfig,
            syncStatus: 'synced',
            lastSyncError: null,
          });
        });

        clientKernel.events.on('sync:error', ({ error }) => {
          set({ syncStatus: 'error', lastSyncError: error });
        });

        clientKernel.events.on('tx:undone', ({ tx, conflicts }) => {
          const db = clientKernel.getDB();
          const state = get();
          const navPatch = reconcileNavigationWithDB(state, db);
          const selPatch = reconcileSelectionWithDB(state, db, {
            clearMultiSelection: true,
          });
          const metaPatch =
            Object.keys(navPatch).length === 0
              ? restoreSelectionFromMeta(
                  state.cursorRequest?.seq ?? 0,
                  db,
                  tx.meta?.before,
                )
              : {};
          set({
            db,
            ...syncHistoryIndicators(),
            ...navPatch,
            ...selPatch,
            ...metaPatch,
          });
          get().showToast(
            conflicts.length > 0 ? '部分内容已被其他设备修改，未撤销' : '已撤销',
          );
        });

        clientKernel.events.on('tx:redone', ({ tx, conflicts }) => {
          const db = clientKernel.getDB();
          const state = get();
          const navPatch = reconcileNavigationWithDB(state, db);
          const selPatch = reconcileSelectionWithDB(state, db, {
            clearMultiSelection: true,
          });
          const metaPatch =
            Object.keys(navPatch).length === 0
              ? restoreSelectionFromMeta(
                  state.cursorRequest?.seq ?? 0,
                  db,
                  tx.meta?.after,
                )
              : {};
          set({
            db,
            ...syncHistoryIndicators(),
            ...navPatch,
            ...selPatch,
            ...metaPatch,
          });
          get().showToast(
            conflicts.length > 0 ? '部分内容已被其他设备修改，未重做' : '已重做',
          );
        });
      }

      const todayStr = getTodayDateString();
      clientKernel.tx(
        'init:systemViews',
        (currentDb, ctx) => ensureDefaultSystemViewsInDb(currentDb, ctx.now),
        { source: 'user', recordHistory: false, triggerSync: false },
      );
      const todayRes = clientKernel.nodes.ensureJournal(todayStr, {
        source: 'user',
        recordHistory: false,
        triggerSync: false,
      });
      clientKernel.tx(
        'init:pruneEmptyPastJournals',
        (currentDb, ctx) => pruneEmptyPastJournalsInDb(currentDb, todayStr, ctx.now),
        { source: 'user', recordHistory: false, triggerSync: false },
      );
      await flushLocalChanges();

      const db = clientKernel.getDB();
      const initialLoc: NavLocation = {
        viewMode: 'journals',
        activePageId: todayRes.node.id ?? getJournalNodes(db)[0]?.id ?? null,
        zoomedBlockId: null,
      };
      set({
        db,
        ready: true,
        ...syncHistoryIndicators(),
        ...initialLoc,
        navHistory: [initialLoc],
        navIndex: 0,
      });
    } catch (err) {
      console.error('[Inward init failed]', err);
      const fallback: InwardDB = ensureDefaultSystemViewsInDb(
        { version: 2, nodes: {}, propertyDefs: {} },
        Date.now(),
      );
      const initialLoc: NavLocation = {
        viewMode: 'journals',
        activePageId: null,
        zoomedBlockId: null,
      };
      // Intentionally do NOT overwrite storage on load error so user data stays safe
      set({
        db: fallback,
        ready: true,
        ...initialLoc,
        navHistory: [initialLoc],
        navIndex: 0,
        toastMessage: err instanceof NativeMigrationError
          ? err.message
          : '本地数据加载异常，已以安全模式打开（刷新可重试）',
      });
    }
  },

  undo: () => {
    if (!isKernelInitialized()) return;
    clientKernel.undo();
  },

  redo: () => {
    if (!isKernelInitialized()) return;
    clientKernel.redo();
  },
}));

// Always perform a clean full reload when the Zustand store module changes in dev mode
// instead of partial HMR that can desync React component trees and blank the canvas.
if (import.meta.hot) {
  import.meta.hot.accept(() => {
    window.location.reload();
  });
}
