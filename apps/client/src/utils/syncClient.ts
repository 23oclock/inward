import {
  type InwardDB,
  type SyncDelta,
  applySyncDelta,
  computeDeltaSince,
  mergeInwardDB,
  normalizeInwardDB,
} from '@inward/core';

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
      const modName = '@tauri-apps/plugin-http';
      const mod = (await import(/* @vite-ignore */ modName)) as {
        fetch?: typeof window.fetch;
      };
      if (typeof mod.fetch === 'function') {
        return mod.fetch(input, init);
      }
    } catch {
      // Fallback to standard fetch if plugin not installed in web build
    }
  }
  return window.fetch(input, init);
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
    return {
      db: merged.db,
      changedLocal: merged.changedLocal,
      syncedAt: body.serverTime || Date.now(),
      summary:
        merged.mergedCount > 0
          ? `已同步，合入 ${merged.mergedCount} 条远端更新`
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
      const putRes = await smartFetch(fileUrl, {
        method: 'PUT',
        headers: {
          ...headers,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(merged.db),
      });
      if (!putRes.ok) {
        throw new Error(`上传到 WebDAV 失败 (HTTP ${putRes.status})`);
      }
    }

    return {
      db: merged.db,
      changedLocal: merged.changedLocal,
      syncedAt: Date.now(),
      summary:
        merged.mergedCount > 0
          ? `WebDAV 已同步，合入 ${merged.mergedCount} 条更新`
          : 'WebDAV 已是最新',
    };
  }

  throw new Error('尚未启用同步');
}
