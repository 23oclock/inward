import React, { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';

/**
 * Modern minimal frameless window controls for Tauri v2 desktop.
 * Always pinned cleanly to the top-right corner of the window, matching Inward's warm-paper palette.
 */
export const DesktopWindowControls: React.FC = () => {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    try {
      const win = getCurrentWindow();
      void win.isMaximized().then(setIsMaximized).catch(() => {});
      void win
        .onResized(() => {
          void win.isMaximized().then(setIsMaximized).catch(() => {});
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    } catch {
      // ignore outside Tauri
    }
    return () => {
      unlisten?.();
    };
  }, []);

  const handleMinimize = () => {
    try {
      void getCurrentWindow().minimize();
    } catch {
      // ignore
    }
  };

  const handleToggleMaximize = () => {
    try {
      void getCurrentWindow().toggleMaximize();
    } catch {
      // ignore
    }
  };

  const handleClose = () => {
    try {
      void getCurrentWindow().close();
    } catch {
      // ignore
    }
  };

  return (
    <div
      data-no-marquee="true"
      className="fixed top-0 right-0 z-50 flex h-12 items-center gap-0.5 pr-2 pl-1 select-none"
    >
      <span className="mr-1 h-4 w-px bg-stone-200/90" aria-hidden="true" />
      <button
        type="button"
        title="最小化"
        aria-label="最小化"
        onClick={handleMinimize}
        className="flex h-7 w-8 items-center justify-center rounded-md text-stone-500 transition-colors hover:bg-stone-200/70 hover:text-stone-900"
      >
        <Minus size={14} strokeWidth={1.7} />
      </button>
      <button
        type="button"
        title={isMaximized ? '还原窗口' : '最大化'}
        aria-label={isMaximized ? '还原窗口' : '最大化'}
        onClick={handleToggleMaximize}
        className="flex h-7 w-8 items-center justify-center rounded-md text-stone-500 transition-colors hover:bg-stone-200/70 hover:text-stone-900"
      >
        {isMaximized ? (
          <Copy size={12} strokeWidth={1.7} className="-scale-x-100" />
        ) : (
          <Square size={12} strokeWidth={1.7} />
        )}
      </button>
      <button
        type="button"
        title="关闭"
        aria-label="关闭"
        onClick={handleClose}
        className="flex h-7 w-8 items-center justify-center rounded-md text-stone-500 transition-colors hover:bg-rose-500/90 hover:text-white"
      >
        <X size={14} strokeWidth={1.7} />
      </button>
    </div>
  );
};
