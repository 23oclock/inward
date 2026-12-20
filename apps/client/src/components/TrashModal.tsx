import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, CircleDot, FileText, RotateCcw, Trash2, X } from 'lucide-react';
import { getNodeDisplayTitle, getTrashItems } from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { RichInlineContent } from './RichInlineContent';

function formatDeletedTime(ts: number): string {
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  return new Date(ts).toLocaleDateString();
}

export const TrashModal: React.FC = () => {
  const db = useInwardStore((s) => s.db);
  const trashOpen = useInwardStore((s) => s.trashOpen);
  const setTrashOpen = useInwardStore((s) => s.setTrashOpen);
  const restoreTrashedNode = useInwardStore((s) => s.restoreTrashedNode);
  const purgeTrashedNode = useInwardStore((s) => s.purgeTrashedNode);
  const emptyAllTrash = useInwardStore((s) => s.emptyAllTrash);

  const trash = useMemo(() => (trashOpen ? getTrashItems(db) : null), [db, trashOpen]);
  const [tab, setTab] = useState<'roots' | 'children'>('roots');

  useEffect(() => {
    if (!trashOpen || !trash) return;
    if (tab === 'roots' && trash.roots.length === 0 && trash.children.length > 0) {
      setTab('children');
    } else if (tab === 'children' && trash.children.length === 0 && trash.roots.length > 0) {
      setTab('roots');
    }
  }, [trashOpen, trash, tab]);

  useEffect(() => {
    if (!trashOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setTrashOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [trashOpen, setTrashOpen]);

  if (!trashOpen || !trash) return null;

  const tabClass = (active: boolean) =>
    `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      active
        ? 'bg-stone-200/80 text-stone-900'
        : 'text-stone-500 hover:bg-stone-100 hover:text-stone-800'
    }`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 px-4 backdrop-blur-[2px]"
      onClick={() => setTrashOpen(false)}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3">
          <div className="flex items-center gap-2">
            <Trash2 size={16} className="text-stone-500" />
            <h2 className="text-[15px] font-semibold text-stone-900">回收站</h2>
            {trash.totalCount > 0 && (
              <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-500">
                {trash.totalCount}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {trash.totalCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (
                    window.confirm(
                      `确定要彻底清空回收站中的 ${trash.totalCount} 项内容吗？此操作无法通过回收站恢复。`,
                    )
                  ) {
                    emptyAllTrash();
                  }
                }}
                className="rounded-lg px-2.5 py-1 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-50"
              >
                清空回收站
              </button>
            )}
            <button
              type="button"
              onClick={() => setTrashOpen(false)}
              className="rounded-lg p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 border-b border-stone-100 px-5 py-2">
          <button
            type="button"
            onClick={() => setTab('roots')}
            className={tabClass(tab === 'roots')}
          >
            页面 ({trash.roots.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('children')}
            className={tabClass(tab === 'children')}
          >
            节点 ({trash.children.length})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-3">
          {trash.totalCount === 0 ? (
            <div className="flex flex-col items-center justify-center py-14 text-center">
              <Trash2 size={28} className="mb-2.5 text-stone-300" />
              <div className="text-sm font-medium text-stone-600">回收站是空的</div>
              <p className="mt-1 text-xs text-stone-400">
                删除的页面、历史日记和节点会暂存在这里，可随时恢复
              </p>
            </div>
          ) : tab === 'roots' ? (
            trash.roots.length === 0 ? (
              <div className="py-12 text-center text-xs text-stone-400">暂无已删除的页面</div>
            ) : (
              <div className="divide-y divide-stone-100">
                {trash.roots.map((item) => {
                  const displayTitle = getNodeDisplayTitle(item.node);
                  return (
                    <div
                      key={item.node.id}
                      className="flex items-center justify-between gap-3 py-3"
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        {item.node.isJournal ? (
                          <Calendar size={15} className="mt-0.5 shrink-0 text-stone-400" />
                        ) : (
                          <FileText size={15} className="mt-0.5 shrink-0 text-stone-400" />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-stone-800">
                              <RichInlineContent
                                content={displayTitle}
                                stripTodoPrefix={false}
                                inlineOnly={true}
                                interactiveLinks={false}
                              />
                            </span>
                            {item.node.isJournal && (
                              <span className="shrink-0 rounded bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-500">
                                日记
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-xs text-stone-400">
                            {item.descendantCount > 0 ? `含 ${item.descendantCount} 条内容 · ` : ''}
                            删除于 {formatDeletedTime(item.deletedAt)}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => restoreTrashedNode(item.node.id)}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                        >
                          <RotateCcw size={13} />
                          恢复
                        </button>
                        <button
                          type="button"
                          title="彻底删除"
                          onClick={() => {
                            if (
                              window.confirm(
                                `确定彻底删除页面「${displayTitle}」吗？删除后将无法恢复。`,
                              )
                            ) {
                              purgeTrashedNode(item.node.id);
                            }
                          }}
                          className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : trash.children.length === 0 ? (
            <div className="py-12 text-center text-xs text-stone-400">暂无已删除的节点</div>
          ) : (
            <div className="divide-y divide-stone-100">
              {trash.children.map((item) => {
                const ownerTitle = item.ownerRoot ? getNodeDisplayTitle(item.ownerRoot) : '';
                return (
                  <div
                    key={item.node.id}
                    className="flex items-start justify-between gap-3 py-3"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <CircleDot size={14} className="mt-1 shrink-0 text-stone-400" />
                      <div className="min-w-0">
                        <div className="line-clamp-2 text-sm text-stone-800">
                          {item.node.content.trim() ? (
                            <RichInlineContent
                              content={item.node.content}
                              inlineOnly={true}
                              interactiveLinks={false}
                            />
                          ) : (
                            <span className="text-stone-400">（空父节点）</span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-stone-400">
                          {ownerTitle && <span className="truncate">来自「{ownerTitle}」</span>}
                          {item.descendantCount > 0 && (
                            <span>含 {item.descendantCount} 个子节点</span>
                          )}
                          <span>删除于 {formatDeletedTime(item.deletedAt)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => restoreTrashedNode(item.node.id)}
                        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                      >
                        <RotateCcw size={13} />
                        恢复
                      </button>
                      <button
                        type="button"
                        title="彻底删除"
                        onClick={() => {
                          if (window.confirm('确定彻底删除此节点及其子节点吗？删除后将无法恢复。')) {
                            purgeTrashedNode(item.node.id);
                          }
                        }}
                        className="rounded-lg p-1.5 text-stone-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
