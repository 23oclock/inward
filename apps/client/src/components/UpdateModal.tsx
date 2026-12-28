import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useInwardStore } from '../store/useInwardStore';
import {
  type ReleaseCheckResult,
  buildDownloadUrl,
  buildLanApkUrl,
  checkLatestRelease,
  getInstalledAppVersion,
  hasAndroidNativeUpdater,
  loadLanUpdateUrl,
  loadUpdateMirrorPrefix,
  saveLanUpdateUrl,
  saveUpdateMirrorPrefix,
  startAndroidApkUpdate,
} from '../utils/appUpdater';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export const UpdateModal: React.FC = () => {
  const open = useInwardStore((s) => s.updateOpen);
  const setOpen = useInwardStore((s) => s.setUpdateOpen);

  const [currentVersion, setCurrentVersion] = useState<string>('');
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<ReleaseCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [downloading, setDownloading] = useState(false);
  const [needPermission, setNeedPermission] = useState(false);
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [downloadedBytes, setDownloadedBytes] = useState<number>(0);
  const [totalBytes, setTotalBytes] = useState<number>(0);
  const [installing, setInstalling] = useState(false);

  const [mirrorOpen, setMirrorOpen] = useState(false);
  const [mirrorPrefix, setMirrorPrefix] = useState<string>(() =>
    loadUpdateMirrorPrefix(),
  );
  const [lanOpen, setLanOpen] = useState(false);
  const [lanUrl, setLanUrl] = useState<string>(() => loadLanUpdateUrl());

  const cleanupRef = useRef<(() => void) | null>(null);
  const isAndroidNative = hasAndroidNativeUpdater();

  const runCheck = useCallback(async () => {
    setChecking(true);
    setError(null);
    setNeedPermission(false);
    try {
      const ver = await getInstalledAppVersion();
      setCurrentVersion(ver);
      const res = await checkLatestRelease();
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '检查更新失败，请检查网络');
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      cleanupRef.current?.();
      cleanupRef.current = null;
      return;
    }
    void runCheck();
  }, [open, runCheck]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !downloading) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, downloading, setOpen]);

  if (!open) return null;

  const startDownload = (url: string, versionLabel: string, expectedSize = 0) => {
    setError(null);
    setNeedPermission(false);
    setDownloading(true);
    setInstalling(false);
    setProgressPercent(0);
    setDownloadedBytes(0);
    setTotalBytes(expectedSize);

    cleanupRef.current?.();
    cleanupRef.current = startAndroidApkUpdate(url, versionLabel, (ev) => {
      if (ev.type === 'progress') {
        setProgressPercent(typeof ev.percent === 'number' ? ev.percent : 0);
        if (typeof ev.downloaded === 'number') setDownloadedBytes(ev.downloaded);
        if (typeof ev.total === 'number' && ev.total > 0) setTotalBytes(ev.total);
      } else if (ev.type === 'installing') {
        setDownloading(false);
        setInstalling(true);
        setProgressPercent(100);
      } else if (ev.type === 'need_permission') {
        setDownloading(false);
        setInstalling(false);
        setNeedPermission(true);
      } else if (ev.type === 'error') {
        setDownloading(false);
        setInstalling(false);
        setError(ev.message || '下载安装包失败');
      }
    });
  };

  const handleStartAndroidUpdate = () => {
    if (!result?.apkAsset) return;
    const downloadUrl = buildDownloadUrl(result.apkAsset.url, mirrorPrefix);
    startDownload(downloadUrl, result.latestVersion, result.apkAsset.size || 0);
  };

  const handleStartLanUpdate = () => {
    const apkUrl = buildLanApkUrl(lanUrl);
    if (!apkUrl) return;
    startDownload(apkUrl, 'lan', 0);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/25 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !downloading) {
          setOpen(false);
        }
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-stone-200 bg-[#fbfaf8] shadow-2xl">
        <div className="flex items-center justify-between border-b border-stone-200/70 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-medium text-stone-800">
            <ArrowUpCircle size={16} className="text-amber-700" />
            <span>检查更新</span>
          </div>
          <button
            type="button"
            disabled={downloading}
            onClick={() => setOpen(false)}
            className="rounded-md p-1 text-stone-400 transition-colors hover:bg-stone-200/60 hover:text-stone-700 disabled:opacity-40"
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-3.5 p-4 text-[13.5px] text-stone-700">
          <div className="flex items-center justify-between rounded-lg border border-stone-200/70 bg-white px-3 py-2">
            <span className="text-stone-500">当前版本</span>
            <span className="font-mono text-[13px] font-medium text-stone-800">
              v{result?.currentVersion || currentVersion || '0.2.7'}
            </span>
          </div>

          {checking && (
            <div className="flex items-center gap-2 py-4 text-stone-500">
              <Loader2 size={16} className="animate-spin text-amber-700" />
              <span>正在从 GitHub 获取最新版本...</span>
            </div>
          )}

          {!checking && error && (
            <div className="space-y-2.5 rounded-lg border border-rose-200/80 bg-rose-50/70 p-3 text-[13px] text-rose-700">
              <div>{error}</div>
              <button
                type="button"
                onClick={() => void runCheck()}
                className="inline-flex items-center gap-1.5 rounded-md bg-white px-2.5 py-1 text-xs font-medium text-stone-700 shadow-2xs ring-1 ring-stone-200 hover:bg-stone-50"
              >
                <RefreshCw size={12} />
                <span>重试</span>
              </button>
            </div>
          )}

          {!checking && needPermission && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/80 p-3 text-[12.5px] text-amber-900">
              <ShieldAlert size={16} className="mt-0.5 shrink-0 text-amber-700" />
              <div>
                请在系统设置中开启「允许 Inward 安装应用」，返回后再次点击下方的「立即下载并更新」。
              </div>
            </div>
          )}

          {!checking && result && !result.hasUpdate && !error && (
            <div className="flex items-center justify-between rounded-lg border border-emerald-200/70 bg-emerald-50/50 px-3 py-2.5 text-emerald-800">
              <div className="flex items-center gap-2">
                <CheckCircle2 size={16} className="text-emerald-600" />
                <span>已是最新版本（v{result.latestVersion}）</span>
              </div>
              <button
                type="button"
                onClick={() => void runCheck()}
                className="rounded p-1 text-emerald-700 hover:bg-emerald-100/70"
                title="重新检查"
              >
                <RefreshCw size={13} />
              </button>
            </div>
          )}

          {!checking && result && result.hasUpdate && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-medium text-stone-900">
                  发现新版本 v{result.latestVersion}
                </span>
                {result.apkAsset?.size ? (
                  <span className="text-xs text-stone-400">
                    {formatBytes(result.apkAsset.size)}
                  </span>
                ) : null}
              </div>

              {result.notes && (
                <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg border border-stone-200/70 bg-white px-3 py-2 text-xs leading-relaxed text-stone-600">
                  {result.notes}
                </div>
              )}

              {isAndroidNative && result.apkAsset ? (
                <button
                  type="button"
                  disabled={downloading}
                  onClick={handleStartAndroidUpdate}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-stone-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-stone-800 disabled:opacity-50"
                >
                  {downloading ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <Download size={16} />
                  )}
                  <span>{downloading ? '正在下载...' : '立即下载并更新'}</span>
                </button>
              ) : (
                <a
                  href={result.releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-stone-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-stone-800"
                >
                  <ExternalLink size={15} />
                  <span>前往 GitHub 下载新版</span>
                </a>
              )}
            </div>
          )}

          {downloading && (
            <div className="space-y-1.5 rounded-lg border border-stone-200/70 bg-white p-3">
              <div className="flex items-center justify-between text-xs text-stone-600">
                <span>正在下载安装包...</span>
                <span className="tabular-nums">
                  {progressPercent >= 0 ? `${progressPercent}%` : '下载中'}
                  {totalBytes > 0
                    ? ` · ${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes)}`
                    : downloadedBytes > 0
                      ? ` · ${formatBytes(downloadedBytes)}`
                      : ''}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200">
                <div
                  className="h-full rounded-full bg-stone-900 transition-[width] duration-150"
                  style={{
                    width: `${Math.max(4, progressPercent >= 0 ? progressPercent : 35)}%`,
                  }}
                />
              </div>
            </div>
          )}

          {installing && (
            <div className="rounded-lg border border-stone-200/70 bg-white px-3 py-2.5 text-xs text-stone-700">
              下载完成，正在调起系统安装器（点击「更新」即可保留数据覆盖升级）。
            </div>
          )}

          {isAndroidNative && (
            <div className="space-y-2 border-t border-stone-200/60 pt-2.5">
              <div>
                <button
                  type="button"
                  onClick={() => setLanOpen((v) => !v)}
                  className="text-xs text-stone-500 hover:text-stone-800"
                >
                  {lanOpen ? '收起局域网直连更新' : '局域网直连更新（快速调试）'}
                </button>
                {lanOpen && (
                  <div className="mt-2 space-y-2 rounded-lg border border-stone-200/70 bg-white p-2.5">
                    <input
                      type="url"
                      value={lanUrl}
                      onChange={(e) => setLanUrl(saveLanUpdateUrl(e.target.value))}
                      placeholder="http://192.168.1.9:5173"
                      className="w-full rounded-md border border-stone-200 bg-[#fbfaf8] px-2.5 py-1.5 text-xs text-stone-700 outline-none focus:border-amber-600"
                    />
                    <div className="text-[11px] text-stone-400">
                      填电脑局域网地址（默认拼接 /inward-lan.apk）或完整 APK 链接，免插线秒级覆盖安装。
                    </div>
                    <button
                      type="button"
                      disabled={downloading || !lanUrl.trim()}
                      onClick={handleStartLanUpdate}
                      className="flex w-full items-center justify-center gap-1.5 rounded-md bg-stone-900 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-stone-800 disabled:opacity-50"
                    >
                      {downloading ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Download size={14} />
                      )}
                      <span>从局域网下载并更新</span>
                    </button>
                  </div>
                )}
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setMirrorOpen((v) => !v)}
                  className="text-xs text-stone-400 hover:text-stone-600"
                >
                  {mirrorOpen ? '收起下载加速镜像设置' : '下载慢？设置 GitHub 加速镜像'}
                </button>
                {mirrorOpen && (
                  <div className="mt-2 space-y-1.5">
                    <input
                      type="url"
                      value={mirrorPrefix}
                      onChange={(e) =>
                        setMirrorPrefix(saveUpdateMirrorPrefix(e.target.value))
                      }
                      placeholder="可选，如 https://gh-proxy.com/"
                      className="w-full rounded-md border border-stone-200 bg-white px-2.5 py-1.5 text-xs text-stone-700 outline-none focus:border-amber-600"
                    />
                    <div className="text-[11px] text-stone-400">
                      留空则直连 GitHub Releases；填写前缀后将自动拼接在 APK 下载地址前。
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
