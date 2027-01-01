import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Plus, SlidersHorizontal, Trash2, X } from 'lucide-react';
import {
  SYSTEM_TAG_NODE_IDS,
  getAllActiveRootNodes,
  getAncestors,
  getDirectParentTagNodes,
  getEffectivePropertyIdsForNode,
  getJournalNodes,
  getNodeDisplayTitle,
  getSelectableParentTagNodes,
  getTodayDateString,
  isTagNode,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { clientKernel } from '../kernel/clientKernel';
import { BlockNode } from './BlockNode';
import { LinkedReferences } from './LinkedReferences';
import { NodePropertiesBar } from './NodePropertiesBar';
import { NodeViewSection } from './NodeViewSection';
import { RichInlineContent } from './RichInlineContent';
import { TagAggregationSection } from './TagAggregationSection';
import { confirmAndDeletePage } from '../utils/confirmDeletePage';

interface PageEditorViewProps {
  isMobile: boolean;
}

export const PageEditorView: React.FC<PageEditorViewProps> = ({ isMobile }) => {
  const db = useInwardStore((s) => s.db);
  const viewMode = useInwardStore((s) => s.viewMode);
  const activePageId = useInwardStore((s) => s.activePageId);
  const zoomedBlockId = useInwardStore((s) => s.zoomedBlockId);
  const zoomedBlock = useInwardStore((s) =>
    s.zoomedBlockId ? s.db.nodes[s.zoomedBlockId] : null,
  );
  const openJournals = useInwardStore((s) => s.openJournals);
  const openPageById = useInwardStore((s) => s.openPageById);
  const openPageByTitle = useInwardStore((s) => s.openPageByTitle);
  const openInRightSidebar = useInwardStore((s) => s.openInRightSidebar);
  const openPageTitleInRightSidebar = useInwardStore((s) => s.openPageTitleInRightSidebar);
  const addTagToNode = useInwardStore((s) => s.addTagToNode);
  const removeTagFromNode = useInwardStore((s) => s.removeTagFromNode);
  const setTagExtends = useInwardStore((s) => s.setTagExtends);
  const addParentTagByTitle = useInwardStore((s) => s.addParentTagByTitle);
  const renamePageTitle = useInwardStore((s) => s.renamePageTitle);
  const addChildToBlock = useInwardStore((s) => s.addChildToBlock);
  const startEditingBlock = useInwardStore((s) => s.startEditingBlock);
  const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
  const fullWidth = useInwardStore((s) => s.fullWidth);
  const orgCycleGlobalView = useInwardStore((s) => s.orgCycleGlobalView);
  const toggleJournalCollapsed = useInwardStore((s) => s.toggleJournalCollapsed);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [propsOpen, setPropsOpen] = useState(false);
  const [titleTagOpen, setTitleTagOpen] = useState(false);
  const [titleTagDraft, setTitleTagDraft] = useState('');
  const [titleOverflowOpen, setTitleOverflowOpen] = useState(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const titleTagInputRef = useRef<HTMLInputElement | null>(null);
  const titleOverflowRef = useRef<HTMLDivElement | null>(null);
  const hadActiveBeforeBlankClickRef = useRef(false);
  const titleLastTapAtRef = useRef<number>(0);
  const journalTapRef = useRef<{ id: string; at: number } | null>(null);

  useEffect(() => {
    setEditingTitle(false);
    setPropsOpen(false);
    setTitleTagOpen(false);
    setTitleTagDraft('');
    setTitleOverflowOpen(false);
  }, [activePageId, zoomedBlockId, viewMode]);

  useEffect(() => {
    if (titleTagOpen) {
      setTitleOverflowOpen(false);
      setTimeout(() => titleTagInputRef.current?.focus(), 10);
    }
  }, [titleTagOpen]);

  useEffect(() => {
    if (!titleOverflowOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (titleOverflowRef.current && !titleOverflowRef.current.contains(e.target as Node)) {
        setTitleOverflowOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTitleOverflowOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [titleOverflowOpen]);

  useEffect(() => {
    if (editingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [editingTitle]);

  const journals = useMemo(() => getJournalNodes(db), [db]);

  const isFullWidth = !isMobile && fullWidth;
  const containerClass = `mx-auto w-full ${
    isFullWidth ? 'max-w-6xl' : 'max-w-3xl'
  } flex-1 transition-[max-width] duration-150 ${
    isMobile
      ? 'px-[var(--inward-mobile-padding,14px)] pt-2 pb-20'
      : `${isFullWidth ? '' : 'inward-margin-tags-host '}px-12 pt-3 pb-16`
  }`;
  const titleInset = isMobile ? 'px-1' : '';
  const pageTitleClass = `font-semibold tracking-tight text-stone-900 ${
    isMobile
      ? 'text-[length:var(--inward-title-font-size-mobile,21px)]'
      : 'text-[length:var(--inward-title-font-size,24px)] leading-tight'
  }`;

  if (viewMode === 'journals') {
    const todayDate = getTodayDateString();
    const handleJournalTitleClick = (journalId: string) => {
      const now = Date.now();
      const prev = journalTapRef.current;
      if (prev && prev.id === journalId && now - prev.at < 280) {
        journalTapRef.current = null;
        toggleJournalCollapsed(journalId);
        openPageById(journalId);
        return;
      }
      journalTapRef.current = { id: journalId, at: now };
      toggleJournalCollapsed(journalId);
    };
    return (
      <div className="flex min-h-full flex-col">
        <div className={containerClass}>
          <div>
            {journals.map((journal, idx) => {
              const isHistorical = Boolean(
                journal.journalDate && journal.journalDate !== todayDate,
              );
              const isCollapsed = Boolean(journal.collapsed);
              return (
                <article
                  key={journal.id}
                  className={`pt-3.5 first:pt-0 ${isCollapsed ? 'pb-2' : 'pb-7'} ${
                    !isCollapsed && idx < journals.length - 1
                      ? 'border-b border-stone-200/60'
                      : ''
                  }`}
                >
                  <div
                    onClick={() => handleJournalTitleClick(journal.id)}
                    title="单击折叠/展开该日，双击进入独立页面"
                    className={`group flex cursor-pointer select-none items-center justify-between gap-2 ${
                      isCollapsed ? 'mb-0' : 'mb-2'
                    } ${titleInset}`}
                  >
                    <button
                      type="button"
                      className={`text-left hover:text-stone-600 ${pageTitleClass}`}
                    >
                      {getNodeDisplayTitle(journal)}
                    </button>
                    {isHistorical && (
                      <button
                        type="button"
                        title="删除历史日记"
                        aria-label="删除历史日记"
                        onClick={(e) => {
                          e.stopPropagation();
                          confirmAndDeletePage(journal.id);
                        }}
                        className={`rounded-md p-1 text-stone-400 transition-opacity hover:bg-rose-50 hover:text-rose-600 ${
                          isMobile
                            ? 'opacity-60'
                            : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                        }`}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  {!isCollapsed && (
                  <div>
                    {journal.children.filter((cid) => db.nodes[cid] && !db.nodes[cid].deletedAt)
                      .length > 0 ? (
                      journal.children.map((bid) => (
                        <BlockNode key={bid} blockId={bid} isMobile={isMobile} />
                      ))
                    ) : (
                      <div className="group/empty min-h-[28px]">
                        <button
                          type="button"
                          data-block-interactive="true"
                          onClick={() => addChildToBlock(journal.id)}
                          className={`flex items-center gap-1.5 py-1 text-[13px] text-stone-400 transition-opacity hover:text-stone-700 ${
                            isMobile
                              ? 'opacity-60'
                              : 'opacity-0 group-hover/empty:opacity-100 focus:opacity-100'
                          } ${titleInset}`}
                        >
                          <Plus size={14} />
                          添加节点
                        </button>
                      </div>
                    )}
                  </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // Single root node view or zoomed-node view
  const page = activePageId ? db.nodes[activePageId] : null;
  if (!page || page.deletedAt) {
    return (
      <div className="flex min-h-full flex-col">
        <div className={`${containerClass} flex flex-col items-start gap-3 py-12 text-stone-500`}>
          <p className="text-sm">当前页面不存在或已被移入回收站。</p>
          <button
            type="button"
            onClick={openJournals}
            className="rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-700"
          >
            返回日记
          </button>
        </div>
      </div>
    );
  }

  const ancestors = zoomedBlock
    ? getAncestors(db, zoomedBlock.id).filter((a) => a.parentId !== null)
    : [];
  const pageDisplayTitle = getNodeDisplayTitle(page);
  const activeNode = zoomedBlock ?? page;
  const isViewCanvas = Boolean(activeNode.viewConfig);
  const viewExcludeIds = zoomedBlock
    ? new Set<string>([page.id, ...ancestors.map((a) => a.id), zoomedBlock.id])
    : new Set<string>([page.id]);
  const activeContainerClass = containerClass;

  const activePageChildren = page.children.filter((cid) => {
    const c = db.nodes[cid];
    return Boolean(c && !c.deletedAt);
  });
  const activeZoomChildren = zoomedBlock
    ? zoomedBlock.children.filter((cid) => {
        const c = db.nodes[cid];
        return Boolean(c && !c.deletedAt);
      })
    : [];

  const commitPageRename = (focusFirstChildAfter = false) => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== page.content) {
      renamePageTitle(page.id, trimmed);
    }
    if (focusFirstChildAfter) {
      if (activePageChildren.length > 0) {
        startEditingBlock(activePageChildren[0], 0);
      } else {
        addChildToBlock(page.id);
      }
    }
  };

  const startRename = () => {
    if (page.isJournal) return;
    setTitleDraft(page.content);
    setEditingTitle(true);
  };

  return (
    <div className="flex min-h-full flex-col">
      <div className={activeContainerClass}>
        {zoomedBlock ? (
          <>
            {/* Breadcrumbs: plain, quiet text */}
            <nav
              className={`mb-3 flex flex-wrap items-center gap-0.5 text-xs text-stone-400 ${titleInset}`}
            >
              <button
                type="button"
                onClick={() => zoomToBlock(null)}
                className="rounded px-0.5 hover:text-stone-800"
              >
                <RichInlineContent
                  content={pageDisplayTitle}
                  stripTodoPrefix={false}
                  inlineOnly={true}
                  interactiveLinks={false}
                />
              </button>
              {ancestors.map((a) => (
                <React.Fragment key={a.id}>
                  <ChevronRight size={12} className="text-stone-300" />
                  <button
                    type="button"
                    onClick={() => zoomToBlock(a.id)}
                    className="max-w-[180px] truncate rounded px-0.5 hover:text-stone-800"
                  >
                    {a.content.trim() ? (
                      <RichInlineContent
                        content={a.content}
                        inlineOnly={true}
                        interactiveLinks={false}
                      />
                    ) : (
                      '未命名'
                    )}
                  </button>
                </React.Fragment>
              ))}
            </nav>

            {/* The zoomed node itself, rendered exactly like body text, with hover-reveal properties trigger in left gutter */}
            <div className={`group/title relative mb-1 ${!isMobile ? '-ml-6 pl-6' : 'flex items-center justify-between gap-2'}`}>
              {!isMobile && (
                <button
                  type="button"
                  title={propsOpen ? '收起节点属性' : '节点属性'}
                  aria-label="节点属性"
                  onClick={() => setPropsOpen((v) => !v)}
                  className={`absolute left-0.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-stone-400 transition-opacity hover:bg-stone-200/70 hover:text-stone-700 ${
                    propsOpen
                      ? 'opacity-100 text-stone-700'
                      : 'opacity-0 group-hover/title:opacity-100 focus:opacity-100'
                  }`}
                >
                  <SlidersHorizontal size={12} />
                </button>
              )}
              <div className="min-w-0 flex-1">
                <BlockNode blockId={zoomedBlock.id} isMobile={isMobile} isZoomRoot={true} />
              </div>
              {isMobile && (
                <button
                  type="button"
                  aria-label="节点属性"
                  onClick={() => setPropsOpen((v) => !v)}
                  className={`shrink-0 rounded-md p-1.5 transition-colors ${
                    propsOpen ? 'bg-stone-200/70 text-stone-700' : 'text-stone-400/60'
                  }`}
                >
                  <SlidersHorizontal size={14} />
                </button>
              )}
            </div>

            {/* Unified Node Properties Bar for zoomed node (hidden until toggled) */}
            <NodePropertiesBar
              nodeId={zoomedBlock.id}
              open={propsOpen}
              onClose={() => setPropsOpen(false)}
              className={titleInset}
            />
          </>
        ) : (
          <>
            {(() => {
              const rootTagId = SYSTEM_TAG_NODE_IDS['标签'];
              const isRootMetaTag = page.id === rootTagId;
              const isPageTag = !page.isJournal && isTagNode(db, page);
              const directParentTags = !page.isJournal
                ? getDirectParentTagNodes(db, page.id)
                : [];
              const explicitExtendsIds = (page.extendsTagIds ?? []).filter(
                (id) => id !== rootTagId && Boolean(db.nodes[id] && !db.nodes[id].deletedAt),
              );
              const parentLabelSet = new Set<string>();
              for (const p of directParentTags) {
                if (p.content) parentLabelSet.add(p.content.toLowerCase());
                if (p.systemTag) parentLabelSet.add(p.systemTag.toLowerCase());
              }
              const visibleUserTags = !page.isJournal
                ? page.tags.filter((t) => !parentLabelSet.has(t.toLowerCase()))
                : [];
              const propCount = !page.isJournal
                ? getEffectivePropertyIdsForNode(db, page).length +
                  (page.tags.length > 0 || directParentTags.length > 0 ? 1 : 0)
                : 0;
              const qTag = titleTagDraft.trim().toLowerCase();
              const suggestedTitleTags =
                titleTagOpen && !page.isJournal && !isRootMetaTag
                  ? isPageTag
                    ? (() => {
                        const sel = getSelectableParentTagNodes(db, page.id);
                        return [...sel.systemTags, ...sel.userTags]
                          .filter((r) => !explicitExtendsIds.includes(r.id))
                          .filter(
                            (r) =>
                              !qTag ||
                              (r.content || '').toLowerCase().includes(qTag) ||
                              (r.systemTag || '').toLowerCase().includes(qTag),
                          )
                          .slice(0, 8);
                      })()
                    : getAllActiveRootNodes(db)
                        .filter(
                          (r) =>
                            !r.isJournal &&
                            r.id !== page.id &&
                            (!r.isSystem || r.id === rootTagId) &&
                            !page.tags.includes(r.normalizedTitle ?? '') &&
                            !parentLabelSet.has((r.normalizedTitle ?? '').toLowerCase()) &&
                            (!qTag || (r.normalizedTitle ?? '').includes(qTag)),
                        )
                        .sort(
                          (a, b) =>
                            (b.schemaPropertyIds?.length ?? 0) -
                            (a.schemaPropertyIds?.length ?? 0),
                        )
                        .slice(0, 8)
                  : [];
              const commitTitleTag = (raw: string, pickedNodeId?: string) => {
                if (isPageTag) {
                  if (pickedNodeId) {
                    if (!explicitExtendsIds.includes(pickedNodeId)) {
                      setTagExtends(page.id, [...explicitExtendsIds, pickedNodeId]);
                    }
                  } else {
                    addParentTagByTitle(page.id, raw);
                  }
                } else {
                  const clean = raw.trim().replace(/^#+/, '');
                  if (clean) {
                    addTagToNode(page.id, clean);
                  }
                }
                setTitleTagDraft('');
                setTitleTagOpen(false);
              };

              return (
                <div
                  className={`group/title relative mb-2 ${
                    !isMobile && !page.isJournal ? '-ml-6 pl-6' : ''
                  } ${isMobile && !page.isJournal ? 'flex items-center justify-between gap-1.5' : ''}`}
                >
                  {!isMobile && !page.isJournal && (
                    <button
                      type="button"
                      title={
                        propsOpen
                          ? '收起页面属性'
                          : propCount > 0
                            ? `页面属性 (${propCount})`
                            : '添加页面属性'
                      }
                      aria-label="页面属性"
                      onClick={() => setPropsOpen((v) => !v)}
                      className={`absolute left-0 top-1/2 flex h-6 w-5 -translate-y-1/2 items-center justify-center rounded text-stone-400 transition-opacity hover:bg-stone-200/70 hover:text-stone-700 ${
                        propsOpen
                          ? 'opacity-100 text-stone-700'
                          : 'opacity-0 group-hover/title:opacity-100 focus:opacity-100'
                      }`}
                    >
                      <SlidersHorizontal size={13} />
                    </button>
                  )}

                  {editingTitle ? (
                    <input
                      ref={titleInputRef}
                      type="text"
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onBlur={() => commitPageRename(false)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          commitPageRename(true);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setEditingTitle(false);
                        }
                      }}
                      className={`block w-full bg-transparent outline-none ${pageTitleClass} ${titleInset}`}
                    />
                  ) : (
                    <div
                      onClick={() => orgCycleGlobalView([page.id])}
                      title="点击循环折叠/展开全页节点"
                      className={`relative flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-3 ${titleInset}`}
                    >
                      <h1
                        onClick={(e) => {
                          if (page.isJournal || page.isSystem) return;
                          e.stopPropagation();
                          if (isMobile) {
                            const now = Date.now();
                            if (now - titleLastTapAtRef.current < 280) {
                              titleLastTapAtRef.current = 0;
                              startRename();
                            } else {
                              titleLastTapAtRef.current = now;
                              orgCycleGlobalView([page.id]);
                            }
                          } else {
                            startRename();
                          }
                        }}
                        title={
                          page.isJournal || page.isSystem
                            ? '点击循环折叠/展开全页节点'
                            : isMobile
                              ? '单击循环折叠/展开，双击重命名'
                              : '点击重命名'
                        }
                        className={`min-w-0 ${pageTitleClass} ${
                          page.isJournal || page.isSystem
                            ? 'cursor-pointer'
                            : isMobile
                              ? 'cursor-pointer'
                              : 'cursor-text'
                        }`}
                      >
                        <RichInlineContent
                          content={pageDisplayTitle}
                          stripTodoPrefix={false}
                          inlineOnly={true}
                          interactiveLinks={false}
                        />
                      </h1>

                      {/* Tags pinned to the right outer margin rail: single-line + overflow popover */}
                      {!page.isJournal && (() => {
                        type TitleTagChip =
                          | {
                              kind: 'parent';
                              key: string;
                              id: string;
                              label: string;
                              removable: boolean;
                            }
                          | {
                              kind: 'user';
                              key: string;
                              tag: string;
                              label: string;
                              removable: true;
                            };
                        const allTitleTags: TitleTagChip[] = [
                          ...directParentTags.map((parentTag) => ({
                            kind: 'parent' as const,
                            key: `p-${parentTag.id}`,
                            id: parentTag.id,
                            label: parentTag.content || parentTag.systemTag || parentTag.id,
                            removable: explicitExtendsIds.includes(parentTag.id),
                          })),
                          ...visibleUserTags.map((tag) => ({
                            kind: 'user' as const,
                            key: `u-${tag}`,
                            tag,
                            label: tag,
                            removable: true as const,
                          })),
                        ];
                        const MAX_TITLE_INLINE = 2;
                        const inlineTitleTags = allTitleTags.slice(0, MAX_TITLE_INLINE);
                        const titleOverflowCount = Math.max(
                          0,
                          allTitleTags.length - MAX_TITLE_INLINE,
                        );

                        const renderChip = (chip: TitleTagChip, inPopover: boolean) => {
                          const isParent = chip.kind === 'parent';
                          return (
                            <span
                              key={chip.key}
                              className={`group/ptag inline-flex ${
                                inPopover ? '' : 'max-w-[78px]'
                              } items-center gap-0.5 px-0.5 text-[13px] transition-colors ${
                                isParent
                                  ? 'text-stone-400 hover:text-stone-700'
                                  : 'text-amber-800/75 hover:text-amber-950'
                              }`}
                            >
                              <button
                                type="button"
                                title={
                                  isParent
                                    ? `#${chip.label}（直接继承，点击打开，Shift+点击右侧打开）`
                                    : `#${chip.label}（点击打开标签页，Shift+点击右侧打开）`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setTitleOverflowOpen(false);
                                  if (isParent) {
                                    if (e.shiftKey) openInRightSidebar(chip.id);
                                    else openPageById(chip.id);
                                  } else {
                                    if (e.shiftKey) openPageTitleInRightSidebar(chip.tag);
                                    else openPageByTitle(chip.tag);
                                  }
                                }}
                                className={inPopover ? 'leading-4' : 'truncate leading-4'}
                              >
                                <span className="opacity-55">#</span>
                                {chip.label}
                              </button>
                              {chip.removable && (
                                <button
                                  type="button"
                                  title={isParent ? '移除父标签继承' : '移除标签'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isParent) {
                                      setTagExtends(
                                        page.id,
                                        explicitExtendsIds.filter((id) => id !== chip.id),
                                      );
                                    } else {
                                      removeTagFromNode(page.id, chip.tag);
                                    }
                                  }}
                                  className={`ml-0.5 shrink-0 ${
                                    inPopover ? 'inline-flex' : 'hidden group-hover/ptag:inline-flex'
                                  } ${
                                    isParent
                                      ? 'text-stone-400 hover:text-rose-600'
                                      : 'text-amber-600/60 hover:text-rose-600'
                                  }`}
                                >
                                  <X size={10} />
                                </button>
                              )}
                            </span>
                          );
                        };

                        return (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className={`inward-tag-rail-title flex shrink-0 flex-nowrap items-center justify-end gap-1 transition-opacity duration-150 ${
                              titleTagOpen || titleOverflowOpen ? 'z-30' : ''
                            } ${
                              isMobile || titleTagOpen || titleOverflowOpen || propsOpen
                                ? 'opacity-100'
                                : 'opacity-0 group-hover/title:opacity-100 focus-within:opacity-100'
                            }`}
                          >
                            {inlineTitleTags.map((chip) => renderChip(chip, false))}

                            {titleOverflowCount > 0 && (
                              <div
                                ref={titleOverflowRef}
                                className="relative shrink-0"
                                onMouseEnter={() => setTitleOverflowOpen(true)}
                                onMouseLeave={() => setTitleOverflowOpen(false)}
                              >
                                <button
                                  type="button"
                                  title={`还有 ${titleOverflowCount} 个标签（共 ${allTitleTags.length} 个）`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setTitleOverflowOpen((v) => !v);
                                  }}
                                  className="inline-flex items-center px-1 text-[11.5px] font-medium leading-4 text-stone-400 transition-colors hover:text-stone-700"
                                >
                                  +{titleOverflowCount}
                                </button>

                                {titleOverflowOpen && (
                                  <div className="absolute right-0 top-full z-40 pt-1">
                                    <div className="w-56 whitespace-normal rounded-xl border border-stone-200/90 bg-white p-2 shadow-lg">
                                      <div className="mb-1.5 px-0.5 text-[10.5px] font-medium text-stone-400">
                                        全部标签 ({allTitleTags.length})
                                      </div>
                                      <div className="flex flex-wrap gap-1.5">
                                        {allTitleTags.map((chip) => renderChip(chip, true))}
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}

                            {!isRootMetaTag &&
                              (titleTagOpen ? (
                                <div className="relative shrink-0" data-block-interactive="true">
                                  <input
                                    ref={titleTagInputRef}
                                    type="text"
                                    value={titleTagDraft}
                                    onChange={(e) => setTitleTagDraft(e.target.value)}
                                    onBlur={() => setTimeout(() => setTitleTagOpen(false), 150)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                        e.preventDefault();
                                        commitTitleTag(titleTagDraft);
                                      } else if (e.key === 'Escape') {
                                        setTitleTagDraft('');
                                        setTitleTagOpen(false);
                                      }
                                    }}
                                    placeholder={isPageTag ? '添加父标签...' : '添加标签...'}
                                    className="w-28 rounded border border-amber-400 bg-white px-2 py-0.5 text-xs text-stone-800 outline-none"
                                  />
                                  {suggestedTitleTags.length > 0 && (
                                    <div className="absolute right-0 top-full z-40 mt-1 w-48 whitespace-normal rounded-lg border border-stone-200 bg-white p-1 shadow-lg">
                                      {suggestedTitleTags.map((t) => (
                                        <button
                                          key={t.id}
                                          type="button"
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            commitTitleTag(t.content || t.systemTag || '', t.id);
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
                                  title={isPageTag ? '添加父标签（支持多继承）' : '添加标签'}
                                  aria-label={isPageTag ? '添加父标签' : '添加标签'}
                                  onClick={() => setTitleTagOpen(true)}
                                  className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-stone-400 transition-opacity hover:bg-stone-200/60 hover:text-stone-700 ${
                                    isMobile
                                      ? 'opacity-70'
                                      : 'opacity-0 group-hover/title:opacity-100 focus:opacity-100'
                                  }`}
                                >
                                  <Plus size={13} />
                                </button>
                              ))}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {isMobile && !page.isJournal && (
                    <button
                      type="button"
                      aria-label="页面属性"
                      onClick={() => setPropsOpen((v) => !v)}
                      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded transition-colors ${
                        propsOpen ? 'bg-stone-200/70 text-stone-700' : 'text-stone-400/70'
                      }`}
                    >
                      <SlidersHorizontal size={13} />
                    </button>
                  )}
                </div>
              );
            })()}

            {/* Unified Node Properties Bar for non-journal root pages (hidden until toggled) */}
            {!page.isJournal && (
              <NodePropertiesBar
                nodeId={page.id}
                open={propsOpen}
                onClose={() => setPropsOpen(false)}
                className={titleInset}
              />
            )}
          </>
        )}

        {/* Unified outline area on top for ALL node types (pages, user tags, built-in system tags, views) */}
        <div>
          {zoomedBlock ? (
            activeZoomChildren.length > 0 ? (
              activeZoomChildren.map((childId) => (
                <BlockNode key={childId} blockId={childId} isMobile={isMobile} />
              ))
            ) : (
              <div className="group/empty min-h-[20px]">
                <button
                  type="button"
                  data-block-interactive="true"
                  onClick={() => addChildToBlock(zoomedBlock.id)}
                  className={`flex items-center gap-1 py-0.5 text-[12px] text-stone-400 transition-opacity hover:text-stone-700 ${
                    isMobile
                      ? 'opacity-60'
                      : 'opacity-0 group-hover/empty:opacity-100 focus:opacity-100'
                  } ${titleInset}`}
                >
                  <Plus size={13} />
                  添加子节点
                </button>
              </div>
            )
          ) : activePageChildren.length > 0 ? (
            activePageChildren.map((bid) => (
              <BlockNode key={bid} blockId={bid} isMobile={isMobile} />
            ))
          ) : (
            <div className="group/empty min-h-[20px]">
              <button
                type="button"
                data-block-interactive="true"
                onClick={() => addChildToBlock(page.id)}
                className={`flex items-center gap-1 py-0.5 text-[12px] text-stone-400 transition-opacity hover:text-stone-700 ${
                  isMobile
                    ? 'opacity-60'
                    : 'opacity-0 group-hover/empty:opacity-100 focus:opacity-100'
                } ${titleInset}`}
              >
                <Plus size={13} />
                添加节点
              </button>
            </div>
          )}
        </div>

        {/* Click empty canvas below outline to start writing when idle (compact when empty or on tag/view pages) */}
        {!isViewCanvas && (zoomedBlock ? activeZoomChildren.length > 0 : activePageChildren.length > 0 || !isTagNode(db, page)) && (
          <div
            onMouseDown={() => {
              hadActiveBeforeBlankClickRef.current = Boolean(
                useInwardStore.getState().activeBlockId,
              );
            }}
            onClick={() => {
              if (hadActiveBeforeBlankClickRef.current) {
                hadActiveBeforeBlankClickRef.current = false;
                return;
              }
              const st = useInwardStore.getState();
              if (st.activeBlockId) return;
              const targetParent = zoomedBlock ?? page;
              const kids = targetParent.children.filter((cid) => {
                const c = clientKernel.getNode(cid);
                return Boolean(c && !c.deletedAt);
              });
              const lastId = kids[kids.length - 1];
              const lastNode = lastId ? clientKernel.getNode(lastId) : null;
              if (
                lastNode &&
                lastNode.content.trim() === '' &&
                lastNode.children.length === 0 &&
                !lastNode.viewConfig
              ) {
                startEditingBlock(lastNode.id, 0);
              } else {
                addChildToBlock(targetParent.id);
              }
            }}
            className={`${
              !zoomedBlock && !page.isJournal && isTagNode(db, page)
                ? 'min-h-[12px]'
                : 'min-h-[48px]'
            } cursor-text`}
          />
        )}

        {/* Unified live multi-dimensional aggregation / view table below outline */}
        {isViewCanvas ? (
          <NodeViewSection
            nodeId={activeNode.id}
            isMobile={isMobile}
            excludeNodeIds={viewExcludeIds}
            hasOutlineContent={
              zoomedBlock ? activeZoomChildren.length > 0 : activePageChildren.length > 0
            }
          />
        ) : (
          !zoomedBlock &&
          !page.isJournal && (
            <TagAggregationSection
              rootId={page.id}
              isMobile={isMobile}
              hasOutlineContent={activePageChildren.length > 0}
            />
          )
        )}

        {!zoomedBlock && <LinkedReferences pageId={page.id} />}
      </div>
    </div>
  );
};
