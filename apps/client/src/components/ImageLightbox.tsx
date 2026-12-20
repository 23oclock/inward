import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';

interface ImageLightboxProps {
  src: string;
  alt?: string;
  downloadName?: string;
  onCopy?: () => Promise<void> | void;
  onClose: () => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  src,
  alt,
  downloadName,
  onCopy,
  onClose,
}) => {
  const [scale, setScale] = useState(1);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === '+' || e.key === '=') {
        setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))));
      } else if (e.key === '-') {
        setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))));
      } else if (e.key === '0') {
        setScale(1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const handleDownload = (e: React.MouseEvent) => {
    e.stopPropagation();
    const a = document.createElement('a');
    a.href = src;
    a.download = downloadName || alt || 'inward-image';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return createPortal(
    <div
      data-block-interactive="true"
      className="fixed inset-0 z-[120] flex flex-col bg-stone-950/88 backdrop-blur-sm"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      onWheel={(e) => {
        e.stopPropagation();
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        setScale((s) => Math.max(0.5, Math.min(4, Number((s + delta).toFixed(2)))));
      }}
    >
      {/* Top toolbar */}
      <div
        className="flex items-center justify-between gap-3 px-4 py-3 text-stone-200"
        style={{ paddingTop: 'max(12px, env(safe-area-inset-top))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 truncate text-xs text-stone-300">
          {alt || downloadName || '图片预览'}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            title="缩小 (-)"
            onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}
            className="rounded-lg p-2 text-stone-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <ZoomOut size={16} />
          </button>
          <span className="min-w-[44px] text-center text-xs tabular-nums text-stone-300">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            title="放大 (+)"
            onClick={() => setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))}
            className="rounded-lg p-2 text-stone-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <ZoomIn size={16} />
          </button>
          {scale !== 1 && (
            <button
              type="button"
              title="还原 (0)"
              onClick={() => setScale(1)}
              className="rounded-lg p-2 text-stone-300 transition-colors hover:bg-white/10 hover:text-white"
            >
              <RotateCcw size={15} />
            </button>
          )}
          {onCopy && (
            <button
              type="button"
              title="复制图片"
              onClick={async (e) => {
                e.stopPropagation();
                await onCopy();
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="rounded-lg p-2 text-stone-300 transition-colors hover:bg-white/10 hover:text-white"
            >
              {copied ? <Check size={16} className="text-emerald-400" /> : <Copy size={16} />}
            </button>
          )}
          <button
            type="button"
            title="下载原图"
            onClick={handleDownload}
            className="rounded-lg p-2 text-stone-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <Download size={16} />
          </button>
          <button
            type="button"
            title="关闭 (Esc)"
            onClick={onClose}
            className="rounded-lg p-2 text-stone-300 transition-colors hover:bg-white/15 hover:text-white"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Main image stage */}
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
        <img
          src={src}
          alt={alt || ''}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setScale((s) => (s === 1 ? 2 : 1));
          }}
          style={{
            transform: `scale(${scale})`,
            transformOrigin: 'center center',
          }}
          className="max-h-[86vh] max-w-[92vw] select-none rounded-md object-contain shadow-2xl transition-transform duration-150"
        />
      </div>
    </div>,
    document.body,
  );
};
