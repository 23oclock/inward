import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Cloud,
  CloudOff,
  Copy,
  FolderSync,
  RefreshCw,
  Server,
  X,
} from 'lucide-react';
import { useInwardStore } from '../store/useInwardStore';
import {
  type SyncConfig,
  type SyncProviderType,
  decodeSyncPairingCode,
  encodeSyncPairingCode,
  testSyncConnection,
} from '../utils/syncClient';

export const SyncModal: React.FC = () => {
  const syncOpen = useInwardStore((s) => s.syncOpen);
  const setSyncOpen = useInwardStore((s) => s.setSyncOpen);
  const syncConfig = useInwardStore((s) => s.syncConfig);
  const updateSyncConfig = useInwardStore((s) => s.updateSyncConfig);
  const syncNow = useInwardStore((s) => s.syncNow);
  const syncStatus = useInwardStore((s) => s.syncStatus);
  const lastSyncError = useInwardStore((s) => s.lastSyncError);

  const [draft, setDraft] = useState<SyncConfig>(syncConfig);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(
    null,
  );
  const [importOpen, setImportOpen] = useState(false);
  const [pairingInput, setPairingInput] = useState('');

  useEffect(() => {
    if (syncOpen) {
      setDraft(syncConfig);
      setTestResult(null);
      setImportOpen(false);
      setPairingInput('');
    }
  }, [syncOpen, syncConfig]);

  useEffect(() => {
    if (!syncOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSyncOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [syncOpen, setSyncOpen]);

  if (!syncOpen) return null;

  const setProvider = (provider: SyncProviderType) => {
    setDraft((d) => ({ ...d, provider }));
    setTestResult(null);
  };

  const handleSave = () => {
    updateSyncConfig(draft);
    setTestResult({ ok: true, message: '同步配置已保存' });
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    const res = await testSyncConnection(draft);
    setTestResult(res);
    setTesting(false);
  };

  const handleSaveAndSync = async () => {
    updateSyncConfig(draft);
    await syncNow(true);
  };

  const handleCopyPairingCode = async () => {
    if (draft.provider === 'none') {
      setTestResult({ ok: false, message: '请先配置 WebDAV 或同步服务器后再导出配对口令' });
      return;
    }
    const code = encodeSyncPairingCode(draft);
    try {
      await navigator.clipboard.writeText(code);
      setTestResult({
        ok: true,
        message: '已复制配对口令（含账号密钥，请勿公开分享），在手机端粘贴即可一键配对',
      });
    } catch {
      setTestResult({ ok: false, message: '复制失败，请检查剪贴板权限' });
    }
  };

  const handleImportPairingCode = async () => {
    const decoded = decodeSyncPairingCode(pairingInput);
    if (!decoded) {
      setTestResult({ ok: false, message: '配对口令格式无效，请确认完整粘贴了 inward-sync:v1:... 文本' });
      return;
    }
    setDraft(decoded);
    updateSyncConfig(decoded);
    setImportOpen(false);
    setPairingInput('');
    setTestResult({ ok: true, message: '配对口令已导入，正在同步...' });
    await syncNow(true);
  };

  const providerCard = (
    id: SyncProviderType,
    label: string,
    desc: string,
    icon: React.ReactNode,
  ) => {
    const active = draft.provider === id;
    return (
      <button
        type="button"
        onClick={() => setProvider(id)}
        className={`flex flex-1 flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors ${
          active
            ? 'border-stone-800 bg-stone-50/90 text-stone-900'
            : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
        }`}
      >
        <div className="flex items-center gap-1.5 text-xs font-medium">
          {icon}
          <span>{label}</span>
        </div>
        <span className="text-[11px] text-stone-400">{desc}</span>
      </button>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 px-4 backdrop-blur-[2px]"
      onClick={() => setSyncOpen(false)}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3">
          <div className="flex items-center gap-2">
            <Cloud size={16} className="text-stone-500" />
            <h2 className="text-[15px] font-semibold text-stone-900">多端增量同步</h2>
          </div>
          <button
            type="button"
            onClick={() => setSyncOpen(false)}
            className="rounded-lg p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Provider picker */}
          <div className="grid grid-cols-3 gap-2">
            {providerCard(
              'none',
              '仅本地存储',
              '关闭云端同步',
              <CloudOff size={14} className="text-stone-400" />,
            )}
            {providerCard(
              'sync-server',
              'Inward 同步服',
              '自建/局域网增量同步',
              <Server size={14} className="text-amber-700" />,
            )}
            {providerCard(
              'webdav',
              'WebDAV 网盘',
              '坚果云 / Nextcloud / NAS',
              <FolderSync size={14} className="text-sky-600" />,
            )}
          </div>

          {draft.provider === 'sync-server' && (
            <div className="space-y-3 rounded-xl border border-stone-200/80 bg-[#fbfaf8] p-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-stone-600">
                  服务器地址
                </label>
                <input
                  type="url"
                  value={draft.serverUrl}
                  onChange={(e) => setDraft({ ...draft, serverUrl: e.target.value })}
                  placeholder="http://192.168.1.9:8787"
                  className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-800 outline-none focus:border-amber-500"
                />
                <p className="mt-1 text-[11px] text-stone-400">
                  电脑运行 <code className="rounded bg-stone-200/60 px-1">npm run sync-server</code> 即可开启局域网或自建增量同步服务。
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-stone-600">
                    空间 ID（Space）
                  </label>
                  <input
                    type="text"
                    value={draft.spaceId}
                    onChange={(e) => setDraft({ ...draft, spaceId: e.target.value })}
                    placeholder="default"
                    className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-800 outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-stone-600">
                    同步密钥（可选）
                  </label>
                  <input
                    type="password"
                    value={draft.token}
                    onChange={(e) => setDraft({ ...draft, token: e.target.value })}
                    placeholder="Bearer Token"
                    className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-800 outline-none focus:border-amber-500"
                  />
                </div>
              </div>
            </div>
          )}

          {draft.provider === 'webdav' && (
            <div className="space-y-3 rounded-xl border border-stone-200/80 bg-[#fbfaf8] p-3.5">
              {/* Quick presets for popular WebDAV providers */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-stone-400">快捷预设：</span>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      webdavUrl: 'https://dav.jianguoyun.com/dav/Inward',
                    })
                  }
                  className="rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[11px] text-stone-600 hover:bg-stone-100"
                >
                  坚果云
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      webdavUrl: 'https://your-nextcloud.com/remote.php/dav/files/USER/Inward',
                    })
                  }
                  className="rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[11px] text-stone-600 hover:bg-stone-100"
                >
                  Nextcloud
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      webdavUrl: 'https://your-nas:5244/dav/Inward',
                    })
                  }
                  className="rounded-md border border-stone-200 bg-white px-2 py-0.5 text-[11px] text-stone-600 hover:bg-stone-100"
                >
                  Alist / NAS
                </button>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-stone-600">
                  WebDAV 目录地址
                </label>
                <input
                  type="url"
                  value={draft.webdavUrl}
                  onChange={(e) => setDraft({ ...draft, webdavUrl: e.target.value })}
                  placeholder="https://dav.jianguoyun.com/dav/Inward"
                  className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-800 outline-none focus:border-amber-500"
                />
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-stone-600">
                    用户名 / 邮箱
                  </label>
                  <input
                    type="text"
                    value={draft.webdavUsername}
                    onChange={(e) => setDraft({ ...draft, webdavUsername: e.target.value })}
                    className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-800 outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-stone-600">
                    应用密码
                  </label>
                  <input
                    type="password"
                    value={draft.webdavPassword}
                    onChange={(e) => setDraft({ ...draft, webdavPassword: e.target.value })}
                    placeholder="坚果云请填第三方应用密码"
                    className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-800 outline-none focus:border-amber-500"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-stone-600">
                  同步文件名
                </label>
                <input
                  type="text"
                  value={draft.webdavFilename}
                  onChange={(e) => setDraft({ ...draft, webdavFilename: e.target.value })}
                  className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-800 outline-none focus:border-amber-500"
                />
              </div>
              <p className="text-[11px] leading-relaxed text-stone-400">
                坚果云路径：网页版「账户信息 → 安全选项 → 第三方应用管理 → 添加应用」获取应用密码；首次同步会自动创建 <code className="rounded bg-stone-200/60 px-1">Inward</code> 目录。
              </p>
            </div>
          )}

          {/* One-click pairing code export / import for desktop <-> phone */}
          <div className="rounded-xl border border-stone-200/70 bg-stone-50/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-stone-700">多端一键配对口令</span>
              <div className="flex items-center gap-1.5">
                {draft.provider !== 'none' && (
                  <button
                    type="button"
                    onClick={() => void handleCopyPairingCode()}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-[11.5px] text-stone-700 hover:bg-stone-100"
                  >
                    <Copy size={12} />
                    <span>复制配对口令</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setImportOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] ${
                    importOpen
                      ? 'border-stone-800 bg-stone-900 text-white'
                      : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  <ClipboardPaste size={12} />
                  <span>粘贴口令导入</span>
                </button>
              </div>
            </div>
            {importOpen && (
              <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  value={pairingInput}
                  onChange={(e) => setPairingInput(e.target.value)}
                  placeholder="粘贴 inward-sync:v1:... 配对口令"
                  className="min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs text-stone-800 outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  disabled={!pairingInput.trim()}
                  onClick={() => void handleImportPairingCode()}
                  className="shrink-0 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-700 disabled:opacity-40"
                >
                  导入并同步
                </button>
              </div>
            )}
          </div>

          {draft.provider !== 'none' && (
            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-stone-200/70 px-3.5 py-2.5">
              <div>
                <div className="text-xs font-medium text-stone-700">自动增量同步</div>
                <div className="text-[11px] text-stone-400">
                  编辑停顿 3 秒、切回窗口或每 30 秒自动双向合并（LWW 无冲突）
                </div>
              </div>
              <input
                type="checkbox"
                checked={draft.autoSync}
                onChange={(e) => setDraft({ ...draft, autoSync: e.target.checked })}
                className="h-4 w-4 accent-stone-900"
              />
            </label>
          )}

          {/* Status & feedback */}
          {testResult && (
            <div
              className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs ${
                testResult.ok
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-rose-50 text-rose-700'
              }`}
            >
              <CheckCircle2 size={14} className="shrink-0" />
              <span>{testResult.message}</span>
            </div>
          )}

          {lastSyncError && (
            <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
              最近同步出错：{lastSyncError}
            </div>
          )}

          {syncConfig.lastSyncedAt > 0 && (
            <div className="text-xs text-stone-400">
              上次成功同步：{new Date(syncConfig.lastSyncedAt).toLocaleString()}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-stone-200 px-5 py-3">
          <div>
            {draft.provider !== 'none' && (
              <button
                type="button"
                disabled={testing}
                onClick={handleTest}
                className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-40"
              >
                {testing ? '测试中...' : '测试连接'}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSave}
              className="rounded-lg border border-stone-200 px-3.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              保存设置
            </button>
            {draft.provider !== 'none' && (
              <button
                type="button"
                disabled={syncStatus === 'syncing'}
                onClick={() => void handleSaveAndSync()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-stone-700 disabled:opacity-40"
              >
                <RefreshCw
                  size={13}
                  className={syncStatus === 'syncing' ? 'animate-spin' : ''}
                />
                <span>{syncStatus === 'syncing' ? '同步中...' : '保存并立即同步'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
