import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clock,
  FileText,
  Hash,
  Minus,
  Trash2,
  X,
} from 'lucide-react';
import {
  type DatabaseView,
  type FieldDescriptor,
  type TableGroup,
  type TableRow,
  DEFAULT_TASKS_VIEW_ID,
  PRIORITY_LABELS,
  STATUS_LABELS,
  extractTimePart,
  formatDateTimeShort,
  getDirectParentTagNodes,
  getFieldDescriptor,
  getNodeDisplayTitle,
  getNodeTimeBounds,
  getTodayDateString,
  isScheduleOverdue,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { clientKernel, useSlotContributions } from '../kernel/clientKernel';
import {
  buildTableGroupScopeKey,
  getCurrentUiZoom,
  loadCollapsedTableGroups,
  saveCollapsedTableGroups,
} from '../utils/uiPrefs';
import { BlockNode } from './BlockNode';
import { PluginErrorBoundary } from './PluginErrorBoundary';
import { PropertyCell } from './PropertyCell';
import { RichInlineContent } from './RichInlineContent';
import { TaskMetaPopover } from './TaskMetaPopover';
import { TaskTimerBadge } from './TaskTimerBadge';

export const TASK_STATUS_STYLE: Record<string, string> = {
  TODO: 'bg-stone-100 text-stone-600',
  DOING: 'bg-amber-100/90 text-amber-800',
  WAITING: 'bg-sky-100/80 text-sky-700',
  SOMEDAY: 'bg-violet-100/80 text-violet-700',
  DONE: 'bg-emerald-50 text-emerald-700',
  CANCELED: 'bg-stone-100 text-stone-400',
};

function formatShortDate(dateStr: string, todayStr: string): string {
  const datePart = dateStr.slice(0, 10);
  const timePart = dateStr.length > 10 ? dateStr.slice(11) : '';
  const base =
    datePart === todayStr
      ? '今天'
      : (() => {
          const [, m, d] = datePart.split('-');
          return `${Number(m)}/${Number(d)}`;
        })();
  return timePart ? `${base} ${timePart}` : base;
}

function getDefaultColumnWidth(
  col: FieldDescriptor,
  isFirst: boolean,
  isMobile: boolean,
): number {
  if (isFirst || col.field === '$title') return isMobile ? 200 : 280;
  if (col.field === '$tags') return isMobile ? 104 : 132;
  if (col.field === '$scheduled') return isMobile ? 104 : 120;
  if (col.field === '$duration') return isMobile ? 76 : 92;
  if (col.field === '$startedAt' || col.field === '$endedAt') return isMobile ? 108 : 124;
  if (
    col.field === '$backlinks' ||
    col.field === '$children' ||
    col.type === 'number' ||
    col.type === 'checkbox'
  ) {
    return isMobile ? 56 : 68;
  }
  if (
    col.field === '$status' ||
    col.field === '$priority' ||
    col.field === '$deadline'
  ) {
    return isMobile ? 76 : 94;
  }
  if (col.field === '$updatedAt' || col.field === '$createdAt') return isMobile ? 88 : 104;
  return isMobile ? 104 : 124;
}

function getMinColumnWidth(col: FieldDescriptor, isFirst: boolean): number {
  if (isFirst || col.field === '$title') return 120;
  if (
    col.field === '$backlinks' ||
    col.field === '$children' ||
    col.type === 'number' ||
    col.type === 'checkbox'
  ) {
    return 52;
  }
  return 68;
}

interface DataTableViewProps {
  view: DatabaseView;
  groups: TableGroup[];
  isMobile: boolean;
  emptyMessage?: string;
  onDeleteRow?: (row: TableRow) => void;
  onToggleSort?: (field: string) => void;
  onResizeColumn?: (field: string, width: number | undefined) => void;
  onClearFilters?: () => void;
}

export const DataTableView: React.FC<DataTableViewProps> = ({
  view,
  groups,
  isMobile,
  emptyMessage = '暂无匹配数据',
  onDeleteRow,
  onToggleSort,
  onResizeColumn,
  onClearFilters,
}) => {
  const db = useInwardStore((s) => s.db);
  const openPageById = useInwardStore((s) => s.openPageById);
  const openPageByTitle = useInwardStore((s) => s.openPageByTitle);
  const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
  const setNodeProp = useInwardStore((s) => s.setNodeProp);
  const toggleTodo = useInwardStore((s) => s.toggleTodo);
  const toggleTaskTimer = useInwardStore((s) => s.toggleTaskTimer);
  const batchAddTagToNodes = useInwardStore((s) => s.batchAddTagToNodes);
  const batchDeleteNodes = useInwardStore((s) => s.batchDeleteNodes);

  const groupCollapseScopeKey = buildTableGroupScopeKey(view.id, view.groupBy ?? null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() =>
    loadCollapsedTableGroups(groupCollapseScopeKey),
  );

  useEffect(() => {
    setCollapsedGroups(loadCollapsedTableGroups(groupCollapseScopeKey));
  }, [groupCollapseScopeKey]);
  const [expandedRowIds, setExpandedRowIds] = useState<Set<string>>(() => new Set());
  const [resizingWidths, setResizingWidths] = useState<Record<string, number>>({});
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(() => new Set());
  const [lastCheckedRowId, setLastCheckedRowId] = useState<string | null>(null);
  const viewRenderers = useSlotContributions('view.renderer');
  const [mobileSelectMode, setMobileSelectMode] = useState(false);
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [batchTagDraft, setBatchTagDraft] = useState('');
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const batchBarRef = useRef<HTMLDivElement | null>(null);
  const [openMetaCell, setOpenMetaCell] = useState<{
    key: string;
    rect: { top: number; bottom: number; left: number; right: number };
  } | null>(null);

  const todayStr = getTodayDateString();

  const allRowIds = useMemo(() => {
    const ids: string[] = [];
    for (const grp of groups) {
      for (const r of grp.rows) ids.push(r.node.id);
    }
    return ids;
  }, [groups]);

  const effectiveSelectedIds = useMemo(
    () => allRowIds.filter((id) => selectedRowIds.has(id)),
    [allRowIds, selectedRowIds],
  );
  const effectiveSelectedSet = useMemo(
    () => new Set(effectiveSelectedIds),
    [effectiveSelectedIds],
  );
  const selectedCount = effectiveSelectedIds.length;
  const touchedGroups = useMemo(
    () => groups.filter((g) => g.rows.some((r) => effectiveSelectedSet.has(r.node.id))),
    [groups, effectiveSelectedSet],
  );
  const activeScopeRowIds = useMemo(
    () =>
      touchedGroups.length > 0
        ? touchedGroups.flatMap((g) => g.rows.map((r) => r.node.id))
        : allRowIds,
    [touchedGroups, allRowIds],
  );
  const scopeAllSelected =
    activeScopeRowIds.length > 0 &&
    activeScopeRowIds.every((id) => effectiveSelectedSet.has(id));

  const toggleRowSelection = (rowId: string, shiftKey: boolean) => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      const willSelect = !next.has(rowId);
      if (shiftKey && lastCheckedRowId) {
        const aIdx = allRowIds.indexOf(lastCheckedRowId);
        const bIdx = allRowIds.indexOf(rowId);
        if (aIdx >= 0 && bIdx >= 0) {
          const start = Math.min(aIdx, bIdx);
          const end = Math.max(aIdx, bIdx);
          for (let i = start; i <= end; i++) {
            if (willSelect) next.add(allRowIds[i]);
            else next.delete(allRowIds[i]);
          }
          return next;
        }
      }
      if (willSelect) next.add(rowId);
      else next.delete(rowId);
      return next;
    });
    setLastCheckedRowId(rowId);
  };

  const toggleSelectGroupRows = (groupRowIds: string[]) => {
    if (groupRowIds.length === 0) return;
    const grpAll = groupRowIds.every((id) => effectiveSelectedSet.has(id));
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (grpAll) {
        for (const id of groupRowIds) next.delete(id);
      } else {
        for (const id of groupRowIds) next.add(id);
      }
      if (next.size === 0) setBatchTagOpen(false);
      return next;
    });
  };

  const selectAllInActiveScope = () => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      for (const id of activeScopeRowIds) next.add(id);
      return next;
    });
  };

  const invertSelectionInActiveScope = () => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      for (const id of activeScopeRowIds) {
        if (effectiveSelectedSet.has(id)) next.delete(id);
        else next.add(id);
      }
      if (next.size === 0) setBatchTagOpen(false);
      return next;
    });
  };

  const clearRowSelection = () => {
    setSelectedRowIds(new Set());
    setLastCheckedRowId(null);
    setMobileSelectMode(false);
    setBatchTagOpen(false);
    setBatchTagDraft('');
  };

  useEffect(() => {
    if (selectedCount === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        clearRowSelection();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (tableContainerRef.current?.contains(target)) return;
      if (batchBarRef.current?.contains(target)) return;
      clearRowSelection();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [selectedCount]);

  const handleBatchAddTag = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = batchTagDraft.trim().replace(/^#+/, '');
    if (!clean || effectiveSelectedIds.length === 0) return;
    batchAddTagToNodes(effectiveSelectedIds, clean);
    setBatchTagDraft('');
    setBatchTagOpen(false);
  };

  const handleBatchDelete = () => {
    if (effectiveSelectedIds.length === 0) return;
    batchDeleteNodes(effectiveSelectedIds);
    clearRowSelection();
  };

  const renderBatchActionBar = () => {
    if (selectedCount === 0 || typeof document === 'undefined') return null;
    return createPortal(
      <div
        ref={batchBarRef}
        data-no-marquee="true"
        data-block-interactive="true"
        className="fixed bottom-16 left-1/2 z-40 flex max-w-[92vw] -translate-x-1/2 flex-wrap items-center gap-3 rounded-full border border-stone-200/90 bg-white/95 px-3.5 py-1.5 text-xs shadow-lg backdrop-blur-sm sm:bottom-5"
      >
        <div className="flex items-center gap-2.5">
          <span className="font-medium text-stone-900">已选 {selectedCount} 项</span>
          <span className="h-3 w-px bg-stone-200" />
          {!scopeAllSelected && (
            <button
              type="button"
              onClick={selectAllInActiveScope}
              className="text-stone-600 transition-colors hover:text-stone-950"
            >
              全选
            </button>
          )}
          <button
            type="button"
            onClick={invertSelectionInActiveScope}
            className="text-stone-600 transition-colors hover:text-stone-950"
          >
            反选
          </button>
          <button
            type="button"
            onClick={clearRowSelection}
            className="text-stone-400 transition-colors hover:text-stone-700"
          >
            取消
          </button>
        </div>

        <span className="h-3 w-px bg-stone-200" />

        <div className="flex items-center gap-1.5">
          {batchTagOpen ? (
            <form onSubmit={handleBatchAddTag} className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                value={batchTagDraft}
                onChange={(e) => setBatchTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setBatchTagOpen(false);
                    setBatchTagDraft('');
                  }
                }}
                placeholder="输入标签名..."
                className="w-24 rounded-full border border-amber-400 bg-white px-2 py-0.5 text-[11.5px] text-stone-800 outline-none"
              />
              <button
                type="submit"
                className="rounded-full bg-stone-900 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-stone-700"
              >
                确定
              </button>
              <button
                type="button"
                onClick={() => {
                  setBatchTagOpen(false);
                  setBatchTagDraft('');
                }}
                className="rounded-full p-0.5 text-stone-400 hover:text-stone-700"
              >
                <X size={12} />
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setBatchTagOpen(true)}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-stone-600 transition-colors hover:bg-stone-100 hover:text-stone-900"
            >
              <Hash size={11} />
              <span>加标签</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleBatchDelete}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-rose-600 transition-colors hover:bg-rose-50"
          >
            <Trash2 size={11} />
            <span>删除</span>
          </button>
        </div>
      </div>,
      document.body,
    );
  };

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      saveCollapsedTableGroups(groupCollapseScopeKey, next);
      return next;
    });
  };

  const toggleExpandRow = (nodeId: string) => {
    setExpandedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const toggleCellMeta = (cellKey: string, e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    if (openMetaCell?.key === cellKey) {
      setOpenMetaCell(null);
    } else {
      const r = e.currentTarget.getBoundingClientRect();
      setOpenMetaCell({
        key: cellKey,
        rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
      });
    }
  };

  const visibleColumns = view.columns
    .filter((c) => c.visible)
    .map((c) => getFieldDescriptor(db, c.field))
    .filter((d): d is NonNullable<typeof d> => Boolean(d));

  // Ensure $title is always the leading column
  const columns = visibleColumns.some((c) => c.field === '$title')
    ? [
        visibleColumns.find((c) => c.field === '$title')!,
        ...visibleColumns.filter((c) => c.field !== '$title'),
      ]
    : [getFieldDescriptor(db, '$title')!, ...visibleColumns];

  const totalRows = groups.reduce((acc, g) => acc + g.rows.length, 0);
  const useCompactList = view.layout === 'list';
  const showCheckboxCol = !isMobile || mobileSelectMode || selectedCount > 0;
  const showRowDeleteCol = Boolean(onDeleteRow) && !isMobile;

  const openRowTarget = (row: TableRow) => {
    if (row.isRoot) {
      openPageById(row.node.id);
    } else {
      zoomToBlock(row.node.id);
    }
  };

  const renderExpandedSubtree = (row: TableRow) => {
    if (row.isRoot || !expandedRowIds.has(row.node.id)) return null;
    const activeChildIds = row.node.children.filter(
      (cid) => db.nodes[cid] && !db.nodes[cid].deletedAt,
    );
    if (activeChildIds.length === 0) return null;
    return (
      <div className="inward-no-margin-tags ml-[10px] border-l border-stone-200/80 pl-5">
        {activeChildIds.map((cid) => (
          <BlockNode key={cid} blockId={cid} isMobile={isMobile} />
        ))}
      </div>
    );
  };

  const renderCell = (row: TableRow, field: string) => {
    if (field === '$title') {
      const isTask = Boolean(row.status);
      const isFinished = row.status === 'DONE' || row.status === 'CANCELED';
      const activeChildIds = !row.isRoot
        ? row.node.children.filter((cid) => db.nodes[cid] && !db.nodes[cid].deletedAt)
        : [];
      const hasExpandableChildren = activeChildIds.length > 0;
      const isExpanded = expandedRowIds.has(row.node.id);

      return (
        <div
          className={`flex min-w-0 gap-2 ${
            useCompactList ? 'items-start' : 'items-center'
          }`}
        >
          {isTask ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleTodo(row.node.id);
              }}
              className={`inward-todo-btn !mr-0 ${
                useCompactList ? 'mt-[4px]' : '!h-[14px] !w-[14px]'
              } !translate-y-0 shrink-0 ${
                row.status === 'DONE'
                  ? 'is-done'
                  : row.status === 'CANCELED'
                    ? 'is-canceled'
                    : ''
              }`}
            >
              {row.status === 'DONE' ? (
                <Check size={10} strokeWidth={3} />
              ) : row.status === 'CANCELED' ? (
                <X size={10} strokeWidth={2.5} />
              ) : null}
            </button>
          ) : row.isRoot ? (
            <FileText
              size={13}
              className={`${useCompactList ? 'mt-[4px]' : ''} shrink-0 text-stone-400`}
            />
          ) : (
            <CircleDot
              size={12}
              className={`${useCompactList ? 'mt-[5px]' : ''} shrink-0 text-amber-600/80`}
            />
          )}

          <div
            className={
              useCompactList
                ? 'min-w-0 flex-1'
                : 'flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden'
            }
          >
            <button
              type="button"
              title={row.displayTitle || undefined}
              onClick={() => openRowTarget(row)}
              className={`${
                useCompactList
                  ? 'inline max-w-full text-[14px] leading-[22px]'
                  : (isTask ? row.node.content : row.displayTitle).includes('$')
                    ? 'block min-w-0 flex-1 overflow-hidden whitespace-nowrap text-[13.5px] leading-[20px] [mask-image:linear-gradient(to_right,black_calc(100%-18px),transparent)]'
                    : 'block min-w-0 flex-1 truncate whitespace-nowrap text-[13.5px] leading-[20px]'
              } text-left hover:text-stone-950 ${
                isFinished
                  ? 'text-stone-400 line-through'
                  : 'font-medium text-stone-800'
              }`}
            >
              <RichInlineContent
                content={isTask ? row.node.content : row.displayTitle || '（空节点）'}
                stripTodoPrefix={isTask}
                hideInlineTags={
                  !row.isRoot &&
                  row.displayTitle.replace(/(^|\s)#[^\s#]+/g, '').trim().length > 0
                }
                inlineOnly={true}
                interactiveLinks={false}
              />
            </button>

            {hasExpandableChildren && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpandRow(row.node.id);
                }}
                className={`${
                  useCompactList ? 'ml-1.5' : 'shrink-0'
                } inline-flex items-center gap-0.5 rounded px-1 py-0.5 align-middle text-[11px] whitespace-nowrap text-stone-400 hover:bg-stone-200/60 hover:text-stone-700`}
              >
                {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span>
                  {row.progress.total > 0
                    ? `${row.progress.done}/${row.progress.total}`
                    : `${activeChildIds.length}`}
                </span>
              </button>
            )}
          </div>
        </div>
      );
    }

    if (field === '$tags') {
      const directParents = getDirectParentTagNodes(db, row.node.id);
      const parentLabelSet = new Set<string>();
      for (const p of directParents) {
        if (p.content) parentLabelSet.add(p.content.toLowerCase());
        if (p.systemTag) parentLabelSet.add(p.systemTag.toLowerCase());
      }
      const isTaskRow = row.status !== null;
      const userTags = row.tags.filter((t) => {
        const lower = t.toLowerCase();
        if (parentLabelSet.has(lower)) return false;
        if (isTaskRow && lower === '任务') return false;
        return true;
      });
      if (!isTaskRow && directParents.length === 0 && userTags.length === 0) {
        return <span className="text-xs text-stone-300">—</span>;
      }
      const usedSlots = directParents.length + (isTaskRow ? 1 : 0);
      const remainingSlots = Math.max(0, 4 - usedSlots);
      return (
        <div
          className={`flex gap-2 ${
            useCompactList ? 'flex-wrap' : 'flex-nowrap items-center overflow-hidden'
          }`}
        >
          {isTaskRow && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openPageById(DEFAULT_TASKS_VIEW_ID);
              }}
              className="shrink-0 whitespace-nowrap text-xs text-amber-800/80 transition-colors hover:text-amber-950"
            >
              <span className="opacity-55">#</span>任务
            </button>
          )}
          {directParents.slice(0, 4).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openPageById(p.id);
              }}
              className="shrink-0 whitespace-nowrap text-xs text-stone-500 transition-colors hover:text-stone-800"
            >
              <span className="opacity-55">#</span>
              {p.content || p.systemTag}
            </button>
          ))}
          {userTags.slice(0, remainingSlots).map((t) => (
            <button
              key={t}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openPageByTitle(t);
              }}
              className="shrink-0 whitespace-nowrap text-xs text-amber-800/80 transition-colors hover:text-amber-950"
            >
              <span className="opacity-55">#</span>
              {t}
            </button>
          ))}
        </div>
      );
    }

    if (field === '$root') {
      if (row.isRoot) return <span className="text-xs text-stone-300">—</span>;
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openPageById(row.root.id, row.node.id);
          }}
          className="max-w-[140px] truncate text-xs text-stone-500 hover:text-stone-900"
        >
          <RichInlineContent
            content={getNodeDisplayTitle(row.root)}
            stripTodoPrefix={false}
            inlineOnly={true}
            interactiveLinks={false}
          />
        </button>
      );
    }

    if (field === '$status') {
      if (row.isRoot) return <span className="text-xs text-stone-300">—</span>;
      const cellKey = `${row.node.id}:$status`;
      const isOpen = openMetaCell?.key === cellKey;
      return (
        <div className="relative inline-block">
          <button
            type="button"
            title="点击修改状态与排期"
            onClick={(e) => toggleCellMeta(cellKey, e)}
            className={`inline-flex whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium transition-opacity hover:opacity-80 ${
              row.status
                ? TASK_STATUS_STYLE[row.status] ?? 'bg-stone-100 text-stone-500'
                : 'text-stone-300 hover:bg-stone-200/50'
            }`}
          >
            {row.status ? STATUS_LABELS[row.status] : '—'}
          </button>
          {isOpen && (
            <TaskMetaPopover
              blockId={row.node.id}
              anchorRect={openMetaCell.rect}
              onClose={() => setOpenMetaCell(null)}
            />
          )}
        </div>
      );
    }

    if (field === '$priority') {
      if (row.isRoot) return <span className="text-xs text-stone-300">—</span>;
      const cellKey = `${row.node.id}:$priority`;
      const isOpen = openMetaCell?.key === cellKey;
      return (
        <div className="relative inline-block">
          <button
            type="button"
            title="点击修改优先级"
            onClick={(e) => toggleCellMeta(cellKey, e)}
            className={`whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium hover:bg-stone-200/60 ${
              row.node.priority === 'high'
                ? 'text-rose-600'
                : row.node.priority === 'medium'
                  ? 'text-amber-600'
                  : row.node.priority === 'low'
                    ? 'text-stone-500'
                    : 'text-stone-300'
            }`}
          >
            {row.node.priority ? PRIORITY_LABELS[row.node.priority] : '—'}
          </button>
          {isOpen && (
            <TaskMetaPopover
              blockId={row.node.id}
              anchorRect={openMetaCell.rect}
              onClose={() => setOpenMetaCell(null)}
            />
          )}
        </div>
      );
    }

    if (field === '$scheduled' || field === '$deadline') {
      if (row.isRoot) return <span className="text-xs text-stone-300">—</span>;
      const d = field === '$scheduled' ? row.node.scheduled : row.node.deadline;
      const isDateOverdue = Boolean(row.isOverdue && d && isScheduleOverdue(d));
      const hasReminder =
        field === '$scheduled' &&
        typeof row.node.reminderOffset === 'number' &&
        Boolean(extractTimePart(row.node.scheduled));
      const cellKey = `${row.node.id}:${field}`;
      const isOpen = openMetaCell?.key === cellKey;
      return (
        <div className="relative inline-block">
          <button
            type="button"
            title="点击修改日期"
            onClick={(e) => toggleCellMeta(cellKey, e)}
            className={`inline-flex whitespace-nowrap items-center gap-1 rounded px-1.5 py-0.5 text-xs hover:bg-stone-200/60 ${
              d
                ? isDateOverdue
                  ? 'font-medium text-rose-600'
                  : field === '$deadline'
                    ? 'text-amber-700/80'
                    : 'text-stone-600'
                : 'text-stone-300'
            }`}
          >
            {d ? (
              <>
                {field === '$deadline' ? <Clock size={11} /> : <Calendar size={11} />}
                <span>{formatShortDate(d, todayStr)}</span>
                {hasReminder && <Bell size={10} className="text-amber-600" />}
              </>
            ) : (
              <span>—</span>
            )}
          </button>
          {isOpen && (
            <TaskMetaPopover
              blockId={row.node.id}
              anchorRect={openMetaCell.rect}
              onClose={() => setOpenMetaCell(null)}
            />
          )}
        </div>
      );
    }

    if (field === '$duration') {
      if (row.isRoot) return <span className="text-xs text-stone-300">—</span>;
      const canStart = Boolean(row.status && row.status !== 'DONE' && row.status !== 'CANCELED');
      const hasDuration =
        (typeof row.node.timerStartedAt === 'number' && row.node.timerStartedAt > 0) ||
        (row.node.trackedMs ?? 0) >= 1000;
      if (!hasDuration && !canStart) {
        return <span className="text-xs text-stone-300">—</span>;
      }
      if (!hasDuration && canStart) {
        return (
          <div className="inline-flex items-center">
            <TaskTimerBadge
              trackedMs={row.node.trackedMs}
              timerStartedAt={row.node.timerStartedAt}
              canStart={canStart}
              showIdlePlay={true}
              onToggle={() => toggleTaskTimer(row.node.id)}
            />
          </div>
        );
      }
      return (
        <TaskTimerBadge
          trackedMs={row.node.trackedMs}
          timerStartedAt={row.node.timerStartedAt}
          canStart={canStart}
          onToggle={() => toggleTaskTimer(row.node.id)}
        />
      );
    }

    if (field === '$startedAt' || field === '$endedAt') {
      if (row.isRoot) return <span className="text-xs text-stone-300">—</span>;
      const isRunning =
        typeof row.node.timerStartedAt === 'number' && row.node.timerStartedAt > 0;
      if (field === '$endedAt' && isRunning) {
        return (
          <span className="whitespace-nowrap text-[11px] font-medium text-amber-700">
            进行中
          </span>
        );
      }
      const bounds = getNodeTimeBounds(row.node);
      const ts = field === '$startedAt' ? bounds.startedAt : bounds.endedAt;
      if (ts === null) return <span className="text-xs text-stone-300">—</span>;
      return (
        <span className="whitespace-nowrap font-mono text-[11px] tabular-nums text-stone-500">
          {formatDateTimeShort(ts, undefined, true)}
        </span>
      );
    }

    if (field === '$backlinks') {
      return (
        <span className={`text-xs ${row.backlinksCount > 0 ? 'text-stone-600' : 'text-stone-300'}`}>
          {row.backlinksCount > 0 ? row.backlinksCount : '—'}
        </span>
      );
    }

    if (field === '$children') {
      return (
        <span className={`text-xs ${row.childCount > 0 ? 'text-stone-600' : 'text-stone-300'}`}>
          {row.childCount > 0 ? row.childCount : '—'}
        </span>
      );
    }

    if (field === '$updatedAt' || field === '$createdAt') {
      const ts = field === '$updatedAt' ? row.node.updatedAt : row.node.createdAt;
      return (
        <span className="whitespace-nowrap text-xs text-stone-400">
          {new Date(ts).toLocaleDateString()}
        </span>
      );
    }

    const def = db.propertyDefs[field];
    if (def) {
      return (
        <PropertyCell
          def={def}
          value={row.node.properties?.[field] ?? null}
          node={row.node}
          compact={true}
          onChange={(nextVal) => setNodeProp(row.node.id, field, nextVal)}
        />
      );
    }

    return <span className="text-xs text-stone-300">—</span>;
  };

  const matchedViewRenderer = viewRenderers.find((r) => r.layout === view.layout);
  if (matchedViewRenderer) {
    const viewNode = clientKernel.getNode(view.id) ?? db.nodes[view.id];
    if (viewNode) {
      return (
        <PluginErrorBoundary
          pluginId={matchedViewRenderer.id}
          slotId="view.renderer"
        >
          {matchedViewRenderer.render({
            viewNode,
            config: viewNode.viewConfig ?? {
              layout: view.layout,
              filters: view.filters,
              sorts: view.sorts,
              groupBy: view.groupBy,
              columns: view.columns,
            },
            rows: groups.flatMap((g) => g.rows.map((r) => r.node)),
          })}
        </PluginErrorBoundary>
      );
    }
  }

  // Mobile / Compact List rendering
  if (useCompactList) {
    if (totalRows === 0) {
      return (
        <div className="rounded-xl border border-stone-200/70 bg-white/45 py-10 text-center text-xs text-stone-400">
          <div>{emptyMessage}</div>
          {onClearFilters && (
            <button
              type="button"
              onClick={onClearFilters}
              className="mt-2 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-[11px] text-stone-600 hover:bg-stone-50 hover:text-stone-900"
            >
              清除筛选
            </button>
          )}
        </div>
      );
    }
    const secondaryCols = columns.filter((c) => c.field !== '$title');
    return (
      <div ref={tableContainerRef} className="space-y-3">
        {renderBatchActionBar()}
        {groups.map((grp) => {
          const isCollapsed = collapsedGroups.has(grp.key);
          return (
            <div key={grp.key}>
              {grp.label && (
                <button
                  type="button"
                  onClick={() => toggleGroup(grp.key)}
                  className="mb-1.5 flex items-center gap-1 text-xs font-medium text-stone-500 hover:text-stone-800"
                >
                  {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  <span>{grp.label}</span>
                  <span className="text-stone-400">({grp.rows.length})</span>
                </button>
              )}
              {!isCollapsed && (
                <div className="divide-y divide-stone-200/60">
                  {grp.rows.map((row) => {
                    const expanded = renderExpandedSubtree(row);
                    const isRowChecked = effectiveSelectedSet.has(row.node.id);
                    return (
                      <div
                        key={row.node.id}
                        className={`group py-2.5 ${isRowChecked ? 'bg-amber-50/70' : ''}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          {showCheckboxCol && (
                            <button
                              type="button"
                              aria-label="选择条目"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleRowSelection(row.node.id, e.shiftKey);
                              }}
                              className={`mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition-opacity ${
                                isRowChecked
                                  ? 'border-amber-600 bg-amber-600 text-white opacity-100'
                                  : selectedCount > 0 || mobileSelectMode
                                    ? 'border-stone-300 bg-white opacity-100 hover:border-stone-500'
                                    : 'border-stone-300 bg-white opacity-0 group-hover:opacity-100'
                              }`}
                            >
                              {isRowChecked && <Check size={9} strokeWidth={3} />}
                            </button>
                          )}
                          <div className="min-w-0 flex-1">
                            {renderCell(row, '$title')}
                            {secondaryCols.length > 0 && (
                              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-5">
                                {secondaryCols.map((col) => {
                                  if (col.field === view.groupBy) return null;
                                  if (
                                    col.field === '$tags' &&
                                    row.tags.length === 0 &&
                                    getDirectParentTagNodes(db, row.node.id).length === 0
                                  ) {
                                    return null;
                                  }
                                  if (col.field === '$backlinks' && row.backlinksCount === 0)
                                    return null;
                                  if (col.field === '$priority' && !row.node.priority) return null;
                                  if (col.field === '$scheduled' && !row.node.scheduled)
                                    return null;
                                  if (col.field === '$deadline' && !row.node.deadline) return null;
                                  if (
                                    col.field === '$duration' &&
                                    !(
                                      (typeof row.node.timerStartedAt === 'number' &&
                                        row.node.timerStartedAt > 0) ||
                                      (row.node.trackedMs ?? 0) >= 1000
                                    )
                                  ) {
                                    return null;
                                  }
                                  if (
                                    (col.field === '$startedAt' || col.field === '$endedAt') &&
                                    (col.field === '$startedAt'
                                      ? getNodeTimeBounds(row.node).startedAt === null
                                      : getNodeTimeBounds(row.node).endedAt === null)
                                  ) {
                                    return null;
                                  }
                                  if (
                                    !col.isBuiltIn &&
                                    (row.node.properties?.[col.field] === undefined ||
                                      row.node.properties?.[col.field] === null)
                                  ) {
                                    return null;
                                  }
                                  return (
                                    <div
                                      key={col.field}
                                      className="inline-flex items-center gap-1 text-[11px]"
                                    >
                                      {!col.isBuiltIn && (
                                        <span className="shrink-0 whitespace-nowrap text-stone-400">
                                          {col.label}:
                                        </span>
                                      )}
                                      {renderCell(row, col.field)}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                          {onDeleteRow && (
                            <button
                              type="button"
                              title="删除"
                              onClick={() => onDeleteRow(row)}
                              className={`shrink-0 rounded-md p-1 text-stone-400 transition-opacity hover:bg-rose-50 hover:text-rose-600 ${
                                isMobile
                                  ? 'opacity-70'
                                  : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                              }`}
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                        {expanded && <div className="mt-1.5">{expanded}</div>}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  // Warm-Paper Minimalist Multi-Dimensional Table (desktop + mobile horizontal scroll, uniform 30px row height)
  const colSpanCount =
    (showCheckboxCol ? 1 : 0) + columns.length + 1 + (showRowDeleteCol ? 1 : 0);
  const colConfigByField = new Map(view.columns.map((c) => [c.field, c]));

  const getColWidth = (col: FieldDescriptor, idx: number): number => {
    if (resizingWidths[col.field] !== undefined) return resizingWidths[col.field];
    const saved = colConfigByField.get(col.field)?.width;
    if (!isMobile && typeof saved === 'number' && saved > 0) return saved;
    return getDefaultColumnWidth(col, idx === 0, isMobile);
  };

  const startResizeColumn = (
    e: React.PointerEvent<HTMLDivElement>,
    col: FieldDescriptor,
    idx: number,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = getColWidth(col, idx);
    const minW = getMinColumnWidth(col, idx === 0);
    const zoom = getCurrentUiZoom() || 1;
    let latestWidth = startWidth;

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      latestWidth = Math.max(
        minW,
        Math.min(720, Math.round(startWidth + (ev.clientX - startX) / zoom)),
      );
      setResizingWidths((prev) => ({ ...prev, [col.field]: latestWidth }));
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      setResizingWidths((prev) => {
        if (!(col.field in prev)) return prev;
        const next = { ...prev };
        delete next[col.field];
        return next;
      });
      if (latestWidth !== startWidth) {
        onResizeColumn?.(col.field, latestWidth);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const totalTableWidth =
    (showCheckboxCol ? 26 : 0) +
    columns.reduce((sum, col, idx) => sum + getColWidth(col, idx), 0) +
    (showRowDeleteCol ? 34 : 0);

  const renderTableHeader = (groupRowIds: string[]) => {
    const grpSelectedCount = groupRowIds.filter((id) => effectiveSelectedSet.has(id)).length;
    const grpAllSelected =
      groupRowIds.length > 0 && grpSelectedCount === groupRowIds.length;
    const grpSomeSelected = grpSelectedCount > 0 && !grpAllSelected;
    return (
    <>
      <colgroup>
        {showCheckboxCol && <col style={{ width: '26px' }} />}
        {columns.map((col, idx) => (
          <col key={col.field} style={{ width: `${getColWidth(col, idx)}px` }} />
        ))}
        <col />
        {showRowDeleteCol && <col style={{ width: '34px' }} />}
      </colgroup>
      <thead>
        <tr className="group/thead h-[28px] border-y border-stone-200/70 text-[11px] font-medium text-stone-400">
          {showCheckboxCol && (
            <th className="w-[26px] px-1 py-0 text-center">
              <div className="flex h-[28px] items-center justify-center">
                <button
                  type="button"
                  title={grpAllSelected ? '取消全选本组' : '全选本组'}
                  aria-label={grpAllSelected ? '取消全选本组' : '全选本组'}
                  onClick={() => toggleSelectGroupRows(groupRowIds)}
                  className={`flex h-3.5 w-3.5 items-center justify-center rounded border transition-opacity ${
                    grpAllSelected || grpSomeSelected
                      ? 'border-amber-600 bg-amber-600 text-white opacity-100'
                      : isMobile
                        ? 'border-stone-300 bg-white opacity-100'
                        : 'border-stone-300 bg-white opacity-0 hover:border-stone-500 group-hover/thead:opacity-100 focus:opacity-100'
                  }`}
                >
                  {grpAllSelected ? (
                    <Check size={9} strokeWidth={3} />
                  ) : grpSomeSelected ? (
                    <Minus size={9} strokeWidth={3} />
                  ) : null}
                </button>
              </div>
            </th>
          )}
          {columns.map((col, cIdx) => {
            const sortRule = view.sorts.find((s) => s.field === col.field);
            return (
              <th
                key={col.field}
                className={`group/th relative select-none overflow-hidden px-2 py-0 font-medium whitespace-nowrap ${
                  cIdx < columns.length - 1 ? 'border-r border-stone-200/55' : ''
                }`}
              >
                <div className="flex h-[28px] items-center overflow-hidden">
                  <button
                    type="button"
                    onClick={() => onToggleSort?.(col.field)}
                    className="inline-flex max-w-full items-center gap-1 truncate hover:text-stone-700"
                  >
                    <span className="truncate">{col.label}</span>
                    {sortRule &&
                      (sortRule.direction === 'asc' ? (
                        <ArrowUp size={11} className="shrink-0 text-amber-700" />
                      ) : (
                        <ArrowDown size={11} className="shrink-0 text-amber-700" />
                      ))}
                  </button>
                </div>
                {onResizeColumn && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    title="拖拽调整列宽，双击重置"
                    onPointerDown={(e) => startResizeColumn(e, col, cIdx)}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onResizeColumn(col.field, undefined);
                    }}
                    className="absolute top-0 right-0 bottom-0 z-10 w-1.5 cursor-col-resize bg-transparent transition-colors hover:bg-amber-400/75 active:bg-amber-500"
                  />
                )}
              </th>
            );
          })}
          <th className="p-0" aria-hidden="true" />
          {showRowDeleteCol && <th className="w-[34px] px-1.5 py-0" />}
        </tr>
      </thead>
    </>
    );
  };

  if (totalRows === 0) {
    return (
      <div className="overflow-x-auto">
        <table
          className="table-fixed border-collapse text-left"
          style={{ minWidth: '100%', width: `${totalTableWidth}px` }}
        >
          {renderTableHeader([])}
          <tbody>
            <tr className="border-b border-stone-200/60">
              <td colSpan={colSpanCount} className="py-8 text-center text-xs text-stone-400">
                <div className="flex flex-col items-center gap-2">
                  <span>{emptyMessage}</span>
                  {onClearFilters && (
                    <button
                      type="button"
                      onClick={onClearFilters}
                      className="rounded-md border border-stone-200 bg-white px-2.5 py-1 text-[11px] text-stone-600 transition-colors hover:bg-stone-50 hover:text-stone-900"
                    >
                      清除筛选
                    </button>
                  )}
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div ref={tableContainerRef} className="space-y-2.5">
      {renderBatchActionBar()}
      {groups.map((grp) => {
        const isCollapsed = collapsedGroups.has(grp.key);
        return (
          <div key={grp.key}>
            {grp.label && (
              <div className="mb-1 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => toggleGroup(grp.key)}
                  className="flex items-center gap-1 text-xs font-medium text-stone-500 hover:text-stone-900"
                >
                  {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  <span>{grp.label}</span>
                  <span className="text-stone-400">({grp.rows.length})</span>
                </button>
                {isMobile && !isCollapsed && (
                  <button
                    type="button"
                    onClick={() =>
                      setMobileSelectMode((v) => {
                        if (v) clearRowSelection();
                        return !v;
                      })
                    }
                    className="text-[11px] text-stone-400 hover:text-stone-700"
                  >
                    {mobileSelectMode || selectedCount > 0 ? '完成' : '多选'}
                  </button>
                )}
              </div>
            )}

            {!isCollapsed && (
              <div className="overflow-x-auto">
                <table
                  className="table-fixed border-collapse text-left"
                  style={{ minWidth: '100%', width: `${totalTableWidth}px` }}
                >
                  {renderTableHeader(grp.rows.map((r) => r.node.id))}
                  <tbody>
                    {grp.rows.map((row) => {
                      const expanded = renderExpandedSubtree(row);
                      const isRowChecked = effectiveSelectedSet.has(row.node.id);
                      return (
                        <React.Fragment key={row.node.id}>
                          <tr
                            className={`group border-b border-stone-200/60 transition-colors ${
                              isRowChecked
                                ? 'bg-amber-50/75 hover:bg-amber-50'
                                : 'hover:bg-stone-100/55'
                            }`}
                          >
                            {showCheckboxCol && (
                              <td className="w-[26px] px-1 py-0 align-middle">
                                <div className="flex h-[30px] items-center justify-center">
                                  <button
                                    type="button"
                                    title="勾选条目（支持 Shift+点击连选）"
                                    aria-label="勾选条目"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleRowSelection(row.node.id, e.shiftKey);
                                    }}
                                    className={`flex h-3.5 w-3.5 items-center justify-center rounded border transition-opacity ${
                                      isRowChecked
                                        ? 'border-amber-600 bg-amber-600 text-white opacity-100'
                                        : selectedCount > 0 || mobileSelectMode
                                          ? 'border-stone-300 bg-white opacity-100 hover:border-stone-500'
                                          : 'border-stone-300 bg-white opacity-0 hover:border-stone-500 group-hover:opacity-100 focus:opacity-100'
                                    }`}
                                  >
                                    {isRowChecked && <Check size={9} strokeWidth={3} />}
                                  </button>
                                </div>
                              </td>
                            )}
                            {columns.map((col, cIdx) => (
                              <td
                                key={col.field}
                                className={`overflow-hidden px-2 py-0 align-middle whitespace-nowrap ${
                                  cIdx < columns.length - 1 ? 'border-r border-stone-200/55' : ''
                                }`}
                              >
                                <div className="inward-table-cell flex h-[30px] items-center overflow-hidden">
                                  <div className="min-w-0 flex-1 overflow-hidden">
                                    {renderCell(row, col.field)}
                                  </div>
                                </div>
                              </td>
                            ))}
                            <td className="p-0" aria-hidden="true" />
                            {showRowDeleteCol && (
                              <td className="px-1.5 py-0 text-right align-middle">
                                <div className="flex h-[30px] items-center justify-end">
                                  <button
                                    type="button"
                                    title="删除"
                                    aria-label={`删除 ${row.displayTitle}`}
                                    onClick={() => onDeleteRow?.(row)}
                                    className="rounded p-1 text-stone-400 opacity-0 transition-opacity hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                          {expanded && (
                            <tr className="border-b border-stone-200/60 bg-[#fbfaf8]/70">
                              <td colSpan={colSpanCount} className="px-4 py-2">
                                {expanded}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
