import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownUp,
  Check,
  Columns3,
  Filter,
  Layers,
  LayoutList,
  Plus,
  Search,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import {
  type DatabaseView,
  type FilterOperator,
  type PropertyType,
  type ViewFilterRule,
  PRIORITY_LABELS,
  STATUS_LABELS,
  SYSTEM_TAGS,
  createId,
  getAllUserTags,
  getEffectiveSchemaForTagNode,
  getFieldDescriptor,
  isTaskBuiltInField,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';

const OPERATOR_LABELS: Record<FilterOperator, string> = {
  eq: '等于',
  neq: '不等于',
  contains: '包含',
  is_empty: '为空',
  is_not_empty: '不为空',
  gt: '大于',
  lt: '小于',
};

const PROP_TYPE_LABELS: Array<{ value: PropertyType; label: string }> = [
  { value: 'select', label: '单选' },
  { value: 'multi_select', label: '多选' },
  { value: 'text', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'date', label: '日期' },
  { value: 'checkbox', label: '勾选' },
  { value: 'node_link', label: '关联' },
];

interface ViewToolbarProps {
  view: DatabaseView;
  isMobile: boolean;
  /** Fields allowed for filter / sort / group / columns */
  availableFields: string[];
  /** Custom PropertyDef IDs relevant to this view's rows/tags (others fold under "模板属性") */
  relevantPropIds?: string[];
  /** Whether #任务 built-in template fields are directly relevant to this view */
  taskFieldsRelevant?: boolean;
  /** Lock specific filter IDs (e.g. __tag_fixed__ on Tag Aggregation page) */
  lockedFilterIds?: string[];
  searchKeyword?: string;
  onSearchChange?: (q: string) => void;
  onUpdateView: (patch: Partial<Omit<DatabaseView, 'id' | 'createdAt'>>) => void;
  /** When this toolbar belongs to a top-level Tag/View node, integrate its schema & inheritance inside the Columns menu */
  tagNodeId?: string;
  /** Optional slot on the right side */
  rightSlot?: React.ReactNode;
}

export const ViewToolbar: React.FC<ViewToolbarProps> = ({
  view,
  isMobile,
  availableFields,
  relevantPropIds,
  taskFieldsRelevant = true,
  lockedFilterIds = [],
  searchKeyword = '',
  onSearchChange,
  onUpdateView,
  tagNodeId,
  rightSlot,
}) => {
  const db = useInwardStore((s) => s.db);
  const addPropertyDef = useInwardStore((s) => s.addPropertyDef);
  const setTagSchemaProps = useInwardStore((s) => s.setTagSchemaProps);
  const openPageById = useInwardStore((s) => s.openPageById);

  const [openMenu, setOpenMenu] = useState<'filter' | 'sort' | 'group' | 'columns' | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [colSearch, setColSearch] = useState('');
  const [newColName, setNewColName] = useState('');
  const [newColType, setNewColType] = useState<PropertyType>('select');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const mobileSheetRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!mobileSheetRef.current || !mobileSheetRef.current.contains(target))
      ) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  const userTags = useMemo(() => getAllUserTags(db), [db]);
  const relevantPropSet = useMemo(
    () => (relevantPropIds ? new Set(relevantPropIds) : null),
    [relevantPropIds],
  );
  const tagNode =
    tagNodeId && db.nodes[tagNodeId] && !db.nodes[tagNodeId].deletedAt && db.nodes[tagNodeId].parentId === null
      ? db.nodes[tagNodeId]
      : null;
  const tagSchema = useMemo(
    () => (tagNode ? getEffectiveSchemaForTagNode(db, tagNode.id) : null),
    [db, tagNode],
  );

  // Strictly scope fields to built-in metadata + properties relevant to THIS view
  // (from matched tag templates, populated rows, or existing view rules),
  // so unrelated tag template properties never clutter unrelated pages/views.
  const fieldMetas = useMemo(() => {
    const referencedFields = new Set<string>([
      ...view.columns.filter((c) => c.visible).map((c) => c.field),
      ...view.filters.map((f) => f.field),
      ...view.sorts.map((s) => s.field),
      ...(view.groupBy ? [view.groupBy] : []),
    ]);
    return availableFields
      .map((f) => getFieldDescriptor(db, f))
      .filter((d): d is NonNullable<typeof d> => {
        if (!d) return false;
        if (referencedFields.has(d.field)) return true;
        if (d.isBuiltIn) {
          if (isTaskBuiltInField(d.field)) return taskFieldsRelevant;
          return true;
        }
        if (!relevantPropSet) return true;
        return relevantPropSet.has(d.field);
      });
  }, [db, availableFields, relevantPropSet, taskFieldsRelevant, view]);

  const editableFilters = view.filters.filter((f) => !lockedFilterIds.includes(f.id));
  const activeFilterCount = editableFilters.length;
  const activeSortCount = view.sorts.length;

  const btnClass = (active: boolean) =>
    `inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors ${
      active
        ? 'bg-amber-100/80 font-medium text-amber-900'
        : 'text-stone-500 hover:bg-stone-200/60 hover:text-stone-800'
    }`;

  // Filter helpers
  const addFilterRule = () => {
    const defaultField =
      fieldMetas.find((m) => m.field !== '$title' && m.field !== '$updatedAt')?.field ?? '$tags';
    const nextRule: ViewFilterRule = {
      id: `flt_${createId().slice(0, 6)}`,
      field: defaultField,
      operator: defaultField === '$tags' ? 'contains' : 'eq',
      value: '',
    };
    onUpdateView({ filters: [...view.filters, nextRule] });
  };

  const updateFilterRule = (id: string, patch: Partial<ViewFilterRule>) => {
    onUpdateView({
      filters: view.filters.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    });
  };

  const removeFilterRule = (id: string) => {
    onUpdateView({ filters: view.filters.filter((f) => f.id !== id) });
  };

  // Sort helpers
  const addSortRule = () => {
    const unused = fieldMetas.find((m) => !view.sorts.some((s) => s.field === m.field));
    const field = unused?.field ?? fieldMetas[0]?.field ?? '$updatedAt';
    onUpdateView({ sorts: [...view.sorts, { field, direction: 'desc' }] });
  };

  const toggleColumn = (field: string) => {
    const exists = view.columns.some((c) => c.field === field);
    if (exists) {
      onUpdateView({
        columns: view.columns.map((c) =>
          c.field === field ? { ...c, visible: !c.visible } : c,
        ),
      });
    } else {
      onUpdateView({
        columns: [...view.columns, { field, visible: true }],
      });
    }
  };

  const handleCreatePropertyColumn = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newColName.trim();
    if (!trimmed) return;
    const def = addPropertyDef(trimmed, newColType);
    if (tagNode) {
      const cur = tagNode.schemaPropertyIds ?? [];
      if (!cur.includes(def.id)) {
        setTagSchemaProps(tagNode.id, [...cur, def.id]);
      }
    }
    const exists = view.columns.some((c) => c.field === def.id);
    onUpdateView({
      columns: exists
        ? view.columns.map((c) => (c.field === def.id ? { ...c, visible: true } : c))
        : [...view.columns, { field: def.id, visible: true }],
    });
    setNewColName('');
  };

  const handleRemoveOwnTemplateProp = (propId: string) => {
    if (!tagNode) return;
    const nextSchema = (tagNode.schemaPropertyIds ?? []).filter((id) => id !== propId);
    setTagSchemaProps(tagNode.id, nextSchema);
    if (view.columns.some((c) => c.field === propId)) {
      onUpdateView({
        columns: view.columns.filter((c) => c.field !== propId),
      });
    }
  };

  const renderFilterValueInput = (rule: ViewFilterRule) => {
    if (rule.operator === 'is_empty' || rule.operator === 'is_not_empty') {
      return null;
    }
    const desc = getFieldDescriptor(db, rule.field);
    if (rule.field === '$status') {
      return (
        <select
          value={String(rule.value ?? '')}
          onChange={(e) => updateFilterRule(rule.id, { value: e.target.value })}
          className="min-w-0 flex-1 rounded border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-700 outline-none"
        >
          <option value="">选择状态</option>
          {Object.entries(STATUS_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      );
    }
    if (rule.field === '$priority') {
      return (
        <select
          value={String(rule.value ?? '')}
          onChange={(e) => updateFilterRule(rule.id, { value: e.target.value })}
          className="min-w-0 flex-1 rounded border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-700 outline-none"
        >
          <option value="">选择优先级</option>
          {Object.entries(PRIORITY_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      );
    }
    if (rule.field === '$tags') {
      const currentVal = String(rule.value ?? '').trim().replace(/^#/, '');
      const hasCustom =
        currentVal !== '' &&
        !(SYSTEM_TAGS as string[]).includes(currentVal) &&
        !userTags.includes(currentVal);
      return (
        <select
          value={currentVal}
          onChange={(e) => updateFilterRule(rule.id, { value: e.target.value })}
          className="min-w-0 flex-1 rounded border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-700 outline-none"
        >
          <option value="">选择标签</option>
          <optgroup label="系统标签">
            {SYSTEM_TAGS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </optgroup>
          {userTags.length > 0 && (
            <optgroup label="自定义标签">
              {userTags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </optgroup>
          )}
          {hasCustom && <option value={currentVal}>{currentVal}</option>}
        </select>
      );
    }
    if (desc?.propertyDef?.type === 'select' || desc?.propertyDef?.type === 'multi_select') {
      const opts = desc.propertyDef.options ?? [];
      if (opts.length > 0) {
        return (
          <select
            value={String(rule.value ?? '')}
            onChange={(e) => updateFilterRule(rule.id, { value: e.target.value })}
            className="min-w-0 flex-1 rounded border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-700 outline-none"
          >
            <option value="">选择选项</option>
            {opts.map((o) => (
              <option key={o.id} value={o.label}>
                {o.label}
              </option>
            ))}
          </select>
        );
      }
    }
    if (desc?.type === 'checkbox') {
      return (
        <select
          value={String(rule.value ?? 'true')}
          onChange={(e) => updateFilterRule(rule.id, { value: e.target.value === 'true' })}
          className="min-w-0 flex-1 rounded border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-700 outline-none"
        >
          <option value="true">已勾选</option>
          <option value="false">未勾选</option>
        </select>
      );
    }
    if (desc?.type === 'date') {
      return (
        <input
          type="date"
          value={String(rule.value ?? '')}
          onChange={(e) => updateFilterRule(rule.id, { value: e.target.value })}
          className="min-w-0 flex-1 rounded border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-700 outline-none"
        />
      );
    }
    if (desc?.type === 'number') {
      return (
        <input
          type="number"
          step="any"
          value={rule.value === null || rule.value === undefined ? '' : String(rule.value)}
          onChange={(e) =>
            updateFilterRule(rule.id, {
              value: e.target.value === '' ? null : Number(e.target.value),
            })
          }
          placeholder="数值"
          className="w-20 rounded border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-700 outline-none"
        />
      );
    }
    return (
      <input
        type="text"
        value={String(rule.value ?? '')}
        onChange={(e) => updateFilterRule(rule.id, { value: e.target.value })}
        placeholder="输入匹配值..."
        className="min-w-0 flex-1 rounded border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-700 outline-none focus:border-amber-500"
      />
    );
  };

  const renderMenuSurface = (
    desktopWidthClass: string,
    mobileTitle: string,
    body: React.ReactNode,
  ) => {
    if (isMobile && typeof document !== 'undefined') {
      return createPortal(
        <div
          data-block-interactive="true"
          className="fixed inset-0 z-50 flex items-end bg-black/25 backdrop-blur-[1px]"
          onClick={() => setOpenMenu(null)}
        >
          <div
            ref={mobileSheetRef}
            onClick={(e) => e.stopPropagation()}
            className="safe-bottom max-h-[78vh] w-full overflow-y-auto rounded-t-2xl border-t border-stone-200 bg-white px-4 pt-2.5 pb-5 shadow-2xl"
          >
            <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-stone-200" />
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-[13px] font-medium text-stone-700">{mobileTitle}</span>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setOpenMenu(null)}
                className="rounded-md p-1 text-stone-400 active:bg-stone-100"
              >
                <X size={15} />
              </button>
            </div>
            {body}
          </div>
        </div>,
        document.body,
      );
    }
    return (
      <div
        className={`absolute left-0 top-full z-40 mt-1 ${desktopWidthClass} max-w-[90vw] rounded-xl border border-stone-200 bg-white p-2.5 shadow-xl`}
      >
        {body}
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className="relative mb-2 flex flex-wrap items-center justify-between gap-1.5"
    >
      <div className="flex flex-wrap items-center gap-1">
        {/* Quick keyword search: icon button at rest, expands into compact input on click */}
        {onSearchChange && (
          searchOpen || searchKeyword ? (
            <div className="relative mr-0.5 flex items-center">
              <Search size={12} className="pointer-events-none absolute left-2 text-stone-400" />
              <input
                type="text"
                autoFocus
                value={searchKeyword}
                onChange={(e) => onSearchChange(e.target.value)}
                onBlur={() => {
                  if (!searchKeyword.trim()) setSearchOpen(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    onSearchChange('');
                    setSearchOpen(false);
                  }
                }}
                placeholder="筛选..."
                className="w-28 rounded-md border border-stone-300 bg-white py-0.5 pr-5 pl-6 text-xs text-stone-700 outline-none focus:border-stone-400"
              />
              <button
                type="button"
                aria-label="清除搜索"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onSearchChange('');
                  setSearchOpen(false);
                }}
                className="absolute right-1 text-stone-400 hover:text-stone-600"
              >
                <X size={11} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              title="关键词筛选"
              aria-label="关键词筛选"
              onClick={() => {
                setOpenMenu(null);
                setSearchOpen(true);
              }}
              className={btnClass(false)}
            >
              <Search size={13} />
            </button>
          )
        )}

        {/* Filter button */}
        <div className="relative">
          <button
            type="button"
            title={activeFilterCount > 0 ? `筛选 (${activeFilterCount})` : '筛选'}
            aria-label="筛选"
            onClick={() => setOpenMenu(openMenu === 'filter' ? null : 'filter')}
            className={btnClass(openMenu === 'filter' || activeFilterCount > 0)}
          >
            <Filter size={13} />
            {activeFilterCount > 0 && <span className="text-[11px]">{activeFilterCount}</span>}
          </button>

          {openMenu === 'filter' &&
            renderMenuSurface(
              'w-80',
              '筛选条件',
              <>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium text-stone-600">筛选条件（同时满足）</span>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateView({
                        filters: view.filters.filter((f) => lockedFilterIds.includes(f.id)),
                      })
                    }
                    className="text-[11px] text-stone-400 hover:text-rose-600"
                  >
                    清空
                  </button>
                )}
              </div>

              {editableFilters.length === 0 ? (
                <div className="py-3 text-center text-xs text-stone-400">暂无筛选条件</div>
              ) : (
                <div className="mb-2 space-y-1.5">
                  {editableFilters.map((rule) => (
                    <div key={rule.id} className="flex items-center gap-1">
                      <select
                        value={rule.field}
                        onChange={(e) =>
                          updateFilterRule(rule.id, { field: e.target.value, value: '' })
                        }
                        className="w-24 shrink-0 rounded border border-stone-200 bg-white px-1 py-1 text-xs text-stone-700 outline-none"
                      >
                        {fieldMetas.map((m) => (
                          <option key={m.field} value={m.field}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <select
                        value={rule.operator}
                        onChange={(e) =>
                          updateFilterRule(rule.id, {
                            operator: e.target.value as FilterOperator,
                          })
                        }
                        className="w-20 shrink-0 rounded border border-stone-200 bg-white px-1 py-1 text-xs text-stone-700 outline-none"
                      >
                        {Object.entries(OPERATOR_LABELS).map(([op, label]) => (
                          <option key={op} value={op}>
                            {label}
                          </option>
                        ))}
                      </select>
                      {renderFilterValueInput(rule)}
                      <button
                        type="button"
                        onClick={() => removeFilterRule(rule.id)}
                        className="shrink-0 rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-rose-600"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={addFilterRule}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-stone-600 hover:bg-stone-100"
              >
                <Plus size={12} />
                添加条件
              </button>
              </>,
            )}
        </div>

        {/* Sort button */}
        <div className="relative">
          <button
            type="button"
            title={activeSortCount > 0 ? `排序 (${activeSortCount})` : '排序'}
            aria-label="排序"
            onClick={() => setOpenMenu(openMenu === 'sort' ? null : 'sort')}
            className={btnClass(openMenu === 'sort' || activeSortCount > 0)}
          >
            <ArrowDownUp size={13} />
            {activeSortCount > 0 && <span className="text-[11px]">{activeSortCount}</span>}
          </button>

          {openMenu === 'sort' &&
            renderMenuSurface(
              'w-64',
              '排序规则',
              <>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium text-stone-600">排序规则</span>
                {view.sorts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onUpdateView({ sorts: [] })}
                    className="text-[11px] text-stone-400 hover:text-rose-600"
                  >
                    重置
                  </button>
                )}
              </div>

              <div className="mb-2 space-y-1.5">
                {view.sorts.map((s, idx) => (
                  <div key={`${s.field}-${idx}`} className="flex items-center gap-1">
                    <select
                      value={s.field}
                      onChange={(e) =>
                        onUpdateView({
                          sorts: view.sorts.map((item, i) =>
                            i === idx ? { ...item, field: e.target.value } : item,
                          ),
                        })
                      }
                      className="min-w-0 flex-1 rounded border border-stone-200 bg-white px-1.5 py-1 text-xs text-stone-700 outline-none"
                    >
                      {fieldMetas.map((m) => (
                        <option key={m.field} value={m.field}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateView({
                          sorts: view.sorts.map((item, i) =>
                            i === idx
                              ? { ...item, direction: item.direction === 'asc' ? 'desc' : 'asc' }
                              : item,
                          ),
                        })
                      }
                      className="rounded border border-stone-200 px-2 py-1 text-[11px] text-stone-600 hover:bg-stone-100"
                    >
                      {s.direction === 'asc' ? '升序' : '降序'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateView({ sorts: view.sorts.filter((_, i) => i !== idx) })
                      }
                      className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-rose-600"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={addSortRule}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-stone-600 hover:bg-stone-100"
              >
                <Plus size={12} />
                添加排序
              </button>
              </>,
            )}
        </div>

        {/* Group button */}
        <div className="relative">
          <button
            type="button"
            title={
              view.groupBy
                ? `按${getFieldDescriptor(db, view.groupBy)?.label ?? ''}分组`
                : '分组'
            }
            aria-label="分组"
            onClick={() => setOpenMenu(openMenu === 'group' ? null : 'group')}
            className={btnClass(openMenu === 'group' || Boolean(view.groupBy))}
          >
            <Layers size={13} />
          </button>

          {openMenu === 'group' &&
            renderMenuSurface(
              'w-48',
              '分组方式',
              <>
              <button
                type="button"
                onClick={() => {
                  onUpdateView({ groupBy: null });
                  setOpenMenu(null);
                }}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs ${
                  !view.groupBy ? 'bg-stone-100 font-medium text-stone-900' : 'text-stone-600 hover:bg-stone-50'
                }`}
              >
                <span>不分组</span>
                {!view.groupBy && <Check size={12} />}
              </button>
              <div className="my-1 h-px bg-stone-100" />
              {fieldMetas
                .filter(
                  (m) =>
                    m.field !== '$title' &&
                    m.field !== '$updatedAt' &&
                    m.field !== '$createdAt' &&
                    m.field !== '$backlinks' &&
                    m.field !== '$children' &&
                    m.field !== '$progress',
                )
                .map((m) => (
                  <button
                    key={m.field}
                    type="button"
                    onClick={() => {
                      onUpdateView({ groupBy: m.field });
                      setOpenMenu(null);
                    }}
                    className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs ${
                      view.groupBy === m.field
                        ? 'bg-stone-100 font-medium text-stone-900'
                        : 'text-stone-600 hover:bg-stone-50'
                    }`}
                  >
                    <span className="truncate">{m.label}</span>
                    {view.groupBy === m.field && <Check size={12} />}
                  </button>
                ))}
              </>,
            )}
        </div>

        {/* Unified Columns & Own/Inherited Properties button */}
        <div className="relative">
          <button
            type="button"
            title="列与属性"
            aria-label="列与属性"
            onClick={() => setOpenMenu(openMenu === 'columns' ? null : 'columns')}
            className={btnClass(openMenu === 'columns')}
          >
            <Columns3 size={13} />
          </button>

          {openMenu === 'columns' && (() => {
            const q = colSearch.trim().toLowerCase();
            const toggleable = fieldMetas.filter(
              (m) => m.field !== '$title' && (!q || m.label.toLowerCase().includes(q)),
            );

            const ownPropSet = new Set(tagSchema?.ownPropertyIds ?? []);
            const inheritedCustomMap = new Map(
              (tagSchema?.inherited ?? []).map((item) => [item.propId, item]),
            );
            const builtInOriginMap = new Map(
              (tagSchema?.builtInFields ?? []).map((bf) => [bf.field, bf]),
            );

            const renderColRow = (
              m: (typeof toggleable)[number],
              options?: {
                badge?: string;
                badgeTargetId?: string;
                canRemoveFromTemplate?: boolean;
              },
            ) => {
              const colCfg = view.columns.find((c) => c.field === m.field);
              const visible = Boolean(colCfg?.visible);
              return (
                <div
                  key={m.field}
                  className="group/col flex items-center gap-1 rounded-md px-2 py-1 text-xs text-stone-700 hover:bg-stone-100"
                >
                  <button
                    type="button"
                    onClick={() => toggleColumn(m.field)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <span className="truncate">{m.label}</span>
                  </button>
                  {options?.badge &&
                    (options.badgeTargetId ? (
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          openPageById(options.badgeTargetId!);
                        }}
                        className="shrink-0 rounded bg-amber-50 px-1 py-0.5 text-[10px] text-amber-700/80 hover:bg-amber-100"
                      >
                        {options.badge}
                      </button>
                    ) : (
                      <span className="shrink-0 rounded bg-stone-100 px-1 py-0.5 text-[10px] text-stone-400">
                        {options.badge}
                      </span>
                    ))}
                  {options?.canRemoveFromTemplate && (
                    <button
                      type="button"
                      title="从当前标签的自有属性中移除"
                      onClick={() => handleRemoveOwnTemplateProp(m.field)}
                      className="shrink-0 rounded p-0.5 text-stone-300 opacity-0 transition-opacity hover:bg-stone-200/70 hover:text-rose-600 group-hover/col:opacity-100 focus:opacity-100"
                    >
                      <X size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={visible ? `隐藏列 ${m.label}` : `显示列 ${m.label}`}
                    onClick={() => toggleColumn(m.field)}
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                      visible
                        ? 'border-stone-800 bg-stone-800 text-white'
                        : 'border-stone-300 bg-white'
                    }`}
                  >
                    {visible && <Check size={10} strokeWidth={3} />}
                  </button>
                </div>
              );
            };

            // Partition into Own vs Inherited when attached to a Tag node
            const ownItems: Array<{
              meta: (typeof toggleable)[number];
              badge?: string;
              canRemove?: boolean;
            }> = [];
            const inheritedItems: Array<{
              meta: (typeof toggleable)[number];
              badge?: string;
              badgeTargetId?: string;
            }> = [];

            if (tagNode && tagSchema) {
              for (const m of toggleable) {
                if (ownPropSet.has(m.field)) {
                  ownItems.push({ meta: m, canRemove: true });
                } else if (inheritedCustomMap.has(m.field)) {
                  const inh = inheritedCustomMap.get(m.field)!;
                  inheritedItems.push({
                    meta: m,
                    badge: `继承自 ${inh.fromTagName}`,
                    badgeTargetId: inh.fromTagId,
                  });
                } else if (builtInOriginMap.has(m.field)) {
                  const bf = builtInOriginMap.get(m.field)!;
                  if (bf.fromTagId === tagNode.id) {
                    ownItems.push({ meta: m, badge: '内置' });
                  } else {
                    inheritedItems.push({
                      meta: m,
                      badge: `继承自 ${bf.fromTagName}`,
                      badgeTargetId: bf.fromTagId,
                    });
                  }
                } else {
                  ownItems.push({ meta: m });
                }
              }
            }

            return renderMenuSurface(
              'w-64',
              '列与属性',
              <>
                {fieldMetas.length > 9 && (
                  <input
                    type="text"
                    value={colSearch}
                    onChange={(e) => setColSearch(e.target.value)}
                    placeholder="搜索属性 / 列..."
                    className="mb-1.5 w-full rounded border border-stone-200 px-2 py-1 text-xs text-stone-700 outline-none focus:border-amber-500"
                  />
                )}

                <div className="mb-2 max-h-56 space-y-2 overflow-y-auto">
                  {tagNode && tagSchema ? (
                    <>
                      <div>
                        <div className="mb-0.5 px-1 text-[11px] font-medium text-stone-400">
                          自有属性
                        </div>
                        {ownItems.length > 0 ? (
                          <div className="space-y-0.5">
                            {ownItems.map(({ meta, badge, canRemove }) =>
                              renderColRow(meta, { badge, canRemoveFromTemplate: canRemove }),
                            )}
                          </div>
                        ) : (
                          <div className="px-2 py-1 text-[11px] text-stone-400">
                            暂无自有属性，可在下方新建
                          </div>
                        )}
                      </div>

                      {inheritedItems.length > 0 && (
                        <div className="border-t border-stone-100 pt-1.5">
                          <div className="mb-0.5 px-1 text-[11px] font-medium text-stone-400">
                            继承属性
                          </div>
                          <div className="space-y-0.5">
                            {inheritedItems.map(({ meta, badge, badgeTargetId }) =>
                              renderColRow(meta, { badge, badgeTargetId }),
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="mb-0.5 px-1 text-[11px] font-medium text-stone-400">
                        显示列
                      </div>
                      <div className="space-y-0.5">
                        {toggleable.map((m) => renderColRow(m))}
                      </div>
                    </>
                  )}
                </div>

                <form
                  onSubmit={handleCreatePropertyColumn}
                  className="space-y-1.5 border-t border-stone-100 pt-2"
                >
                  <div className="px-1 text-[11px] font-medium text-stone-400">
                    {tagNode ? '新建自有属性' : '新建属性列'}
                  </div>
                  <input
                    type="text"
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    placeholder="属性名（如 评分、预计耗时）..."
                    className="w-full rounded border border-stone-200 px-2 py-1 text-xs text-stone-800 outline-none focus:border-amber-500"
                  />
                  <div className="flex flex-wrap gap-1">
                    {PROP_TYPE_LABELS.map((t) => (
                      <button
                        key={t.value}
                        type="button"
                        onClick={() => setNewColType(t.value)}
                        className={`rounded px-1.5 py-0.5 text-[10px] ${
                          newColType === t.value
                            ? 'bg-stone-900 text-white'
                            : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="submit"
                    disabled={!newColName.trim()}
                    className="flex w-full items-center justify-center gap-1 rounded-md bg-stone-900 py-1 text-xs font-medium text-white hover:bg-stone-700 disabled:opacity-35"
                  >
                    <Plus size={12} />
                    {tagNode ? '添加属性并显示列' : '添加列'}
                  </button>
                </form>
              </>,
            );
          })()}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <div className="inline-flex items-center rounded-md border border-stone-200/80 bg-white/70 p-0.5">
          <button
            type="button"
            title="多维表格视图"
            onClick={() => onUpdateView({ layout: 'table' })}
            className={`rounded p-1 transition-colors ${
              view.layout === 'table'
                ? 'bg-stone-200/80 text-stone-900'
                : 'text-stone-400 hover:text-stone-700'
            }`}
          >
            <Table2 size={13} />
          </button>
          <button
            type="button"
            title="紧凑列表视图"
            onClick={() => onUpdateView({ layout: 'list' })}
            className={`rounded p-1 transition-colors ${
              view.layout === 'list'
                ? 'bg-stone-200/80 text-stone-900'
                : 'text-stone-400 hover:text-stone-700'
            }`}
          >
            <LayoutList size={13} />
          </button>
        </div>
        {rightSlot}
      </div>
    </div>
  );
};
