import { getTodayDateString } from '@inward/core';
import { clientKernel, isKernelInitialized } from '../../kernel/clientKernel';
import {
  type SyncConfig,
  executeSync,
  loadSyncConfig,
  saveSyncConfig,
} from '../../utils/syncClient';
import {
  ensureDefaultSystemViewsInDb,
  pruneEmptyPastJournalsInDb,
} from './kernelHelpers';
import type { StoreGet, StoreSet, SyncSliceActions, SyncSliceState } from './types';

export function createInitialSyncState(): SyncSliceState {
  return {
    syncConfig: loadSyncConfig(),
    syncStatus: 'idle',
    lastSyncError: null,
  };
}

export function createSyncSlice(set: StoreSet, get: StoreGet): SyncSliceState & SyncSliceActions {
  return {
    ...createInitialSyncState(),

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
        const currentDb = isKernelInitialized() ? clientKernel.getDB() : state.db;
        const res = await executeSync(currentDb, cfg);
        const updatedCfg: SyncConfig = { ...cfg, lastSyncedAt: res.syncedAt };
        saveSyncConfig(updatedCfg);

        if (res.changedLocal && isKernelInitialized()) {
          clientKernel.sync.applyRemoteDB(res.db);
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

          set({
            db: clientKernel.getDB(),
            syncConfig: updatedCfg,
            syncStatus: 'synced',
          });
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
  };
}
