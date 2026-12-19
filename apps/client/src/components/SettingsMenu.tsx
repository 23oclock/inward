import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Monitor,
  MoreHorizontal,
  Redo2,
  RotateCcw,
  Smartphone,
  Undo2,
} from 'lucide-react';
import { useInwardStore } from '../store/useInwardStore';

interface SettingsMenuProps {
  isMobile: boolean;
  canSwitchDevice: boolean;
}

/**
 * Collects all low-frequency actions so the main UI stays clean.
 */
export const SettingsMenu: React.FC<SettingsMenuProps> = ({
  isMobile,
  canSwitchDevice,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const undo = useInwardStore((s) => s.undo);
  const redo = useInwardStore((s) => s.redo);
  const canUndo = useInwardStore((s) => s.past.length > 0);
  const canRedo = useInwardStore((s) => s.future.length > 0);
  const setExportOpen = useInwardStore((s) => s.setExportOpen);
  const setDeviceOverride = useInwardStore((s) => s.setDeviceOverride);
  const resetDemoData = useInwardStore((s) => s.resetDemoData);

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

  const itemClass =
    'flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] text-stone-700 hover:bg-stone-100 disabled:pointer-events-none disabled:opacity-35';

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        title="更多"
        onClick={() => setOpen((v) => !v)}
        className={`rounded-md p-1.5 text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-800 ${
          open ? 'bg-stone-200/60 text-stone-800' : ''
        }`}
      >
        <MoreHorizontal size={18} />
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-1 w-52 rounded-lg border border-stone-200 bg-white p-1 shadow-lg">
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

          {canSwitchDevice && (
            <button
              type="button"
              onClick={run(() => setDeviceOverride(isMobile ? 'desktop' : 'mobile'))}
              className={itemClass}
            >
              {isMobile ? (
                <Monitor size={15} className="text-stone-400" />
              ) : (
                <Smartphone size={15} className="text-stone-400" />
              )}
              <span>{isMobile ? '切换到电脑视图' : '预览手机视图'}</span>
            </button>
          )}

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
        </div>
      )}
    </div>
  );
};
