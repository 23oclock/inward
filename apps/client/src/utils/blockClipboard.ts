import type { InwardClipboardPayload } from '@inward/core';
import { isTouchMobileViewport } from './uiPrefs';

export const INWARD_CLIPBOARD_MIME = 'application/x-inward-nodes';

interface ClipboardCacheEntry {
  plainText: string;
  payload: InwardClipboardPayload;
}

let clipboardCache: ClipboardCacheEntry | null = null;
let syntheticCopyInProgress = false;

export function getCachedClipboardBlocks(): {
  plainText: string;
  payload: InwardClipboardPayload;
} | null {
  return clipboardCache;
}

export function clearCachedClipboardBlocks(): void {
  clipboardCache = null;
}

export function isSyntheticClipboardCopy(): boolean {
  return syntheticCopyInProgress;
}

export function isValidClipboardPayload(
  value: unknown,
): value is InwardClipboardPayload {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<InwardClipboardPayload>;
  return (
    candidate.format === 'inward-nodes-v1' &&
    Array.isArray(candidate.nodes) &&
    candidate.nodes.length > 0
  );
}

/**
 * True when the payload represents a single plain text leaf node with no
 * children, tags, properties, task metadata, or embedded view config.
 */
export function isSimpleSingleNodePayload(
  payload: InwardClipboardPayload | null,
): boolean {
  if (!payload || payload.nodes.length !== 1) return false;
  const node = payload.nodes[0];
  return (
    node.children.length === 0 &&
    !node.content.includes('\n') &&
    (!node.tags || node.tags.length === 0) &&
    !node.scheduled &&
    !node.deadline &&
    !node.priority &&
    !node.viewConfig &&
    (!node.properties || Object.keys(node.properties).length === 0)
  );
}

/**
 * Write both standard Logseq Markdown (`text/plain`) and full lossless Inward
 * subtree JSON (`application/x-inward-nodes`) to the system clipboard, plus an
 * in-memory fallback cache so intra-app paste works even when custom MIME types
 * are stripped by the OS clipboard.
 */
export function writeBlocksToClipboard(
  plainText: string,
  payload: InwardClipboardPayload,
  directClipboardData?: DataTransfer | null,
): void {
  clipboardCache = { plainText, payload };
  const serializedPayload = JSON.stringify(payload);

  if (directClipboardData) {
    try {
      directClipboardData.setData('text/plain', plainText);
      directClipboardData.setData(INWARD_CLIPBOARD_MIME, serializedPayload);
      return;
    } catch {
      // Fall through to execCommand / navigator.clipboard
    }
  }

  const isMobileViewport = isTouchMobileViewport();

  let copiedViaExecCommand = false;
  if (typeof document !== 'undefined' && !isMobileViewport) {
    const onCopy = (ev: ClipboardEvent) => {
      if (!ev.clipboardData) return;
      ev.preventDefault();
      ev.clipboardData.setData('text/plain', plainText);
      ev.clipboardData.setData(INWARD_CLIPBOARD_MIME, serializedPayload);
    };

    const textarea = document.createElement('textarea');
    textarea.value = plainText;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);

    const prevActive = document.activeElement as HTMLElement | null;
    syntheticCopyInProgress = true;
    document.addEventListener('copy', onCopy, true);
    try {
      textarea.focus({ preventScroll: true });
      textarea.select();
      copiedViaExecCommand = document.execCommand('copy');
    } catch {
      copiedViaExecCommand = false;
    } finally {
      document.removeEventListener('copy', onCopy, true);
      syntheticCopyInProgress = false;
      document.body.removeChild(textarea);
      if (prevActive && prevActive !== document.body && document.contains(prevActive)) {
        try {
          prevActive.focus({ preventScroll: true });
        } catch {
          // ignore focus restore failure
        }
      }
    }
  }

  if (!copiedViaExecCommand && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(plainText).catch(() => {});
  }
}

export function readBlocksFromClipboardData(clipboardData: DataTransfer | null): {
  payload: InwardClipboardPayload | null;
  plainText: string;
} {
  if (!clipboardData) {
    return { payload: null, plainText: '' };
  }

  const plainText = clipboardData.getData('text/plain') ?? '';
  const rawMime = clipboardData.getData(INWARD_CLIPBOARD_MIME);
  if (rawMime) {
    try {
      const parsed = JSON.parse(rawMime);
      if (isValidClipboardPayload(parsed)) {
        return { payload: parsed, plainText };
      }
    } catch {
      // Ignore invalid custom MIME payload
    }
  }

  if (
    clipboardCache &&
    plainText.length > 0 &&
    clipboardCache.plainText.replace(/\r\n/g, '\n') === plainText.replace(/\r\n/g, '\n')
  ) {
    return { payload: clipboardCache.payload, plainText };
  }

  return { payload: null, plainText };
}
