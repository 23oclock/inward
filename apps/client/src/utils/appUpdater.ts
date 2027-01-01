import { isTauriRuntime } from './nativeStorage';

export const GITHUB_REPO = '23oclock/inward';
export const FALLBACK_APP_VERSION = '0.4.0';
const MIRROR_PREFIX_STORAGE_KEY = 'inward_update_mirror_v1';
const LAN_UPDATE_URL_STORAGE_KEY = 'inward_lan_update_url_v1';
export const DEFAULT_LAN_UPDATE_URL = 'http://192.168.1.9:5173';

export interface AndroidUpdateEvent {
  type: 'progress' | 'installing' | 'need_permission' | 'error';
  percent?: number;
  downloaded?: number;
  total?: number;
  version?: string;
  message?: string;
}

export interface InwardAndroidInterface {
  getVersionName?: () => string;
  canInstallPackages?: () => boolean;
  openInstallPermissionSettings?: () => void;
  downloadAndInstallApk?: (apkUrl: string, versionName: string) => void;
  requestNotificationPermission?: () => void;
  syncTaskReminders?: (remindersJson: string) => void;
  showTaskNotification?: (id: string, title: string, body: string) => void;
  isIgnoringBatteryOptimizations?: () => boolean;
  requestBackgroundKeepAlive?: () => void;
}

declare global {
  interface Window {
    InwardAndroid?: InwardAndroidInterface;
    __inwardAndroidUpdateEvent?: (event: AndroidUpdateEvent) => void;
  }
}

export interface ReleaseAssetInfo {
  name: string;
  url: string;
  size: number;
}

export interface ReleaseCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  notes: string;
  publishedAt: string;
  apkAsset: ReleaseAssetInfo | null;
  windowsAsset: ReleaseAssetInfo | null;
}

export function hasAndroidNativeUpdater(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.InwardAndroid?.downloadAndInstallApk)
  );
}

export async function getInstalledAppVersion(): Promise<string> {
  if (typeof window !== 'undefined' && window.InwardAndroid?.getVersionName) {
    const nativeVer = window.InwardAndroid.getVersionName().trim();
    if (nativeVer) return nativeVer.replace(/^v/i, '');
  }
  if (isTauriRuntime()) {
    try {
      const { getVersion } = await import('@tauri-apps/api/app');
      const v = await getVersion();
      if (v) return v.replace(/^v/i, '');
    } catch {
      // fall through
    }
  }
  return FALLBACK_APP_VERSION;
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function loadUpdateMirrorPrefix(): string {
  try {
    return localStorage.getItem(MIRROR_PREFIX_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveUpdateMirrorPrefix(prefix: string): string {
  const clean = prefix.trim();
  try {
    if (clean) {
      localStorage.setItem(MIRROR_PREFIX_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(MIRROR_PREFIX_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  return clean;
}

export function buildDownloadUrl(rawUrl: string, mirrorPrefix: string): string {
  const prefix = mirrorPrefix.trim();
  if (!prefix) return rawUrl;
  const normalized = prefix.endsWith('/') ? prefix : `${prefix}/`;
  return `${normalized}${rawUrl}`;
}

export function loadLanUpdateUrl(): string {
  try {
    const saved = localStorage.getItem(LAN_UPDATE_URL_STORAGE_KEY);
    return saved && saved.trim() ? saved.trim() : DEFAULT_LAN_UPDATE_URL;
  } catch {
    return DEFAULT_LAN_UPDATE_URL;
  }
}

export function saveLanUpdateUrl(url: string): string {
  const clean = url.trim();
  try {
    if (clean) {
      localStorage.setItem(LAN_UPDATE_URL_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(LAN_UPDATE_URL_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  return clean;
}

export function buildLanApkUrl(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  const qIdx = withScheme.indexOf('?');
  const base = qIdx === -1 ? withScheme : withScheme.slice(0, qIdx);
  const query = qIdx === -1 ? '' : withScheme.slice(qIdx);
  const apkBase = /\.apk$/i.test(base)
    ? base
    : `${base.replace(/\/+$/, '')}/inward-lan.apk`;
  const sep = query ? '&' : '?';
  return `${apkBase}${query}${sep}t=${Date.now()}`;
}

async function fetchJsonWithAdaptiveHttp<T>(url: string): Promise<T> {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Inward-Updater',
  };
  const doFetch = isTauriRuntime()
    ? (await import('@tauri-apps/plugin-http')).fetch
    : window.fetch.bind(window);

  const res = await doFetch(url, { method: 'GET', headers });
  if (!res.ok) {
    throw new Error(`检查更新失败 (HTTP ${res.status})`);
  }
  return (await res.json()) as T;
}

interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  html_url?: string;
  body?: string;
  published_at?: string;
  assets?: GitHubReleaseAsset[];
}

export async function checkLatestRelease(): Promise<ReleaseCheckResult> {
  const currentVersion = await getInstalledAppVersion();
  const apiUrl = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
  const data = await fetchJsonWithAdaptiveHttp<GitHubReleaseResponse>(apiUrl);

  const latestVersion = (data.tag_name || '').trim().replace(/^v/i, '');
  if (!latestVersion) {
    throw new Error('未获取到有效版本号');
  }

  const assets = Array.isArray(data.assets) ? data.assets : [];
  const toAsset = (a: GitHubReleaseAsset | undefined): ReleaseAssetInfo | null =>
    a?.name && a?.browser_download_url
      ? {
          name: a.name,
          url: a.browser_download_url,
          size: typeof a.size === 'number' ? a.size : 0,
        }
      : null;

  const apkRaw =
    assets.find((a) => /inward-android-arm64\.apk$/i.test(a.name || '')) ??
    assets.find((a) => /\.apk$/i.test(a.name || ''));
  const winRaw =
    assets.find((a) => /setup\.exe$/i.test(a.name || '')) ??
    assets.find((a) => /\.exe$/i.test(a.name || ''));

  return {
    currentVersion,
    latestVersion,
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    releaseUrl:
      data.html_url || `https://github.com/${GITHUB_REPO}/releases/latest`,
    notes: (data.body || '').trim(),
    publishedAt: data.published_at || '',
    apkAsset: toAsset(apkRaw),
    windowsAsset: toAsset(winRaw),
  };
}

export function startAndroidApkUpdate(
  apkUrl: string,
  versionName: string,
  onEvent: (event: AndroidUpdateEvent) => void,
): () => void {
  const bridge = window.InwardAndroid;
  if (!bridge?.downloadAndInstallApk) {
    onEvent({ type: 'error', message: '当前环境不支持应用内安装' });
    return () => {};
  }

  window.__inwardAndroidUpdateEvent = (ev: AndroidUpdateEvent) => {
    onEvent(ev);
  };
  bridge.downloadAndInstallApk(apkUrl, versionName);

  return () => {
    if (window.__inwardAndroidUpdateEvent) {
      window.__inwardAndroidUpdateEvent = undefined;
    }
  };
}
