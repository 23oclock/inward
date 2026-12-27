/**
 * Content-addressed lossless local image asset store backed by IndexedDB (`inward_assets_db`).
 * Works uniformly across Web/PWA, Tauri Desktop (WebView2), and Tauri Android (WebView).
 */

const ASSET_DB_NAME = 'inward_assets_db';
const ASSET_STORE_NAME = 'blobs';
const SYNCED_CACHE_KEY_PREFIX = 'inward_synced_assets_v1:';
export const MAX_IMAGE_ASSET_BYTES = 25 * 1024 * 1024; // 25 MB

interface StoredAssetRecord {
  id: string;
  blob: Blob;
  mimeType: string;
  size: number;
  createdAt: number;
}

const memoryBlobCache = new Map<string, Blob>();
const objectUrlCache = new Map<string, string>();
let dbPromise: Promise<IDBDatabase> | null = null;

function openAssetDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB not available'));
      return;
    }
    const req = indexedDB.open(ASSET_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ASSET_STORE_NAME)) {
        db.createObjectStore(ASSET_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

/**
 * Pure-JS fallback hash (FNV-1a 128-bit style) when `crypto.subtle` is unavailable
 * (e.g. plain HTTP LAN testing on mobile browsers).
 */
function fallbackHashHex(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (b + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (b ^ 0xa5), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((b << 3) | (b >>> 5)), 0x27d4eb2f) >>> 0;
  }
  return [h1, h2, h3, h4]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('')
    .slice(0, 24);
}

async function hashArrayBufferHex(buffer: ArrayBuffer): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', buffer);
      const bytes = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < 12; i++) {
        hex += bytes[i].toString(16).padStart(2, '0');
      }
      return hex;
    }
  } catch {
    // Fall back to pure-JS hash in insecure HTTP contexts
  }
  return fallbackHashHex(new Uint8Array(buffer));
}

function inferExtension(mimeType: string, originalName?: string): string {
  const mime = mimeType.toLowerCase().split(';')[0].trim();
  switch (mime) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/svg+xml':
      return 'svg';
    case 'image/avif':
      return 'avif';
    case 'image/bmp':
      return 'bmp';
    default:
      break;
  }
  if (originalName) {
    const m = originalName.toLowerCase().match(/\.([a-z0-9]{2,6})$/);
    if (m) {
      return m[1] === 'jpeg' ? 'jpg' : m[1];
    }
  }
  return 'png';
}

export function inferMimeFromAssetId(assetId: string): string {
  const ext = assetId.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'svg':
      return 'image/svg+xml';
    case 'avif':
      return 'image/avif';
    case 'bmp':
      return 'image/bmp';
    default:
      return 'application/octet-stream';
  }
}

function sanitizeAltFromName(originalName?: string): string {
  if (!originalName) return '';
  const base = originalName.replace(/\.[^.]+$/, '').trim();
  // Strip generic screenshot/paste filenames so Markdown stays clean
  if (/^(image|clipboard|screenshot|pasted|img[_-]?\d*)$/i.test(base)) {
    return '';
  }
  return base.replace(/[\[\]\(\)\r\n]/g, ' ').trim().slice(0, 60);
}

function detectImageTypeFromBytes(
  bytes: Uint8Array,
): { mime: string; ext: string } | null {
  if (bytes.length >= 8) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      return { mime: 'image/png', ext: 'png' };
    }
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return { mime: 'image/jpeg', ext: 'jpg' };
    }
    // GIF: GIF87a / GIF89a
    if (
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38
    ) {
      return { mime: 'image/gif', ext: 'gif' };
    }
    // WebP: RIFF....WEBP
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return { mime: 'image/webp', ext: 'webp' };
    }
    // BMP: BM
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return { mime: 'image/bmp', ext: 'bmp' };
    }
  }
  return null;
}

/**
 * Android WebView / Gallery providers often omit `file.type` (empty string) or report `application/octet-stream`.
 * Treat those as candidate images when coming from an `accept="image/*"` picker and verify via magic bytes on save.
 */
export function isLikelyImageFile(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  if (!file.type || file.type === 'application/octet-stream') return true;
  return /\.(png|jpe?g|webp|gif|svg|avif|bmp|heic|heif)$/i.test(file.name || '');
}

/**
 * Store an image Blob losslessly (zero re-encoding/compression) under its content hash.
 */
export async function saveImageAsset(
  file: Blob,
  originalName?: string,
): Promise<{ assetId: string; src: string; alt: string; markdown: string }> {
  if (file.size > MAX_IMAGE_ASSET_BYTES) {
    throw new Error('图片体积超过 25 MB 上限，无法保存');
  }
  const buffer = await file.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error('读取图片失败（文件内容为空）');
  }
  const hash = await hashArrayBufferHex(buffer);
  const sniffed = detectImageTypeFromBytes(new Uint8Array(buffer, 0, Math.min(16, buffer.byteLength)));
  const hasExplicitImageMime = Boolean(file.type && file.type.startsWith('image/'));
  const ext = hasExplicitImageMime
    ? inferExtension(file.type, originalName)
    : sniffed?.ext ?? inferExtension(file.type, originalName);
  const assetId = `${hash}.${ext}`;
  const mimeType = hasExplicitImageMime
    ? file.type
    : sniffed?.mime ?? inferMimeFromAssetId(assetId);
  const losslessBlob = new Blob([buffer], { type: mimeType });

  await putAssetBlob(assetId, losslessBlob);
  const alt = sanitizeAltFromName(originalName);
  const src = `assets/${assetId}`;
  return {
    assetId,
    src,
    alt,
    markdown: `![${alt}](${src})`,
  };
}

export async function putAssetBlob(assetId: string, blob: Blob): Promise<void> {
  const mimeType = blob.type || inferMimeFromAssetId(assetId);
  const normalized = blob.type ? blob : new Blob([await blob.arrayBuffer()], { type: mimeType });
  memoryBlobCache.set(assetId, normalized);
  if (!objectUrlCache.has(assetId)) {
    objectUrlCache.set(assetId, URL.createObjectURL(normalized));
  }
  try {
    const db = await openAssetDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ASSET_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ASSET_STORE_NAME);
      const record: StoredAssetRecord = {
        id: assetId,
        blob: normalized,
        mimeType,
        size: normalized.size,
        createdAt: Date.now(),
      };
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Keep memory cache working even if IndexedDB is temporarily restricted
  }
}

export async function getAssetBlob(assetId: string): Promise<Blob | null> {
  const cached = memoryBlobCache.get(assetId);
  if (cached) return cached;
  try {
    const db = await openAssetDB();
    const record = await new Promise<StoredAssetRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(ASSET_STORE_NAME, 'readonly');
      const store = tx.objectStore(ASSET_STORE_NAME);
      const req = store.get(assetId);
      req.onsuccess = () => resolve(req.result as StoredAssetRecord | undefined);
      req.onerror = () => reject(req.error);
    });
    if (record?.blob) {
      memoryBlobCache.set(assetId, record.blob);
      return record.blob;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getAssetObjectUrl(assetId: string): Promise<string | null> {
  const existing = objectUrlCache.get(assetId);
  if (existing) return existing;
  const blob = await getAssetBlob(assetId);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  objectUrlCache.set(assetId, url);
  return url;
}

export function getCachedAssetObjectUrl(assetId: string): string | null {
  return objectUrlCache.get(assetId) ?? null;
}

export function getSyncedAssetSet(scopeKey: string): Set<string> {
  try {
    const raw = localStorage.getItem(`${SYNCED_CACHE_KEY_PREFIX}${scopeKey}`);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

export function markAssetSynced(scopeKey: string, assetId: string): void {
  try {
    const set = getSyncedAssetSet(scopeKey);
    if (set.has(assetId)) return;
    set.add(assetId);
    localStorage.setItem(`${SYNCED_CACHE_KEY_PREFIX}${scopeKey}`, JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage quota errors
  }
}

export function unmarkAssetSynced(scopeKey: string, assetId: string): void {
  try {
    const set = getSyncedAssetSet(scopeKey);
    if (!set.has(assetId)) return;
    set.delete(assetId);
    localStorage.setItem(`${SYNCED_CACHE_KEY_PREFIX}${scopeKey}`, JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage quota errors
  }
}

export interface LocalAssetMeta {
  id: string;
  size: number;
  mimeType: string;
  createdAt: number;
}

export async function listLocalAssets(): Promise<LocalAssetMeta[]> {
  try {
    const db = await openAssetDB();
    const records = await new Promise<StoredAssetRecord[]>((resolve, reject) => {
      const tx = db.transaction(ASSET_STORE_NAME, 'readonly');
      const store = tx.objectStore(ASSET_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as StoredAssetRecord[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    return records.map((r) => ({
      id: r.id,
      size: r.size ?? r.blob?.size ?? 0,
      mimeType: r.mimeType || r.blob?.type || inferMimeFromAssetId(r.id),
      createdAt: r.createdAt || 0,
    }));
  } catch {
    return Array.from(memoryBlobCache.entries()).map(([id, blob]) => ({
      id,
      size: blob.size,
      mimeType: blob.type || inferMimeFromAssetId(id),
      createdAt: 0,
    }));
  }
}

export async function deleteLocalAssets(assetIds: string[]): Promise<number> {
  if (assetIds.length === 0) return 0;
  for (const id of assetIds) {
    memoryBlobCache.delete(id);
    const url = objectUrlCache.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrlCache.delete(id);
    }
  }
  try {
    const db = await openAssetDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ASSET_STORE_NAME, 'readwrite');
      const store = tx.objectStore(ASSET_STORE_NAME);
      for (const id of assetIds) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore IDB error
  }
  return assetIds.length;
}

export function formatAssetBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function convertBlobToPngForClipboard(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('PNG export failed'))),
        'image/png',
      );
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function fallbackCopyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to textarea copy
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Copy an image to the system clipboard (PNG binary + Markdown text when supported,
 * gracefully falling back to Markdown text if ClipboardItem or CORS is restricted).
 */
export async function copyImageToClipboard(options: {
  resolvedUrl: string;
  markdown: string;
  assetId?: string | null;
}): Promise<'image' | 'markdown' | 'failed'> {
  const { resolvedUrl, markdown, assetId } = options;

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      let blob: Blob | null = assetId ? await getAssetBlob(assetId) : null;
      if (!blob) {
        const res = await fetch(resolvedUrl);
        if (res.ok) {
          blob = await res.blob();
        }
      }
      if (blob) {
        const pngBlob = await convertBlobToPngForClipboard(blob);
        const itemData: Record<string, Blob> = {
          'image/png': pngBlob,
          'text/plain': new Blob([markdown], { type: 'text/plain' }),
        };
        await navigator.clipboard.write([new ClipboardItem(itemData)]);
        return 'image';
      }
    } catch {
      // Fall through to Markdown text copy
    }
  }

  const ok = await fallbackCopyText(markdown);
  return ok ? 'markdown' : 'failed';
}
