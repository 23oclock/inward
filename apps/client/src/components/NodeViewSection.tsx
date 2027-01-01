import React, { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  deriveInitialFieldsFromFilters,
  getRelevantPropertyIdsForView,
  nodeToDatabaseView,
  queryTableRows,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { useSlotContributions } from '../kernel/clientKernel';
import { confirmAndDeletePage } from '../utils/confirmDeletePage';
import { PluginErrorBoundary } from './PluginErrorBoundary';
import { ViewToolbar } from './ViewToolbar';
import { DataTableView } from './DataTableView';

interface NodeViewSectionProps {
  nodeId: string;
  isMobile: boolean;
  /** Compact visual mode when embedded inside an outline block */
  compact?: boolean;
  /** Exclude self/ancestor IDs when embedded inline to guarantee zero self-recursion */
  excludeNodeIds?: Set<string>;
  /** Whether the parent page has visible outline blocks above this table */
  hasOutlineContent?: boolean;
}

const ALL_BUILT_IN_FIELDS = [
  '$title',
  '$tags',
  '$status',
  '$priority',
  '$scheduled',
  '$deadline',
  '$duration',
  '$startedAt',
  '$endedAt',
  '$root',
  '$backlinks',
  '$children',
  '$updatedAt',
  '$createdAt',
];

export const NodeViewSection: React.FC<NodeViewSectionProps> = ({
  nodeId,
  isMobile,
  compact = false,
  excludeNodeIds,
  hasOutlineContent = true,
}) => {
  const db = useInwardStore((s) => s.db);
  const updateView = useInwardStore((s) => s.updateView);
  const createView = useInwardStore((s) => s.createView);
  const createRootWithFields = useInwardStore((s) => s.createRootWithFields);
  const createChildInTodayWithFields = useInwardStore(
    (s) => s.createChildInTodayWithFields,
  );
  const openPageById = useInwardStore((s) => s.openPageById);
  const removeBlock = useInwardStore((s) => s.removeBlock);
  const showToast = useInwardStore((s) => s.showToast);

  const [searchKeyword, setSearchKeyword] = useState('');
  const [quickDraft, setQuickDraft] = useState('');
  const viewRenderers = useSlotContributions('view.renderer');

  const node = db.nodes[nodeId];
  const view = useMemo(() => nodeToDatabaseView(db, node), [db, node]);

  const availableFields = useMemo(() => {
    const customIds = Object.values(db.propertyDefs)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((p) => p.id);
    return [...ALL_BUILT_IN_FIELDS, ...customIds];
  }, [db.propertyDefs]);

  const derivedDefaults = useMemo(
    () => (view ? deriveInitialFieldsFromFilters(db, view.filters) : null),
    [db, view],
  );

  const groups = useMemo(() => {
    if (!view) return [];
    const exclusions = new Set<string>(excludeNodeIds ? Array.from(excludeNodeIds) : []);
    exclusions.add(nodeId);
    return queryTableRows(db, view, {
      searchKeyword,
      excludeNodeIds: exclusions,
    });
  }, [db, view, searchKeyword, excludeNodeIds, nodeId]);

  const colRelevance = useMemo(() => {
    if (!view) return { relevantIds: [] as string[], taskFieldsRelevant: false };
    const flatRows = groups.flatMap((g) => g.rows);
    const res = getRelevantPropertyIdsForView(db, view, flatRows);
    return {
      relevantIds: res.relevantIds,
      taskFieldsRelevant: res.taskFieldsRelevant,
    };
  }, [db, view, groups]);

  if (!node || !view || !derivedDefaults) return null;

  const isTaskTarget =
    derivedDefaults.systemTag === '任务' || Boolean(derivedDefaults.status);
  const isPageTarget =
    derivedDefaults.systemTag === '页面' || derivedDefaults.systemTag === '标签';
  const isViewTarget = derivedDefaults.systemTag === '视图';

  const handleToggleSort = (field: string) => {
    const existing = view.sorts.find((s) => s.field === field);
    if (!existing) {
      updateView(view.id, { sorts: [{ field, direction: 'asc' }] }, view);
    } else if (existing.direction === 'asc') {
      updateView(view.id, { sorts: [{ field, direction: 'desc' }] }, view);
    } else {
      updateView(view.id, { sorts: [] }, view);
    }
  };

  const handleQuickCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickDraft.trim();
    if (!trimmed) return;
    if (isViewTarget) {
      const created = createView({ name: trimmed, favorited: true });
      showToast(`已新建视图「${created.name}」`);
      openPageById(created.id);
    } else if (isPageTarget) {
      createRootWithFields(trimmed, {
        properties: derivedDefaults.properties,
        tags: derivedDefaults.tags,
      });
      showToast(`已新建页面「${trimmed}」`);
    } else {
      createChildInTodayWithFields(trimmed, {
        properties: derivedDefaults.properties,
        tags: derivedDefaults.tags,
        status: isTaskTarget ? derivedDefaults.status ?? 'TODO' : derivedDefaults.status,
        priority: derivedDefaults.priority,
        scheduled: derivedDefaults.scheduled,
      });
      showToast(isTaskTarget ? '已添加任务到今日日记' : '已新建节点到今日日记');
    }
    setQuickDraft('');
  };

  const quickPlaceholder = isPageTarget
    ? '新建页面...'
    : isTaskTarget
      ? '新建任务...'
      : isViewTarget
        ? '新建视图...'
        : '新建节点...';

  const handleResizeColumn = (field: string, width: number | undefined) => {
    const exists = view.columns.some((c) => c.field === field);
    const nextColumns = exists
      ? view.columns.map((c) => (c.field === field ? { ...c, width } : c))
      : [...view.columns, { field, visible: true, width }];
    updateView(view.id, { columns: nextColumns }, view);
  };

  const lockedFilterIds = node.systemTag ? [`flt_sys_${node.systemTag}`] : [];
  const hasClearableFilters =
    Boolean(searchKeyword.trim()) ||
    view.filters.some((f) => !lockedFilterIds.includes(f.id));

  const handleClearFilters = () => {
    setSearchKeyword('');
    const kept = view.filters.filter((f) => lockedFilterIds.includes(f.id));
    if (kept.length !== view.filters.length) {
      updateView(view.id, { filters: kept }, view);
    }
  };

  const matchedViewRenderer = viewRenderers.find((r) => r.layout === view.layout);
  const viewRows = groups.flatMap((g) => g.rows.map((r) => r.node));

  const body = (
    <>
      <ViewToolbar
        view={view}
        availableFields={availableFields}
        relevantPropIds={colRelevance.relevantIds}
        taskFieldsRelevant={colRelevance.taskFieldsRelevant}
        searchKeyword={searchKeyword}
        onSearchChange={setSearchKeyword}
        onUpdateView={(patch) => updateView(view.id, patch, view)}
        tagNodeId={node.parentId === null ? node.id : undefined}
        isMobile={isMobile}
      />

      {matchedViewRenderer ? (
        <PluginErrorBoundary
          pluginId={matchedViewRenderer.id}
          slotId="view.renderer"
        >
          {matchedViewRenderer.render({
            viewNode: node,
            config: node.viewConfig ?? {
              layout: view.layout,
              filters: view.filters,
              sorts: view.sorts,
              groupBy: view.groupBy,
              columns: view.columns,
            },
            rows: viewRows,
          })}
        </PluginErrorBoundary>
      ) : (
        <DataTableView
          view={view}
          groups={groups}
          isMobile={isMobile}
          onToggleSort={handleToggleSort}
          onResizeColumn={handleResizeColumn}
          onClearFilters={hasClearableFilters ? handleClearFilters : undefined}
          onDeleteRow={(row) => {
            if (row.isRoot) {
              confirmAndDeletePage(row.node.id);
            } else {
              removeBlock(row.node.id);
            }
          }}
          emptyMessage={
            searchKeyword || view.filters.length > 0
              ? '当前筛选条件下暂无匹配节点'
              : isTaskTarget
                ? '暂无任务，在下方输入快速收集或在大纲中输入 /todo'
                : '暂无匹配节点'
          }
        />
      )}

      {!isMobile && (
        <form
          onSubmit={handleQuickCreate}
          className={`flex h-[30px] items-center gap-1.5 border-b border-transparent px-2 transition-colors hover:bg-stone-100/40 focus-within:border-stone-300/80 focus-within:bg-stone-100/35 ${
            compact ? 'mt-0.5' : 'mt-0.5'
          }`}
        >
          <Plus size={12} className="shrink-0 text-stone-400" />
          <input
            type="text"
            value={quickDraft}
            onChange={(e) => setQuickDraft(e.target.value)}
            placeholder={quickPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-stone-700 outline-none placeholder:text-stone-400/80"
          />
          <button
            type="submit"
            tabIndex={quickDraft.trim() ? 0 : -1}
            className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] text-stone-400 transition-opacity hover:bg-stone-200/60 hover:text-stone-700 ${
              quickDraft.trim() ? 'opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            ↵
          </button>
        </form>
      )}
    </>
  );

  if (compact) {
    return <div className="space-y-2">{body}</div>;
  }

  return (
    <section
      className={
        hasOutlineContent ? 'mt-3 border-t border-stone-200/60 pt-3' : 'mt-0.5'
      }
    >
      {body}
    </section>
  );
};
