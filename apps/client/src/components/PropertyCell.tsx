import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, Check, Link2, Plus, X } from 'lucide-react';
import {
  type InwardNode,
  type PropertyColor,
  type PropertyDef,
  type PropertyValue,
  getAllActiveRootNodes,
  getNodeDisplayTitle,
  getTodayDateString,
  normalizeTitle,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { useSlotContributions } from '../kernel/clientKernel';
import { PluginErrorBoundary } from './PluginErrorBoundary';
import { getZoomedViewportSize, toZoomedRect } from '../utils/uiPrefs';

export const SELECT_PILL_CLASSES: Record<PropertyColor, string> = {
  stone: 'bg-stone-100 text-stone-600',
  amber: 'bg-amber-100/90 text-amber-800',
  emerald: 'bg-emerald-50 text-emerald-700',
  sky: 'bg-sky-100/80 text-sky-700',
  violet: 'bg-violet-100/80 text-violet-700',
  rose: 'bg-rose-100/80 text-rose-700',
};

function getOptionStyle(def: PropertyDef, label: string): string {
  const opt = def.options?.find(
    (o) => normalizeTitle(o.label) === normalizeTitle(label),
  );
  return SELECT_PILL_CLASSES[opt?.color ?? 'stone'];
}

function addDays(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + days);
  return getTodayDateString(dt);
}

interface PropertyCellProps {
  def: PropertyDef;
  value: PropertyValue;
  onChange: (nextValue: PropertyValue) => void;
  node?: InwardNode;
  readOnly?: boolean;
  compact?: boolean;
  placeholder?: string;
}

export const PropertyCell: React.FC<PropertyCellProps> = ({
  def,
  value,
  onChange,
  node,
  readOnly = false,
  compact = false,
  placeholder = '—',
}) => {
  const db = useInwardStore((s) => s.db);
  const openPageById = useInwardStore((s) => s.openPageById);
  const propertyRenderers = useSlotContributions('property.renderer');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [filterText, setFilterText] = useState('');
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    if (!editing || def.type === 'text' || def.type === 'number' || def.type === 'checkbox') {
      setMenuPos(null);
      return;
    }
    const updatePos = () => {
      const rawRect = wrapRef.current?.getBoundingClientRect();
      if (!rawRect) return;
      const rect = toZoomedRect(rawRect);
      const vp = getZoomedViewportSize();
      const estimatedHeight = 230;
      const spaceBelow = vp.height - rect.bottom;
      const top =
        spaceBelow < estimatedHeight && rect.top > estimatedHeight
          ? Math.max(8, rect.top - estimatedHeight)
          : rect.bottom + 4;
      const left = Math.min(Math.max(8, rect.left), vp.width - 220);
      setMenuPos({ top, left });
    };
    updatePos();
    window.addEventListener('scroll', updatePos, true);
    window.addEventListener('resize', updatePos);
    return () => {
      window.removeEventListener('scroll', updatePos, true);
      window.removeEventListener('resize', updatePos);
    };
  }, [editing, def.type]);

  useEffect(() => {
    if (!editing) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        wrapRef.current &&
        !wrapRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setEditing(false);
        setFilterText('');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setEditing(false);
        setFilterText('');
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [editing]);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      if (def.type === 'text' || def.type === 'number') {
        inputRef.current.select();
      }
    }
  }, [editing, def.type]);

  const linkCandidates = useMemo(() => {
    if (def.type !== 'node_link' || !editing) return [];
    const q = filterText.trim().toLowerCase();
    return getAllActiveRootNodes(db)
      .filter((n) => !n.isJournal && (!q || (n.normalizedTitle ?? '').includes(q)))
      .slice(0, 8);
  }, [db, def.type, editing, filterText]);

  const textSize = compact ? 'text-[12px]' : 'text-[13px]';

  const matchedPropertyRenderer = propertyRenderers.find(
    (r) => r.propertyType === def.type,
  );
  if (matchedPropertyRenderer) {
    const fallbackNode: InwardNode =
      node ??
      ({
        id: '',
        content: '',
        parentId: null,
        rootId: '',
        children: [],
        properties: {},
        collapsed: false,
        refs: [],
        nodeRefs: [],
        tags: [],
        createdAt: 0,
        updatedAt: 0,
      } as InwardNode);
    return (
      <PluginErrorBoundary
        pluginId={matchedPropertyRenderer.id}
        slotId="property.renderer"
      >
        {matchedPropertyRenderer.renderCell({
          node: fallbackNode,
          propertyDef: def,
          value,
          onChange,
          readOnly,
        })}
      </PluginErrorBoundary>
    );
  }

  // 1. Checkbox
  if (def.type === 'checkbox') {
    const checked = Boolean(value);
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onChange(!checked);
        }}
        className={`inline-flex h-4 w-4 items-center justify-center rounded border transition-colors ${
          checked
            ? 'border-stone-800 bg-stone-800 text-white'
            : 'border-stone-300 bg-white hover:border-stone-500'
        }`}
      >
        {checked && <Check size={10} strokeWidth={3} />}
      </button>
    );
  }

  // 2. Text / Number
  if (def.type === 'text' || def.type === 'number') {
    const commitDraft = () => {
      setEditing(false);
      const trimmed = draft.trim();
      if (!trimmed) {
        if (value !== null && value !== '') onChange(null);
        return;
      }
      if (def.type === 'number') {
        const num = Number(trimmed);
        if (!Number.isNaN(num) && num !== value) {
          onChange(num);
        }
      } else if (trimmed !== value) {
        onChange(trimmed);
      }
    };

    if (editing) {
      return (
        <div
          ref={wrapRef}
          className={compact ? 'inline-block min-w-[64px]' : 'w-full'}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            ref={inputRef}
            type={def.type === 'number' ? 'number' : 'text'}
            step="any"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitDraft();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(false);
              }
            }}
            className={`w-full rounded border border-amber-400/80 bg-white px-1.5 py-0.5 text-stone-800 outline-none ${textSize}`}
          />
        </div>
      );
    }

    const hasVal = value !== null && value !== undefined && String(value).trim() !== '';
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setDraft(hasVal ? String(value) : '');
          setEditing(true);
        }}
        className={`${
          compact ? 'inline-block max-w-[160px]' : 'block w-full'
        } truncate rounded px-1 py-0.5 text-left transition-colors hover:bg-stone-200/50 ${textSize} ${
          hasVal ? 'text-stone-700' : 'text-stone-300 hover:text-stone-400'
        }`}
      >
        {hasVal ? String(value) : placeholder}
      </button>
    );
  }

  // 3. Date
  if (def.type === 'date') {
    const strVal = typeof value === 'string' && value ? value : '';
    return (
      <div
        ref={wrapRef}
        className="relative inline-block max-w-full"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => setEditing((v) => !v)}
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-stone-200/50 ${textSize} ${
            strVal ? 'text-stone-700' : 'text-stone-300 hover:text-stone-400'
          }`}
        >
          {strVal ? (
            <>
              <Calendar size={11} className="shrink-0 text-stone-400" />
              <span>{strVal}</span>
            </>
          ) : (
            <span>{placeholder}</span>
          )}
        </button>

        {editing &&
          menuPos &&
          createPortal(
            <div
              ref={popoverRef}
              data-block-interactive="true"
              onClick={(e) => e.stopPropagation()}
              style={{ top: menuPos.top, left: menuPos.left }}
              className="fixed z-50 w-48 rounded-lg border border-stone-200 bg-white p-2 shadow-lg"
            >
              <div className="mb-1.5 flex gap-1">
                {[
                  { label: '今天', val: addDays(0) },
                  { label: '明天', val: addDays(1) },
                  { label: '下周', val: addDays(7) },
                ].map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      onChange(p.val);
                      setEditing(false);
                    }}
                    className="flex-1 rounded bg-stone-100 py-0.5 text-[11px] text-stone-600 hover:bg-stone-200"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <input
                  type="date"
                  value={strVal}
                  onChange={(e) => {
                    onChange(e.target.value || null);
                    setEditing(false);
                  }}
                  className="min-w-0 flex-1 rounded border border-stone-200 px-1.5 py-0.5 text-xs text-stone-700 outline-none focus:border-amber-500"
                />
                {strVal && (
                  <button
                    type="button"
                    title="清除日期"
                    onClick={() => {
                      onChange(null);
                      setEditing(false);
                    }}
                    className="rounded p-1 text-stone-400 hover:bg-stone-100 hover:text-rose-600"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>,
            document.body,
          )}
      </div>
    );
  }

  // 4. Select & Multi-select
  if (def.type === 'select' || def.type === 'multi_select') {
    const isMulti = def.type === 'multi_select';
    const selectedList: string[] = isMulti
      ? Array.isArray(value)
        ? value
        : typeof value === 'string' && value
          ? [value]
          : []
      : typeof value === 'string' && value
        ? [value]
        : [];

    const options = def.options ?? [];
    const q = filterText.trim().toLowerCase();
    const filteredOptions = q
      ? options.filter((o) => o.label.toLowerCase().includes(q))
      : options;
    const exactExists = options.some((o) => o.label.toLowerCase() === q);

    const toggleOption = (label: string) => {
      if (isMulti) {
        const exists = selectedList.includes(label);
        const next = exists
          ? selectedList.filter((x) => x !== label)
          : [...selectedList, label];
        onChange(next.length > 0 ? next : null);
      } else {
        onChange(selectedList[0] === label ? null : label);
        setEditing(false);
        setFilterText('');
      }
    };

    return (
      <div
        ref={wrapRef}
        className="relative inline-block max-w-full"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => setEditing((v) => !v)}
          className={`flex max-w-full ${
            compact ? 'flex-nowrap overflow-hidden' : 'flex-wrap'
          } items-center gap-1 rounded px-1 py-0.5 text-left transition-colors hover:bg-stone-200/50 ${textSize}`}
        >
          {selectedList.length > 0 ? (
            selectedList.map((label) => (
              <span
                key={label}
                className={`inline-flex shrink-0 whitespace-nowrap items-center rounded px-1.5 py-0.5 text-[11px] font-medium leading-4 ${getOptionStyle(def, label)}`}
              >
                {label}
              </span>
            ))
          ) : (
            <span className="text-stone-300 hover:text-stone-400">{placeholder}</span>
          )}
        </button>

        {editing &&
          menuPos &&
          createPortal(
            <div
              ref={popoverRef}
              data-block-interactive="true"
              onClick={(e) => e.stopPropagation()}
              style={{ top: menuPos.top, left: menuPos.left }}
              className="fixed z-50 w-48 rounded-lg border border-stone-200 bg-white p-1.5 shadow-lg"
            >
              <input
                ref={inputRef}
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && filterText.trim()) {
                    e.preventDefault();
                    toggleOption(filterText.trim());
                    setFilterText('');
                  }
                }}
                placeholder="搜索或新建选项..."
                className="mb-1.5 w-full rounded border border-stone-200 px-2 py-1 text-xs text-stone-700 outline-none focus:border-amber-500"
              />
              <div className="max-h-44 space-y-0.5 overflow-y-auto">
                {filteredOptions.map((opt) => {
                  const active = selectedList.includes(opt.label);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => toggleOption(opt.label)}
                      className={`flex w-full items-center justify-between rounded px-1.5 py-1 text-left text-xs ${
                        active ? 'bg-stone-100' : 'hover:bg-stone-50'
                      }`}
                    >
                      <span
                        className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium ${
                          SELECT_PILL_CLASSES[opt.color]
                        }`}
                      >
                        {opt.label}
                      </span>
                      {active && <Check size={12} className="text-stone-600" />}
                    </button>
                  );
                })}

                {filterText.trim() && !exactExists && (
                  <button
                    type="button"
                    onClick={() => {
                      toggleOption(filterText.trim());
                      setFilterText('');
                    }}
                    className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-xs text-amber-700 hover:bg-amber-50"
                  >
                    <Plus size={12} />
                    <span>新建「{filterText.trim()}」</span>
                  </button>
                )}

                {selectedList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onChange(null);
                      setEditing(false);
                    }}
                    className="mt-1 flex w-full items-center gap-1 border-t border-stone-100 px-1.5 pt-1.5 pb-0.5 text-left text-[11px] text-stone-400 hover:text-rose-600"
                  >
                    <X size={11} />
                    <span>清除</span>
                  </button>
                )}
              </div>
            </div>,
            document.body,
          )}
      </div>
    );
  }

  // 5. Node Link
  const targetId = typeof value === 'string' && value ? value : '';
  const targetNode = targetId ? db.nodes[targetId] : null;
  const targetLabel =
    targetNode && !targetNode.deletedAt ? getNodeDisplayTitle(targetNode) : '';

  return (
    <div
      ref={wrapRef}
      className="relative inline-block max-w-full"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1">
        {targetLabel ? (
          <button
            type="button"
            onClick={() => openPageById(targetId)}
            className={`inward-link truncate rounded px-1 py-0.5 ${textSize}`}
          >
            {targetLabel}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className={`rounded px-1 py-0.5 text-stone-300 hover:bg-stone-200/50 hover:text-stone-400 ${textSize}`}
          >
            {placeholder}
          </button>
        )}
        {targetLabel && (
          <button
            type="button"
            title="更改关联节点"
            onClick={() => setEditing((v) => !v)}
            className="rounded p-0.5 text-stone-300 hover:bg-stone-200/60 hover:text-stone-600"
          >
            <Link2 size={11} />
          </button>
        )}
      </div>

      {editing &&
        menuPos &&
        createPortal(
          <div
            ref={popoverRef}
            data-block-interactive="true"
            onClick={(e) => e.stopPropagation()}
            style={{ top: menuPos.top, left: menuPos.left }}
            className="fixed z-50 w-52 rounded-lg border border-stone-200 bg-white p-1.5 shadow-lg"
          >
            <input
              ref={inputRef}
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="搜索页面..."
              className="mb-1.5 w-full rounded border border-stone-200 px-2 py-1 text-xs text-stone-700 outline-none focus:border-amber-500"
            />
            <div className="max-h-44 space-y-0.5 overflow-y-auto">
              {linkCandidates.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    onChange(n.id);
                    setEditing(false);
                    setFilterText('');
                  }}
                  className="flex w-full items-center gap-1.5 truncate rounded px-2 py-1 text-left text-xs text-stone-700 hover:bg-stone-100"
                >
                  <Link2 size={11} className="shrink-0 text-amber-700" />
                  <span className="truncate">{n.content}</span>
                </button>
              ))}
              {targetId && (
                <button
                  type="button"
                  onClick={() => {
                    onChange(null);
                    setEditing(false);
                  }}
                  className="mt-1 flex w-full items-center gap-1 border-t border-stone-100 px-2 pt-1.5 pb-0.5 text-left text-[11px] text-stone-400 hover:text-rose-600"
                >
                  <X size={11} />
                  <span>清除关联</span>
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
