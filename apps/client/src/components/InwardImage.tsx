import React, { useEffect, useRef, useState } from 'react';
import { Copy, Image as ImageIcon, RefreshCw, Scissors, Trash2 } from 'lucide-react';
import { formatImageMarkdown, parseLocalAssetId } from '@inward/core';
import {
  copyImageToClipboard,
  getAssetObjectUrl,
  getCachedAssetObjectUrl,
} from '../utils/assetStore';
import { downloadAssetFromRemote } from '../utils/syncClient';
import { ImageLightbox } from './ImageLightbox';

interface InwardImageProps {
  src: string;
  alt?: string;
  width?: number;
  onResize?: (nextWidth: number | null) => void;
  onDelete?: () => void;
  onNotify?: (message: string) => void;
}

export const InwardImage: React.FC<InwardImageProps> = React.memo(
  ({ src, alt = '', width, onResize, onDelete, onNotify }) => {
    const assetId = parseLocalAssetId(src);
    const initialUrl = assetId ? getCachedAssetObjectUrl(assetId) : src;

    const [resolvedUrl, setResolvedUrl] = useState<string | null>(initialUrl);
    const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(
      initialUrl ? 'ready' : 'loading',
    );
    const [retrySeq, setRetrySeq] = useState(0);
    const [lightboxOpen, setLightboxOpen] = useState(false);

    // Live drag-to-resize state
    const wrapperRef = useRef<HTMLSpanElement | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const [draftWidth, setDraftWidth] = useState<number | null>(null);
    const draftWidthRef = useRef<number | null>(null);
    const justResizedRef = useRef(false);

    useEffect(() => {
      let cancelled = false;

      if (!assetId) {
        setResolvedUrl(src);
        setStatus('ready');
        return;
      }

      const syncCached = getCachedAssetObjectUrl(assetId);
      if (syncCached) {
        setResolvedUrl(syncCached);
        setStatus('ready');
        return;
      }

      setStatus('loading');
      (async () => {
        // 1. Try local IndexedDB lossless cache first
        const localUrl = await getAssetObjectUrl(assetId);
        if (cancelled) return;
        if (localUrl) {
          setResolvedUrl(localUrl);
          setStatus('ready');
          return;
        }

        // 2. Lazy-fetch from remote WebDAV / sync-server and cache locally
        const downloaded = await downloadAssetFromRemote(assetId);
        if (cancelled) return;
        if (downloaded) {
          const nextUrl = await getAssetObjectUrl(assetId);
          if (!cancelled && nextUrl) {
            setResolvedUrl(nextUrl);
            setStatus('ready');
            return;
          }
        }

        if (!cancelled) {
          setStatus('error');
        }
      })();

      return () => {
        cancelled = true;
      };
    }, [assetId, src, retrySeq]);

    const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!onResize) return;
      e.preventDefault();
      e.stopPropagation();

      const imgEl = imgRef.current;
      if (!imgEl) return;

      const startX = e.clientX;
      const startWidth = Math.round(imgEl.getBoundingClientRect().width);
      const containerMax =
        wrapperRef.current?.parentElement?.clientWidth || window.innerWidth - 64;
      const maxWidth = Math.max(240, Math.round(containerMax));

      const targetEl = e.currentTarget;
      targetEl.setPointerCapture(e.pointerId);
      draftWidthRef.current = startWidth;
      setDraftWidth(startWidth);

      const onPointerMove = (moveEvt: PointerEvent) => {
        const next = Math.max(
          80,
          Math.min(maxWidth, Math.round(startWidth + (moveEvt.clientX - startX))),
        );
        draftWidthRef.current = next;
        setDraftWidth(next);
      };

      const finish = (commit: boolean) => {
        targetEl.removeEventListener('pointermove', onPointerMove);
        targetEl.removeEventListener('pointerup', onPointerUp);
        targetEl.removeEventListener('pointercancel', onPointerCancel);
        try {
          targetEl.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        const finalWidth = draftWidthRef.current;
        draftWidthRef.current = null;
        setDraftWidth(null);
        if (commit && finalWidth !== null && Math.abs(finalWidth - startWidth) >= 2) {
          justResizedRef.current = true;
          setTimeout(() => {
            justResizedRef.current = false;
          }, 150);
          onResize(finalWidth);
        }
      };

      const onPointerUp = () => finish(true);
      const onPointerCancel = () => finish(false);

      targetEl.addEventListener('pointermove', onPointerMove);
      targetEl.addEventListener('pointerup', onPointerUp);
      targetEl.addEventListener('pointercancel', onPointerCancel);
    };

    if (status === 'loading') {
      return (
        <span
          data-block-interactive="true"
          className="my-1.5 inline-flex h-[120px] w-[200px] items-center justify-center rounded-lg border border-stone-200/70 bg-stone-100/70 text-xs text-stone-400 animate-pulse"
        >
          <ImageIcon size={16} className="mr-1.5 opacity-60" />
          加载图片...
        </span>
      );
    }

    if (status === 'error' || !resolvedUrl) {
      return (
        <span
          data-block-interactive="true"
          onClick={(e) => {
            e.stopPropagation();
            setRetrySeq((n) => n + 1);
          }}
          className="my-1 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200/80 bg-stone-100/70 px-2.5 py-1.5 text-xs text-stone-500 transition-colors hover:border-stone-300 hover:text-stone-700"
          title="点击重新加载图片"
        >
          <ImageIcon size={13} className="text-stone-400" />
          <span>{alt || (assetId ? '图片尚未同步到本地' : '图片加载失败')}</span>
          <RefreshCw size={12} className="text-stone-400" />
        </span>
      );
    }

    const effectiveWidth = draftWidth ?? width;

    const handleCopy = async (silent = false) => {
      if (!resolvedUrl) return 'failed' as const;
      const markdown = formatImageMarkdown(alt, src, width);
      const res = await copyImageToClipboard({
        resolvedUrl,
        markdown,
        assetId,
      });
      if (!silent) {
        if (res === 'image') onNotify?.('已复制图片');
        else if (res === 'markdown') onNotify?.('已复制图片链接');
        else onNotify?.('复制失败');
      }
      return res;
    };

    const handleCut = async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const res = await handleCopy(true);
      onDelete?.();
      onNotify?.(res === 'failed' ? '已移除图片' : '已剪切图片');
    };

    const handleDelete = (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onDelete?.();
      onNotify?.('已删除图片');
    };

    return (
      <>
        <span ref={wrapperRef} className="my-1.5 block">
          <span
            data-block-interactive="true"
            className="group/img relative inline-block max-w-full align-top"
            style={
              effectiveWidth
                ? { width: `${effectiveWidth}px`, maxWidth: '100%' }
                : undefined
            }
          >
            <img
              ref={imgRef}
              src={resolvedUrl}
              alt={alt}
              loading="lazy"
              decoding="async"
              draggable={false}
              data-block-interactive="true"
              onClick={(e) => {
                e.stopPropagation();
                if (justResizedRef.current) return;
                setLightboxOpen(true);
              }}
              onError={() => setStatus('error')}
              className={`block rounded-lg border border-stone-200/70 bg-stone-50/40 object-contain transition-opacity ${
                effectiveWidth
                  ? 'h-auto w-full'
                  : 'max-h-[440px] max-w-full w-auto'
              } ${draftWidth !== null ? 'select-none' : 'cursor-zoom-in hover:opacity-95'}`}
            />

            {/* Minimal hover action toolbar: Copy / Cut / Delete */}
            {draftWidth === null && (
              <div
                data-block-interactive="true"
                onClick={(e) => e.stopPropagation()}
                className="absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-lg border border-stone-200/80 bg-[#fbfaf8]/92 p-0.5 text-stone-500 opacity-0 shadow-sm backdrop-blur-sm transition-opacity group-hover/img:opacity-100"
              >
                <button
                  type="button"
                  title="复制图片"
                  aria-label="复制图片"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void handleCopy();
                  }}
                  className="rounded-md p-1 transition-colors hover:bg-stone-200/70 hover:text-stone-800"
                >
                  <Copy size={13} />
                </button>
                {onDelete && (
                  <>
                    <button
                      type="button"
                      title="剪切图片"
                      aria-label="剪切图片"
                      onClick={(e) => void handleCut(e)}
                      className="rounded-md p-1 transition-colors hover:bg-stone-200/70 hover:text-stone-800"
                    >
                      <Scissors size={13} />
                    </button>
                    <button
                      type="button"
                      title="删除图片"
                      aria-label="删除图片"
                      onClick={handleDelete}
                      className="rounded-md p-1 transition-colors hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Subtle right-edge drag handle to resize image width (double-click to reset) */}
            {onResize && (
              <div
                role="slider"
                aria-label="拖动调整图片大小"
                aria-valuenow={effectiveWidth}
                title="左右拖动调整大小，双击还原默认"
                data-block-interactive="true"
                onPointerDown={handleResizePointerDown}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onResize(null);
                }}
                className={`absolute right-1.5 top-1/2 z-10 flex h-12 w-3 -translate-y-1/2 cursor-ew-resize items-center justify-center touch-none transition-opacity ${
                  draftWidth !== null
                    ? 'opacity-100'
                    : 'opacity-0 group-hover/img:opacity-100'
                }`}
              >
                <span className="h-9 w-1.5 rounded-full border border-white/60 bg-stone-800/45 shadow-sm transition-colors hover:bg-stone-900/75" />
              </div>
            )}

            {/* Live width pill shown only while actively dragging */}
            {draftWidth !== null && (
              <span className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-stone-900/75 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white shadow-sm">
                {draftWidth}px
              </span>
            )}
          </span>
        </span>
        {lightboxOpen && (
          <ImageLightbox
            src={resolvedUrl}
            alt={alt}
            downloadName={assetId || undefined}
            onCopy={async () => {
              await handleCopy();
            }}
            onClose={() => setLightboxOpen(false)}
          />
        )}
      </>
    );
  },
);
