import React, { useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  CheckSquare,
  Maximize2,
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
      // Compare against layout viewport height (clientHeight), which is what `position: fixed; bottom: 0` anchors to.
      // Avoids Android Edge/Chrome double-offsetting by browser toolbar height when `window.innerHeight` differs.
      const layoutHeight = document.documentElement.clientHeight || window.innerHeight;
      const offset = Math.max(0, Math.round(layoutHeight - (vv.height + vv.offsetTop)));
      setKeyboardOffset(offset > 80 ? offset : 0);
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
    { label: '待办', icon: <CheckSquare size={18} />, onClick: () => cycleTaskStatus(activeBlockId) },
    { label: '排期', icon: <Calendar size={18} />, onClick: () => setMetaOpen((v) => !v) },
    { label: '引用', icon: <SquareDashedBottom size={18} />, onClick: () => insertWikiLink(activeBlockId) },
    { label: '公式', icon: <Sigma size={18} />, onClick: () => insertMath(activeBlockId) },
    { label: '聚焦', icon: <Maximize2 size={17} />, onClick: () => zoomToBlock(activeBlockId) },
    { label: '撤销', icon: <Undo2 size={18} />, onClick: () => undo() },
  ];

  // When soft keyboard is open (or editing a block on Android where innerHeight resizes with keyboard),
  // hug directly above the keyboard (bottom: keyboardOffset || 0); otherwise sit cleanly above the 56px bottom nav.
  const isKeyboardMode = keyboardOffset > 0 || isEditingBlock;
  const bottomPx = isKeyboardMode ? keyboardOffset : 56;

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
      <div className="flex flex-1 items-center justify-around overflow-x-auto px-1 [scrollbar-width:none]">
        {actions.map((act) => (
          <button
            key={act.label}
            type="button"
            aria-label={act.label}
            data-task-meta-trigger={act.label === '排期' ? 'true' : undefined}
            onMouseDown={(e) => {
              e.preventDefault();
              act.onClick();
            }}
            className="flex h-11 w-10 shrink-0 items-center justify-center rounded-md text-stone-600 active:bg-stone-200/70"
          >
            {act.icon}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-label="删除"
        onMouseDown={(e) => {
          e.preventDefault();
          removeBlock(activeBlockId);
        }}
        className="flex h-11 w-10 shrink-0 items-center justify-center rounded-md text-rose-500 active:bg-rose-50"
      >
        <Trash2 size={17} />
      </button>
      <button
        type="button"
        aria-label="取消选中"
        onMouseDown={(e) => {
          e.preventDefault();
          selectBlock(null);
        }}
        className="flex h-11 w-10 shrink-0 items-center justify-center rounded-md text-stone-400 active:bg-stone-200/70"
      >
        <X size={18} />
      </button>
    </div>
  );
};
