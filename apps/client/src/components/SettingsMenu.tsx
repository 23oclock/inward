import React, { useEffect, useRef, useState } from 'react';
import {
  MoreHorizontal,
  MoveHorizontal,
  Redo2,
  Settings,
  Table2,
  Trash2,
  Undo2,
} from 'lucide-react';
import { isJournalNode } from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { confirmAndDeletePage, isPageDeletable } from '../utils/confirmDeletePage';

interface SettingsMenuProps {
  isMobile: boolean;
}

/**
 * Slim page-level quick menu; global preferences and tools live in SettingsModal.
 */
export const SettingsMenu: React.FC<SettingsMenuProps> = ({ isMobile }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const db = useInwardStore((s) => s.db);
  const viewMode = useInwardStore((s) => s.viewMode);
  const activePageId = useInwardStore((s) => s.activePageId);
  const zoomedBlockId = useInwardStore((s) => s.zoomedBlockId);
  const undo = useInwardStore((s) => s.undo);
  const redo = useInwardStore((s) => s.redo);
  const canUndo = useInwardStore((s) => s.past.length > 0);
  const canRedo = useInwardStore((s) => s.future.length > 0);
  const setSettingsOpen = useInwardStore((s) => s.setSettingsOpen);
  const removeBlock = useInwardStore((s) => s.removeBlock);
  const fullWidth = useInwardStore((s) => s.fullWidth);
  const setFullWidth = useInwardStore((s) => s.setFullWidth);
  const toggleViewModeForNode = useInwardStore((s) => s.toggleViewModeForNode);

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
            isMobile ? 'w-56 p-1.5' : 'w-48 p-1'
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

          {(!isMobile || (canToggleViewTable && activeCanvasNode)) && (
            <div className="my-1 h-px bg-stone-100" />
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

          <div className="my-1 h-px bg-stone-100" />

          <button
            type="button"
            onClick={run(() => setSettingsOpen(true))}
            className={itemClass}
          >
            <Settings size={15} className="text-stone-400" />
            <span className="flex-1">设置</span>
            {!isMobile && <kbd className="text-[11px] text-stone-400">Ctrl ,</kbd>}
          </button>
        </div>
      )}
    </div>
  );
};
