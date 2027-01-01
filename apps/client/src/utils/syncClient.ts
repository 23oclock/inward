import {
  type InwardDB,
  type LocalSyncState,
  type SyncCursorState,
  type SyncDelta,
  applySyncDelta,
  collectReferencedAssetIds,
  computeDeltaSince,
  mergeInwardDB,
  normalizeInwardDB,
} from '@inward/core';
import {
  type LocalAssetMeta,
  deleteLocalAssets,
  getAssetBlob,
  getSyncedAssetSet,
  inferMimeFromAssetId,
  listLocalAssets,
  markAssetSynced,
  putAssetBlob,
  unmarkAssetSynced,
} from './assetStore';

export type SyncProviderType = 'none' | 'sync-server' | 'webdav';

export interface SyncConfig {
  provider: SyncProviderType;
  autoSync: boolean;
  // Inward self-hosted Sync Server
  serverUrl: string;
  spaceId: string;
  token: string;
  // WebDAV (Nutstore / Nextcloud / Alist / NAS)
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword: string;
  webdavFilename: string;
  // Last sync cursor
  lastSyncedAt: number;
}

const SYNC_CONFIG_KEY = 'inward_sync_config_v2';

export const DEFAULT_SYNC_CONFIG: SyncConfig = {
  provider: 'none',
  autoSync: true,
  serverUrl: 'http://localhost:8787',
  spaceId: 'default',
  token: '',
  webdavUrl: '',
  webdavUsername: '',
  webdavPassword: '',
  webdavFilename: 'inward-sync-v2.json',
  lastSyncedAt: 0,
};

export function loadSyncConfig(): SyncConfig {
  try {
    const raw = localStorage.getItem(SYNC_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_SYNC_CONFIG };
    const parsed = JSON.parse(raw) as Partial<SyncConfig>;
    return { ...DEFAULT_SYNC_CONFIG, ...parsed };
  } catch {
    return { ...DEFAULT_SYNC_CONFIG };
  }
}

export function saveSyncConfig(config: SyncConfig): void {
  try {
    localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore restricted storage errors
  }
}

/**
 * Use Tauri's native HTTP plugin when running inside desktop/mobile native shell
 * (bypasses browser CORS for WebDAV providers like Nutstore/Nextcloud),
 * falling back cleanly to standard window.fetch in browsers.
 */
async function smartFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const win = window as Window & { __TAURI_INTERNALS__?: unknown };
  if (win.__TAURI_INTERNALS__) {
    try {
      const mod = await import('@tauri-apps/plugin-http');
      if (typeof mod.fetch === 'function') {
        return mod.fetch(input, init);
      }
    } catch {
      // Fallback to standard fetch in pure web builds
    }
  }
  return window.fetch(input, init);
}

/**
 * Encode a SyncConfig into a compact, UTF-8 safe pairing code (`inward-sync:v1:...`)
 * so desktop and mobile can pair in one paste without retyping URLs or app passwords.
 */
export function encodeSyncPairingCode(config: SyncConfig): string {
  const payload = {
    v: 1,
    provider: config.provider,
    autoSync: config.autoSync,
    serverUrl: config.serverUrl,
    spaceId: config.spaceId,
    token: config.token,
    webdavUrl: config.webdavUrl,
    webdavUsername: config.webdavUsername,
    webdavPassword: config.webdavPassword,
    webdavFilename: config.webdavFilename,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64url = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `inward-sync:v1:${b64url}`;
}

export function decodeSyncPairingCode(raw: string): SyncConfig | null {
  const trimmed = raw.trim();
  const prefix = 'inward-sync:v1:';
  if (!trimmed.startsWith(prefix)) return null;
  try {
    const b64 = trimmed
      .slice(prefix.length)
      .replace(/-/g, '+')
      .replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const bin = atob(b64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<SyncConfig> & {
      v?: number;
    };
    if (
      parsed.v !== 1 ||
      (parsed.provider !== 'webdav' &&
        parsed.provider !== 'sync-server' &&
        parsed.provider !== 'none')
    ) {
      return null;
    }
    return {
      ...DEFAULT_SYNC_CONFIG,
      provider: parsed.provider,
      autoSync: parsed.autoSync ?? true,
      serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : DEFAULT_SYNC_CONFIG.serverUrl,
      spaceId: typeof parsed.spaceId === 'string' ? parsed.spaceId : DEFAULT_SYNC_CONFIG.spaceId,
      token: typeof parsed.token === 'string' ? parsed.token : '',
      webdavUrl: typeof parsed.webdavUrl === 'string' ? parsed.webdavUrl : '',
      webdavUsername: typeof parsed.webdavUsername === 'string' ? parsed.webdavUsername : '',
      webdavPassword: typeof parsed.webdavPassword === 'string' ? parsed.webdavPassword : '',
      webdavFilename:
        typeof parsed.webdavFilename === 'string' && parsed.webdavFilename.trim()
          ? parsed.webdavFilename
          : DEFAULT_SYNC_CONFIG.webdavFilename,
      lastSyncedAt: 0,
    };
  } catch {
    return null;
  }
}

async function ensureWebDavDirectory(
  baseUrl: string,
  headers: Record<string, string>,
): Promise<void> {
  try {
    await smartFetch(`${baseUrl}/`, { method: 'MKCOL', headers });
  } catch {
    // Ignore MKCOL errors (e.g. 405 Method Not Allowed when directory already exists)
  }
}

function encodeBasicAuth(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function syncStateKey(config: SyncConfig): string {
  return `server:${normalizeUrl(config.serverUrl)}:${config.spaceId.trim() || 'default'}`;
}

export function syncConfigEpoch(config: SyncConfig): string {
  return JSON.stringify([
    config.provider,
    normalizeUrl(config.serverUrl),
    config.spaceId.trim() || 'default',
    config.token,
    normalizeUrl(config.webdavUrl),
    config.webdavUsername,
    config.webdavPassword,
    config.webdavFilename.trim(),
  ]);
}

export async function exchangeSync(
  request: {
    stateKey: string;
    cursor?: SyncCursorState;
    delta: SyncDelta;
    fullSync: boolean;
    localVersion: number;
    outbox: LocalSyncState['outbox'];
  },
  config: SyncConfig,
  localDb: InwardDB,
): Promise<{
  cursor: SyncCursorState;
  fullSync: boolean;
  delta: SyncDelta;
  syncedAt: number;
  summary: string;
}> {
  if (config.provider !== 'sync-server') {
    throw new Error('版本化协议仅支持 Inward 同步服务器');
  }
  const base = normalizeUrl(config.serverUrl);
  if (!base) throw new Error('未配置同步服务器地址');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.token.trim()) {
    headers.Authorization = `Bearer ${config.token.trim()}`;
  }
  const spaceId = config.spaceId.trim() || 'default';
  const res = await smartFetch(`${base}/api/sync/v3`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      spaceId,
      ...(request.cursor ? { cursor: request.cursor } : {}),
      delta: request.delta,
    }),
  });
  if (!res.ok) {
    let msg = `同步失败 (HTTP ${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody.error) msg = errBody.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const body = (await res.json()) as {
    ok?: boolean;
    protocolVersion?: number;
    spaceId?: string;
    cursor?: SyncCursorState;
    fullSync?: boolean;
    delta?: SyncDelta;
  };
  if (
    !body.ok ||
    body.protocolVersion !== 3 ||
    body.spaceId !== spaceId ||
    !body.cursor ||
    typeof body.cursor.generation !== 'string' ||
    !Number.isSafeInteger(body.cursor.revision) ||
    !body.delta
  ) {
    throw new Error('服务端返回无效的 v3 同步响应');
  }
  const merged = applySyncDelta(localDb, body.delta);
  const assetResult = await syncPendingAssets(merged.db, config);
  const assetSuffix =
    assetResult.uploaded > 0 ? `，上传 ${assetResult.uploaded} 张图片` : '';
  return {
    cursor: body.cursor,
    fullSync: Boolean(body.fullSync),
    delta: body.delta,
    syncedAt: body.delta.serverTime || Date.now(),
    summary:
      merged.mergedCount > 0
        ? `已同步，合入 ${merged.mergedCount} 条远端更新${assetSuffix}`
        : assetResult.uploaded > 0
          ? `已同步${assetSuffix}`
          : '已是最新',
  };
}

export async function testSyncConnection(
  config: SyncConfig,
): Promise<{ ok: boolean; message: string }> {
  if (config.provider === 'none') {
    return { ok: false, message: '请先选择同步方式' };
  }

  try {
    if (config.provider === 'sync-server') {
      const base = normalizeUrl(config.serverUrl);
      if (!base) return { ok: false, message: '请填写同步服务器地址' };
      const res = await smartFetch(`${base}/api/health`);
      if (!res.ok) {
        return { ok: false, message: `服务器响应异常 (HTTP ${res.status})` };
      }
      const data = (await res.json()) as { ok?: boolean; authRequired?: boolean };
      if (!data.ok) return { ok: false, message: '服务端返回无效响应' };
      if (data.authRequired && !config.token.trim()) {
        return { ok: false, message: '服务器已启用鉴权，请填写同步密钥' };
      }
      return { ok: true, message: '连接成功，可以开始同步' };
    }

    if (config.provider === 'webdav') {
      const base = normalizeUrl(config.webdavUrl);
      if (!base) return { ok: false, message: '请填写 WebDAV 目录地址' };
      const fileUrl = `${base}/${config.webdavFilename.trim() || 'inward-sync-v2.json'}`;
      const headers: Record<string, string> = {};
      if (config.webdavUsername) {
        headers.Authorization = encodeBasicAuth(
          config.webdavUsername,
          config.webdavPassword,
        );
      }
      const res = await smartFetch(fileUrl, { method: 'GET', headers });
      if (res.ok || res.status === 404) {
        return {
          ok: true,
          message:
            res.status === 404
              ? '连接成功（远端尚无同步文件，首次同步将自动创建）'
              : '连接成功，已检测到远端同步文件',
        };
      }
      if (res.status === 409) {
        await ensureWebDavDirectory(base, headers);
        const retry = await smartFetch(fileUrl, { method: 'GET', headers });
        if (retry.ok || retry.status === 404) {
          return {
            ok: true,
            message: '连接成功，已自动创建远端目录，可以开始同步',
          };
        }
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: 'WebDAV 认证失败，请检查账号或应用专用密码' };
      }
      return { ok: false, message: `WebDAV 响应错误 (HTTP ${res.status})` };
    }

    return { ok: false, message: '不支持的同步方式' };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error
          ? `连接失败：${err.message}`
          : '无法连接到服务器（如为浏览器访问 WebDAV，请确认服务支持 CORS 或使用桌面端）',
    };
  }
}

export async function executeSync(
  localDb: InwardDB,
  config: SyncConfig,
): Promise<{
  db: InwardDB;
  changedLocal: boolean;
  syncedAt: number;
  summary: string;
}> {
  if (config.provider === 'sync-server') {
    const base = normalizeUrl(config.serverUrl);
    if (!base) throw new Error('未配置同步服务器地址');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (config.token.trim()) {
      headers.Authorization = `Bearer ${config.token.trim()}`;
    }

    // Use slight overlap window (-5s) to absorb minor device clock skew safely via LWW
    const since = config.lastSyncedAt > 5000 ? config.lastSyncedAt - 5000 : 0;
    const localDelta = computeDeltaSince(localDb, since);

    const res = await smartFetch(`${base}/api/sync`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        spaceId: config.spaceId.trim() || 'default',
        since,
        delta: localDelta,
      }),
    });

    if (!res.ok) {
      let msg = `同步失败 (HTTP ${res.status})`;
      try {
        const errBody = (await res.json()) as { error?: string };
        if (errBody.error) msg = errBody.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }

    const body = (await res.json()) as {
      ok: boolean;
      serverTime: number;
      delta: SyncDelta;
    };
    const merged = applySyncDelta(localDb, body.delta);
    const assetResult = await syncPendingAssets(merged.db, config);
    const assetSuffix =
      assetResult.uploaded > 0 ? `，上传 ${assetResult.uploaded} 张图片` : '';
    return {
      db: merged.db,
      changedLocal: merged.changedLocal,
      syncedAt: body.serverTime || Date.now(),
      summary:
        merged.mergedCount > 0
          ? `已同步，合入 ${merged.mergedCount} 条远端更新${assetSuffix}`
          : assetResult.uploaded > 0
            ? `已同步${assetSuffix}`
            : '已是最新',
    };
  }

  if (config.provider === 'webdav') {
    const base = normalizeUrl(config.webdavUrl);
    if (!base) throw new Error('未配置 WebDAV 地址');
    const fileUrl = `${base}/${config.webdavFilename.trim() || 'inward-sync-v2.json'}`;
    const headers: Record<string, string> = {};
    if (config.webdavUsername) {
      headers.Authorization = encodeBasicAuth(
        config.webdavUsername,
        config.webdavPassword,
      );
    }

    let remoteDb: InwardDB | null = null;
    const getRes = await smartFetch(fileUrl, { method: 'GET', headers });
    if (getRes.ok) {
      const text = await getRes.text();
      if (text.trim()) {
        const parsed = JSON.parse(text) as Partial<InwardDB>;
        if (parsed && parsed.version === 2 && parsed.nodes) {
          remoteDb = normalizeInwardDB(parsed);
        }
      }
    } else if (getRes.status !== 404) {
      throw new Error(`拉取远端数据失败 (HTTP ${getRes.status})`);
    }

    const merged = remoteDb
      ? mergeInwardDB(localDb, remoteDb)
      : { db: localDb, changedLocal: false, changedRemote: true, mergedCount: 0 };

    if (!remoteDb || merged.changedRemote) {
      const putInit: RequestInit = {
        method: 'PUT',
        headers: {
          ...headers,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(merged.db),
      };
      let putRes = await smartFetch(fileUrl, putInit);
      if (putRes.status === 404 || putRes.status === 409) {
        await ensureWebDavDirectory(base, headers);
        putRes = await smartFetch(fileUrl, putInit);
      }
      if (!putRes.ok) {
        throw new Error(`上传到 WebDAV 失败 (HTTP ${putRes.status})`);
      }
    }

    const assetResult = await syncPendingAssets(merged.db, config);
    const assetSuffix =
      assetResult.uploaded > 0 ? `，上传 ${assetResult.uploaded} 张图片` : '';

    return {
      db: merged.db,
      changedLocal: merged.changedLocal,
      syncedAt: Date.now(),
      summary:
        merged.mergedCount > 0
          ? `WebDAV 已同步，合入 ${merged.mergedCount} 条更新${assetSuffix}`
          : assetResult.uploaded > 0
            ? `WebDAV 已同步${assetSuffix}`
            : 'WebDAV 已是最新',
    };
  }

  throw new Error('尚未启用同步');
}

function getSyncAssetScopeKey(config: SyncConfig): string {
  if (config.provider === 'webdav') {
    return `webdav:${normalizeUrl(config.webdavUrl)}`;
  }
  if (config.provider === 'sync-server') {
    return `server:${normalizeUrl(config.serverUrl)}:${config.spaceId.trim() || 'default'}`;
  }
  return 'none';
}

function buildRemoteAssetRequest(
  assetId: string,
  config: SyncConfig,
): { url: string; dirUrl?: string; headers: Record<string, string> } | null {
  if (config.provider === 'webdav') {
    const base = normalizeUrl(config.webdavUrl);
    if (!base) return null;
    const headers: Record<string, string> = {};
    if (config.webdavUsername) {
      headers.Authorization = encodeBasicAuth(
        config.webdavUsername,
        config.webdavPassword,
      );
    }
    const dirUrl = `${base}/assets`;
    return {
      url: `${dirUrl}/${encodeURIComponent(assetId)}`,
      dirUrl,
      headers,
    };
  }

  if (config.provider === 'sync-server') {
    const base = normalizeUrl(config.serverUrl);
    if (!base) return null;
    const spaceId = encodeURIComponent(config.spaceId.trim() || 'default');
    const headers: Record<string, string> = {};
    if (config.token.trim()) {
      headers.Authorization = `Bearer ${config.token.trim()}`;
    }
    return {
      url: `${base}/api/assets/${spaceId}/${encodeURIComponent(assetId)}`,
      headers,
    };
  }

  return null;
}

export async function uploadAssetToRemote(
  assetId: string,
  blob: Blob,
  config: SyncConfig,
): Promise<boolean> {
  const req = buildRemoteAssetRequest(assetId, config);
  if (!req) return false;

  // Content-addressed assets are immutable: skip upload if remote already has it
  try {
    const headRes = await smartFetch(req.url, {
      method: 'HEAD',
      headers: req.headers,
    });
    if (headRes.ok) {
      markAssetSynced(getSyncAssetScopeKey(config), assetId);
      return false;
    }
  } catch {
    // Some WebDAV servers disallow HEAD; proceed to PUT
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const putHeaders: Record<string, string> = {
    ...req.headers,
    'Content-Type': blob.type || inferMimeFromAssetId(assetId),
  };

  let putRes = await smartFetch(req.url, {
    method: 'PUT',
    headers: putHeaders,
    body: bytes,
  });

  if ((putRes.status === 404 || putRes.status === 409) && req.dirUrl) {
    const base = normalizeUrl(config.webdavUrl);
    await ensureWebDavDirectory(base, req.headers);
    await ensureWebDavDirectory(req.dirUrl, req.headers);
    putRes = await smartFetch(req.url, {
      method: 'PUT',
      headers: putHeaders,
      body: bytes,
    });
  }

  if (!putRes.ok) {
    throw new Error(`上传图片 ${assetId} 失败 (HTTP ${putRes.status})`);
  }

  markAssetSynced(getSyncAssetScopeKey(config), assetId);
  return true;
}

const inflightAssetDownloads = new Map<string, Promise<Blob | null>>();

export async function downloadAssetFromRemote(
  assetId: string,
  config?: SyncConfig,
): Promise<Blob | null> {
  const cfg = config ?? loadSyncConfig();
  const req = buildRemoteAssetRequest(assetId, cfg);
  if (!req) return null;

  const inflightKey = `${getSyncAssetScopeKey(cfg)}:${assetId}`;
  const existing = inflightAssetDownloads.get(inflightKey);
  if (existing) return existing;

  const task = (async () => {
    try {
      const res = await smartFetch(req.url, {
        method: 'GET',
        headers: req.headers,
      });
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      if (buf.byteLength === 0) return null;
      const mime =
        res.headers.get('content-type')?.split(';')[0].trim() ||
        inferMimeFromAssetId(assetId);
      const blob = new Blob([buf], { type: mime });
      await putAssetBlob(assetId, blob);
      markAssetSynced(getSyncAssetScopeKey(cfg), assetId);
      return blob;
    } catch {
      return null;
    } finally {
      inflightAssetDownloads.delete(inflightKey);
    }
  })();

  inflightAssetDownloads.set(inflightKey, task);
  return task;
}

export async function syncPendingAssets(
  db: InwardDB,
  config: SyncConfig,
): Promise<{ uploaded: number }> {
  if (config.provider === 'none') return { uploaded: 0 };
  const scopeKey = getSyncAssetScopeKey(config);
  const syncedSet = getSyncedAssetSet(scopeKey);
  const referenced = collectReferencedAssetIds(db);

  let uploaded = 0;
  for (const assetId of referenced) {
    if (syncedSet.has(assetId)) continue;
    const blob = await getAssetBlob(assetId);
    if (!blob) continue;
    try {
      const didUpload = await uploadAssetToRemote(assetId, blob, config);
      if (didUpload) uploaded += 1;
    } catch {
      // Non-fatal: retry on next sync without blocking text sync
    }
  }
  return { uploaded };
}

export async function deleteRemoteAsset(
  assetId: string,
  config: SyncConfig,
): Promise<boolean> {
  const req = buildRemoteAssetRequest(assetId, config);
  if (!req) return false;
  try {
    const res = await smartFetch(req.url, {
      method: 'DELETE',
      headers: req.headers,
    });
    if (res.ok || res.status === 404) {
      unmarkAssetSynced(getSyncAssetScopeKey(config), assetId);
      return res.ok;
    }
    return false;
  } catch {
    return false;
  }
}

export async function findUnusedLocalAssets(db: InwardDB): Promise<{
  unused: LocalAssetMeta[];
  totalBytes: number;
}> {
  // Keep assets referenced by both active nodes AND trashed nodes (so Trash restore stays lossless)
  const referenced = new Set(collectReferencedAssetIds(db, { includeTrashed: true }));
  const allLocal = await listLocalAssets();
  const unused = allLocal.filter((a) => !referenced.has(a.id));
  const totalBytes = unused.reduce((sum, a) => sum + a.size, 0);
  return { unused, totalBytes };
}

export async function cleanupUnusedAssets(
  db: InwardDB,
  config?: SyncConfig,
): Promise<{
  deletedLocal: number;
  deletedRemote: number;
  freedBytes: number;
}> {
  const cfg = config ?? loadSyncConfig();
  const { unused, totalBytes } = await findUnusedLocalAssets(db);
  if (unused.length === 0) {
    return { deletedLocal: 0, deletedRemote: 0, freedBytes: 0 };
  }

  const ids = unused.map((a) => a.id);
  const deletedLocal = await deleteLocalAssets(ids);

  let deletedRemote = 0;
  if (cfg.provider !== 'none') {
    for (const id of ids) {
      const ok = await deleteRemoteAsset(id, cfg);
      if (ok) deletedRemote += 1;
    }
  }

  return {
    deletedLocal,
    deletedRemote,
    freedBytes: totalBytes,
  };
}
