import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Calendar,
  CheckSquare,
  FileText,
  Plus,
  Search,
  Table2,
  X,
} from 'lucide-react';
import {
  DEFAULT_ALL_PAGES_VIEW_ID,
  DEFAULT_TASKS_VIEW_ID,
  deriveInitialFieldsFromFilters,
  getNodeDisplayTitle,
  isJournalNode,
  searchAll,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { RichInlineContent } from './RichInlineContent';

export const SearchModal: React.FC = () => {
  const db = useInwardStore((s) => s.db);
  const searchOpen = useInwardStore((s) => s.searchOpen);
  const setSearchOpen = useInwardStore((s) => s.setSearchOpen);
  const openPageById = useInwardStore((s) => s.openPageById);
  const openPageByTitle = useInwardStore((s) => s.openPageByTitle);

  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (searchOpen) {
      setQuery('');
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [searchOpen]);

  const results = useMemo(() => searchAll(db, query), [db, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!searchOpen) return null;

  const trimmed = query.trim();
  const hasExactPage = results.some(
    (r) => r.kind === 'root' && r.root.normalizedTitle === trimmed.toLowerCase(),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/35 px-4 pt-16 backdrop-blur-[2px]"
      onClick={() => setSearchOpen(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-stone-200 px-4 py-3">
          <Search size={18} className="text-stone-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchOpen(false);
                return;
              }
              if (
                results.length > 0 &&
                (e.key === 'ArrowDown' || (e.ctrlKey && e.key.toLowerCase() === 'n'))
              ) {
                e.preventDefault();
                setSelectedIdx((i) => (i + 1) % results.length);
                return;
              }
              if (
                results.length > 0 &&
                (e.key === 'ArrowUp' || (e.ctrlKey && e.key.toLowerCase() === 'p'))
              ) {
                e.preventDefault();
                setSelectedIdx((i) => (i - 1 + results.length) % results.length);
                return;
              }
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && trimmed) {
                e.preventDefault();
                if (results.length > 0) {
                  const picked = results[selectedIdx] ?? results[0];
                  openPageById(
                    picked.root.id,
                    picked.kind === 'node' ? picked.node.id : undefined,
                  );
                } else {
                  openPageByTitle(trimmed);
                }
                setSearchOpen(false);
              }
            }}
            placeholder="搜索或新建..."
            className="flex-1 bg-transparent text-sm text-stone-900 outline-none placeholder:text-stone-400"
          />
          <button
            type="button"
            onClick={() => setSearchOpen(false)}
            className="rounded-lg p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600"
          >
            <X size={16} />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {trimmed && !hasExactPage && (
            <button
              type="button"
              onClick={() => {
                openPageByTitle(trimmed);
                setSearchOpen(false);
              }}
              className="mb-1 flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-amber-800 hover:bg-amber-50"
            >
              <Plus size={16} />
              <span>新建「{trimmed}」</span>
            </button>
          )}

          {!trimmed && (
            <div className="px-3 py-6 text-center text-xs text-stone-400">
              输入关键词搜索所有页面和块
              <span className="hidden sm:inline">（快捷键 Ctrl/Cmd + K）</span>
            </div>
          )}

          {trimmed && results.length === 0 && (
            <div className="px-3 py-4 text-center text-xs text-stone-400">
              未找到匹配内容，
              <span className="hidden sm:inline">按回车</span>
              <span className="sm:hidden">点击上方</span>
              可直接创建新页面
            </div>
          )}

          {results.map((res, idx) => {
            const targetNode = res.kind === 'root' ? res.root : res.node;
            const badge = targetNode.systemTag
              ? '系统标签'
              : targetNode.viewConfig
                ? '视图'
                : res.kind === 'root'
                  ? isJournalNode(res.root)
                    ? '日记'
                    : '页面'
                  : '节点';
            const viewDerived = targetNode.viewConfig
              ? deriveInitialFieldsFromFilters(db, targetNode.viewConfig.filters ?? [])
              : null;
            const icon = targetNode.viewConfig ? (
              targetNode.id === DEFAULT_TASKS_VIEW_ID || viewDerived?.systemTag === '任务' ? (
                <CheckSquare size={15} className="mt-0.5 shrink-0 text-stone-400" />
              ) : targetNode.id === DEFAULT_ALL_PAGES_VIEW_ID || viewDerived?.systemTag === '页面' ? (
                <BookOpen size={15} className="mt-0.5 shrink-0 text-stone-400" />
              ) : (
                <Table2 size={15} className="mt-0.5 shrink-0 text-stone-400" />
              )
            ) : isJournalNode(targetNode) ? (
              <Calendar size={15} className="mt-0.5 shrink-0 text-stone-400" />
            ) : (
              <FileText size={15} className="mt-0.5 shrink-0 text-stone-400" />
            );
            return (
              <button
                key={`${res.root.id}-${res.node.id}-${idx}`}
                type="button"
                onClick={() => {
                  if (res.kind === 'node' && res.node.viewConfig) {
                    openPageById(res.node.id);
                  } else {
                    openPageById(res.root.id, res.kind === 'node' ? res.node.id : undefined);
                  }
                  setSearchOpen(false);
                }}
                className={`flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left ${
                  idx === selectedIdx ? 'bg-stone-100' : 'hover:bg-stone-100'
                }`}
              >
                {icon}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[length:calc(var(--inward-ui-font-size,13px)+1px)] font-medium text-stone-800">
                      <RichInlineContent
                        content={getNodeDisplayTitle(res.root)}
                        stripTodoPrefix={false}
                        inlineOnly={true}
                        interactiveLinks={false}
                      />
                    </span>
                    <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-500">
                      {badge}
                    </span>
                  </div>
                  {res.kind === 'node' && (
                    <p className="mt-0.5 truncate text-[length:var(--inward-ui-font-size-sm,11px)] text-stone-500">
                      <RichInlineContent
                        content={res.snippet}
                        inlineOnly={true}
                        interactiveLinks={false}
                      />
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
