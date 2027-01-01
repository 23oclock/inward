import { getTodayDateString } from '@inward/core';
import {
  clientKernel,
  createClientSyncTransport,
  getLastClientSyncSummary,
  isKernelInitialized,
} from '../../kernel/clientKernel';
import {
  type SyncConfig,
  executeSync,
  loadSyncConfig,
  saveSyncConfig,
  syncConfigEpoch,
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
      if (isKernelInitialized()) {
        clientKernel.sync.setTransport(createClientSyncTransport(clientKernel));
      }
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
      const startEpoch = syncConfigEpoch(cfg);
      set({ syncStatus: 'syncing', lastSyncError: null });
      try {
        if (isKernelInitialized()) {
          let syncErrorMsg: string | null = null;
          const offError = clientKernel.events.once('sync:error', ({ error }) => {
            syncErrorMsg = error;
          });
          let res;
          try {
            res = await clientKernel.sync.syncNow();
          } finally {
            offError.dispose();
          }
          if (syncConfigEpoch(loadSyncConfig()) !== startEpoch) {
            set({ syncStatus: 'idle' });
            return;
          }
          if (!res) {
            throw new Error(syncErrorMsg || '同步失败');
          }
          if (res.changedLocal) {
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
          }
          const updatedCfg: SyncConfig = { ...loadSyncConfig(), lastSyncedAt: Date.now() };
          saveSyncConfig(updatedCfg);
          set({
            db: clientKernel.getDB(),
            syncConfig: updatedCfg,
            syncStatus: 'synced',
          });
          if (showFeedback) {
            get().showToast(getLastClientSyncSummary());
          }
          return;
        }

        const res = await executeSync(state.db, cfg);
        const updatedCfg: SyncConfig = { ...cfg, lastSyncedAt: Date.now() };
        saveSyncConfig(updatedCfg);
        set({
          syncConfig: updatedCfg,
          syncStatus: 'synced',
        });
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
