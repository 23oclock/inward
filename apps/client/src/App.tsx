import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Home,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  type InwardNode,
  getFavoritedNodes,
  getNodeDisplayTitle,
  getNonJournalRootNodes,
  getTodayDateString,
} from '@inward/core';
import { flushLocalChanges, useInwardStore } from './store/useInwardStore';
import { clientKernel, isKernelInitialized } from './kernel/clientKernel';
import { PageEditorView } from './components/PageEditorView';
import { MobileChatComposer } from './components/MobileChatComposer';
import { DesktopWindowControls } from './components/DesktopWindowControls';
import { SearchModal } from './components/SearchModal';
import { ExportModal } from './components/ExportModal';
import { TrashModal } from './components/TrashModal';
import { SyncModal } from './components/SyncModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { SettingsModal } from './components/SettingsModal';
import { UpdateModal } from './components/UpdateModal';
import { ReminderBanner } from './components/ReminderBanner';
import { RightSidebar } from './components/RightSidebar';
import { RichInlineContent } from './components/RichInlineContent';
import { SettingsMenu } from './components/SettingsMenu';
import { confirmAndDeletePage } from './utils/confirmDeletePage';
import {
  isSyntheticClipboardCopy,
  readBlocksFromClipboardData,
} from './utils/blockClipboard';
import {
  type ShortcutId,
  eventToVimToken,
  getEffectiveShortcut,
  matchesCombo,
} from './utils/shortcuts';
import { saveImageAsset } from './utils/assetStore';
import { drainNativeQuickCaptures } from './utils/nativeStorage';
import {
  type DueReminderItem,
  collectDueReminders,
  collectUpcomingReminders,
  markReminderFired,
  playReminderChime,
  showSystemNotification,
} from './utils/taskReminders';
import { hasAndroidNativeUpdater } from './utils/appUpdater';
import {
  applyFontSize,
  applyMobilePadding,
  applyUiFontSize,
  applyUiZoom,
  detectTouchMobile,
  getCurrentUiZoom,
  isTouchMobileViewport,
  loadFontSize,
  loadMobilePadding,
  loadUiFontSize,
  loadUiZoom,
} from './utils/uiPrefs';

export const App: React.FC = () => {
  const init = useInwardStore((s) => s.init);
  const ready = useInwardStore((s) => s.ready);
  const db = useInwardStore((s) => s.db);
  const viewMode = useInwardStore((s) => s.viewMode);
  const activePageId = useInwardStore((s) => s.activePageId);
  const zoomedBlockId = useInwardStore((s) => s.zoomedBlockId);
  const openJournals = useInwardStore((s) => s.openJournals);
  const toggleFavoriteNode = useInwardStore((s) => s.toggleFavoriteNode);
  const openPageById = useInwardStore((s) => s.openPageById);
  const setSearchOpen = useInwardStore((s) => s.setSearchOpen);
  const rightSidebarOpen = useInwardStore((s) => s.rightSidebarOpen);
  const rightSidebarCount = useInwardStore((s) => s.rightSidebarItems.length);
  const setRightSidebarOpen = useInwardStore((s) => s.setRightSidebarOpen);
  const undo = useInwardStore((s) => s.undo);
  const redo = useInwardStore((s) => s.redo);
  const selectBlock = useInwardStore((s) => s.selectBlock);
  const goBack = useInwardStore((s) => s.goBack);
  const goForward = useInwardStore((s) => s.goForward);
  const canGoBack = useInwardStore((s) => s.navIndex > 0);
  const canGoForward = useInwardStore(
    (s) => s.navIndex >= 0 && s.navIndex < s.navHistory.length - 1,
  );
  const toastMessage = useInwardStore((s) => s.toastMessage);
  const persistFailed = useInwardStore((s) => s.persistFailed);
  const toastAction = useInwardStore((s) => s.toastAction);
  const dismissToast = useInwardStore((s) => s.dismissToast);
  const syncConfig = useInwardStore((s) => s.syncConfig);
  const syncStatus = useInwardStore((s) => s.syncStatus);
  const syncNow = useInwardStore((s) => s.syncNow);
  const setSyncOpen = useInwardStore((s) => s.setSyncOpen);
  const vimMode = useInwardStore((s) => s.vimMode);
  const vimSubMode = useInwardStore((s) => s.vimSubMode);

  const [leftSidebarOpen, setLeftSidebarOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 768,
  );
  const [isTouchMobile, setIsTouchMobile] = useState<boolean>(() =>
    detectTouchMobile(hasAndroidNativeUpdater()),
  );
  const prevWidthRef = useRef<number>(
    typeof window !== 'undefined' ? window.innerWidth : 1200,
  );
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const mobileMainRef = useRef<HTMLElement | null>(null);
  const pullStartRef = useRef<{ x: number; y: number } | null>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [pullSyncing, setPullSyncing] = useState(false);
  const [leftSidebarWidth, setLeftSidebarWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 224;
    const saved = Number(window.localStorage.getItem('inward_left_sidebar_width'));
    return Number.isFinite(saved) && saved >= 180 && saved <= 420 ? saved : 224;
  });
  const [dueReminders, setDueReminders] = useState<DueReminderItem[]>([]);
  const [windowWidth, setWindowWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1200,
  );
  const desktopMainRef = useRef<HTMLElement | null>(null);
  const [marqueeRect, setMarqueeRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const startResizeLeftSidebar = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = leftSidebarWidth;
    let latestW = startW;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      latestW = Math.max(180, Math.min(420, Math.round(startW + (ev.clientX - startX))));
      setLeftSidebarWidth(latestW);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      try {
        window.localStorage.setItem('inward_left_sidebar_width', String(latestW));
      } catch {
        // ignore storage errors
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    void init();
    // Restore saved body/UI font sizes, mobile padding & desktop UI zoom scale on startup
    applyFontSize(loadFontSize());
    applyUiFontSize(loadUiFontSize());
    applyMobilePadding(loadMobilePadding());
    if (window.innerWidth >= 768) {
      const savedZoom = loadUiZoom();
      if (savedZoom !== 1) applyUiZoom(savedZoom);
    }
  }, [init]);

  // Reset scroll position to the top when navigating to a new view, page, or zoomed node
  useLayoutEffect(() => {
    if (useInwardStore.getState().activeBlockId) return;
    if (mobileMainRef.current) mobileMainRef.current.scrollTop = 0;
    if (desktopMainRef.current) desktopMainRef.current.scrollTop = 0;
  }, [viewMode, activePageId, zoomedBlockId]);

  useEffect(() => {
    if (!ready) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('demoDays') === '1') {
      useInwardStore.getState().seedSamplePastJournals();
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [ready]);

  // Drain native quick captures & run background auto-sync on window focus, online reconnect, and periodic 30s poll
  useEffect(() => {
    if (!ready) return;
    const triggerIfEnabled = () => {
      const s = useInwardStore.getState();
      if (s.syncConfig.provider !== 'none' && s.syncConfig.autoSync) {
        void s.syncNow(false);
      }
    };
    const drainAndSync = async () => {
      const items = await drainNativeQuickCaptures();
      if (items.length > 0) {
        const count = useInwardStore.getState().ingestQuickCaptures(items);
        if (count > 0) {
          useInwardStore.getState().showToast(`已导入 ${count} 条快速记录`);
        }
      }
      triggerIfEnabled();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void drainAndSync();
      } else {
        void flushLocalChanges();
      }
    };
    void drainAndSync();
    const timer = setInterval(triggerIfEnabled, 30000);
    window.addEventListener('focus', drainAndSync);
    window.addEventListener('online', triggerIfEnabled);
    window.addEventListener('pagehide', flushLocalChanges);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', drainAndSync);
      window.removeEventListener('online', triggerIfEnabled);
      window.removeEventListener('pagehide', flushLocalChanges);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [ready]);

  // Task reminder polling (in-app banner + chime + desktop OS notification)
  useEffect(() => {
    if (!ready) return;
    const checkReminders = () => {
      const latestDb = isKernelInitialized()
        ? clientKernel.getDB()
        : useInwardStore.getState().db;
      const due = collectDueReminders(latestDb);
      if (due.length === 0) return;

      for (const item of due) {
        markReminderFired(item.nodeId, item.triggerAt);
        void showSystemNotification(item, () => {
          const st = useInwardStore.getState();
          st.openPageById(item.rootId);
          st.selectBlock(item.nodeId);
        });
      }
      if (!hasAndroidNativeUpdater() && document.visibilityState === 'visible') {
        playReminderChime();
      }
      setDueReminders((prev) => {
        const seen = new Set(prev.map((p) => `${p.nodeId}@${p.triggerAt}`));
        const additions = due.filter((d) => !seen.has(`${d.nodeId}@${d.triggerAt}`));
        return additions.length > 0 ? [...prev, ...additions].slice(-4) : prev;
      });
    };

    checkReminders();
    const timer = setInterval(checkReminders, 15000);
    const onVis = () => {
      if (document.visibilityState === 'visible') checkReminders();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [ready]);

  // Sync upcoming task reminders to Android native AlarmManager
  useEffect(() => {
    if (!ready) return;
    const syncNative = window.InwardAndroid?.syncTaskReminders;
    if (!syncNative) return;
    const timer = setTimeout(() => {
      const upcoming = collectUpcomingReminders(db);
      syncNative(JSON.stringify(upcoming));
    }, 500);
    return () => clearTimeout(timer);
  }, [ready, db.nodes]);

  useEffect(() => {
    const onResize = () => {
      const nextW = window.innerWidth;
      setWindowWidth(nextW);
      if (prevWidthRef.current >= 768 && nextW < 768) {
        setLeftSidebarOpen(false);
      }
      prevWidthRef.current = nextW;
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(pointer: coarse) and (hover: none)');
    const update = () => setIsTouchMobile(detectTouchMobile(hasAndroidNativeUpdater()));
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  // Auto-hide mouse cursor during keyboard operation in desktop Vim mode
  useEffect(() => {
    const root = document.documentElement;
    if (!vimMode) {
      root.classList.remove('inward-hide-cursor');
      return;
    }

    let hidden = false;
    let lastPos: { x: number; y: number } | null = null;

    const showCursor = () => {
      if (!hidden) return;
      hidden = false;
      root.classList.remove('inward-hide-cursor');
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (window.innerWidth < 768) return;
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') {
        return;
      }
      if (!hidden) {
        hidden = true;
        lastPos = null;
        root.classList.add('inward-hide-cursor');
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!hidden) {
        lastPos = { x: e.clientX, y: e.clientY };
        return;
      }
      if (!lastPos) {
        lastPos = { x: e.clientX, y: e.clientY };
        return;
      }
      if (Math.hypot(e.clientX - lastPos.x, e.clientY - lastPos.y) >= 4) {
        lastPos = { x: e.clientX, y: e.clientY };
        showCursor();
      }
    };

    const onPointerOrWheel = () => showCursor();

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('pointerdown', onPointerOrWheel);
    window.addEventListener('wheel', onPointerOrWheel, { passive: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('pointerdown', onPointerOrWheel);
      window.removeEventListener('wheel', onPointerOrWheel);
      root.classList.remove('inward-hide-cursor');
    };
  }, [vimMode]);

  // Global shortcuts & outliner block selection/clipboard:
  // Escape clear focus/selection, Ctrl+A upward selection, Ctrl+C/X/V copy/cut/paste,
  // Backspace/Delete remove selected blocks, Ctrl+K search, Ctrl+Z undo/redo, Alt+←/→ back/forward
  useEffect(() => {
    const isEditableElement = (el: Element | null): boolean => {
      if (!el) return false;
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if ((el as HTMLElement).isContentEditable) return true;
      return Boolean(el.closest('[contenteditable="true"]'));
    };

    const hasOpenModal = (s: ReturnType<typeof useInwardStore.getState>) =>
      s.searchOpen ||
      s.exportOpen ||
      s.trashOpen ||
      s.syncOpen ||
      s.shortcutsOpen ||
      s.updateOpen ||
      s.settingsOpen;

    // Two-key sequence buffer for outline-level Vim motions/operators (gg, dd, yy, >>, <<, za/zc/zo)
    let vimPendingKey = '';
    let vimPendingTimer: number | null = null;
    const clearVimPending = () => {
      vimPendingKey = '';
      if (vimPendingTimer !== null) {
        window.clearTimeout(vimPendingTimer);
        vimPendingTimer = null;
      }
    };
    const setVimPending = (k: string) => {
      clearVimPending();
      vimPendingKey = k;
      vimPendingTimer = window.setTimeout(() => {
        vimPendingKey = '';
        vimPendingTimer = null;
      }, 700);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const state = useInwardStore.getState();
      const modalOpen = hasOpenModal(state);
      const inEditable = isEditableElement(document.activeElement);
      const shortcuts = state.customShortcuts;
      const matchId = (id: ShortcutId) =>
        matchesCombo(e, getEffectiveShortcut(id, shortcuts));

      if (e.key === 'Escape') {
        clearVimPending();
        if (!modalOpen && (state.selectedBlockIds.length > 0 || state.activeBlockId)) {
          if (state.vimMode && state.selectedBlockIds.length > 0) {
            const anchor = state.activeBlockId ?? state.selectedBlockIds[0];
            state.setVimSubMode('normal');
            selectBlock(anchor);
          } else {
            state.setVimSubMode('normal');
            selectBlock(null);
          }
        }
        return;
      }

      if (matchId('navBack')) {
        e.preventDefault();
        goBack();
        return;
      }
      if (matchId('navForward')) {
        e.preventDefault();
        goForward();
        return;
      }

      const hasModOrAlt = e.ctrlKey || e.metaKey || e.altKey;
      if ((!modalOpen || state.settingsOpen) && (hasModOrAlt || !inEditable)) {
        if (matchId('openSettings')) {
          e.preventDefault();
          state.setSettingsOpen(!state.settingsOpen);
          return;
        }
      }

      if (!modalOpen && (hasModOrAlt || !inEditable)) {
        if (matchId('search')) {
          e.preventDefault();
          setSearchOpen(true);
          return;
        }
        if (matchId('toggleLeftSidebar')) {
          e.preventDefault();
          setLeftSidebarOpen((prev) => !prev);
          return;
        }
        if (matchId('toggleVimMode')) {
          e.preventDefault();
          state.setVimMode(!state.vimMode);
          return;
        }
        if (matchId('toggleOrgCycleMode')) {
          e.preventDefault();
          state.setOrgCycleMode(!state.orgCycleMode);
          return;
        }
      }

      if (
        !modalOpen &&
        !inEditable &&
        state.vimMode &&
        !isTouchMobileViewport(hasAndroidNativeUpdater()) &&
        matchId('vimRedo')
      ) {
        e.preventDefault();
        redo();
        return;
      }

      if (!modalOpen && !inEditable) {
        if (state.selectedBlockIds.length > 0) {
          if (matchId('outdent')) {
            e.preventDefault();
            state.outdentSelectedBlocks();
            return;
          }
          if (matchId('indent')) {
            e.preventDefault();
            state.indentSelectedBlocks();
            return;
          }
        }
        if (state.orgCycleMode && !isTouchMobileViewport(hasAndroidNativeUpdater())) {
          if (matchId('orgCycleGlobal')) {
            e.preventDefault();
            state.orgCycleGlobalView();
            return;
          }
          if (matchId('orgCycleNode')) {
            const visible = state.getCurrentVisibleOrder();
            const hoveredId =
              desktopMainRef.current?.querySelector<HTMLElement>('[data-block-row-id]:hover')
                ?.dataset.blockRowId ?? null;
            const targetId =
              state.activeBlockId && visible.includes(state.activeBlockId)
                ? state.activeBlockId
                : hoveredId && visible.includes(hoveredId)
                  ? hoveredId
                  : state.vimMode
                    ? (visible[0] ?? null)
                    : null;
            if (targetId) {
              e.preventDefault();
              if (state.vimMode && state.activeBlockId !== targetId) {
                selectBlock(targetId);
              }
              state.orgCycleBlock(targetId);
              return;
            }
          }
        }
        if (state.activeBlockId) {
          if (matchId('moveUp')) {
            e.preventDefault();
            if (state.selectedBlockIds.length > 0) state.moveSelectedBlocksUp();
            else state.moveUp(state.activeBlockId);
            return;
          }
          if (matchId('moveDown')) {
            e.preventDefault();
            if (state.selectedBlockIds.length > 0) state.moveSelectedBlocksDown();
            else state.moveDown(state.activeBlockId);
            return;
          }
        }
      }

      // Block-selection mode keys (without Ctrl/Meta/Alt):
      // Delete/Backspace to delete, Enter to edit, Shift+↑/↓ to extend selection
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !modalOpen && !inEditable) {
        if (
          e.shiftKey &&
          (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
          (state.selectedBlockIds.length > 0 || state.activeBlockId)
        ) {
          e.preventDefault();
          state.extendBlockSelectionByStep(e.key === 'ArrowDown' ? 'down' : 'up');
          return;
        }
        if (
          (e.key === 'Backspace' || e.key === 'Delete') &&
          state.selectedBlockIds.length > 0
        ) {
          e.preventDefault();
          state.deleteSelectedBlocks();
          return;
        }
        if (e.key === 'Enter' && state.selectedBlockIds.length === 1) {
          e.preventDefault();
          state.startEditingBlock(state.selectedBlockIds[0]);
          return;
        }

        // Desktop Logseq-style unified block-level Vim Normal / Visual commands
        if (state.vimMode && !isTouchMobileViewport(hasAndroidNativeUpdater())) {
          const visible = state.getCurrentVisibleOrder();
          const currentId =
            state.activeBlockId && visible.includes(state.activeBlockId)
              ? state.activeBlockId
              : state.selectedBlockIds[0] ?? visible[0] ?? null;
          const isVisual = state.selectedBlockIds.length > 0;
          const k = e.key;
          const token = eventToVimToken(e);
          const vimBinding = (id: ShortcutId) => getEffectiveShortcut(id, shortcuts);

          const moveFocus = (delta: number) => {
            if (visible.length === 0) return;
            if (!state.activeBlockId || !visible.includes(state.activeBlockId)) {
              selectBlock(visible[0]);
              return;
            }
            const idx = visible.indexOf(state.activeBlockId);
            const nextIdx = Math.max(0, Math.min(visible.length - 1, idx + delta));
            selectBlock(visible[nextIdx]);
          };

          // Handle pending two-key sequences first
          if (vimPendingKey && token) {
            const seq = `${vimPendingKey} ${token}`;
            clearVimPending();
            if (seq === vimBinding('vimTop') && visible.length > 0) {
              e.preventDefault();
              if (isVisual) state.selectBlockRangeTo(visible[0]);
              else selectBlock(visible[0]);
              return;
            }
            if (seq === vimBinding('vimCutLine') && currentId) {
              e.preventDefault();
              state.vimCutBlock(currentId);
              return;
            }
            if (seq === vimBinding('vimCopyLine') && currentId) {
              e.preventDefault();
              state.vimYankBlock(currentId);
              return;
            }
            if (seq === vimBinding('vimChangeLine') && currentId) {
              e.preventDefault();
              e.stopPropagation();
              window.setTimeout(() => {
                useInwardStore.getState().vimChangeBlock(currentId);
              }, 0);
              return;
            }
            if (
              (seq === vimBinding('vimToggleFold') ||
                seq === vimBinding('vimFold') ||
                seq === vimBinding('vimUnfold')) &&
              currentId
            ) {
              e.preventDefault();
              const node = state.db.nodes[currentId];
              if (node) {
                if (seq === vimBinding('vimToggleFold')) state.toggleCollapseBlock(currentId);
                else if (seq === vimBinding('vimFold') && !node.collapsed)
                  state.toggleCollapseBlock(currentId);
                else if (seq === vimBinding('vimUnfold') && node.collapsed)
                  state.toggleCollapseBlock(currentId);
              }
              return;
            }
            if (seq === vimBinding('vimFoldAll')) {
              e.preventDefault();
              state.vimSetAllCollapsed(true);
              return;
            }
            if (seq === vimBinding('vimUnfoldAll')) {
              e.preventDefault();
              state.vimSetAllCollapsed(false);
              return;
            }
            if (seq === vimBinding('vimCenter') && currentId) {
              e.preventDefault();
              const safeId =
                typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                  ? CSS.escape(currentId)
                  : currentId.replace(/["\\]/g, '\\$&');
              const rowEl = desktopMainRef.current?.querySelector<HTMLElement>(
                `[data-block-row-id="${safeId}"]`,
              );
              rowEl?.scrollIntoView({ block: 'center', behavior: 'smooth' });
              return;
            }
          }

          if (token === vimBinding('vimDown') || k === 'ArrowDown') {
            e.preventDefault();
            if (isVisual) state.extendBlockSelectionByStep('down');
            else moveFocus(1);
            return;
          }
          if (token === vimBinding('vimUp') || k === 'ArrowUp') {
            e.preventDefault();
            if (isVisual) state.extendBlockSelectionByStep('up');
            else moveFocus(-1);
            return;
          }
          if (token === vimBinding('vimCollapse') && currentId && !isVisual) {
            e.preventDefault();
            const node = state.db.nodes[currentId];
            if (node && !node.collapsed && (node.children.length > 0 || Boolean(node.viewConfig))) {
              state.toggleCollapseBlock(currentId);
            } else if (node?.parentId && visible.includes(node.parentId)) {
              selectBlock(node.parentId);
            }
            return;
          }
          if (token === vimBinding('vimExpand') && currentId && !isVisual) {
            e.preventDefault();
            const node = state.db.nodes[currentId];
            if (node && node.collapsed && (node.children.length > 0 || Boolean(node.viewConfig))) {
              state.toggleCollapseBlock(currentId);
            } else if (node && node.children.length > 0) {
              const firstChild = node.children.find((cid) => visible.includes(cid));
              if (firstChild) selectBlock(firstChild);
            }
            return;
          }
          if (token === vimBinding('vimBottom') && visible.length > 0) {
            e.preventDefault();
            const last = visible[visible.length - 1];
            if (isVisual) state.selectBlockRangeTo(last);
            else selectBlock(last);
            return;
          }
          if (token === vimBinding('vimVisual') && currentId) {
            e.preventDefault();
            if (isVisual) {
              state.setVimSubMode('normal');
              selectBlock(currentId);
            } else {
              state.setSelectedBlocks([currentId], currentId, currentId);
              state.setVimSubMode('visual');
            }
            return;
          }
          if (token === vimBinding('vimInsert') || token === vimBinding('vimInsertStart')) {
            if (currentId) {
              e.preventDefault();
              e.stopPropagation();
              window.setTimeout(() => {
                useInwardStore.getState().startEditingBlock(currentId, 0);
              }, 0);
            }
            return;
          }
          if (
            token === vimBinding('vimAppend') ||
            token === vimBinding('vimAppendEnd') ||
            k === 'Enter'
          ) {
            if (currentId) {
              e.preventDefault();
              e.stopPropagation();
              window.setTimeout(() => {
                useInwardStore.getState().startEditingBlock(currentId, 99999);
              }, 0);
            }
            return;
          }
          if (token === vimBinding('vimNewBelow') && currentId) {
            e.preventDefault();
            e.stopPropagation();
            window.setTimeout(() => {
              useInwardStore.getState().insertEmptySiblingAndEdit(currentId, 'after');
            }, 0);
            return;
          }
          if (token === vimBinding('vimNewAbove') && currentId) {
            e.preventDefault();
            e.stopPropagation();
            window.setTimeout(() => {
              useInwardStore.getState().insertEmptySiblingAndEdit(currentId, 'before');
            }, 0);
            return;
          }
          if (token === vimBinding('vimPasteBelow')) {
            e.preventDefault();
            state.vimPasteBlocks(currentId, 'after');
            return;
          }
          if (token === vimBinding('vimPasteAbove')) {
            e.preventDefault();
            state.vimPasteBlocks(currentId, 'before');
            return;
          }
          if (token === vimBinding('vimMoveDown') && currentId) {
            e.preventDefault();
            if (isVisual) state.moveSelectedBlocksDown();
            else state.moveDown(currentId);
            return;
          }
          if (token === vimBinding('vimMoveUp') && currentId) {
            e.preventDefault();
            if (isVisual) state.moveSelectedBlocksUp();
            else state.moveUp(currentId);
            return;
          }
          if (token === vimBinding('vimIndent')) {
            e.preventDefault();
            if (isVisual) state.indentSelectedBlocks();
            else if (currentId) state.indent(currentId);
            return;
          }
          if (token === vimBinding('vimOutdent')) {
            e.preventDefault();
            if (isVisual) state.outdentSelectedBlocks();
            else if (currentId) state.outdent(currentId);
            return;
          }
          if (token === vimBinding('vimUndo')) {
            e.preventDefault();
            undo();
            return;
          }
          if (token === vimBinding('vimSearch')) {
            e.preventDefault();
            setSearchOpen(true);
            return;
          }
          if (isVisual) {
            if (k === 'd' || k === 'x' || token === vimBinding('vimDeleteSingle')) {
              e.preventDefault();
              state.cutSelectedBlocks();
              state.setVimSubMode('normal');
              return;
            }
            if (k === 'y' || token === vimBinding('vimCopySingle')) {
              e.preventDefault();
              state.copySelectedBlocks();
              state.setVimSubMode('normal');
              if (currentId) selectBlock(currentId);
              return;
            }
          } else if (token) {
            const twoKeyStarters = new Set(
              (
                [
                  'vimTop',
                  'vimCutLine',
                  'vimCopyLine',
                  'vimChangeLine',
                  'vimToggleFold',
                  'vimFold',
                  'vimUnfold',
                  'vimFoldAll',
                  'vimUnfoldAll',
                  'vimCenter',
                ] as ShortcutId[]
              )
                .map((id) => vimBinding(id).split(' '))
                .filter((parts) => parts.length === 2)
                .map((parts) => parts[0]),
            );
            if (twoKeyStarters.has(token)) {
              e.preventDefault();
              setVimPending(token);
              return;
            }
            if (token === vimBinding('vimDeleteSingle') && currentId) {
              e.preventDefault();
              state.vimCutBlock(currentId);
              return;
            }
            if (token === vimBinding('vimCopySingle') && currentId) {
              e.preventDefault();
              state.vimYankBlock(currentId);
              return;
            }
          }
        }
      }

      const inPlainInput =
        document.activeElement?.tagName === 'TEXTAREA' ||
        document.activeElement?.tagName === 'INPUT';

      // Desktop font/UI zoom shortcuts
      if (!isTouchMobileViewport(hasAndroidNativeUpdater()) && !e.altKey) {
        if (
          matchId('zoomIn') ||
          ((e.ctrlKey || e.metaKey) && e.code === 'NumpadAdd')
        ) {
          e.preventDefault();
          const next = applyUiZoom(loadUiZoom() + 0.1);
          state.showToast(`界面缩放 ${Math.round(next * 100)}%`);
          return;
        }
        if (
          matchId('zoomOut') ||
          ((e.ctrlKey || e.metaKey) && e.code === 'NumpadSubtract')
        ) {
          e.preventDefault();
          const next = applyUiZoom(loadUiZoom() - 0.1);
          state.showToast(`界面缩放 ${Math.round(next * 100)}%`);
          return;
        }
        if (
          matchId('zoomReset') ||
          ((e.ctrlKey || e.metaKey) && e.code === 'Numpad0')
        ) {
          e.preventDefault();
          applyUiZoom(1);
          state.showToast('界面缩放已还原 100%');
          return;
        }
      }

      if (!inPlainInput && !modalOpen) {
        if (matchId('redo')) {
          e.preventDefault();
          redo();
          return;
        }
        if (matchId('undo')) {
          e.preventDefault();
          undo();
          return;
        }
      }

      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;

      const key = e.key.toLowerCase();

      if (key === 'y' && !e.shiftKey && !e.altKey && !inPlainInput && !modalOpen) {
        e.preventDefault();
        redo();
      } else if (key === 'o' && state.vimMode && !inEditable && !modalOpen) {
        e.preventDefault();
        goBack();
      } else if (key === 'i' && state.vimMode && !inEditable && !modalOpen) {
        e.preventDefault();
        goForward();
      } else if (key === 'd' && state.vimMode && !inEditable && !modalOpen) {
        e.preventDefault();
        desktopMainRef.current?.scrollBy({
          top: Math.round(window.innerHeight * 0.45),
          behavior: 'smooth',
        });
      } else if (key === 'u' && state.vimMode && !inEditable && !modalOpen) {
        e.preventDefault();
        desktopMainRef.current?.scrollBy({
          top: -Math.round(window.innerHeight * 0.45),
          behavior: 'smooth',
        });
      } else if (key === 'a' && !e.shiftKey && !e.altKey && !modalOpen && !inEditable) {
        e.preventDefault();
        state.expandBlockSelection();
      } else if (
        key === 'c' &&
        !e.shiftKey &&
        !e.altKey &&
        !modalOpen &&
        !inEditable &&
        state.selectedBlockIds.length > 0 &&
        !window.getSelection()?.toString()
      ) {
        e.preventDefault();
        state.copySelectedBlocks();
      } else if (
        key === 'x' &&
        !e.shiftKey &&
        !e.altKey &&
        !modalOpen &&
        !inEditable &&
        state.selectedBlockIds.length > 0
      ) {
        e.preventDefault();
        state.cutSelectedBlocks();
      } else if (e.key === 'Backspace' && e.shiftKey && !inPlainInput && !modalOpen) {
        if (state.selectedBlockIds.length > 0 && !inEditable) {
          e.preventDefault();
          state.deleteSelectedBlocks();
        } else if (state.activeBlockId && !state.isEditingBlock) {
          e.preventDefault();
          state.removeBlock(state.activeBlockId);
        }
      }
    };

    const onCopy = (e: ClipboardEvent) => {
      if (e.defaultPrevented || isSyntheticClipboardCopy()) return;
      const state = useInwardStore.getState();
      if (
        hasOpenModal(state) ||
        isEditableElement(document.activeElement) ||
        state.selectedBlockIds.length === 0 ||
        window.getSelection()?.toString()
      ) {
        return;
      }
      e.preventDefault();
      state.copySelectedBlocks(e.clipboardData);
    };

    const onCut = (e: ClipboardEvent) => {
      if (e.defaultPrevented || isSyntheticClipboardCopy()) return;
      const state = useInwardStore.getState();
      if (
        hasOpenModal(state) ||
        isEditableElement(document.activeElement) ||
        state.selectedBlockIds.length === 0
      ) {
        return;
      }
      e.preventDefault();
      state.cutSelectedBlocks(e.clipboardData);
    };

    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const state = useInwardStore.getState();
      if (hasOpenModal(state) || isEditableElement(document.activeElement)) {
        return;
      }

      // 1. Support pasting clipboard images anywhere (into selected block or current page/today)
      const clipImages: File[] = [];
      if (e.clipboardData?.items) {
        for (const item of Array.from(e.clipboardData.items)) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            const f = item.getAsFile();
            if (f) clipImages.push(f);
          }
        }
      }
      if (clipImages.length === 0 && e.clipboardData?.files) {
        for (const f of Array.from(e.clipboardData.files)) {
          if (f.type.startsWith('image/')) clipImages.push(f);
        }
      }
      if (clipImages.length > 0) {
        e.preventDefault();
        void (async () => {
          const markdowns: string[] = [];
          for (const file of clipImages) {
            try {
              const saved = await saveImageAsset(file, file.name);
              markdowns.push(saved.markdown);
            } catch (err) {
              state.showToast(err instanceof Error ? err.message : '图片粘贴失败');
            }
          }
          if (markdowns.length === 0) return;
          const insertText = markdowns.join(' ');
          const latest = useInwardStore.getState();
          const targetBlockId =
            latest.activeBlockId ||
            (latest.selectedBlockIds.length > 0
              ? latest.selectedBlockIds[latest.selectedBlockIds.length - 1]
              : null);
          const targetNode = targetBlockId ? clientKernel.getNode(targetBlockId) : undefined;
          if (targetBlockId && targetNode && !targetNode.deletedAt) {
            const cur = targetNode.content;
            const sep = cur && !/\s$/.test(cur) ? ' ' : '';
            latest.updateBlock(targetBlockId, `${cur}${sep}${insertText}`);
          } else if (latest.zoomedBlockId && clientKernel.getNode(latest.zoomedBlockId)) {
            latest.createChildUnderParentWithFields(latest.zoomedBlockId, insertText);
          } else if (latest.viewMode === 'page' && latest.activePageId && clientKernel.getNode(latest.activePageId)) {
            latest.createChildUnderParentWithFields(latest.activePageId, insertText);
          } else {
            latest.createChildInTodayWithFields(insertText);
          }
        })();
        return;
      }

      const { payload, plainText } = readBlocksFromClipboardData(e.clipboardData);
      if (!payload && !plainText.trim()) return;
      if (state.pasteNodesIntoSelection({ payload, plainText })) {
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('copy', onCopy);
    window.addEventListener('cut', onCut);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('copy', onCopy);
      window.removeEventListener('cut', onCut);
      window.removeEventListener('paste', onPaste);
    };
  }, [setSearchOpen, undo, redo, goBack, goForward, selectBlock]);

  const handleBlankAreaMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target || target.closest('[data-block-interactive="true"]')) return;
    const st = useInwardStore.getState();
    if (st.activeBlockId || st.selectedBlockIds.length > 0) {
      selectBlock(null);
    }
    if (st.mobileComposerMode.kind === 'reply' || st.mobileComposerMode.kind === 'menu') {
      st.setMobileComposerMode({ kind: 'create' });
    }

    // Desktop marquee box-selection when dragging from blank canvas or margins
    if (
      e.button !== 0 ||
      !desktopMainRef.current ||
      target.closest('button, input, textarea, select, a, table, [data-no-marquee="true"]')
    ) {
      return;
    }

    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < 6) return;
      if (!dragging) {
        dragging = true;
        document.body.style.userSelect = 'none';
      }
      const left = Math.min(startX, ev.clientX);
      const top = Math.min(startY, ev.clientY);
      const width = Math.abs(dx);
      const height = Math.abs(dy);
      const z = getCurrentUiZoom() || 1;
      setMarqueeRect({
        left: left / z,
        top: top / z,
        width: width / z,
        height: height / z,
      });

      const container = desktopMainRef.current;
      if (!container) return;
      const right = left + width;
      const bottom = top + height;
      const els = container.querySelectorAll<HTMLElement>('[data-marquee-block-id]');
      const hitIds: string[] = [];
      els.forEach((el) => {
        const id = el.dataset.marqueeBlockId;
        if (!id) return;
        const r = el.getBoundingClientRect();
        if (r.bottom >= top && r.top <= bottom && r.right >= left && r.left <= right) {
          hitIds.push(id);
        }
      });
      useInwardStore.getState().setSelectedBlocks(hitIds);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (dragging) {
        document.body.style.userSelect = '';
        setMarqueeRect(null);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const isMobile = isTouchMobile && windowWidth < 1024;

  const pages = useMemo(() => getNonJournalRootNodes(db), [db]);
  const favoritedNodes = useMemo(() => getFavoritedNodes(db), [db]);

  const activeCanvasNode: InwardNode | null =
    viewMode === 'page'
      ? (zoomedBlockId ? db.nodes[zoomedBlockId] : activePageId ? db.nodes[activePageId] : null) ??
        null
      : null;

  if (!ready) {
    return <div className="h-full" />;
  }

  const navHistoryButtons = (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        disabled={!canGoBack}
        onClick={goBack}
        title="后退 (Alt + ←)"
        className="rounded-md p-1.5 text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-800 disabled:pointer-events-none disabled:opacity-25"
      >
        <ArrowLeft size={16} />
      </button>
      <button
        type="button"
        disabled={!canGoForward}
        onClick={goForward}
        title="前进 (Alt + →)"
        className="rounded-md p-1.5 text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-800 disabled:pointer-events-none disabled:opacity-25"
      >
        <ArrowRight size={16} />
      </button>
    </div>
  );

  const favoriteToggleButton = activeCanvasNode && !activeCanvasNode.deletedAt && (
    <button
      type="button"
      onClick={() => toggleFavoriteNode(activeCanvasNode.id)}
      title={activeCanvasNode.favorited ? '取消收藏' : '收藏到左侧栏'}
      aria-label={activeCanvasNode.favorited ? '取消收藏' : '收藏到左侧栏'}
      className={`rounded-md p-1.5 transition-colors hover:bg-stone-200/60 ${
        activeCanvasNode.favorited
          ? 'text-amber-500 hover:text-amber-600'
          : 'text-stone-400 hover:text-amber-500'
      }`}
    >
      <Star size={16} fill={activeCanvasNode.favorited ? 'currentColor' : 'none'} />
    </button>
  );

  const handleHomeClick = () => {
    if (viewMode === 'journals') {
      const collapsedAll = useInwardStore.getState().toggleAllJournalsCollapsed();
      if (collapsedAll) {
        if (mobileMainRef.current) mobileMainRef.current.scrollTop = 0;
        if (desktopMainRef.current) desktopMainRef.current.scrollTop = 0;
      }
    } else {
      openJournals();
    }
  };

  const homeButton = (
    <button
      type="button"
      onClick={handleHomeClick}
      title={viewMode === 'journals' ? '一键折叠/展开全部日期' : '回到日记主页'}
      className={`rounded-md p-1.5 transition-colors hover:bg-stone-200/60 hover:text-stone-800 ${
        viewMode === 'journals' ? 'text-stone-800' : 'text-stone-500'
      }`}
    >
      <Home size={17} />
    </button>
  );

  const rightSidebarButton = (
    <button
      type="button"
      onClick={() => setRightSidebarOpen(!rightSidebarOpen)}
      title="右侧边栏（Shift+点击链接或圆点可打开）"
      className={`relative rounded-md p-1.5 transition-colors hover:bg-stone-200/60 hover:text-stone-800 ${
        rightSidebarOpen ? 'bg-stone-200/60 text-stone-800' : 'text-stone-500'
      }`}
    >
      <PanelRight size={18} />
      {rightSidebarCount > 0 && !rightSidebarOpen && (
        <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-600" />
      )}
    </button>
  );

  const handleMobileTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1 || pullSyncing) return;
    const el = mobileMainRef.current;
    if (!el || el.scrollTop > 0) {
      pullStartRef.current = null;
      return;
    }
    pullStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const handleMobileTouchMove = (e: React.TouchEvent<HTMLElement>) => {
    if (!pullStartRef.current || e.touches.length !== 1 || pullSyncing) return;
    const el = mobileMainRef.current;
    if (!el || el.scrollTop > 0) {
      pullStartRef.current = null;
      if (pullDistance !== 0) setPullDistance(0);
      return;
    }
    const dx = e.touches[0].clientX - pullStartRef.current.x;
    const dy = e.touches[0].clientY - pullStartRef.current.y;
    if (dy > 12 && dy > Math.abs(dx) * 1.4) {
      setPullDistance(Math.min(82, Math.round((dy - 12) * 0.55)));
    } else if (dy <= 0 && pullDistance !== 0) {
      setPullDistance(0);
    }
  };

  const handleMobileTouchEnd = () => {
    const dist = pullDistance;
    pullStartRef.current = null;
    if (dist >= 50) {
      if (syncConfig.provider === 'none') {
        setPullDistance(0);
        setSyncOpen(true);
      } else {
        setPullSyncing(true);
        setPullDistance(36);
        void syncNow(true).finally(() => {
          setPullSyncing(false);
          setPullDistance(0);
        });
      }
    } else {
      setPullDistance(0);
    }
  };

  const handleHeaderBlankClick = (
    e: React.MouseEvent<HTMLElement>,
    container: HTMLElement | null
  ) => {
    if (e.target !== e.currentTarget || e.detail > 1) return;
    if (!container || container.scrollTop <= 0) return;
    container.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const desktopSyncButton = (
    <button
      type="button"
      onClick={() => {
        if (syncConfig.provider === 'none') {
          setSyncOpen(true);
        } else {
          void syncNow(true);
        }
      }}
      disabled={syncStatus === 'syncing'}
      title={
        syncConfig.provider === 'none'
          ? '配置多端同步'
          : syncStatus === 'syncing'
            ? '正在同步...'
            : syncConfig.lastSyncedAt > 0
              ? `立即同步（上次：${new Date(syncConfig.lastSyncedAt).toLocaleTimeString()}）`
              : '立即同步'
      }
      aria-label="立即同步"
      className="relative rounded-md p-1.5 text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-800 disabled:opacity-60"
    >
      <RefreshCw
        size={16}
        className={syncStatus === 'syncing' ? 'animate-spin text-amber-700' : ''}
      />
      {syncStatus === 'error' && (
        <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-rose-500" />
      )}
    </button>
  );

  const renderMobileShell = () => (
    <div className="relative flex h-full w-full flex-col bg-[#fbfaf8]">
      <header
        onClick={(e) => handleHeaderBlankClick(e, mobileMainRef.current)}
        className="flex h-14 shrink-0 items-center justify-between px-2"
      >
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            title="菜单"
            aria-label="打开菜单"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-500 transition-colors active:bg-stone-200/70"
          >
            <PanelLeft size={20} />
          </button>
          <button
            type="button"
            disabled={!canGoBack}
            onClick={goBack}
            title="后退"
            aria-label="后退"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-500 transition-colors active:bg-stone-200/70 disabled:pointer-events-none disabled:opacity-25"
          >
            <ArrowLeft size={20} />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={goForward}
            title="前进"
            aria-label="前进"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-500 transition-colors active:bg-stone-200/70 disabled:pointer-events-none disabled:opacity-25"
          >
            <ArrowRight size={20} />
          </button>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            title="搜索"
            aria-label="搜索"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-500 transition-colors active:bg-stone-200/70"
          >
            <Search size={20} />
          </button>
          {activeCanvasNode && !activeCanvasNode.deletedAt && (
            <button
              type="button"
              onClick={() => toggleFavoriteNode(activeCanvasNode.id)}
              title={activeCanvasNode.favorited ? '取消收藏' : '收藏到左侧栏'}
              aria-label={activeCanvasNode.favorited ? '取消收藏' : '收藏到左侧栏'}
              className={`flex h-10 w-10 items-center justify-center rounded-lg transition-colors active:bg-stone-200/70 ${
                activeCanvasNode.favorited ? 'text-amber-500' : 'text-stone-400'
              }`}
            >
              <Star size={20} fill={activeCanvasNode.favorited ? 'currentColor' : 'none'} />
            </button>
          )}
          <button
            type="button"
            onClick={handleHomeClick}
            title={viewMode === 'journals' ? '一键折叠/展开全部日期' : '回到日记主页'}
            aria-label={viewMode === 'journals' ? '一键折叠/展开全部日期' : '回到日记主页'}
            className={`flex h-10 w-10 items-center justify-center rounded-lg transition-colors active:bg-stone-200/70 ${
              viewMode === 'journals' ? 'text-stone-800' : 'text-stone-500'
            }`}
          >
            <Home size={20} />
          </button>
          <SettingsMenu isMobile={true} />
        </div>
      </header>

      <main
        ref={mobileMainRef}
        onMouseDown={handleBlankAreaMouseDown}
        onTouchStart={handleMobileTouchStart}
        onTouchMove={handleMobileTouchMove}
        onTouchEnd={handleMobileTouchEnd}
        onTouchCancel={handleMobileTouchEnd}
        className="flex-1 overflow-x-hidden overflow-y-auto"
      >
        {(pullDistance > 0 || pullSyncing) && (
          <div
            style={{ height: `${pullDistance}px` }}
            className={`flex items-center justify-center gap-1.5 overflow-hidden text-[12px] text-stone-400 ${
              pullSyncing ? 'transition-[height] duration-150' : ''
            }`}
          >
            <RefreshCw
              size={13}
              className={
                pullSyncing
                  ? 'animate-spin text-amber-700'
                  : pullDistance >= 50
                    ? 'rotate-180 text-stone-600 transition-transform'
                    : 'transition-transform'
              }
            />
            <span>
              {pullSyncing
                ? '正在同步...'
                : pullDistance >= 50
                  ? '松开立即同步'
                  : '下拉同步'}
            </span>
          </div>
        )}
        <PageEditorView isMobile={true} />
      </main>

      {/* Mobile Left Navigation Drawer (Favorites + Recent Pages) */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/25 backdrop-blur-[1px]"
          onClick={() => setMobileDrawerOpen(false)}
        >
          <aside
            className="flex h-full w-[78%] max-w-[280px] flex-col bg-[#f6f4f0] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex h-12 shrink-0 items-center justify-between px-3.5">
              <button
                type="button"
                onClick={() => {
                  openJournals();
                  setMobileDrawerOpen(false);
                }}
                className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[length:var(--inward-ui-font-size,13px)] font-medium text-stone-700 active:bg-stone-200/70"
              >
                <Home size={15} />
                <span>今日日记</span>
              </button>
              <button
                type="button"
                aria-label="关闭菜单"
                onClick={() => setMobileDrawerOpen(false)}
                className="rounded-md p-1.5 text-stone-400 active:bg-stone-200/70"
              >
                <X size={16} />
              </button>
            </div>

            {favoritedNodes.length > 0 && (
              <div className="mt-1 px-2">
                <div className="mb-1 px-2.5 text-[length:var(--inward-ui-font-size-sm,11px)] font-medium text-stone-400">收藏</div>
                <div className="space-y-0.5">
                  {favoritedNodes.map((node) => {
                    const isActive =
                      viewMode === 'page' &&
                      ((node.parentId !== null && zoomedBlockId === node.id) ||
                        (node.parentId === null &&
                          activePageId === node.id &&
                          !zoomedBlockId));
                    const label = getNodeDisplayTitle(node) || '未命名节点';
                    return (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => {
                          openPageById(node.id);
                          setMobileDrawerOpen(false);
                        }}
                        className={`flex w-full items-center rounded-md px-2.5 py-2 text-left text-[length:var(--inward-ui-font-size,13px)] transition-colors ${
                          isActive
                            ? 'bg-stone-200/75 font-medium text-stone-900'
                            : 'text-stone-700 active:bg-stone-200/60'
                        }`}
                      >
                        <span className="truncate">
                          <RichInlineContent
                            content={label}
                            stripTodoPrefix={false}
                            inlineOnly={true}
                            interactiveLinks={false}
                          />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="mt-4 flex-1 overflow-y-auto px-2 pb-6">
              <div className="mb-1 px-2.5 text-[length:var(--inward-ui-font-size-sm,11px)] font-medium text-stone-400">最近</div>
              <div className="space-y-0.5">
                {pages.map((p) => (
                  <div
                    key={p.id}
                    className={`flex items-center rounded-md transition-colors ${
                      viewMode === 'page' && activePageId === p.id && !zoomedBlockId
                        ? 'bg-stone-200/75 font-medium text-stone-900'
                        : 'text-stone-700 active:bg-stone-200/60'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        openPageById(p.id);
                        setMobileDrawerOpen(false);
                      }}
                      className="flex min-w-0 flex-1 items-center px-2.5 py-2 text-left text-[length:var(--inward-ui-font-size,13px)]"
                    >
                      <span className="truncate">
                        <RichInlineContent
                          content={p.content}
                          stripTodoPrefix={false}
                          inlineOnly={true}
                          interactiveLinks={false}
                        />
                      </span>
                    </button>
                    <button
                      type="button"
                      title="删除"
                      aria-label={`删除 ${p.content}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        confirmAndDeletePage(p.id);
                      }}
                      className="mr-1 shrink-0 rounded p-1.5 text-stone-400 active:bg-rose-50 active:text-rose-600"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </aside>
        </div>
      )}

      <RightSidebar isMobile={true} />

      <MobileChatComposer />
    </div>
  );

  const isTauriDesktop =
    typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && !isMobile;

  const renderDesktopShell = () => (
    <div className="relative flex h-full w-full overflow-hidden bg-[#fbfaf8]">
      {isTauriDesktop && <DesktopWindowControls />}
      {leftSidebarOpen && (
        <aside
          style={{ width: `${leftSidebarWidth}px` }}
          className="relative flex h-full shrink-0 flex-col border-r border-stone-200/70 bg-[#f6f4f0]"
        >
          <div
            data-tauri-drag-region
            className="h-3.5 shrink-0 select-none"
          />
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖拽调整左侧栏宽度，双击重置"
            onPointerDown={startResizeLeftSidebar}
            onDoubleClick={() => {
              setLeftSidebarWidth(224);
              try {
                window.localStorage.removeItem('inward_left_sidebar_width');
              } catch {
                // ignore
              }
            }}
            className="absolute top-0 right-0 bottom-0 z-30 w-1.5 cursor-col-resize bg-transparent transition-colors hover:bg-amber-400/60 active:bg-amber-500/80"
          />
          {favoritedNodes.length > 0 && (
            <div className="mt-1 px-2">
              <div className="mb-1 px-2.5 text-[length:var(--inward-ui-font-size-sm,11px)] font-medium text-stone-400">收藏</div>
              <div className="space-y-0.5">
                {favoritedNodes.map((node) => {
                  const isActive =
                    viewMode === 'page' &&
                    ((node.parentId !== null && zoomedBlockId === node.id) ||
                      (node.parentId === null &&
                        activePageId === node.id &&
                        !zoomedBlockId));
                  const label = getNodeDisplayTitle(node) || '未命名节点';
                  return (
                    <div
                      key={node.id}
                      className={`group flex items-center rounded-md transition-colors ${
                        isActive
                          ? 'bg-stone-200/70 font-medium text-stone-900'
                          : 'text-stone-600 hover:bg-stone-200/50 hover:text-stone-900'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => openPageById(node.id)}
                        className="flex min-w-0 flex-1 items-center px-2.5 py-1.5 text-left text-[length:var(--inward-ui-font-size,13px)]"
                      >
                        <span className="truncate">
                          <RichInlineContent
                            content={label}
                            stripTodoPrefix={false}
                            inlineOnly={true}
                            interactiveLinks={false}
                          />
                        </span>
                      </button>
                      <button
                        type="button"
                        title="取消收藏"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFavoriteNode(node.id);
                        }}
                        className="mr-1 shrink-0 rounded p-1 text-amber-500 opacity-0 transition-opacity hover:bg-stone-200/70 group-hover:opacity-100 focus:opacity-100"
                      >
                        <Star size={11} fill="currentColor" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="mt-5 flex-1 overflow-y-auto px-2 pb-4">
            <div className="mb-1 px-2.5 text-[length:var(--inward-ui-font-size-sm,11px)] font-medium text-stone-400">最近</div>
            {pages.map((p) => (
              <div
                key={p.id}
                className={`group flex items-center rounded-md transition-colors ${
                  viewMode === 'page' && activePageId === p.id && !zoomedBlockId
                    ? 'bg-stone-200/70 font-medium text-stone-900'
                    : 'text-stone-600 hover:bg-stone-200/50 hover:text-stone-900'
                }`}
              >
                <button
                  type="button"
                  onClick={() => openPageById(p.id)}
                  className="flex min-w-0 flex-1 items-center px-2.5 py-1.5 text-left text-[length:var(--inward-ui-font-size,13px)]"
                >
                  <span className="truncate">
                    <RichInlineContent
                      content={p.content}
                      stripTodoPrefix={false}
                      inlineOnly={true}
                      interactiveLinks={false}
                    />
                  </span>
                </button>
                <button
                  type="button"
                  title="删除"
                  aria-label={`删除 ${p.content}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    confirmAndDeletePage(p.id);
                  }}
                  className="mr-1 shrink-0 rounded p-1 text-stone-400 opacity-0 transition-opacity hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        </aside>
      )}

      {/* Center canvas: fills remaining width between left & right sidebars */}
      <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <header
          data-tauri-drag-region
          onClick={(e) => handleHeaderBlankClick(e, desktopMainRef.current)}
          className="relative z-20 flex h-12 shrink-0 items-center justify-between px-3 select-none"
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setLeftSidebarOpen((v) => !v)}
              title={leftSidebarOpen ? '收起左侧栏' : '展开左侧栏'}
              className="rounded-md p-1.5 text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-800"
            >
              <PanelLeft size={18} />
            </button>
            {navHistoryButtons}
          </div>
          <div
            className={`flex items-center gap-0.5 ${
              isTauriDesktop && !rightSidebarOpen ? 'mr-[112px]' : ''
            }`}
          >
            {favoriteToggleButton}
            {homeButton}
            {desktopSyncButton}
            {rightSidebarButton}
            <SettingsMenu isMobile={false} />
          </div>
        </header>

        <main
          ref={desktopMainRef}
          onMouseDown={handleBlankAreaMouseDown}
          className="inward-canvas-container flex-1 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable]"
        >
          <PageEditorView isMobile={false} />
        </main>

        {marqueeRect && (
          <div
            style={{
              left: marqueeRect.left,
              top: marqueeRect.top,
              width: marqueeRect.width,
              height: marqueeRect.height,
            }}
            className="pointer-events-none fixed z-40 rounded border border-amber-500/60 bg-amber-200/20"
          />
        )}

        {vimMode && (
          <span
            aria-label={`Vim 模式：${vimSubMode}`}
            className={`pointer-events-none absolute right-5 bottom-3.5 z-30 select-none font-mono text-[11px] font-medium tracking-wider ${
              vimSubMode === 'insert'
                ? 'text-emerald-700/75'
                : vimSubMode === 'visual'
                  ? 'text-amber-700/80'
                  : 'text-stone-400/80'
            }`}
          >
            {vimSubMode.toUpperCase()}
          </span>
        )}
      </div>

      <RightSidebar isMobile={false} />
    </div>
  );

  return (
    <div className="h-full w-full">
      {isMobile ? renderMobileShell() : renderDesktopShell()}
      <SearchModal />
      <ExportModal />
      <TrashModal />
      <SyncModal />
      <ShortcutsModal />
      <SettingsModal isMobile={isMobile} />
      <UpdateModal />
      <ReminderBanner
        items={dueReminders}
        isMobile={isMobile}
        onLocate={(item) => {
          setDueReminders((prev) =>
            prev.filter(
              (r) => !(r.nodeId === item.nodeId && r.triggerAt === item.triggerAt),
            ),
          );
          openPageById(item.rootId);
          selectBlock(item.nodeId);
        }}
        onComplete={(item) => {
          setDueReminders((prev) =>
            prev.filter(
              (r) => !(r.nodeId === item.nodeId && r.triggerAt === item.triggerAt),
            ),
          );
          clientKernel.nodes.setTaskStatus(item.nodeId, 'DONE');
        }}
        onSnooze10m={(item) => {
          setDueReminders((prev) =>
            prev.filter(
              (r) => !(r.nodeId === item.nodeId && r.triggerAt === item.triggerAt),
            ),
          );
          const nextDt = new Date(Date.now() + 10 * 60_000);
          const dateStr = getTodayDateString(nextDt);
          const hh = String(nextDt.getHours()).padStart(2, '0');
          const mm = String(nextDt.getMinutes()).padStart(2, '0');
          clientKernel.nodes.updateTaskMeta(item.nodeId, {
            scheduled: `${dateStr} ${hh}:${mm}`,
            reminderOffset: 0,
          });
        }}
        onDismiss={(item) => {
          setDueReminders((prev) =>
            prev.filter(
              (r) => !(r.nodeId === item.nodeId && r.triggerAt === item.triggerAt),
            ),
          );
        }}
      />

      {persistFailed && (
        <div role="alert" className="fixed left-1/2 top-14 z-[100] flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-full bg-stone-900/95 px-4 py-1 text-xs text-white shadow-lg">
          本地保存失败，请勿关闭
          <button type="button" data-block-interactive="true" onClick={flushLocalChanges}
            className="py-2 font-medium text-amber-300">
            重试保存
          </button>
        </div>
      )}
      {toastMessage &&
        (toastAction ? (
          <button
            type="button"
            data-block-interactive="true"
            onClick={() => {
              const act = toastAction;
              dismissToast();
              act.onClick();
            }}
            className="fixed bottom-20 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2.5 whitespace-nowrap rounded-full bg-stone-900/92 px-4 py-2 text-xs text-white shadow-lg transition-transform active:scale-95 sm:bottom-6"
          >
            <span>{toastMessage}</span>
            <span className="rounded-full bg-amber-400/20 px-2 py-0.5 font-medium text-amber-300">
              {toastAction.label}
            </span>
          </button>
        ) : (
          <div className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-full bg-stone-900/90 px-4 py-2 text-xs text-white shadow-lg sm:bottom-6">
            {toastMessage}
          </div>
        ))}
    </div>
  );
};

export default App;
