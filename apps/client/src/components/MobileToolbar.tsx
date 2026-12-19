import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  Check,
  CheckSquare,
  IndentDecrease,
  IndentIncrease,
  Maximize2,
  PanelRight,
  Pencil,
  Sigma,
  SquareDashedBottom,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { useInwardStore } from '../store/useInwardStore';
import { TaskMetaPopover } from './TaskMetaPopover';

/**
 * Compact icon-only action bar for touch devices.
 * Tracks window.visualViewport so it hugs directly above the mobile soft keyboard when open.
 */
export const MobileToolbar: React.FC = () => {
  const activeBlockId = useInwardStore((s) => s.activeBlockId);
  const isEditingBlock = useInwardStore((s) => s.isEditingBlock);
  const startEditingBlock = useInwardStore((s) => s.startEditingBlock);
  const stopEditingBlock = useInwardStore((s) => s.stopEditingBlock);
  const selectBlock = useInwardStore((s) => s.selectBlock);
  const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
  const openInRightSidebar = useInwardStore((s) => s.openInRightSidebar);
  const indent = useInwardStore((s) => s.indent);
  const outdent = useInwardStore((s) => s.outdent);
  const moveUp = useInwardStore((s) => s.moveUp);
  const moveDown = useInwardStore((s) => s.moveDown);
  const cycleTaskStatus = useInwardStore((s) => s.cycleTaskStatus);
  const insertWikiLink = useInwardStore((s) => s.insertWikiLink);
  const insertMath = useInwardStore((s) => s.insertMath);
  const undo = useInwardStore((s) => s.undo);
  const removeBlock = useInwardStore((s) => s.removeBlock);

  const [metaOpen, setMetaOpen] = useState(false);
  const [keyboardOffset, setKeyboardOffset] = useState(0);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const syncViewport = () => {
      const offset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      setKeyboardOffset(offset > 60 ? offset : 0);
    };
    syncViewport();
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', syncViewport);
    return () => {
      vv.removeEventListener('resize', syncViewport);
      vv.removeEventListener('scroll', syncViewport);
    };
  }, []);

  if (!activeBlockId) return null;

  const actions: Array<{ label: string; icon: React.ReactNode; onClick: () => void }> = [
    {
      label: isEditingBlock ? '完成' : '编辑',
      icon: isEditingBlock ? (
        <Check size={19} className="text-amber-700" />
      ) : (
        <Pencil size={18} className="text-amber-700" />
      ),
      onClick: () =>
        isEditingBlock ? stopEditingBlock() : startEditingBlock(activeBlockId),
    },
    { label: '反缩进', icon: <IndentDecrease size={19} />, onClick: () => outdent(activeBlockId) },
    { label: '缩进', icon: <IndentIncrease size={19} />, onClick: () => indent(activeBlockId) },
    { label: '上移', icon: <ArrowUp size={19} />, onClick: () => moveUp(activeBlockId) },
    { label: '下移', icon: <ArrowDown size={19} />, onClick: () => moveDown(activeBlockId) },
    { label: '待办', icon: <CheckSquare size={18} />, onClick: () => cycleTaskStatus(activeBlockId) },
    { label: '排期', icon: <Calendar size={18} />, onClick: () => setMetaOpen((v) => !v) },
    { label: '引用', icon: <SquareDashedBottom size={18} />, onClick: () => insertWikiLink(activeBlockId) },
    { label: '公式', icon: <Sigma size={18} />, onClick: () => insertMath(activeBlockId) },
    { label: '聚焦', icon: <Maximize2 size={17} />, onClick: () => zoomToBlock(activeBlockId) },
    { label: '侧栏', icon: <PanelRight size={18} />, onClick: () => openInRightSidebar('block', activeBlockId) },
    { label: '撤销', icon: <Undo2 size={18} />, onClick: () => undo() },
    { label: '删除', icon: <Trash2 size={17} className="text-rose-500" />, onClick: () => removeBlock(activeBlockId) },
  ];

  // When soft keyboard is open, hug directly above keyboard; otherwise sit cleanly above the 56px bottom nav
  const bottomPx = keyboardOffset > 0 ? keyboardOffset : 56;

  return (
    <div
      data-block-interactive="true"
      style={{ bottom: `${bottomPx}px` }}
      className="fixed left-0 right-0 z-30 flex items-center border-t border-stone-200/80 bg-[#fbfaf8]/95 backdrop-blur"
    >
      {metaOpen && (
        <div
          style={{ bottom: `${bottomPx + 48}px` }}
          className="fixed right-3 z-50"
        >
          <div className="relative">
            <TaskMetaPopover
              blockId={activeBlockId}
              onClose={() => setMetaOpen(false)}
              align="right"
              placement="up"
            />
          </div>
        </div>
      )}
      <div className="flex flex-1 items-center overflow-x-auto px-1 [scrollbar-width:none]">
        {actions.map((act) => (
          <button
            key={act.label}
            type="button"
            aria-label={act.label}
            onMouseDown={(e) => {
              e.preventDefault();
              act.onClick();
            }}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-stone-600 active:bg-stone-200/70"
          >
            {act.icon}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-label="取消选中"
        onMouseDown={(e) => {
          e.preventDefault();
          selectBlock(null);
        }}
        className="flex h-11 w-11 shrink-0 items-center justify-center border-l border-stone-200/80 text-stone-400 active:bg-stone-200/70"
      >
        <X size={18} />
      </button>
    </div>
  );
};
