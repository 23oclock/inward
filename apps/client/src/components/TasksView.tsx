import React, { useMemo, useState } from 'react';
import { Calendar, Check, ChevronDown, ChevronRight, Clock, Plus, X } from 'lucide-react';
import {
  type GtdTaskItem,
  type TodoStatus,
  formatJournalDisplayTitle,
  getGtdTasks,
  getSubtaskProgress,
  getTodayDateString,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { BlockNode } from './BlockNode';
import { RichInlineContent } from './RichInlineContent';
import { TaskMetaPopover } from './TaskMetaPopover';

type GtdTab = 'inbox' | 'next' | 'waiting' | 'someday' | 'done' | 'canceled';

const STATUS_BADGE: Record<
  TodoStatus,
  { label: string; className: string }
> = {
  TODO: { label: '收集箱', className: 'bg-stone-100 text-stone-500' },
  DOING: { label: '下一步', className: 'bg-amber-100/90 text-amber-800' },
  WAITING: { label: '等待中', className: 'bg-sky-100/80 text-sky-700' },
  SOMEDAY: { label: '将来也许', className: 'bg-violet-100/80 text-violet-700' },
  DONE: { label: '已完成', className: 'bg-emerald-50 text-emerald-700' },
  CANCELED: { label: '已取消', className: 'bg-stone-100 text-stone-400' },
};

function formatShortDate(dateStr: string, todayStr: string): string {
  if (dateStr === todayStr) return '今天';
  const [, m, d] = dateStr.split('-');
  return `${Number(m)}/${Number(d)}`;
}

interface TasksViewProps {
  isMobile: boolean;
}

export const TasksView: React.FC<TasksViewProps> = ({ isMobile }) => {
  const db = useInwardStore((s) => s.db);
  const toggleTodo = useInwardStore((s) => s.toggleTodo);
  const cycleTaskStatus = useInwardStore((s) => s.cycleTaskStatus);
  const quickAddTask = useInwardStore((s) => s.quickAddTask);
  const openPageById = useInwardStore((s) => s.openPageById);
  const zoomToBlock = useInwardStore((s) => s.zoomToBlock);

  const [tab, setTab] = useState<GtdTab>('next');
  const [draft, setDraft] = useState('');
  const [openMetaBlockId, setOpenMetaBlockId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const toggleExpandChildren = (blockId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  };

  const todayStr = getTodayDateString();
  const buckets = useMemo(() => getGtdTasks(db, todayStr), [db, todayStr]);

  // Inside "下一步": top = today/overdue, bottom = future-scheduled & other DOING tasks (deduplicated)
  const { nextTodayItems, nextLaterItems } = useMemo(() => {
    const todayIds = new Set(buckets.today.map((i) => i.block.id));
    const laterMap = new Map<string, GtdTaskItem>();
    for (const item of [...buckets.scheduled, ...buckets.doing]) {
      if (!todayIds.has(item.block.id) && !laterMap.has(item.block.id)) {
        laterMap.set(item.block.id, item);
      }
    }
    const later = Array.from(laterMap.values()).sort((a, b) => {
      const da = a.block.scheduled || a.block.deadline || '9999-99-99';
      const dbDate = b.block.scheduled || b.block.deadline || '9999-99-99';
      if (da !== dbDate) return da.localeCompare(dbDate);
      return b.block.updatedAt - a.block.updatedAt;
    });
    return {
      nextTodayItems: buckets.today,
      nextLaterItems: later,
    };
  }, [buckets]);

  const tabs: Array<{ id: GtdTab; label: string; count: number }> = [
    { id: 'inbox', label: '收集箱', count: buckets.inbox.length },
    {
      id: 'next',
      label: '下一步',
      count: nextTodayItems.length + nextLaterItems.length,
    },
    { id: 'waiting', label: '等待中', count: buckets.waiting.length },
    { id: 'someday', label: '将来也许', count: buckets.someday.length },
    { id: 'done', label: '已完成', count: buckets.done.length },
    { id: 'canceled', label: '已取消', count: buckets.canceled.length },
  ];

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    quickAddTask(draft, {
      status:
        tab === 'next'
          ? 'DOING'
          : tab === 'waiting'
            ? 'WAITING'
            : tab === 'someday'
              ? 'SOMEDAY'
              : 'TODO',
      scheduled: tab === 'next' ? todayStr : null,
    });
    setDraft('');
  };

  const renderTaskRow = ({ block, page, status, text, isOverdue }: GtdTaskItem) => {
    const pageLabel =
      page.isJournal && page.journalDate
        ? formatJournalDisplayTitle(page.journalDate)
        : page.title;
    const badge = STATUS_BADGE[status];
    const activeChildIds = block.children.filter(
      (cid) => db.blocks[cid] && !db.blocks[cid].deletedAt,
    );
    const hasChildren = activeChildIds.length > 0;
    const progress = hasChildren
      ? getSubtaskProgress(db, block.id)
      : { total: 0, done: 0, noteCount: 0 };
    const isExpanded = expandedIds.has(block.id);
    const isFinished = status === 'DONE' || status === 'CANCELED';

    return (
      <div key={block.id} className="py-2.5">
        <div className="group relative flex items-start gap-2.5">
          <button
            type="button"
            onClick={() => toggleTodo(block.id)}
            className={`inward-todo-btn !mr-0 mt-[5px] !translate-y-0 shrink-0 ${
              status === 'DONE'
                ? 'is-done'
                : status === 'CANCELED'
                  ? 'is-canceled'
                  : ''
            }`}
          >
            {status === 'DONE' ? (
              <Check size={10} strokeWidth={3} />
            ) : status === 'CANCELED' ? (
              <X size={10} strokeWidth={2.5} />
            ) : null}
          </button>

          <div className="min-w-0 flex-1">
            <div className="text-[15px] leading-[24px]">
              {status !== 'TODO' &&
                status !== 'DONE' &&
                status !== 'CANCELED' &&
                tab !== 'next' && (
                <button
                  type="button"
                  title="点击流转任务状态"
                  onClick={() => cycleTaskStatus(block.id)}
                  className={`inward-status-badge ${badge.className}`}
                >
                  {badge.label}
                </button>
              )}

              {block.priority && (
                <span
                  className={`inward-task-meta mr-1.5 font-semibold ${
                    block.priority === 'high'
                      ? 'text-rose-600'
                      : block.priority === 'medium'
                        ? 'text-amber-600'
                        : 'text-stone-400'
                  }`}
                >
                  {block.priority === 'high'
                    ? 'P1'
                    : block.priority === 'medium'
                      ? 'P2'
                      : 'P3'}
                </span>
              )}

              <button
                type="button"
                title="进入该任务节点聚焦视图"
                onClick={() => zoomToBlock(block.id)}
                className={`inline text-left text-[15px] leading-[24px] hover:text-stone-950 ${
                  isFinished
                    ? 'text-stone-400 line-through'
                    : 'text-stone-800'
                }`}
              >
                {text ? (
                  <RichInlineContent
                    content={block.content}
                    stripTodoPrefix={true}
                    inlineOnly={true}
                    interactiveLinks={true}
                  />
                ) : (
                  '（无标题任务）'
                )}
              </button>

              {/* Inline schedule / meta trigger directly after task text (same centerline as BlockNode) */}
              <span className="inward-task-meta relative ml-1.5">
                {block.scheduled || block.deadline ? (
                  <>
                    {block.scheduled && (
                      <span
                        role="button"
                        title="点击修改计划日期、状态与优先级"
                        onClick={() =>
                          setOpenMetaBlockId(
                            openMetaBlockId === block.id ? null : block.id,
                          )
                        }
                        className={`inline-flex h-[18px] cursor-pointer items-center gap-0.5 rounded px-1 hover:bg-stone-200/60 ${
                          isOverdue && block.scheduled < todayStr
                            ? 'font-medium text-rose-600'
                            : 'text-stone-400'
                        }`}
                      >
                        <Calendar size={11} />
                        <span>{formatShortDate(block.scheduled, todayStr)}</span>
                      </span>
                    )}
                    {block.deadline && (
                      <span
                        role="button"
                        title="点击修改截止日期、状态与优先级"
                        onClick={() =>
                          setOpenMetaBlockId(
                            openMetaBlockId === block.id ? null : block.id,
                          )
                        }
                        className={`inline-flex h-[18px] cursor-pointer items-center gap-0.5 rounded px-1 hover:bg-stone-200/60 ${
                          isOverdue && block.deadline < todayStr
                            ? 'font-medium text-rose-600'
                            : 'text-amber-700/80'
                        }`}
                      >
                        <Clock size={11} />
                        <span>{formatShortDate(block.deadline, todayStr)}</span>
                      </span>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    title="设置状态、日期与优先级"
                    onClick={() =>
                      setOpenMetaBlockId(
                        openMetaBlockId === block.id ? null : block.id,
                      )
                    }
                    className={`inline-flex h-[18px] w-[18px] items-center justify-center rounded text-stone-400 transition-opacity hover:bg-stone-200/60 hover:text-stone-700 ${
                      openMetaBlockId === block.id || isMobile
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <Calendar size={12} />
                  </button>
                )}

                {openMetaBlockId === block.id && (
                  <TaskMetaPopover
                    blockId={block.id}
                    align="left"
                    onClose={() => setOpenMetaBlockId(null)}
                  />
                )}
              </span>
            </div>

            <div className="mt-0.5 flex items-center gap-2.5 text-[11px] text-stone-400">
              <button
                type="button"
                onClick={() => openPageById(page.id, block.id)}
                className="truncate hover:text-stone-700"
              >
                <RichInlineContent
                  content={pageLabel}
                  stripTodoPrefix={false}
                  inlineOnly={true}
                  interactiveLinks={false}
                />
              </button>

              {hasChildren && (
                <button
                  type="button"
                  onClick={() => toggleExpandChildren(block.id)}
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                >
                  {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  <span>
                    {progress.total > 0
                      ? `${progress.done}/${progress.total}`
                      : `${activeChildIds.length} 条备注`}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Inline expandable child blocks (subtasks & notes) */}
        {hasChildren && isExpanded && (
          <div className="mt-1.5 ml-[7px] border-l border-stone-200/80 pl-5">
            {activeChildIds.map((cid) => (
              <BlockNode key={cid} blockId={cid} isMobile={isMobile} />
            ))}
          </div>
        )}
      </div>
    );
  };

  const singleBucketItems: GtdTaskItem[] =
    tab === 'inbox'
      ? buckets.inbox
      : tab === 'waiting'
        ? buckets.waiting
        : tab === 'someday'
          ? buckets.someday
          : tab === 'done'
            ? buckets.done
            : tab === 'canceled'
              ? buckets.canceled
              : [];

  return (
    <div
      className={`mx-auto flex min-h-full w-full max-w-3xl flex-col ${
        isMobile ? 'px-4 pt-2 pb-16' : 'px-12 pt-6 pb-6'
      }`}
    >
      <h1
        className={`mb-4 font-semibold tracking-tight text-stone-900 ${
          isMobile ? 'text-[22px]' : 'text-[26px]'
        }`}
      >
        任务
      </h1>

      {/* GTD Filter Tabs */}
      <div className="mb-4 flex items-center gap-1 overflow-x-auto border-b border-stone-200/70 pb-2 [scrollbar-width:none]">
        {tabs.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-[13px] transition-colors ${
                active
                  ? 'bg-stone-200/75 font-medium text-stone-900'
                  : 'text-stone-500 hover:bg-stone-100 hover:text-stone-800'
              }`}
            >
              <span>{t.label}</span>
              {t.count > 0 && (
                <span
                  className={`text-[11px] ${
                    active ? 'text-stone-700' : 'text-stone-400'
                  }`}
                >
                  {t.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Task List */}
      <div className="flex-1 pb-6">
        {tab === 'next' ? (
          nextTodayItems.length === 0 && nextLaterItems.length === 0 ? (
            <div className="py-16 text-center text-xs text-stone-400">
              暂无今日或后续行动，保持专注。
            </div>
          ) : (
            <div>
              {nextTodayItems.length > 0 && (
                <div>
                  <div className="mb-1 text-[11px] font-medium text-amber-700/90">
                    今日
                  </div>
                  <div className="divide-y divide-stone-200/60">
                    {nextTodayItems.map(renderTaskRow)}
                  </div>
                </div>
              )}

              {nextTodayItems.length > 0 && nextLaterItems.length > 0 && (
                <div className="my-4 flex items-center gap-3">
                  <div className="h-px flex-1 bg-stone-200/90" />
                  <span className="text-[11px] text-stone-400">后续</span>
                  <div className="h-px flex-1 bg-stone-200/90" />
                </div>
              )}

              {nextLaterItems.length > 0 && (
                <div>
                  {nextTodayItems.length === 0 && (
                    <div className="mb-1 text-[11px] font-medium text-stone-400">
                      后续
                    </div>
                  )}
                  <div className="divide-y divide-stone-200/60">
                    {nextLaterItems.map(renderTaskRow)}
                  </div>
                </div>
              )}
            </div>
          )
        ) : singleBucketItems.length === 0 ? (
          <div className="py-16 text-center text-xs text-stone-400">
            {tab === 'inbox'
              ? '收集箱已清空。'
              : tab === 'someday'
                ? '暂无「将来也许」的孵化想法。'
                : tab === 'canceled'
                  ? '暂无已取消的任务。'
                  : '暂无相关任务。'}
          </div>
        ) : (
          <div className="divide-y divide-stone-200/60">
            {singleBucketItems.map(renderTaskRow)}
          </div>
        )}
      </div>

      {/* Bottom Quick GTD Capture Bar */}
      {tab !== 'done' && tab !== 'canceled' && (
        <div
          className={`sticky z-20 bg-[#fbfaf8]/95 pt-2 backdrop-blur ${
            isMobile ? 'bottom-14 pb-2' : 'bottom-0 pb-2'
          }`}
        >
          <form
            onSubmit={handleQuickAdd}
            className="flex items-center gap-2 rounded-lg border border-stone-200/90 bg-white px-3 py-2.5 shadow-xs focus-within:border-stone-400"
          >
            <Plus size={16} className="shrink-0 text-stone-400" />
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={
                tab === 'next'
                  ? '添加今日下一步行动，回车即建...'
                  : tab === 'waiting'
                    ? '添加等待反馈的事项...'
                    : tab === 'someday'
                      ? '记录「将来也许」的想法，回车即存...'
                      : '快速收集想法到收集箱，回车即建...'
              }
              className="flex-1 bg-transparent text-[14px] text-stone-800 outline-none placeholder:text-stone-400"
            />
            {draft.trim() && (
              <button
                type="submit"
                className="rounded-md bg-stone-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-stone-700"
              >
                添加
              </button>
            )}
          </form>
        </div>
      )}
    </div>
  );
};
