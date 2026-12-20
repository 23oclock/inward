import React, { useMemo, useRef, useState } from 'react';
import { Copy, Database, Download, FolderOutput, Upload, X } from 'lucide-react';
import {
  exportAllToMarkdownBundle,
  exportRootToMarkdown,
  getNodeDisplayTitle,
  getTodayDateString,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { exportVaultToLocalFolder, isTauriRuntime } from '../utils/nativeStorage';

export const ExportModal: React.FC = () => {
  const db = useInwardStore((s) => s.db);
  const activePageId = useInwardStore((s) => s.activePageId);
  const exportOpen = useInwardStore((s) => s.exportOpen);
  const setExportOpen = useInwardStore((s) => s.setExportOpen);
  const importMarkdownToActivePage = useInwardStore((s) => s.importMarkdownToActivePage);
  const restoreFromJson = useInwardStore((s) => s.restoreFromJson);
  const showToast = useInwardStore((s) => s.showToast);

  const [tab, setTab] = useState<'export' | 'import' | 'backup'>('export');
  const [importText, setImportText] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activePage = activePageId ? db.nodes[activePageId] : null;
  const pageMarkdown = useMemo(
    () => (activePageId ? exportRootToMarkdown(db, activePageId) : ''),
    [db, activePageId],
  );

  const stats = useMemo(() => {
    const activeNodes = Object.values(db.nodes).filter((n) => !n.deletedAt);
    const pagesCount = activeNodes.filter((n) => n.parentId === null).length;
    const blocksCount = activeNodes.filter((n) => n.parentId !== null).length;
    return { pagesCount, blocksCount };
  }, [db]);

  if (!exportOpen) return null;

  const downloadFile = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pageMarkdown);
      showToast('已复制 Markdown 到剪贴板');
    } catch {
      showToast('复制失败，请手动全选复制');
    }
  };

  const handleDownloadCurrent = () => {
    const name = activePage ? getNodeDisplayTitle(activePage) : 'inward-note';
    downloadFile(`${name}.md`, pageMarkdown, 'text/markdown;charset=utf-8');
    showToast(`已导出 ${name}.md`);
  };

  const handleDownloadAllBundle = () => {
    const bundle = exportAllToMarkdownBundle(db);
    const combined = Object.entries(bundle)
      .map(([path, content]) => `<!-- ${path} -->\n${content}`)
      .join('\n---\n\n');
    downloadFile('inward-notes.md', combined, 'text/markdown;charset=utf-8');
    showToast(`已打包导出全部 ${Object.keys(bundle).length} 个页面`);
  };

  const handleDownloadJsonBackup = () => {
    const filename = `inward-backup-${getTodayDateString()}.json`;
    downloadFile(filename, JSON.stringify(db, null, 2), 'application/json;charset=utf-8');
    showToast(`已下载整库备份 ${filename}`);
  };

  const handleJsonFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!window.confirm(`确定要从「${file.name}」恢复整库数据吗？当前笔记将被替换。`)) {
      return;
    }
    const text = await file.text();
    if (restoreFromJson(text)) {
      setExportOpen(false);
    }
  };

  const tabClass = (active: boolean) =>
    `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      active
        ? 'bg-stone-200/80 text-stone-900'
        : 'text-stone-500 hover:bg-stone-100 hover:text-stone-800'
    }`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 px-4 backdrop-blur-[2px]"
      onClick={() => setExportOpen(false)}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3">
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setTab('export')} className={tabClass(tab === 'export')}>
              导出 Markdown
            </button>
            <button type="button" onClick={() => setTab('import')} className={tabClass(tab === 'import')}>
              导入 Markdown
            </button>
            <button type="button" onClick={() => setTab('backup')} className={tabClass(tab === 'backup')}>
              整库备份
            </button>
          </div>
          <button
            type="button"
            onClick={() => setExportOpen(false)}
            className="rounded-lg p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600"
          >
            <X size={18} />
          </button>
        </div>

        {tab === 'export' ? (
          <div className="flex flex-1 flex-col gap-3 overflow-hidden p-5">
            <p className="text-xs text-stone-500">
              数据保存在本地数据库（IndexedDB），可随时导出为 Logseq 兼容的缩进大纲 Markdown：
            </p>
            <pre className="flex-1 overflow-auto rounded-xl border border-stone-200 bg-stone-50 p-4 font-mono text-xs leading-relaxed text-stone-800">
              {pageMarkdown || '（当前页面为空）'}
            </pre>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 px-3.5 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
              >
                <Copy size={15} />
                复制当前页
              </button>
              <button
                type="button"
                onClick={handleDownloadCurrent}
                className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 px-3.5 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
              >
                <Download size={15} />
                下载当前 .md
              </button>
              <button
                type="button"
                onClick={handleDownloadAllBundle}
                className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700"
              >
                <Download size={15} />
                导出全部笔记
              </button>
              {isTauriRuntime() && (
                <button
                  type="button"
                  onClick={() => {
                    void exportVaultToLocalFolder(db).then((r) => {
                      if (r.message) showToast(r.message);
                    });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100"
                >
                  <FolderOutput size={15} />
                  镜像到本地文件夹
                </button>
              )}
            </div>
          </div>
        ) : tab === 'import' ? (
          <div className="flex flex-1 flex-col gap-3 overflow-hidden p-5">
            <p className="text-xs text-stone-500">
              粘贴 Logseq / 标准缩进大纲 Markdown（支持 <code className="rounded bg-stone-100 px-1">- </code> 嵌套缩进与计划/截止日期），将追加导入到当前页面：
            </p>
            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={'- 一级主题\n  - 二级要点 [[双链页面]]\n  - TODO 待办事项'}
              className="min-h-[220px] flex-1 resize-none rounded-xl border border-stone-200 bg-stone-50 p-3.5 font-mono text-xs leading-relaxed text-stone-800 outline-none focus:border-stone-400"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!importText.trim()}
                onClick={() => {
                  importMarkdownToActivePage(importText);
                  setImportText('');
                  setExportOpen(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-40"
              >
                <Upload size={15} />
                导入到当前页面
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col gap-4 p-5">
            <div className="rounded-xl border border-stone-200/80 bg-stone-50/80 p-4">
              <div className="flex items-center gap-2 text-sm font-medium text-stone-800">
                <Database size={16} className="text-amber-700" />
                <span>本地数据库快照</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-stone-500">
                当前共有 <strong className="text-stone-800">{stats.pagesCount}</strong> 个页面、
                <strong className="text-stone-800">{stats.blocksCount}</strong> 个大纲块。JSON 整库备份会 100% 无损保留所有块 UUID、双链、块引用、GTD 任务排期、优先级与折叠状态，适合定期归档或跨设备迁移。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleDownloadJsonBackup}
                className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700"
              >
                <Download size={15} />
                下载整库备份 (.json)
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
              >
                <Upload size={15} />
                从 .json 备份恢复
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleJsonFileSelected}
                className="hidden"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
