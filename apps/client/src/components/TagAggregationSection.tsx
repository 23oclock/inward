import React, { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  getRelevantPropertyIdsForView,
  getTagAggregationView,
  isTagNode,
  queryTableRows,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { confirmAndDeletePage } from '../utils/confirmDeletePage';
import { DataTableView } from './DataTableView';
import { ViewToolbar } from './ViewToolbar';

interface TagAggregationSectionProps {
  rootId: string;
  isMobile: boolean;
  hasOutlineContent?: boolean;
}

/**
 * Supertag Aggregation Table:
 * Because Tag IS a Node, opening any root node whose `#title` is used as a tag
 * (or that has `schemaPropertyIds` / `extendsTagIds`) automatically displays a live
 * multi-dimensional table aggregating all tagged (and child-tag) nodes, with the unified
 * TagTemplatePopover in the top-right corner.
 */
export const TagAggregationSection: React.FC<TagAggregationSectionProps> = ({
  rootId,
  isMobile,
  hasOutlineContent = true,
}) => {
  const db = useInwardStore((s) => s.db);
  const rootNode = useInwardStore((s) => s.db.nodes[rootId]);
  const updateView = useInwardStore((s) => s.updateView);
  const createChildInTodayWithFields = useInwardStore(
    (s) => s.createChildInTodayWithFields,
  );
  const removeBlock = useInwardStore((s) => s.removeBlock);
  const showToast = useInwardStore((s) => s.showToast);

  const [quickDraft, setQuickDraft] = useState('');

  const view = useMemo(
    () => (rootNode && !rootNode.deletedAt ? getTagAggregationView(db, rootNode) : null),
    [db, rootNode],
  );

  const groups = useMemo(
    () =>
      view && rootNode
        ? queryTableRows(db, view, { excludeRootId: rootNode.id })
        : [],
    [db, view, rootNode],
  );

  const totalMatches = groups.reduce((acc, g) => acc + g.rows.length, 0);
  const schemaPropIds = rootNode?.schemaPropertyIds ?? [];
  const extendsTagIds = rootNode?.extendsTagIds ?? [];

  const availableFields = useMemo(() => {
    const customIds = Object.values(db.propertyDefs)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((p) => p.id);
    return [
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
      ...customIds,
    ];
  }, [db.propertyDefs]);

  const colRelevance = useMemo(() => {
    if (!view) return { relevantIds: [] as string[], taskFieldsRelevant: false };
    const flatRows = groups.flatMap((g) => g.rows);
    const res = getRelevantPropertyIdsForView(db, view, flatRows);
    return {
      relevantIds: res.relevantIds,
      taskFieldsRelevant: res.taskFieldsRelevant,
    };
  }, [db, view, groups]);

  if (!rootNode || rootNode.deletedAt || rootNode.isJournal || !view) return null;
  // Keep normal untagged pages zero-clutter, but NEVER disappear when this node is a tag
  // or when the user has active filters that simply match 0 rows!
  const hasExtraFilters = view.filters.some((f) => f.id !== '__tag_fixed__');
  if (
    totalMatches === 0 &&
    schemaPropIds.length === 0 &&
    extendsTagIds.length === 0 &&
    !hasExtraFilters &&
    !isTagNode(db, rootNode)
  ) {
    return null;
  }

  const handleResizeColumn = (field: string, width: number | undefined) => {
    const exists = view.columns.some((c) => c.field === field);
    const nextColumns = exists
      ? view.columns.map((c) => (c.field === field ? { ...c, width } : c))
      : [...view.columns, { field, visible: true, width }];
    updateView(view.id, { columns: nextColumns }, view);
  };

  const handleClearFilters = () => {
    const fixedOnly = view.filters.filter((f) => f.id === '__tag_fixed__');
    updateView(view.id, { filters: fixedOnly }, view);
  };

  const handleQuickAddTaggedNode = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickDraft.trim();
    if (!trimmed) return;
    createChildInTodayWithFields(trimmed, { tags: [rootNode.content] });
    setQuickDraft('');
    showToast(`已新建 #${rootNode.content} 节点到今日日记`);
  };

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

  return (
    <section
      className={
        hasOutlineContent ? 'mt-3 border-t border-stone-200/60 pt-3' : 'mt-0.5'
      }
    >
      <ViewToolbar
        view={view}
        isMobile={isMobile}
        availableFields={availableFields}
        relevantPropIds={colRelevance.relevantIds}
        taskFieldsRelevant={colRelevance.taskFieldsRelevant}
        lockedFilterIds={['__tag_fixed__']}
        onUpdateView={(patch) => updateView(view.id, patch, view)}
        tagNodeId={rootNode.id}
      />

      <DataTableView
        view={view}
        groups={groups}
        isMobile={isMobile}
        emptyMessage={
          hasExtraFilters
            ? '当前筛选条件下暂无匹配节点'
            : `暂无带有 #${rootNode.content} 标签的节点`
        }
        onToggleSort={handleToggleSort}
        onResizeColumn={handleResizeColumn}
        onClearFilters={hasExtraFilters ? handleClearFilters : undefined}
        onDeleteRow={(row) => {
          if (row.isRoot) {
            confirmAndDeletePage(row.node.id);
          } else {
            removeBlock(row.node.id);
          }
        }}
      />

      {!isMobile && (
        <form
          onSubmit={handleQuickAddTaggedNode}
          className="mt-0.5 flex h-[30px] items-center gap-1.5 border-b border-transparent px-2 transition-colors hover:bg-stone-100/40 focus-within:border-stone-300/80 focus-within:bg-stone-100/35"
        >
          <Plus size={12} className="shrink-0 text-stone-400" />
          <input
            type="text"
            value={quickDraft}
            onChange={(e) => setQuickDraft(e.target.value)}
            placeholder={`新建 #${rootNode.content} 节点...`}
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
    </section>
  );
};
