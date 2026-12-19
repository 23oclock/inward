import React from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  X,
} from 'lucide-react';
import { formatJournalDisplayTitle } from '@inward/core';
import {
  type RightSidebarItem,
  useInwardStore,
} from '../store/useInwardStore';
import { BlockNode } from './BlockNode';
import { RichInlineContent } from './RichInlineContent';

interface RightSidebarProps {
  isMobile: boolean;
  isSimulatedMobileFrame?: boolean;
}

const SidebarSection: React.FC<{
  item: RightSidebarItem;
  isMobile: boolean;
}> = ({ item, isMobile }) => {
  const page = useInwardStore((s) =>
    item.type === 'page' ? s.db.pages[item.targetId] : null,
  );
  const block = useInwardStore((s) =>
    item.type === 'block' ? s.db.blocks[item.targetId] : null,
  );
  const blockParentPage = useInwardStore((s) =>
    item.type === 'block' && s.db.blocks[item.targetId]
      ? s.db.pages[s.db.blocks[item.targetId].pageId]
      : null,
  );
  const toggleRightSidebarItem = useInwardStore((s) => s.toggleRightSidebarItem);
  const closeRightSidebarItem = useInwardStore((s) => s.closeRightSidebarItem);
  const openPageById = useInwardStore((s) => s.openPageById);
  const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
  const setRightSidebarOpen = useInwardStore((s) => s.setRightSidebarOpen);

  if (item.type === 'page' && (!page || page.deletedAt)) return null;
  if (item.type === 'block' && (!block || block.deletedAt)) return null;

  const title =
    item.type === 'page' && page
      ? page.isJournal && page.journalDate
        ? formatJournalDisplayTitle(page.journalDate)
        : page.title
      : blockParentPage
        ? blockParentPage.isJournal && blockParentPage.journalDate
          ? formatJournalDisplayTitle(blockParentPage.journalDate)
          : blockParentPage.title
        : '引用块';

  const handleOpenInMain = () => {
    if (item.type === 'page' && page) {
      openPageById(page.id);
    } else if (item.type === 'block' && block) {
      zoomToBlock(block.id);
    }
    if (isMobile) setRightSidebarOpen(false);
  };

  return (
    <section className="group/sec py-4 first:pt-2">
      <div
        className={`mb-2 flex items-center justify-between gap-2 ${
          isMobile ? 'px-4' : 'pl-6 pr-4'
        }`}
      >
        <button
          type="button"
          onClick={() => toggleRightSidebarItem(item.id)}
          className="relative flex min-w-0 flex-1 items-center text-left text-[14px] font-semibold tracking-tight text-stone-800 hover:text-stone-950"
        >
          <span
            className={`${
              isMobile ? 'mr-1' : 'absolute -left-[18px]'
            } flex h-4 w-4 items-center justify-center text-stone-400`}
          >
            {item.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          </span>
          <span className="truncate">
            <RichInlineContent
              content={title}
              stripTodoPrefix={false}
              inlineOnly={true}
              interactiveLinks={false}
            />
          </span>
        </button>

        <div
          className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
            isMobile ? 'opacity-100' : 'opacity-0 group-hover/sec:opacity-100'
          }`}
        >
          <button
            type="button"
            title="在主视图打开"
            onClick={handleOpenInMain}
            className="rounded-md p-1 text-stone-400 hover:bg-stone-200/70 hover:text-stone-700"
          >
            <ExternalLink size={13} />
          </button>
          <button
            type="button"
            title="关闭"
            onClick={() => closeRightSidebarItem(item.id)}
            className="rounded-md p-1 text-stone-400 hover:bg-stone-200/70 hover:text-stone-700"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {!item.collapsed && (
        <div className={isMobile ? 'px-3' : 'pl-6 pr-4'}>
          {item.type === 'page' && page ? (
            <div>
              {page.rootBlockIds.map((bid) => (
                <BlockNode key={bid} blockId={bid} isMobile={isMobile} />
              ))}
            </div>
          ) : item.type === 'block' && block ? (
            <BlockNode blockId={block.id} isMobile={isMobile} />
          ) : null}
        </div>
      )}
    </section>
  );
};

export const RightSidebar: React.FC<RightSidebarProps> = ({
  isMobile,
  isSimulatedMobileFrame,
}) => {
  const open = useInwardStore((s) => s.rightSidebarOpen);
  const items = useInwardStore((s) => s.rightSidebarItems);
  const setRightSidebarOpen = useInwardStore((s) => s.setRightSidebarOpen);
  const selectBlock = useInwardStore((s) => s.selectBlock);

  if (!open) return null;

  const handleBlankMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target || target.closest('[data-block-interactive="true"]')) return;
    if (useInwardStore.getState().activeBlockId) {
      selectBlock(null);
    }
  };

  const listBody = (
    <div
      onMouseDown={handleBlankMouseDown}
      className="flex-1 overflow-y-auto [scrollbar-gutter:stable]"
    >
      {items.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center px-8 pb-12 text-center">
          <p className="text-xs leading-relaxed text-stone-400">
            {isMobile
              ? '选中节点后点底部工具栏「侧栏」即可钉在这里'
              : '按住 Shift 点击任意双链或圆点，即可在此并排对照'}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-stone-200/60 pb-10">
          {items.map((item) => (
            <SidebarSection key={item.id} item={item} isMobile={isMobile} />
          ))}
        </div>
      )}
    </div>
  );

  if (isMobile) {
    return (
      <div
        className={`${
          isSimulatedMobileFrame ? 'absolute' : 'fixed'
        } inset-0 z-40 flex justify-end bg-black/25 backdrop-blur-[1px]`}
        onClick={() => setRightSidebarOpen(false)}
      >
        <aside
          className="flex h-full w-[86%] max-w-sm flex-col bg-[#f8f7f4] shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex h-12 shrink-0 items-center justify-between px-4">
            <span className="text-[13px] font-medium text-stone-600">参考侧栏</span>
            <button
              type="button"
              title="关闭"
              onClick={() => setRightSidebarOpen(false)}
              className="rounded-md p-1.5 text-stone-400 hover:bg-stone-200/60 hover:text-stone-700"
            >
              <X size={16} />
            </button>
          </div>
          {listBody}
        </aside>
      </div>
    );
  }

  return (
    <aside className="flex h-full w-[340px] shrink-0 flex-col border-l border-stone-200/70 bg-[#f8f7f4] xl:w-[380px]">
      <div className="flex h-12 shrink-0 items-center px-6">
        <span className="text-[12px] font-medium text-stone-400">参考侧栏</span>
      </div>
      {listBody}
    </aside>
  );
};
