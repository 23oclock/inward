import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CheckSquare,
  ChevronDown,
  CircleDot,
  Hash,
  Link2,
  Plus,
  Tag,
  Tags,
  Type,
  X,
} from 'lucide-react';
import {
  type PropertyType,
  SYSTEM_TAG_NODE_IDS,
  getAllActiveRootNodes,
  getDirectParentTagNodes,
  getEffectivePropertyIdsForNode,
  getPropertyOwnerTags,
  getSelectableParentTagNodes,
  isTagNode,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { PropertyCell } from './PropertyCell';

const PROPERTY_TYPE_OPTIONS: Array<{ value: PropertyType; label: string }> = [
  { value: 'select', label: '单选' },
  { value: 'multi_select', label: '多选' },
  { value: 'text', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'date', label: '日期' },
  { value: 'checkbox', label: '勾选' },
  { value: 'node_link', label: '关联' },
];

function renderPropertyTypeIcon(type: PropertyType) {
  const cls = 'shrink-0 text-stone-400/80';
  switch (type) {
    case 'text':
      return <Type size={12} className={cls} />;
    case 'number':
      return <Hash size={12} className={cls} />;
    case 'select':
      return <CircleDot size={12} className={cls} />;
    case 'multi_select':
      return <Tags size={12} className={cls} />;
    case 'date':
      return <Calendar size={12} className={cls} />;
    case 'checkbox':
      return <CheckSquare size={12} className={cls} />;
    case 'node_link':
      return <Link2 size={12} className={cls} />;
  }
}

interface AddPropertyPopoverProps {
  nodeId: string;
  existingPropIds: string[];
  onClose: () => void;
  onAdded?: () => void;
  align?: 'left' | 'right';
}

export const AddPropertyPopover: React.FC<AddPropertyPopoverProps> = ({
  nodeId,
  existingPropIds,
  onClose,
  onAdded,
  align = 'left',
}) => {
  const db = useInwardStore((s) => s.db);
  const addPropertyDef = useInwardStore((s) => s.addPropertyDef);
  const setNodeProp = useInwardStore((s) => s.setNodeProp);

  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<PropertyType>('select');
  const ref = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const ownerTagsMap = useMemo(() => getPropertyOwnerTags(db), [db]);

  // Only surface standalone (non-template-owned) properties; tag template properties belong
  // strictly to nodes carrying that #tag and never leak into unrelated pages.
  const globalDefs = useMemo(() => {
    const q = newName.trim().toLowerCase();
    return Object.values(db.propertyDefs)
      .filter((d) => !existingPropIds.includes(d.id))
      .filter((d) => !(ownerTagsMap[d.id] && ownerTagsMap[d.id].length > 0))
      .filter((d) => !q || d.name.toLowerCase().includes(q))
      .sort((a, b) => a.createdAt - b.createdAt);
  }, [db.propertyDefs, existingPropIds, ownerTagsMap, newName]);

  const handleAttachExisting = (propId: string) => {
    const def = db.propertyDefs[propId];
    if (!def) return;
    setNodeProp(nodeId, propId, def.type === 'checkbox' ? false : null);
    onAdded?.();
    onClose();
  };

  const handleCreateAndAttach = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    const def = addPropertyDef(trimmed, newType);
    setNodeProp(nodeId, def.id, def.type === 'checkbox' ? false : null);
    setNewName('');
    onAdded?.();
    onClose();
  };

  return (
    <div
      ref={ref}
      data-block-interactive="true"
      onClick={(e) => e.stopPropagation()}
      className={`absolute top-full z-40 mt-1.5 w-64 rounded-xl border border-stone-200/90 bg-white p-2.5 shadow-xl ${
        align === 'right' ? 'right-0' : 'left-0'
      }`}
    >
      {globalDefs.length > 0 && (
        <div className="mb-2 border-b border-stone-100 pb-2">
          <div className="mb-1 px-1 text-[11px] font-medium text-stone-400">
            通用属性
          </div>
          <div className="max-h-28 space-y-0.5 overflow-y-auto">
            {globalDefs.map((def) => (
              <button
                key={def.id}
                type="button"
                onClick={() => handleAttachExisting(def.id)}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-stone-700 hover:bg-stone-100"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {renderPropertyTypeIcon(def.type)}
                  <span className="truncate">{def.name}</span>
                </span>
                <span className="shrink-0 text-[10px] text-stone-400">
                  {PROPERTY_TYPE_OPTIONS.find((t) => t.value === def.type)?.label}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={handleCreateAndAttach} className="space-y-2">
        <div className="px-1 text-[11px] font-medium text-stone-400">新建属性</div>
        <input
          ref={inputRef}
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="属性名称（如 评分、作者、状态）"
          className="w-full rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs text-stone-800 outline-none focus:border-amber-500"
        />
        <div className="flex flex-wrap gap-1">
          {PROPERTY_TYPE_OPTIONS.map((t) => (
            <button
              key={t.value}
              type="button"
              onClick={() => setNewType(t.value)}
              className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                newType === t.value
                  ? 'bg-stone-900 text-white'
                  : 'bg-stone-100 text-stone-600 hover:bg-stone-200/80'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="submit"
          disabled={!newName.trim()}
          className="flex w-full items-center justify-center gap-1 rounded-lg bg-stone-900 py-1.5 text-xs font-medium text-white transition-colors hover:bg-stone-700 disabled:opacity-35"
        >
          <Plus size={12} />
          添加属性
        </button>
      </form>
    </div>
  );
};

interface NodePropertiesBarProps {
  nodeId: string;
  open: boolean;
  onClose: () => void;
  className?: string;
}

export const NodePropertiesBar: React.FC<NodePropertiesBarProps> = ({
  nodeId,
  open,
  onClose,
  className = '',
}) => {
  const db = useInwardStore((s) => s.db);
  const node = useInwardStore((s) => s.db.nodes[nodeId]);
  const setNodeProp = useInwardStore((s) => s.setNodeProp);
  const removeNodeProp = useInwardStore((s) => s.removeNodeProp);
  const addTagToNode = useInwardStore((s) => s.addTagToNode);
  const removeTagFromNode = useInwardStore((s) => s.removeTagFromNode);
  const setTagExtends = useInwardStore((s) => s.setTagExtends);
  const addParentTagByTitle = useInwardStore((s) => s.addParentTagByTitle);
  const openPageById = useInwardStore((s) => s.openPageById);
  const openPageByTitle = useInwardStore((s) => s.openPageByTitle);

  const [addPropOpen, setAddPropOpen] = useState(false);
  const [addTagOpen, setAddTagOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const tagInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setAddPropOpen(false);
    setAddTagOpen(false);
    setTagDraft('');
  }, [nodeId, open]);

  useEffect(() => {
    if (addTagOpen) {
      setTimeout(() => tagInputRef.current?.focus(), 10);
    }
  }, [addTagOpen]);

  const effectivePropIds = useMemo(
    () => (node && !node.deletedAt ? getEffectivePropertyIdsForNode(db, node) : []),
    [db, node],
  );

  const rootTagId = SYSTEM_TAG_NODE_IDS['标签'];
  const isRootMetaTag = node?.id === rootTagId;
  const isNodeTag = useMemo(
    () => (node && !node.deletedAt ? isTagNode(db, node) : false),
    [db, node],
  );
  const explicitExtendsIds = useMemo(
    () =>
      (node?.extendsTagIds ?? []).filter(
        (id) => id !== rootTagId && Boolean(db.nodes[id] && !db.nodes[id].deletedAt),
      ),
    [db, node, rootTagId],
  );

  const suggestedTags = useMemo(() => {
    if (!addTagOpen || !node || isRootMetaTag) return [];
    const q = tagDraft.trim().toLowerCase();
    if (isNodeTag) {
      const sel = getSelectableParentTagNodes(db, node.id);
      return [...sel.systemTags, ...sel.userTags]
        .filter((r) => !explicitExtendsIds.includes(r.id))
        .filter(
          (r) =>
            !q ||
            (r.content || '').toLowerCase().includes(q) ||
            (r.systemTag || '').toLowerCase().includes(q),
        )
        .slice(0, 8);
    }
    return getAllActiveRootNodes(db)
      .filter(
        (r) =>
          !r.isJournal &&
          r.id !== node.id &&
          (!r.isSystem || r.id === rootTagId) &&
          !node.tags.includes(r.normalizedTitle ?? '') &&
          (!q || (r.normalizedTitle ?? '').includes(q)),
      )
      .sort((a, b) => (b.schemaPropertyIds?.length ?? 0) - (a.schemaPropertyIds?.length ?? 0))
      .slice(0, 8);
  }, [addTagOpen, db, node, tagDraft, isRootMetaTag, isNodeTag, explicitExtendsIds, rootTagId]);

  const directParentTags = useMemo(
    () => (node && !node.deletedAt ? getDirectParentTagNodes(db, node.id) : []),
    [db, node],
  );

  if (!open || !node || node.deletedAt) return null;

  const isRoot = node.parentId === null;
  const parentLabelSet = new Set<string>();
  for (const p of directParentTags) {
    if (p.content) parentLabelSet.add(p.content.toLowerCase());
    if (p.systemTag) parentLabelSet.add(p.systemTag.toLowerCase());
  }
  const visibleUserTags = node.tags.filter((t) => !parentLabelSet.has(t.toLowerCase()));

  const commitNewTag = (raw: string, pickedNodeId?: string) => {
    if (isNodeTag) {
      if (pickedNodeId) {
        if (!explicitExtendsIds.includes(pickedNodeId)) {
          setTagExtends(nodeId, [...explicitExtendsIds, pickedNodeId]);
        }
      } else {
        addParentTagByTitle(nodeId, raw);
      }
    } else {
      const clean = raw.trim().replace(/^#+/, '');
      if (clean) {
        addTagToNode(nodeId, clean);
      }
    }
    setTagDraft('');
    setAddTagOpen(false);
  };

  // Expanded refined warm-paper stationery card
  return (
    <div
      data-block-interactive="true"
      className={`mb-5 overflow-visible rounded-xl border border-stone-200/80 bg-[#f9f7f3]/90 shadow-[0_1px_2px_rgba(28,25,23,0.04)] ${className}`}
    >
      {/* Subtle card header */}
      <div className="flex items-center justify-between border-b border-stone-200/55 px-3.5 py-1.5">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-stone-500 transition-colors hover:text-stone-800"
        >
          <ChevronDown size={13} className="text-stone-400" />
          <span>属性</span>
        </button>

        <div className="relative flex items-center gap-1">
          <button
            type="button"
            onClick={() => setAddPropOpen((v) => !v)}
            className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-stone-400 transition-colors hover:bg-stone-200/60 hover:text-stone-700"
          >
            <Plus size={11} />
            <span>添加属性</span>
          </button>
          {addPropOpen && (
            <AddPropertyPopover
              nodeId={nodeId}
              existingPropIds={effectivePropIds}
              onClose={() => setAddPropOpen(false)}
              align="right"
            />
          )}
        </div>
      </div>

      {/* Hairline-divided property rows */}
      <div className="divide-y divide-stone-200/45 px-3.5">
        {/* Root-node Tags row (no '#' prefix!) */}
        {isRoot && (
          <div className="flex items-center gap-3 py-2 text-xs">
            <span className="flex w-24 shrink-0 items-center gap-1.5 text-stone-400">
              <Tag size={12} className="shrink-0 text-stone-400/80" />
              <span className="truncate">标签</span>
            </span>
            <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {directParentTags.map((parentTag) => {
                const isExplicitParent = explicitExtendsIds.includes(parentTag.id);
                return (
                  <span
                    key={parentTag.id}
                    className="inline-flex items-center gap-0.5 px-0.5 py-0.5 text-xs text-stone-500 transition-colors hover:text-stone-800"
                  >
                    <button
                      type="button"
                      onClick={() => openPageById(parentTag.id)}
                      title={`直接继承自「${parentTag.content || parentTag.systemTag}」`}
                      className="leading-4"
                    >
                      <span className="opacity-55">#</span>
                      {parentTag.content || parentTag.systemTag}
                    </button>
                    {isExplicitParent && (
                      <button
                        type="button"
                        title="移除父标签继承"
                        onClick={() =>
                          setTagExtends(
                            nodeId,
                            explicitExtendsIds.filter((id) => id !== parentTag.id),
                          )
                        }
                        className="text-stone-400 transition-colors hover:text-rose-600"
                      >
                        <X size={10} />
                      </button>
                    )}
                  </span>
                );
              })}
              {visibleUserTags.map((tag) => (
                <span
                  key={tag}
                  className="group/tag inline-flex items-center gap-0.5 px-0.5 py-0.5 text-xs text-amber-800/80 transition-colors hover:text-amber-950"
                >
                  <button
                    type="button"
                    onClick={() => openPageByTitle(tag)}
                    className="leading-4"
                  >
                    <span className="opacity-55">#</span>
                    {tag}
                  </button>
                  <button
                    type="button"
                    title="移除标签"
                    onClick={() => removeTagFromNode(nodeId, tag)}
                    className="text-amber-600/60 transition-colors hover:text-rose-600"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}

              {!isRootMetaTag &&
                (addTagOpen ? (
                  <div className="relative">
                    <input
                      ref={tagInputRef}
                      type="text"
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      onBlur={() => setTimeout(() => setAddTagOpen(false), 150)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          commitNewTag(tagDraft);
                        } else if (e.key === 'Escape') {
                          setTagDraft('');
                          setAddTagOpen(false);
                        }
                      }}
                      placeholder={isNodeTag ? '输入父标签名...' : '输入标签名...'}
                      className="w-28 rounded-md border border-amber-400 bg-white px-2 py-0.5 text-[11.5px] text-stone-800 outline-none"
                    />
                    {suggestedTags.length > 0 && (
                      <div className="absolute left-0 top-full z-40 mt-1 w-44 rounded-lg border border-stone-200 bg-white p-1 shadow-lg">
                        {suggestedTags.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              commitNewTag(t.content || t.systemTag || '', t.id);
                            }}
                            className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs text-stone-700 hover:bg-stone-100"
                          >
                            <span className="truncate">{t.content || t.systemTag}</span>
                            {t.systemTag ? (
                              <span className="text-[10px] text-stone-400">系统</span>
                            ) : (t.schemaPropertyIds?.length ?? 0) > 0 ? (
                              <span className="text-[10px] text-amber-600">模板</span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setAddTagOpen(true)}
                    className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-stone-400 transition-colors hover:bg-stone-200/60 hover:text-stone-700"
                  >
                    <Plus size={11} />
                    <span>添加</span>
                  </button>
                ))}
            </div>
          </div>
        )}

        {/* Effective properties (explicit + Supertag inherited) */}
        {effectivePropIds.map((propId) => {
          const def = db.propertyDefs[propId];
          if (!def) return null;
          const isExplicit = propId in (node.properties || {});
          const val = node.properties?.[propId] ?? null;

          return (
            <div
              key={propId}
              className="group/row flex items-center gap-3 py-1.5 text-xs"
            >
              <span className="flex w-24 shrink-0 items-center gap-1.5 text-stone-400">
                {renderPropertyTypeIcon(def.type)}
                <span className="truncate">{def.name}</span>
              </span>
              <div className="min-w-0 flex-1">
                <PropertyCell
                  def={def}
                  value={val}
                  compact={true}
                  onChange={(nextVal) => setNodeProp(nodeId, propId, nextVal)}
                />
              </div>
              {isExplicit && (
                <button
                  type="button"
                  title="移除该属性"
                  onClick={() => removeNodeProp(nodeId, propId)}
                  className="shrink-0 rounded p-0.5 text-stone-300 opacity-0 transition-opacity hover:bg-stone-200/70 hover:text-rose-600 group-hover/row:opacity-100"
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })}

        {!isRoot && effectivePropIds.length === 0 && (
          <div className="py-2.5 text-center text-[11px] text-stone-400">
            暂无属性，点击右上角「添加属性」创建
          </div>
        )}
      </div>
    </div>
  );
};
