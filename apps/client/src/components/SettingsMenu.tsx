import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Bell,
  Cloud,
  Command,
  Download,
  ImageOff,
  Keyboard,
  ListTree,
  Minus,
  MoreHorizontal,
  MoveHorizontal,
  PanelLeft,
  Plus,
  Redo2,
  RotateCcw,
  Table2,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import { getTrashItems, isJournalNode } from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { confirmAndDeletePage, isPageDeletable } from '../utils/confirmDeletePage';
import { formatAssetBytes } from '../utils/assetStore';
import { cleanupUnusedAssets, findUnusedLocalAssets } from '../utils/syncClient';
import { hasAndroidNativeUpdater } from '../utils/appUpdater';
import {
  DEFAULT_FONT_SIZE,
  DEFAULT_MOBILE_PADDING,
  DEFAULT_UI_FONT_SIZE,
  MAX_FONT_SIZE,
  MAX_MOBILE_PADDING,
  MAX_UI_FONT_SIZE,
  MIN_FONT_SIZE,
  MIN_MOBILE_PADDING,
  MIN_UI_FONT_SIZE,
  applyFontSize,
  applyMobilePadding,
  applyUiFontSize,
  loadFontSize,
  loadMobilePadding,
  loadUiFontSize,
} from '../utils/uiPrefs';

interface SettingsMenuProps {
  isMobile: boolean;
}

/**
 * Collects all low-frequency actions so the main UI stays clean.
 */
export const SettingsMenu: React.FC<SettingsMenuProps> = ({ isMobile }) => {
  const [open, setOpen] = useState(false);
  const [fontSize, setFontSize] = useState<number>(() => loadFontSize());
  const [uiFontSize, setUiFontSize] = useState<number>(() => loadUiFontSize());
  const [mobilePadding, setMobilePadding] = useState<number>(() => loadMobilePadding());
  const rootRef = useRef<HTMLDivElement | null>(null);

  const db = useInwardStore((s) => s.db);
  const viewMode = useInwardStore((s) => s.viewMode);
  const activePageId = useInwardStore((s) => s.activePageId);
  const zoomedBlockId = useInwardStore((s) => s.zoomedBlockId);
  const undo = useInwardStore((s) => s.undo);
  const redo = useInwardStore((s) => s.redo);
  const canUndo = useInwardStore((s) => s.past.length > 0);
  const canRedo = useInwardStore((s) => s.future.length > 0);
  const setExportOpen = useInwardStore((s) => s.setExportOpen);
  const setTrashOpen = useInwardStore((s) => s.setTrashOpen);
  const setSyncOpen = useInwardStore((s) => s.setSyncOpen);
  const setShortcutsOpen = useInwardStore((s) => s.setShortcutsOpen);
  const setUpdateOpen = useInwardStore((s) => s.setUpdateOpen);
  const syncConfig = useInwardStore((s) => s.syncConfig);
  const syncProvider = syncConfig.provider;
  const showToast = useInwardStore((s) => s.showToast);
  const removeBlock = useInwardStore((s) => s.removeBlock);
  const fullWidth = useInwardStore((s) => s.fullWidth);
  const setFullWidth = useInwardStore((s) => s.setFullWidth);
  const toggleViewModeForNode = useInwardStore((s) => s.toggleViewModeForNode);
  const vimMode = useInwardStore((s) => s.vimMode);
  const setVimMode = useInwardStore((s) => s.setVimMode);
  const orgCycleMode = useInwardStore((s) => s.orgCycleMode);
  const setOrgCycleMode = useInwardStore((s) => s.setOrgCycleMode);
  const resetDemoData = useInwardStore((s) => s.resetDemoData);

  const trashCount = useMemo(() => (open ? getTrashItems(db).totalCount : 0), [db, open]);
  const activePage = viewMode === 'page' && activePageId ? db.nodes[activePageId] : null;
  const canDeleteCurrentPage = isPageDeletable(activePage);
  const zoomedBlock =
    viewMode === 'page' && zoomedBlockId ? db.nodes[zoomedBlockId] : null;
  const canDeleteZoomedBlock = Boolean(zoomedBlock && !zoomedBlock.deletedAt);
  const activeCanvasNode = viewMode === 'page' ? zoomedBlock ?? activePage : null;
  const canToggleViewTable = Boolean(
    activeCanvasNode &&
      !activeCanvasNode.deletedAt &&
      !activeCanvasNode.isSystem &&
      !isJournalNode(activeCanvasNode),
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const run = (fn: () => void) => () => {
    fn();
    setOpen(false);
  };

  const handleCleanupUnusedImages = async () => {
    setOpen(false);
    const { unused, totalBytes } = await findUnusedLocalAssets(db);
    if (unused.length === 0) {
      showToast('没有未使用的图片，无需清理');
      return;
    }
    const remoteNote =
      syncProvider !== 'none' ? '及远端同步目录 assets/' : '';
    const confirmed = window.confirm(
      `发现 ${unused.length} 张未被任何笔记（含回收站）引用的图片，共 ${formatAssetBytes(totalBytes)}。\n\n是否从本地${remoteNote}中彻底删除以释放空间？`,
    );
    if (!confirmed) return;

    showToast('正在清理未使用图片...');
    const res = await cleanupUnusedAssets(db, syncConfig);
    const remoteSuffix =
      res.deletedRemote > 0 ? `（含远端 ${res.deletedRemote} 张）` : '';
    showToast(
      `已清理 ${res.deletedLocal} 张未使用图片${remoteSuffix}，释放 ${formatAssetBytes(res.freedBytes)}`,
    );
  };

  const itemClass = isMobile
    ? 'flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[13.5px] text-stone-700 active:bg-stone-100 disabled:pointer-events-none disabled:opacity-35'
    : 'flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] text-stone-700 hover:bg-stone-100 disabled:pointer-events-none disabled:opacity-35';

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        title="更多"
        onClick={() => setOpen((v) => !v)}
        className={`${
          isMobile
            ? 'flex h-10 w-10 items-center justify-center rounded-lg active:bg-stone-200/70'
            : 'rounded-md p-1.5 hover:bg-stone-200/60 hover:text-stone-800'
        } text-stone-500 transition-colors ${
          open ? 'bg-stone-200/60 text-stone-800' : ''
        }`}
      >
        <MoreHorizontal size={isMobile ? 20 : 18} />
      </button>

      {open && (
        <div
          className={`absolute right-0 top-full z-50 mt-1 rounded-lg border border-stone-200 bg-white shadow-lg ${
            isMobile ? 'w-64 p-1.5' : 'w-52 p-1'
          }`}
        >
          <button type="button" disabled={!canUndo} onClick={run(undo)} className={itemClass}>
            <Undo2 size={15} className="text-stone-400" />
            <span className="flex-1">撤销</span>
            {!isMobile && <kbd className="text-[11px] text-stone-400">Ctrl Z</kbd>}
          </button>
          <button type="button" disabled={!canRedo} onClick={run(redo)} className={itemClass}>
            <Redo2 size={15} className="text-stone-400" />
            <span className="flex-1">重做</span>
            {!isMobile && <kbd className="text-[11px] text-stone-400">Ctrl ⇧ Z</kbd>}
          </button>

          <div className="my-1 h-px bg-stone-100" />

          <button type="button" onClick={run(() => setExportOpen(true))} className={itemClass}>
            <Download size={15} className="text-stone-400" />
            <span>导出 / 导入 Markdown</span>
          </button>

          <button type="button" onClick={run(() => setSyncOpen(true))} className={itemClass}>
            <Cloud size={15} className="text-stone-400" />
            <span className="flex-1">多端同步</span>
            {syncProvider !== 'none' && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            )}
          </button>

          <button type="button" onClick={run(() => setTrashOpen(true))} className={itemClass}>
            <Trash2 size={15} className="text-stone-400" />
            <span className="flex-1">回收站</span>
            {trashCount > 0 && (
              <span className="rounded-full bg-stone-100 px-1.5 py-0.5 text-[11px] text-stone-500">
                {trashCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleCleanupUnusedImages()}
            className={itemClass}
          >
            <ImageOff size={15} className="text-stone-400" />
            <span>清理未使用图片</span>
          </button>

          <button type="button" onClick={run(() => setUpdateOpen(true))} className={itemClass}>
            <ArrowUpCircle size={15} className="text-stone-400" />
            <span>检查更新</span>
          </button>

          {hasAndroidNativeUpdater() && (
            <button
              type="button"
              onClick={run(() => window.InwardAndroid?.requestBackgroundKeepAlive?.())}
              className={itemClass}
            >
              <Bell size={15} className="text-stone-400" />
              <span className="flex-1">后台提醒与保活</span>
              <span
                className={`text-[11px] ${
                  window.InwardAndroid?.isIgnoringBatteryOptimizations?.()
                    ? 'text-emerald-600'
                    : 'text-amber-600'
                }`}
              >
                {window.InwardAndroid?.isIgnoringBatteryOptimizations?.() ? '已允许' : '去开启'}
              </span>
            </button>
          )}

          <div className="my-1 h-px bg-stone-100" />

          {/* Cross-platform body font size control */}
          <div
            className={`flex items-center justify-between gap-2 text-stone-700 ${
              isMobile ? 'px-3 py-2 text-[13.5px]' : 'px-2.5 py-1.5 text-[13px]'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <Type size={15} className="shrink-0 text-stone-400" />
              <span className="whitespace-nowrap">正文字号</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title="减小字号"
                disabled={fontSize <= MIN_FONT_SIZE}
                onClick={() => setFontSize(applyFontSize(fontSize - 1))}
                className={`flex items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35 ${
                  isMobile ? 'h-7 w-7' : 'h-6 w-6'
                }`}
              >
                <Minus size={isMobile ? 14 : 12} />
              </button>
              <button
                type="button"
                title="点击还原默认正文字号 (15px)"
                onClick={() => setFontSize(applyFontSize(DEFAULT_FONT_SIZE))}
                className={`rounded px-1 py-0.5 text-center tabular-nums text-stone-600 hover:bg-stone-100 ${
                  isMobile ? 'min-w-[30px] text-[13px]' : 'min-w-[36px] text-[12px]'
                }`}
              >
                {fontSize}
              </button>
              <button
                type="button"
                title="增大字号"
                disabled={fontSize >= MAX_FONT_SIZE}
                onClick={() => setFontSize(applyFontSize(fontSize + 1))}
                className={`flex items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35 ${
                  isMobile ? 'h-7 w-7' : 'h-6 w-6'
                }`}
              >
                <Plus size={isMobile ? 14 : 12} />
              </button>
            </div>
          </div>

          {/* Independent UI / sidebar font size control */}
          <div
            className={`flex items-center justify-between gap-2 text-stone-700 ${
              isMobile ? 'px-3 py-2 text-[13.5px]' : 'px-2.5 py-1.5 text-[13px]'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <PanelLeft size={15} className="shrink-0 text-stone-400" />
              <span className="whitespace-nowrap">界面字号</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title="减小界面字号"
                disabled={uiFontSize <= MIN_UI_FONT_SIZE}
                onClick={() => setUiFontSize(applyUiFontSize(uiFontSize - 1))}
                className={`flex items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35 ${
                  isMobile ? 'h-7 w-7' : 'h-6 w-6'
                }`}
              >
                <Minus size={isMobile ? 14 : 12} />
              </button>
              <button
                type="button"
                title="点击还原默认界面字号 (13px)"
                onClick={() => setUiFontSize(applyUiFontSize(DEFAULT_UI_FONT_SIZE))}
                className={`rounded px-1 py-0.5 text-center tabular-nums text-stone-600 hover:bg-stone-100 ${
                  isMobile ? 'min-w-[30px] text-[13px]' : 'min-w-[36px] text-[12px]'
                }`}
              >
                {uiFontSize}
              </button>
              <button
                type="button"
                title="增大界面字号"
                disabled={uiFontSize >= MAX_UI_FONT_SIZE}
                onClick={() => setUiFontSize(applyUiFontSize(uiFontSize + 1))}
                className={`flex items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35 ${
                  isMobile ? 'h-7 w-7' : 'h-6 w-6'
                }`}
              >
                <Plus size={isMobile ? 14 : 12} />
              </button>
            </div>
          </div>

          {isMobile && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 text-[13.5px] text-stone-700">
              <div className="flex items-center gap-2.5">
                <MoveHorizontal size={15} className="shrink-0 text-stone-400" />
                <span className="whitespace-nowrap">页面边距</span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  title="减小页面边距"
                  disabled={mobilePadding <= MIN_MOBILE_PADDING}
                  onClick={() => setMobilePadding(applyMobilePadding(mobilePadding - 2))}
                  className="flex h-7 w-7 items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35"
                >
                  <Minus size={14} />
                </button>
                <button
                  type="button"
                  title="点击还原默认页面边距 (14px)"
                  onClick={() => setMobilePadding(applyMobilePadding(DEFAULT_MOBILE_PADDING))}
                  className="min-w-[30px] rounded px-1 py-0.5 text-center text-[13px] tabular-nums text-stone-600 hover:bg-stone-100"
                >
                  {mobilePadding}
                </button>
                <button
                  type="button"
                  title="增大页面边距"
                  disabled={mobilePadding >= MAX_MOBILE_PADDING}
                  onClick={() => setMobilePadding(applyMobilePadding(mobilePadding + 2))}
                  className="flex h-7 w-7 items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>
          )}

          {!isMobile && (
            <button
              type="button"
              onClick={() => setFullWidth(!fullWidth)}
              className={itemClass}
            >
              <MoveHorizontal size={15} className="text-stone-400" />
              <span className="flex-1">宽屏显示</span>
              <span
                className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                  fullWidth ? 'bg-stone-800' : 'bg-stone-200'
                }`}
              >
                <span
                  className={`h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                    fullWidth ? 'translate-x-3' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          )}

          {!isMobile && (
            <button
              type="button"
              onClick={() => setVimMode(!vimMode)}
              className={itemClass}
            >
              <Keyboard size={15} className="text-stone-400" />
              <span className="flex-1">Vim 模式</span>
              <span
                className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                  vimMode ? 'bg-stone-800' : 'bg-stone-200'
                }`}
              >
                <span
                  className={`h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                    vimMode ? 'translate-x-3' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          )}

          {!isMobile && (
            <button
              type="button"
              onClick={() => setOrgCycleMode(!orgCycleMode)}
              className={itemClass}
            >
              <ListTree size={15} className="text-stone-400" />
              <span className="flex-1">Org Cycle 模式</span>
              <span
                className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                  orgCycleMode ? 'bg-stone-800' : 'bg-stone-200'
                }`}
              >
                <span
                  className={`h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                    orgCycleMode ? 'translate-x-3' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          )}

          {!isMobile && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setShortcutsOpen(true);
              }}
              className={itemClass}
            >
              <Command size={15} className="text-stone-400" />
              <span className="flex-1">快捷键设置</span>
            </button>
          )}

          {canToggleViewTable && activeCanvasNode && (
            <button
              type="button"
              onClick={() => toggleViewModeForNode(activeCanvasNode.id)}
              className={itemClass}
            >
              <Table2 size={15} className="text-stone-400" />
              <span className="flex-1">视图表格</span>
              <span
                className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                  activeCanvasNode.viewConfig ? 'bg-stone-800' : 'bg-stone-200'
                }`}
              >
                <span
                  className={`h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                    activeCanvasNode.viewConfig ? 'translate-x-3' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          )}

          {(canDeleteZoomedBlock || canDeleteCurrentPage) && (
            <>
              <div className="my-1 h-px bg-stone-100" />
              {canDeleteZoomedBlock && zoomedBlock && (
                <button
                  type="button"
                  onClick={run(() => removeBlock(zoomedBlock.id))}
                  className={`${itemClass} text-rose-600 hover:bg-rose-50`}
                >
                  <Trash2 size={15} className="text-rose-400" />
                  <span>删除当前聚焦节点</span>
                </button>
              )}
              {canDeleteCurrentPage && activePage && (
                <button
                  type="button"
                  onClick={run(() => {
                    confirmAndDeletePage(activePage.id);
                  })}
                  className={`${itemClass} text-rose-600 hover:bg-rose-50`}
                >
                  <Trash2 size={15} className="text-rose-400" />
                  <span>{activePage.isJournal ? '删除此日记' : '删除当前页面'}</span>
                </button>
              )}
            </>
          )}

          {import.meta.env.DEV && (
            <>
              <div className="my-1 h-px bg-stone-100" />
              <button
                type="button"
                onClick={run(() => {
                  if (window.confirm('重置后当前所有笔记将被示例数据替换，确定吗？')) {
                    resetDemoData();
                  }
                })}
                className={`${itemClass} text-rose-600`}
              >
                <RotateCcw size={15} className="text-rose-400" />
                <span>重置示例笔记</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
