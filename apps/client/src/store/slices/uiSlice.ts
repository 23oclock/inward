import {
  loadCustomShortcuts,
  saveCustomShortcuts,
  type CustomShortcutsMap,
} from '../../utils/shortcuts';
import {
  loadFullWidth,
  loadOrgCycleMode,
  loadVimMode,
  saveFullWidth,
  saveOrgCycleMode,
  saveVimMode,
} from '../../utils/uiPrefs';
import type { StoreGet, StoreSet, UiSliceActions } from './types';

export type SettingsTab = 'appearance' | 'editor' | 'plugins' | 'data' | 'system';

export type ToastAction = { label: string; onClick: () => void };

export type MobileComposerMode =
  | { kind: 'create' }
  | { kind: 'edit'; nodeId: string }
  | { kind: 'reply'; parentId: string }
  | { kind: 'insertAfter'; afterNodeId: string }
  | { kind: 'menu'; nodeId: string };

export interface UiSliceState {
  searchOpen: boolean;
  exportOpen: boolean;
  trashOpen: boolean;
  syncOpen: boolean;
  shortcutsOpen: boolean;
  updateOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  customShortcuts: CustomShortcutsMap;
  draggedBlockId: string | null;
  mobileComposerMode: MobileComposerMode;
  clipboardBadge: { count: number; mode: 'copy' | 'cut' } | null;
  vimMode: boolean;
  vimSubMode: 'normal' | 'insert' | 'visual';
  orgCycleMode: boolean;
  fullWidth: boolean;
  toastMessage: string | null;
  toastAction: ToastAction | null;
}

export function createInitialUiState(): UiSliceState {
  return {
    searchOpen: false,
    exportOpen: false,
    trashOpen: false,
    syncOpen: false,
    shortcutsOpen: false,
    updateOpen: false,
    settingsOpen: false,
    settingsTab: 'appearance',
    customShortcuts: loadCustomShortcuts(),
    draggedBlockId: null,
    mobileComposerMode: { kind: 'create' },
    clipboardBadge: null,
    vimMode: loadVimMode(),
    vimSubMode: 'normal',
    orgCycleMode: loadOrgCycleMode(),
    fullWidth: loadFullWidth(),
    toastMessage: null,
    toastAction: null,
  };
}

export function createUiSlice(set: StoreSet, get: StoreGet): UiSliceState & UiSliceActions {
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  return {
    ...createInitialUiState(),

    setSearchOpen: (searchOpen) => set({ searchOpen }),
    setExportOpen: (exportOpen) => set({ exportOpen }),
    setTrashOpen: (trashOpen) => set({ trashOpen }),
    setSyncOpen: (syncOpen) => set({ syncOpen }),
    setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
    setUpdateOpen: (updateOpen) => set({ updateOpen }),
    setSettingsOpen: (settingsOpen, tab) =>
      set(tab ? { settingsOpen, settingsTab: tab } : { settingsOpen }),
    setSettingsTab: (settingsTab) => set({ settingsTab }),
    setDraggedBlockId: (draggedBlockId) => set({ draggedBlockId }),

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

    setOrgCycleMode: (enabled) => {
      saveOrgCycleMode(enabled);
      set({ orgCycleMode: enabled });
      get().showToast(
        enabled
          ? '已开启 Org Cycle 模式（非编辑态 Tab 局部循环 / Shift+Tab 全局循环）'
          : '已关闭 Org Cycle 模式',
      );
    },

    setFullWidth: (enabled) => {
      saveFullWidth(enabled);
      set({ fullWidth: enabled });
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
  };
}
