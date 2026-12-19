import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import {
  formatJournalDisplayTitle,
  getAllNonJournalPages,
  getAncestors,
  getJournalPages,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { BlockNode } from './BlockNode';
import { LinkedReferences } from './LinkedReferences';
import { MobileToolbar } from './MobileToolbar';
import { RichInlineContent } from './RichInlineContent';
import { TasksView } from './TasksView';

interface PageEditorViewProps {
  isMobile: boolean;
}

export const PageEditorView: React.FC<PageEditorViewProps> = ({ isMobile }) => {
  const pages = useInwardStore((s) => s.db.pages);
  const viewMode = useInwardStore((s) => s.viewMode);
  const activePageId = useInwardStore((s) => s.activePageId);
  const zoomedBlockId = useInwardStore((s) => s.zoomedBlockId);
  const zoomedBlock = useInwardStore((s) =>
    s.zoomedBlockId ? s.db.blocks[s.zoomedBlockId] : null,
  );
  const openPageById = useInwardStore((s) => s.openPageById);
  const renamePageTitle = useInwardStore((s) => s.renamePageTitle);
  const addChildToBlock = useInwardStore((s) => s.addChildToBlock);
  const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
  const setSearchOpen = useInwardStore((s) => s.setSearchOpen);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setEditingTitle(false);
  }, [activePageId, zoomedBlockId, viewMode]);

  useEffect(() => {
    if (editingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [editingTitle]);

  const journals = useMemo(
    () => getJournalPages({ version: 1, pages, blocks: {} }),
    [pages],
  );
  const nonJournalPages = useMemo(
    () => getAllNonJournalPages({ version: 1, pages, blocks: {} }),
    [pages],
  );

  // Shared layout tokens so every view aligns to the same column
  const containerClass = `mx-auto w-full max-w-3xl flex-1 ${
    isMobile ? 'px-4 pt-2 pb-32' : 'px-12 pt-6 pb-24'
  }`;
  // On mobile, rows have 4px inner padding; titles get the same so they align with bullets
  const titleInset = isMobile ? 'px-1' : '';
  const pageTitleClass = `font-semibold tracking-tight text-stone-900 ${
    isMobile ? 'text-[22px]' : 'text-[26px]'
  }`;

  if (viewMode === 'tasks') {
    return <TasksView isMobile={isMobile} />;
  }

  if (viewMode === 'all-pages') {
    return (
      <div className={containerClass}>
        <div className={`mb-4 flex items-baseline justify-between ${titleInset}`}>
          <h1 className={pageTitleClass}>所有页面</h1>
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[13px] text-stone-500 hover:bg-stone-200/50 hover:text-stone-900"
          >
            <Plus size={14} />
            新建
          </button>
        </div>

        <div className="divide-y divide-stone-200/70">
          {nonJournalPages.map((page) => (
            <button
              key={page.id}
              type="button"
              onClick={() => openPageById(page.id)}
              className={`flex w-full items-baseline justify-between gap-4 py-2.5 text-left hover:text-stone-900 ${titleInset}`}
            >
              <span className="truncate text-[15px] text-stone-800">
                <RichInlineContent
                  content={page.title}
                  stripTodoPrefix={false}
                  inlineOnly={true}
                  interactiveLinks={false}
                />
              </span>
              <span className="shrink-0 text-xs text-stone-400">
                {new Date(page.updatedAt).toLocaleDateString()}
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (viewMode === 'journals') {
    return (
      <div className="flex min-h-full flex-col">
        <div className={containerClass}>
          <div className="divide-y divide-stone-200/70">
            {journals.map((journal) => (
              <article key={journal.id} className="py-8 first:pt-2">
                <button
                  type="button"
                  onClick={() => openPageById(journal.id)}
                  className={`mb-3 text-left font-semibold tracking-tight text-stone-900 hover:text-stone-600 ${
                    isMobile ? 'text-lg' : 'text-xl'
                  } ${titleInset}`}
                >
                  {journal.journalDate
                    ? formatJournalDisplayTitle(journal.journalDate)
                    : journal.title}
                </button>
                <div>
                  {journal.rootBlockIds.map((bid) => (
                    <BlockNode key={bid} blockId={bid} isMobile={isMobile} />
                  ))}
                </div>
              </article>
            ))}
          </div>
        </div>

        {isMobile && <MobileToolbar />}
      </div>
    );
  }

  // Single page view or zoomed-block view
  const page = activePageId ? pages[activePageId] : null;
  if (!page) return null;

  const ancestors = zoomedBlock
    ? getAncestors(useInwardStore.getState().db, zoomedBlock.id)
    : [];
  const pageDisplayTitle =
    page.isJournal && page.journalDate
      ? formatJournalDisplayTitle(page.journalDate)
      : page.title;

  const commitPageRename = () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== page.title) {
      renamePageTitle(page.id, trimmed);
    }
  };

  const startRename = () => {
    if (page.isJournal) return;
    setTitleDraft(page.title);
    setEditingTitle(true);
  };

  return (
    <div className="flex min-h-full flex-col">
      <div className={containerClass}>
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

            {/* The zoomed block itself, rendered exactly like body text */}
            <div className="mb-1">
              <BlockNode blockId={zoomedBlock.id} isMobile={isMobile} isZoomRoot={true} />
            </div>
          </>
        ) : editingTitle ? (
          <input
            ref={titleInputRef}
            type="text"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitPageRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitPageRename();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditingTitle(false);
              }
            }}
            className={`mb-4 block w-full bg-transparent outline-none ${pageTitleClass} ${titleInset}`}
          />
        ) : (
          <h1
            onClick={startRename}
            title={page.isJournal ? undefined : '点击重命名'}
            className={`mb-4 ${pageTitleClass} ${titleInset} ${
              page.isJournal ? '' : 'cursor-text'
            }`}
          >
            <RichInlineContent
              content={pageDisplayTitle}
              stripTodoPrefix={false}
              inlineOnly={true}
              interactiveLinks={false}
            />
          </h1>
        )}

        <div>
          {zoomedBlock ? (
            zoomedBlock.children.length > 0 ? (
              zoomedBlock.children.map((childId) => (
                <BlockNode key={childId} blockId={childId} isMobile={isMobile} />
              ))
            ) : (
              <button
                type="button"
                onClick={() => addChildToBlock(zoomedBlock.id)}
                className={`flex items-center gap-1.5 py-1 text-[13px] text-stone-400 hover:text-stone-700 ${titleInset}`}
              >
                <Plus size={14} />
                添加子节点
              </button>
            )
          ) : (
            page.rootBlockIds.map((bid) => (
              <BlockNode key={bid} blockId={bid} isMobile={isMobile} />
            ))
          )}
        </div>

        {!zoomedBlock && <LinkedReferences pageId={page.id} />}
      </div>

      {isMobile && <MobileToolbar />}
    </div>
  );
};
