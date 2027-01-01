import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpCircle,
  Bell,
  Cloud,
  Command,
  Database,
  Download,
  ImageOff,
  Info,
  Keyboard,
  ListTree,
  Minus,
  MoveHorizontal,
  Palette,
  PanelLeft,
  Plus,
  Puzzle,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { getTrashItems } from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import type { SettingsTab } from '../store/slices/uiSlice';
import { PluginErrorBoundary } from './PluginErrorBoundary';
import {
  clientKernel,
  isKernelInitialized,
  isSafeMode,
  setSafeMode,
  useSlotContributions,
} from '../kernel/clientKernel';
import { BUILTIN_PLUGINS } from '../plugins/builtin';
import { formatAssetBytes } from '../utils/assetStore';
import { cleanupUnusedAssets, findUnusedLocalAssets } from '../utils/syncClient';
import { hasAndroidNativeUpdater } from '../utils/appUpdater';
import {
  DEFAULT_FONT_SIZE,
  DEFAULT_MOBILE_PADDING,
  DEFAULT_UI_FONT_SIZE,
  MAX_FONT_SIZE,
  MAX_MOBILE_PADDING,
  MAX_UI_FONT_SIZE,
  MIN_FONT_SIZE,
  MIN_MOBILE_PADDING,
  MIN_UI_FONT_SIZE,
  applyFontSize,
  applyMobilePadding,
  applyUiFontSize,
  loadFontSize,
  loadMobilePadding,
  loadUiFontSize,
} from '../utils/uiPrefs';

interface SettingsModalProps {
  isMobile: boolean;
}

const TABS: Array<{
  id: SettingsTab;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
}> = [
  { id: 'appearance', label: '外观与排版', icon: Palette },
  { id: 'editor', label: '编辑与快捷键', icon: Keyboard },
  { id: 'plugins', label: '插件管理', icon: Puzzle },
  { id: 'data', label: '数据与同步', icon: Database },
  { id: 'system', label: '系统与更新', icon: Info },
];

const PLUGIN_DESCRIPTIONS: Record<string, string> = {
  'inward.latex-suite': '行内与块级 KaTeX 数学公式预览、补全与快捷插入',
  'inward.vim-mode': '大纲级 Vim 导航、插入、剪切与折叠快捷键',
  'inward.gtd-tasks': 'GTD 任务状态流转、日期排程、优先级与计时器',
  'inward.ui-layout': '宽屏布局、侧边栏控制与主题令牌命令',
};

const ToggleSwitch: React.FC<{
  checked: boolean;
  accent?: 'stone' | 'amber';
  onChange: () => void;
  ariaLabel: string;
}> = ({ checked, accent = 'stone', onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    onClick={onChange}
    className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
      checked
        ? accent === 'amber'
          ? 'bg-amber-600'
          : 'bg-stone-800'
        : 'bg-stone-300/90'
    }`}
  >
    <span
      className={`h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
        checked ? 'translate-x-4' : 'translate-x-0'
      }`}
    />
  </button>
);

export const SettingsModal: React.FC<SettingsModalProps> = ({ isMobile }) => {
  const open = useInwardStore((s) => s.settingsOpen);
  const activeTab = useInwardStore((s) => s.settingsTab);
  const setOpen = useInwardStore((s) => s.setSettingsOpen);
  const setActiveTab = useInwardStore((s) => s.setSettingsTab);

  const db = useInwardStore((s) => s.db);
  const syncConfig = useInwardStore((s) => s.syncConfig);
  const fullWidth = useInwardStore((s) => s.fullWidth);
  const setFullWidth = useInwardStore((s) => s.setFullWidth);
  const orgCycleMode = useInwardStore((s) => s.orgCycleMode);
  const setOrgCycleMode = useInwardStore((s) => s.setOrgCycleMode);
  // Subscribe to vimMode so menu.settings Vim toggle reflects live store changes
  const vimMode = useInwardStore((s) => s.vimMode);
  const setExportOpen = useInwardStore((s) => s.setExportOpen);
  const setTrashOpen = useInwardStore((s) => s.setTrashOpen);
  const setSyncOpen = useInwardStore((s) => s.setSyncOpen);
  const setShortcutsOpen = useInwardStore((s) => s.setShortcutsOpen);
  const setUpdateOpen = useInwardStore((s) => s.setUpdateOpen);
  const showToast = useInwardStore((s) => s.showToast);
  const resetDemoData = useInwardStore((s) => s.resetDemoData);

  const [fontSize, setFontSize] = useState<number>(() => loadFontSize());
  const [uiFontSize, setUiFontSize] = useState<number>(() => loadUiFontSize());
  const [mobilePadding, setMobilePadding] = useState<number>(() => loadMobilePadding());
  const [safeModeEnabled, setSafeModeEnabled] = useState<boolean>(() => isSafeMode());
  const [, setPluginTick] = useState(0);

  const menuContributions = useSlotContributions('menu.settings');

  useEffect(() => {
    if (!open) return;
    setFontSize(loadFontSize());
    setUiFontSize(loadUiFontSize());
    setMobilePadding(loadMobilePadding());
    setSafeModeEnabled(isSafeMode());
  }, [open]);

  useEffect(() => {
    const bump = () => setPluginTick((n) => n + 1);
    const offActivated = clientKernel.events.on('plugin:activated', bump);
    const offDeactivated = clientKernel.events.on('plugin:deactivated', bump);
    return () => {
      offActivated.dispose();
      offDeactivated.dispose();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, setOpen]);

  const trashCount = useMemo(
    () => (open ? getTrashItems(db).totalCount : 0),
    [db, open],
  );

  if (!open) return null;

  const activeTabMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0];
  const kernelReady = isKernelInitialized();
  const activePluginCount = kernelReady
    ? BUILTIN_PLUGINS.filter((p) => clientKernel.plugins.isActive(p.manifest.id)).length
    : BUILTIN_PLUGINS.length;
  const vimPluginActive = kernelReady
    ? clientKernel.plugins.isActive('inward.vim-mode')
    : true;

  const handleCleanupUnusedImages = async () => {
    const { unused, totalBytes } = await findUnusedLocalAssets(db);
    if (unused.length === 0) {
      showToast('没有未使用的图片，无需清理');
      return;
    }
    const remoteNote =
      syncConfig.provider !== 'none' ? '及远端同步目录 assets/' : '';
    const confirmed = window.confirm(
      `发现 ${unused.length} 张未被任何笔记（含回收站）引用的图片，共 ${formatAssetBytes(totalBytes)}。\n\n是否从本地${remoteNote}中彻底删除以释放空间？`,
    );
    if (!confirmed) return;

    showToast('正在清理未使用图片...');
    const res = await cleanupUnusedAssets(db, syncConfig);
    const remoteSuffix =
      res.deletedRemote > 0 ? `（含远端 ${res.deletedRemote} 张）` : '';
    showToast(
      `已清理 ${res.deletedLocal} 张未使用图片${remoteSuffix}，释放 ${formatAssetBytes(res.freedBytes)}`,
    );
  };

  const rowClass =
    'flex items-center justify-between gap-4 rounded-lg border border-stone-200/80 bg-white px-3.5 py-3';
  const actionBtnClass =
    'shrink-0 rounded-md border border-stone-200 bg-[#fbfaf8] px-3 py-1.5 text-[12.5px] font-medium text-stone-700 transition-colors hover:bg-stone-100';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/25 p-3 backdrop-blur-[1px] sm:p-6"
      onClick={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        onClick={(e) => e.stopPropagation()}
        className="flex h-[min(560px,86vh)] w-full max-w-[700px] flex-col overflow-hidden rounded-xl border border-stone-200/90 bg-[#fbfaf8] shadow-xl sm:flex-row"
      >
        {/* Left Navigation Rail (desktop) / Top Horizontal Tabs (narrow & mobile) */}
        <aside className="shrink-0 border-b border-stone-200/80 bg-[#f6f4f0] sm:w-44 sm:border-b-0 sm:border-r">
          <div className="flex items-center justify-between px-4 py-3 sm:px-3.5 sm:pt-4 sm:pb-2.5">
            <span className="text-[13.5px] font-semibold text-stone-800">设置</span>
            <button
              type="button"
              aria-label="关闭设置"
              onClick={() => setOpen(false)}
              className="rounded-md p-1 text-stone-400 transition-colors hover:bg-stone-200/60 hover:text-stone-700 sm:hidden"
            >
              <X size={16} />
            </button>
          </div>

          <nav
            aria-label="设置分类"
            className="flex gap-1 overflow-x-auto px-3 pb-2.5 sm:flex-col sm:overflow-visible sm:px-2 sm:pb-3"
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors sm:w-full sm:py-2 ${
                    selected
                      ? 'bg-stone-200/75 font-medium text-stone-900'
                      : 'text-stone-600 hover:bg-stone-200/40 hover:text-stone-800'
                  }`}
                >
                  <Icon
                    size={15}
                    className={selected ? 'text-stone-700' : 'text-stone-400'}
                  />
                  <span className="whitespace-nowrap">{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Right Content Panel */}
        <div className="flex min-w-0 flex-1 flex-col bg-[#fbfaf8]">
          <div className="hidden items-center justify-between border-b border-stone-200/70 px-5 py-3.5 sm:flex">
            <h2 className="text-[14px] font-semibold text-stone-800">
              {activeTabMeta.label}
            </h2>
            <button
              type="button"
              aria-label="关闭设置"
              onClick={() => setOpen(false)}
              className="rounded-md p-1 text-stone-400 transition-colors hover:bg-stone-200/60 hover:text-stone-700"
            >
              <X size={16} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 [scrollbar-gutter:stable] sm:px-5">
            {activeTab === 'appearance' && (
              <div className="space-y-3">
                <div className={rowClass}>
                  <div className="flex items-start gap-2.5">
                    <Type size={16} className="mt-0.5 shrink-0 text-stone-400" />
                    <div>
                      <div className="text-[13px] font-medium text-stone-800">正文字号</div>
                      <div className="text-[11.5px] text-stone-500">
                        调整笔记正文与大纲编辑区域字号（默认 {DEFAULT_FONT_SIZE}px）
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="减小正文字号"
                      disabled={fontSize <= MIN_FONT_SIZE}
                      onClick={() => setFontSize(applyFontSize(fontSize - 1))}
                      className="flex h-7 w-7 items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35"
                    >
                      <Minus size={13} />
                    </button>
                    <button
                      type="button"
                      title={`点击还原默认正文字号 (${DEFAULT_FONT_SIZE}px)`}
                      onClick={() => setFontSize(applyFontSize(DEFAULT_FONT_SIZE))}
                      className="min-w-[44px] rounded px-1.5 py-1 text-center text-[12.5px] tabular-nums text-stone-700 hover:bg-stone-100"
                    >
                      {fontSize}px
                    </button>
                    <button
                      type="button"
                      title="增大正文字号"
                      disabled={fontSize >= MAX_FONT_SIZE}
                      onClick={() => setFontSize(applyFontSize(fontSize + 1))}
                      className="flex h-7 w-7 items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35"
                    >
                      <Plus size={13} />
                    </button>
                  </div>
                </div>

                <div className={rowClass}>
                  <div className="flex items-start gap-2.5">
                    <PanelLeft size={16} className="mt-0.5 shrink-0 text-stone-400" />
                    <div>
                      <div className="text-[13px] font-medium text-stone-800">界面字号</div>
                      <div className="text-[11.5px] text-stone-500">
                        调整侧边栏、菜单与面板字号（默认 {DEFAULT_UI_FONT_SIZE}px）
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="减小界面字号"
                      disabled={uiFontSize <= MIN_UI_FONT_SIZE}
                      onClick={() => setUiFontSize(applyUiFontSize(uiFontSize - 1))}
                      className="flex h-7 w-7 items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35"
                    >
                      <Minus size={13} />
                    </button>
                    <button
                      type="button"
                      title={`点击还原默认界面字号 (${DEFAULT_UI_FONT_SIZE}px)`}
                      onClick={() => setUiFontSize(applyUiFontSize(DEFAULT_UI_FONT_SIZE))}
                      className="min-w-[44px] rounded px-1.5 py-1 text-center text-[12.5px] tabular-nums text-stone-700 hover:bg-stone-100"
                    >
                      {uiFontSize}px
                    </button>
                    <button
                      type="button"
                      title="增大界面字号"
                      disabled={uiFontSize >= MAX_UI_FONT_SIZE}
                      onClick={() => setUiFontSize(applyUiFontSize(uiFontSize + 1))}
                      className="flex h-7 w-7 items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35"
                    >
                      <Plus size={13} />
                    </button>
                  </div>
                </div>

                {isMobile && (
                  <div className={rowClass}>
                    <div className="flex items-start gap-2.5">
                      <MoveHorizontal size={16} className="mt-0.5 shrink-0 text-stone-400" />
                      <div>
                        <div className="text-[13px] font-medium text-stone-800">页面边距</div>
                        <div className="text-[11.5px] text-stone-500">
                          调整移动端正文左右留白（默认 {DEFAULT_MOBILE_PADDING}px）
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        title="减小页面边距"
                        disabled={mobilePadding <= MIN_MOBILE_PADDING}
                        onClick={() =>
                          setMobilePadding(applyMobilePadding(mobilePadding - 2))
                        }
                        className="flex h-7 w-7 items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35"
                      >
                        <Minus size={13} />
                      </button>
                      <button
                        type="button"
                        title={`点击还原默认页面边距 (${DEFAULT_MOBILE_PADDING}px)`}
                        onClick={() =>
                          setMobilePadding(applyMobilePadding(DEFAULT_MOBILE_PADDING))
                        }
                        className="min-w-[44px] rounded px-1.5 py-1 text-center text-[12.5px] tabular-nums text-stone-700 hover:bg-stone-100"
                      >
                        {mobilePadding}px
                      </button>
                      <button
                        type="button"
                        title="增大页面边距"
                        disabled={mobilePadding >= MAX_MOBILE_PADDING}
                        onClick={() =>
                          setMobilePadding(applyMobilePadding(mobilePadding + 2))
                        }
                        className="flex h-7 w-7 items-center justify-center rounded border border-stone-200 text-stone-600 transition-colors hover:bg-stone-100 disabled:opacity-35"
                      >
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>
                )}

                {!isMobile && (
                  <div className={rowClass}>
                    <div className="flex items-start gap-2.5">
                      <MoveHorizontal size={16} className="mt-0.5 shrink-0 text-stone-400" />
                      <div>
                        <div className="text-[13px] font-medium text-stone-800">宽屏显示</div>
                        <div className="text-[11.5px] text-stone-500">
                          展开内容画布宽度，适合多维表格与长文阅读
                        </div>
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={fullWidth}
                      ariaLabel="宽屏显示"
                      onChange={() => setFullWidth(!fullWidth)}
                    />
                  </div>
                )}
              </div>
            )}

            {activeTab === 'editor' && (
              <div className="space-y-3" data-vim-mode={vimMode ? 'on' : 'off'}>
                {!isMobile && (
                  <div className={rowClass}>
                    <div className="flex items-start gap-2.5">
                      <ListTree size={16} className="mt-0.5 shrink-0 text-stone-400" />
                      <div>
                        <div className="text-[13px] font-medium text-stone-800">
                          Org Cycle 模式
                        </div>
                        <div className="text-[11.5px] text-stone-500">
                          非编辑态下 Tab 轮换局部折叠，Shift+Tab 全局轮换
                        </div>
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={orgCycleMode}
                      ariaLabel="Org Cycle 模式"
                      onChange={() => setOrgCycleMode(!orgCycleMode)}
                    />
                  </div>
                )}

                {menuContributions
                  .filter((item) => {
                    if (isMobile && item.id === 'inward.vim-mode.menu') return false;
                    return !item.when || item.when();
                  })
                  .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
                  .map((item) => {
                    const Icon = item.icon;
                    const isChecked = item.checked ? item.checked() : undefined;
                    const hint =
                      item.id === 'inward.vim-mode.menu'
                        ? '非编辑态支持 j/k/h/l、o/O、dd、yy 等大纲级快捷键'
                        : undefined;
                    return (
                      <PluginErrorBoundary
                        key={item.id}
                        pluginId={item.id}
                        slotId="menu.settings"
                      >
                        <div className={rowClass}>
                          <div className="flex items-start gap-2.5">
                            {Icon ? (
                              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-stone-400" />
                            ) : (
                              <Keyboard size={16} className="mt-0.5 shrink-0 text-stone-400" />
                            )}
                            <div>
                              <div className="text-[13px] font-medium text-stone-800">
                                {item.label}
                              </div>
                              {hint && (
                                <div className="text-[11.5px] text-stone-500">{hint}</div>
                              )}
                            </div>
                          </div>
                          {isChecked !== undefined ? (
                            <ToggleSwitch
                              checked={isChecked}
                              ariaLabel={item.label}
                              onChange={() => {
                                void item.onSelect();
                              }}
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                void item.onSelect();
                              }}
                              className={actionBtnClass}
                            >
                              执行
                            </button>
                          )}
                        </div>
                      </PluginErrorBoundary>
                    );
                  })}

                {!isMobile && kernelReady && !vimPluginActive && (
                  <div className="flex items-center justify-between gap-4 rounded-lg border border-stone-200/70 bg-[#f6f4f0]/60 px-3.5 py-2.5">
                    <div className="text-[12px] text-stone-500">
                      Vim 模式插件当前已停用，可在插件管理中重新启用。
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('plugins')}
                      className={actionBtnClass}
                    >
                      前往插件管理
                    </button>
                  </div>
                )}

                {!isMobile && (
                  <div className={rowClass}>
                    <div className="flex items-start gap-2.5">
                      <Command size={16} className="mt-0.5 shrink-0 text-stone-400" />
                      <div>
                        <div className="text-[13px] font-medium text-stone-800">快捷键设置</div>
                        <div className="text-[11.5px] text-stone-500">
                          查看并自定义全局、大纲、Org Cycle 与 Vim 快捷键
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        setShortcutsOpen(true);
                      }}
                      className={actionBtnClass}
                    >
                      打开快捷键设置
                    </button>
                  </div>
                )}

                {isMobile && (
                  <div className="rounded-lg border border-stone-200/70 bg-[#f6f4f0]/60 px-3.5 py-3 text-[12px] text-stone-500">
                    移动端采用两段式点击与底部工具栏操作，桌面端键盘快捷键与 Vim 模式在桌面视图可用。
                  </div>
                )}
              </div>
            )}

            {activeTab === 'plugins' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-4 rounded-lg border border-stone-200/80 bg-[#f6f4f0]/75 px-3.5 py-3">
                  <div className="flex items-start gap-2.5">
                    <ShieldCheck size={16} className="mt-0.5 shrink-0 text-stone-500" />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-medium text-stone-800">
                          安全模式
                        </span>
                        <span className="rounded-full bg-stone-200/80 px-2 py-0.5 text-[10.5px] tabular-nums text-stone-600">
                          已启用 {activePluginCount}/{BUILTIN_PLUGINS.length}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-stone-500">
                        开启后刷新页面仅加载内置插件，用于排查第三方插件异常
                      </div>
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={safeModeEnabled}
                    accent="amber"
                    ariaLabel="安全模式"
                    onChange={() => {
                      const next = !safeModeEnabled;
                      setSafeMode(next);
                      setSafeModeEnabled(next);
                      showToast(
                        next
                          ? '已开启安全模式（刷新后仅加载内置插件）'
                          : '已关闭安全模式（刷新后恢复全部插件）',
                      );
                    }}
                  />
                </div>

                <div className="pt-1 text-[11.5px] font-medium text-stone-500">内置插件</div>

                <div className="space-y-2">
                  {BUILTIN_PLUGINS.map((plugin) => {
                    const active = kernelReady
                      ? clientKernel.plugins.isActive(plugin.manifest.id)
                      : true;
                    const desc =
                      PLUGIN_DESCRIPTIONS[plugin.manifest.id] ?? plugin.manifest.id;
                    return (
                      <div key={plugin.manifest.id} className={rowClass}>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13px] font-medium text-stone-800">
                              {plugin.manifest.name}
                            </span>
                            <span className="text-[11px] text-stone-400">
                              v{plugin.manifest.version}
                            </span>
                            <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-500">
                              内置
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-stone-500">{desc}</div>
                          {(plugin.manifest.capabilities?.length ?? 0) > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {(plugin.manifest.capabilities ?? []).map((cap) => (
                                <span
                                  key={cap}
                                  className="rounded border border-stone-200/80 bg-[#fbfaf8] px-1.5 py-0.5 font-mono text-[10px] text-stone-500"
                                >
                                  {cap}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <ToggleSwitch
                          checked={active}
                          ariaLabel={`切换插件 ${plugin.manifest.name}`}
                          onChange={() => {
                            if (!isKernelInitialized()) return;
                            void (async () => {
                              if (clientKernel.plugins.isActive(plugin.manifest.id)) {
                                await clientKernel.plugins.deactivate(plugin.manifest.id);
                                showToast(`已停用 ${plugin.manifest.name}`);
                              } else {
                                await clientKernel.plugins.activate(plugin.manifest.id);
                                showToast(`已启用 ${plugin.manifest.name}`);
                              }
                              setPluginTick((n) => n + 1);
                            })();
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {activeTab === 'data' && (
              <div className="space-y-3">
                <div className={rowClass}>
                  <div className="flex items-start gap-2.5">
                    <Cloud size={16} className="mt-0.5 shrink-0 text-stone-400" />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-medium text-stone-800">多端同步</span>
                        <span className="inline-flex items-center gap-1 text-[11px] text-stone-500">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              syncConfig.provider !== 'none'
                                ? 'bg-emerald-500'
                                : 'bg-stone-300'
                            }`}
                          />
                          {syncConfig.provider !== 'none' ? '已配置' : '未启用'}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-stone-500">
                        配置自建同步服务或 WebDAV 增量合并
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setSyncOpen(true);
                    }}
                    className={actionBtnClass}
                  >
                    配置同步
                  </button>
                </div>

                <div className={rowClass}>
                  <div className="flex items-start gap-2.5">
                    <Download size={16} className="mt-0.5 shrink-0 text-stone-400" />
                    <div>
                      <div className="text-[13px] font-medium text-stone-800">
                        导出 / 导入 Markdown
                      </div>
                      <div className="text-[11.5px] text-stone-500">
                        导出或导入 Logseq 兼容 Markdown 与本地目录镜像
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setExportOpen(true);
                    }}
                    className={actionBtnClass}
                  >
                    导出 / 导入
                  </button>
                </div>

                <div className={rowClass}>
                  <div className="flex items-start gap-2.5">
                    <Trash2 size={16} className="mt-0.5 shrink-0 text-stone-400" />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-medium text-stone-800">回收站</span>
                        {trashCount > 0 && (
                          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] tabular-nums text-stone-600">
                            {trashCount} 项
                          </span>
                        )}
                      </div>
                      <div className="text-[11.5px] text-stone-500">
                        恢复或彻底删除已移入回收站的页面与节点
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setTrashOpen(true);
                    }}
                    className={actionBtnClass}
                  >
                    打开回收站
                  </button>
                </div>

                <div className={rowClass}>
                  <div className="flex items-start gap-2.5">
                    <ImageOff size={16} className="mt-0.5 shrink-0 text-stone-400" />
                    <div>
                      <div className="text-[13px] font-medium text-stone-800">
                        清理未使用图片
                      </div>
                      <div className="text-[11.5px] text-stone-500">
                        扫描并删除未被任何笔记（含回收站）引用的本地与远端图片
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCleanupUnusedImages()}
                    className={actionBtnClass}
                  >
                    扫描并清理
                  </button>
                </div>

                {import.meta.env.DEV && (
                  <div className="flex items-center justify-between gap-4 rounded-lg border border-rose-200/80 bg-rose-50/40 px-3.5 py-3">
                    <div className="flex items-start gap-2.5">
                      <RotateCcw size={16} className="mt-0.5 shrink-0 text-rose-400" />
                      <div>
                        <div className="text-[13px] font-medium text-rose-700">
                          重置示例笔记
                        </div>
                        <div className="text-[11.5px] text-rose-600/80">
                          仅开发环境可见：使用内置示例数据替换当前所有笔记
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (window.confirm('重置后当前所有笔记将被示例数据替换，确定吗？')) {
                          resetDemoData();
                          setOpen(false);
                        }
                      }}
                      className="shrink-0 rounded-md border border-rose-200 bg-white px-3 py-1.5 text-[12.5px] font-medium text-rose-600 transition-colors hover:bg-rose-50"
                    >
                      重置数据
                    </button>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'system' && (
              <div className="space-y-3">
                <div className={rowClass}>
                  <div className="flex items-start gap-2.5">
                    <ArrowUpCircle size={16} className="mt-0.5 shrink-0 text-stone-400" />
                    <div>
                      <div className="text-[13px] font-medium text-stone-800">检查更新</div>
                      <div className="text-[11.5px] text-stone-500">
                        检查桌面端或移动端新版本
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setUpdateOpen(true);
                    }}
                    className={actionBtnClass}
                  >
                    检查更新
                  </button>
                </div>

                {hasAndroidNativeUpdater() && (
                  <div className={rowClass}>
                    <div className="flex items-start gap-2.5">
                      <Bell size={16} className="mt-0.5 shrink-0 text-stone-400" />
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-medium text-stone-800">
                            后台提醒与保活
                          </span>
                          <span
                            className={`text-[11px] ${
                              window.InwardAndroid?.isIgnoringBatteryOptimizations?.()
                                ? 'text-emerald-600'
                                : 'text-amber-600'
                            }`}
                          >
                            {window.InwardAndroid?.isIgnoringBatteryOptimizations?.()
                              ? '已允许'
                              : '未开启'}
                          </span>
                        </div>
                        <div className="text-[11.5px] text-stone-500">
                          允许应用在后台保持任务提醒与同步服务
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        window.InwardAndroid?.requestBackgroundKeepAlive?.();
                      }}
                      className={actionBtnClass}
                    >
                      去设置
                    </button>
                  </div>
                )}

                <div className="rounded-lg border border-stone-200/70 bg-[#f6f4f0]/70 px-3.5 py-3">
                  <div className="text-[12.5px] font-medium text-stone-700">关于 Inward</div>
                  <div className="mt-1 text-[11.5px] leading-relaxed text-stone-500">
                    Inward · 数据库优先与统一节点图谱大纲笔记 · 微内核插件架构
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
