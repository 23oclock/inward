import React, { useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clock,
  FileText,
  Sigma,
  Sparkles,
  X,
} from 'lucide-react';
import {
  type TodoStatus,
  formatJournalDisplayTitle,
  getAllActivePages,
  getTodayDateString,
  parseHeadingPrefix,
  parseTodoPrefix,
  searchBlocksForRef,
  setTaskStatusInContent,
  tokenizeInline,
} from '@inward/core';
import { trackCursorOffset, useInwardStore } from '../store/useInwardStore';
import {
  LiveBlockEditor,
  type LiveBlockEditorHandle,
} from './LiveBlockEditor';
import { TaskMetaPopover } from './TaskMetaPopover';
import { RichInlineContent, renderRichInlineToHtml } from './RichInlineContent';
import { renderMathToHtml } from '../utils/katexRender';

interface BlockNodeProps {
  blockId: string;
  isMobile: boolean;
  depth?: number;
  isZoomRoot?: boolean;
  /** Bullet threading role relative to parent's active branch */
  threadRole?: 'pass' | 'elbow' | null;
}

type DropPosition = 'before' | 'after' | 'inside' | null;

type SuggestionItem =
  | { kind: 'page'; id: string; title: string }
  | { kind: 'block'; id: string; content: string; pageTitle: string };

interface SlashCommandItem {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  kind: 'status' | 'insert';
  status?: TodoStatus;
  insertText?: string;
  cursorDelta?: number;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: 'todo',
    label: '收集箱任务',
    hint: 'TODO',
    keywords: 'todo task inbox 待办 收集箱 任务',
    kind: 'status',
    status: 'TODO',
  },
  {
    id: 'doing',
    label: '下一步行动',
    hint: 'DOING',
    keywords: 'doing next action 下一步 进行中',
    kind: 'status',
    status: 'DOING',
  },
  {
    id: 'waiting',
    label: '等待中',
    hint: 'WAITING',
    keywords: 'waiting wait 等待',
    kind: 'status',
    status: 'WAITING',
  },
  {
    id: 'someday',
    label: '将来也许',
    hint: 'SOMEDAY',
    keywords: 'someday maybe 将来 也许',
    kind: 'status',
    status: 'SOMEDAY',
  },
  {
    id: 'math-inline',
    label: '行内数学公式',
    hint: '$...$',
    keywords: 'math inline formula latex 公式 行内 数学',
    kind: 'insert',
    insertText: '$$',
    cursorDelta: 1,
  },
  {
    id: 'math-block',
    label: '块级数学公式',
    hint: '$$...$$',
    keywords: 'block math latex formula 块级 公式 数学',
    kind: 'insert',
    insertText: '$$$$',
    cursorDelta: 2,
  },
  {
    id: 'today',
    label: '今天日期',
    hint: 'YYYY-MM-DD',
    keywords: 'date today 今天 日期',
    kind: 'insert',
  },
];

const MOBILE_MAX_INDENT_DEPTH = 4;

function resolveRawOffsetFromClick(
  clientX: number,
  clientY: number,
  fallbackLength: number,
): number {
  let node: Node | null = null;
  let offset = 0;

  const doc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };

  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      node = pos.offsetNode;
      offset = pos.offset;
    }
  }

  if (!node) return fallbackLength;

  const el =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as HTMLElement)
      : node.parentElement;

  const tokenEl = el?.closest<HTMLElement>('[data-content-start]');
  if (!tokenEl) return fallbackLength;

  const contentStart = Number(tokenEl.dataset.contentStart);
  if (Number.isNaN(contentStart)) return fallbackLength;

  const textOffset = node.nodeType === Node.TEXT_NODE ? offset : 0;
  return Math.max(0, Math.min(fallbackLength, contentStart + textOffset));
}

/**
 * Live-updating inline block reference pill. Subscribes only to the target block.
 */
const BlockRefPill: React.FC<{
  targetBlockId: string;
  alias?: string;
  contentStart: number;
}> = React.memo(({ targetBlockId, alias, contentStart }) => {
  const target = useInwardStore((s) => s.db.blocks[targetBlockId]);
  const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
  const openInRightSidebar = useInwardStore((s) => s.openInRightSidebar);

  const fullText =
    target && !target.deletedAt
      ? target.content.trim() || '（空块）'
      : '（已删除的块）';

  return (
    <span
      role="button"
      data-content-start={contentStart}
      title={`${fullText}\n（点击跳转到原块，Shift+点击在右侧边栏打开）`}
      onClick={(e) => {
        e.stopPropagation();
        if (!target || target.deletedAt) return;
        if (e.shiftKey) {
          openInRightSidebar('block', targetBlockId);
        } else {
          zoomToBlock(targetBlockId);
        }
      }}
      className="inward-block-ref"
    >
      {alias ? (
        alias
      ) : target && !target.deletedAt && target.content.trim() ? (
        <RichInlineContent
          content={target.content}
          inlineOnly={true}
          interactiveLinks={false}
          depth={1}
        />
      ) : (
        fullText
      )}
    </span>
  );
});

export const BlockNode: React.FC<BlockNodeProps> = React.memo(
  ({
    blockId,
    isMobile,
    depth = 0,
    isZoomRoot = false,
    threadRole = null,
  }) => {
    const block = useInwardStore((s) => s.db.blocks[blockId]);
    const isSelected = useInwardStore((s) => s.activeBlockId === blockId);
    const isAncestorOfActive = useInwardStore((s) =>
      s.activeAncestorIds.has(blockId),
    );
    const activeChildIdx = useInwardStore((s) => {
      if (isZoomRoot || !s.activeAncestorIds.has(blockId)) return -1;
      const b = s.db.blocks[blockId];
      if (!b || b.collapsed) return -1;
      return b.children.findIndex(
        (cid) => cid === s.activeBlockId || s.activeAncestorIds.has(cid),
      );
    });
    const isEditing = useInwardStore(
      (s) => s.activeBlockId === blockId && s.isEditingBlock,
    );
    const isDraggingSelf = useInwardStore((s) => s.draggedBlockId === blockId);
    const cursorRequest = useInwardStore((s) =>
      s.cursorRequest?.blockId === blockId ? s.cursorRequest : null,
    );
    const selectBlock = useInwardStore((s) => s.selectBlock);
    const startEditingBlock = useInwardStore((s) => s.startEditingBlock);
    const stopEditingBlock = useInwardStore((s) => s.stopEditingBlock);
    const setActiveBlock = useInwardStore((s) => s.setActiveBlock);
    const updateBlock = useInwardStore((s) => s.updateBlock);
    const split = useInwardStore((s) => s.split);
    const mergeWithPrev = useInwardStore((s) => s.mergeWithPrev);
    const indent = useInwardStore((s) => s.indent);
    const outdent = useInwardStore((s) => s.outdent);
    const moveUp = useInwardStore((s) => s.moveUp);
    const moveDown = useInwardStore((s) => s.moveDown);
    const toggleCollapseBlock = useInwardStore((s) => s.toggleCollapseBlock);
    const toggleTodo = useInwardStore((s) => s.toggleTodo);
    const cycleTaskStatus = useInwardStore((s) => s.cycleTaskStatus);
    const openPageByTitle = useInwardStore((s) => s.openPageByTitle);
    const openInRightSidebar = useInwardStore((s) => s.openInRightSidebar);
    const openPageTitleInRightSidebar = useInwardStore(
      (s) => s.openPageTitleInRightSidebar,
    );
    const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
    const addChildToBlock = useInwardStore((s) => s.addChildToBlock);
    const setDraggedBlockId = useInwardStore((s) => s.setDraggedBlockId);
    const dropBlock = useInwardStore((s) => s.dropBlock);

    const editorHandleRef = useRef<LiveBlockEditorHandle | null>(null);
    const lastTapRef = useRef<number>(0);

    // Drag-and-drop visual indicator
    const [dropPos, setDropPos] = useState<DropPosition>(null);
    const [taskMetaOpen, setTaskMetaOpen] = useState(false);

    // Mobile horizontal swipe gesture state
    const touchStartRef = useRef<{ x: number; y: number } | null>(null);
    const [swipeDelta, setSwipeDelta] = useState(0);

    // Unified [[ autocomplete state (Pages + Blocks)
    const [linkQuery, setLinkQuery] = useState<{
      query: string;
      startIdx: number;
      endIdx: number;
    } | null>(null);
    const [suggestionIdx, setSuggestionIdx] = useState(0);

    // Lightweight / slash command state
    const [slashQuery, setSlashQuery] = useState<{
      query: string;
      startIdx: number;
      endIdx: number;
    } | null>(null);
    const [slashIdx, setSlashIdx] = useState(0);

    const slashMatches = useMemo(() => {
      if (!slashQuery) return [];
      const q = slashQuery.query.trim().toLowerCase();
      if (!q) return SLASH_COMMANDS;
      return SLASH_COMMANDS.filter(
        (cmd) =>
          cmd.label.toLowerCase().includes(q) ||
          cmd.keywords.toLowerCase().includes(q) ||
          cmd.hint.toLowerCase().includes(q),
      );
    }, [slashQuery]);

    const { pageItems, blockItems, flatSuggestions } = useMemo(() => {
      if (!linkQuery) {
        return {
          pageItems: [] as SuggestionItem[],
          blockItems: [] as SuggestionItem[],
          flatSuggestions: [] as SuggestionItem[],
        };
      }
      const db = useInwardStore.getState().db;
      const q = linkQuery.query.trim().toLowerCase();
      const pages: SuggestionItem[] = getAllActivePages(db)
        .filter((p) => !p.isJournal && (!q || p.normalizedTitle.includes(q)))
        .slice(0, 5)
        .map((p) => ({ kind: 'page', id: p.id, title: p.title }));

      const blocks: SuggestionItem[] = searchBlocksForRef(db, q, blockId, 5).map(
        ({ block: b, page: p }) => ({
          kind: 'block',
          id: b.id,
          content: b.content,
          pageTitle:
            p.isJournal && p.journalDate
              ? formatJournalDisplayTitle(p.journalDate)
              : p.title,
        }),
      );

      return {
        pageItems: pages,
        blockItems: blocks,
        flatSuggestions: [...pages, ...blocks],
      };
    }, [linkQuery, blockId]);

    if (!block || block.deletedAt) return null;

    const hasChildren = block.children.length > 0;
    const { status: todoStatus, rest: todoRest, restOffset } = parseTodoPrefix(
      block.content,
    );
    const {
      level: headingLevel,
      markerLength: headingMarkerLen,
      rest: headingRest,
    } = parseHeadingPrefix(todoRest);
    const contentBaseOffset = restOffset + headingMarkerLen;
    const tokens = useMemo(
      () => tokenizeInline(headingRest, contentBaseOffset),
      [headingRest, contentBaseOffset],
    );

    const detectTriggers = (value: string, cursorPos: number) => {
      const before = value.slice(0, cursorPos);
      // 1. Check [[ or Chinese 【【 wiki-link trigger first
      const openAscii = before.lastIndexOf('[[');
      const openCjk = before.lastIndexOf('【【');
      const openIdx = Math.max(openAscii, openCjk);
      if (openIdx !== -1) {
        const between = before.slice(openIdx + 2);
        if (
          !between.includes(']]') &&
          !between.includes('】】') &&
          !between.includes('\n')
        ) {
          setLinkQuery({ query: between, startIdx: openIdx, endIdx: cursorPos });
          setSuggestionIdx(0);
          setSlashQuery(null);
          return;
        }
      }
      setLinkQuery(null);

      // 2. Check /, full-width ／, or Chinese 、 slash command trigger (at line start or after whitespace)
      const slashMatch = before.match(/(?:^|\s)([/／、]([^\s/／、]*))$/);
      if (slashMatch) {
        const fullSlash = slashMatch[1];
        const query = slashMatch[2];
        const startIdx = cursorPos - fullSlash.length;
        setSlashQuery({ query, startIdx, endIdx: cursorPos });
        setSlashIdx(0);
        return;
      }
      setSlashQuery(null);
    };

    const applySlashCommand = (cmd: SlashCommandItem) => {
      if (!slashQuery) return;
      const val = block.content;
      const startIdx = slashQuery.startIdx;
      const endIdx = slashQuery.endIdx;
      setSlashQuery(null);

      if (cmd.kind === 'status' && cmd.status) {
        const stripped = val.slice(0, startIdx) + val.slice(endIdx);
        const nextContent = setTaskStatusInContent(stripped, cmd.status);
        const { restOffset: nextRestOffset } = parseTodoPrefix(nextContent);
        const nextPos = Math.max(nextRestOffset, startIdx);
        if (editorHandleRef.current) {
          editorHandleRef.current.applyReplacement(
            0,
            val.length,
            nextContent,
            Math.min(nextPos, nextContent.length),
          );
        } else {
          updateBlock(blockId, nextContent);
        }
        return;
      }

      const insertText =
        cmd.id === 'today' ? getTodayDateString() : (cmd.insertText ?? '');
      const nextCursor =
        startIdx + (cmd.cursorDelta !== undefined ? cmd.cursorDelta : insertText.length);

      if (editorHandleRef.current) {
        editorHandleRef.current.applyReplacement(
          startIdx,
          endIdx,
          insertText,
          nextCursor,
        );
      } else {
        updateBlock(blockId, val.slice(0, startIdx) + insertText + val.slice(endIdx));
      }
    };

    const applyPageSuggestion = (pageTitle: string) => {
      if (!linkQuery) return;
      const val = block.content;
      const after = val.slice(linkQuery.endIdx);
      const hasClosing = after.startsWith(']]') || after.startsWith('】】');
      const replaceEnd = hasClosing ? linkQuery.endIdx + 2 : linkQuery.endIdx;
      const insertText = `[[${pageTitle}]]`;
      const nextPos = linkQuery.startIdx + insertText.length;
      setLinkQuery(null);

      if (editorHandleRef.current) {
        editorHandleRef.current.applyReplacement(
          linkQuery.startIdx,
          replaceEnd,
          insertText,
          nextPos,
        );
      } else {
        updateBlock(
          blockId,
          val.slice(0, linkQuery.startIdx) + insertText + val.slice(replaceEnd),
        );
      }
    };

    const applyBlockSuggestion = (targetBlockId: string) => {
      if (!linkQuery) return;
      const val = block.content;
      const after = val.slice(linkQuery.endIdx);
      const hasClosing = after.startsWith(']]') || after.startsWith('】】');
      const replaceEnd = hasClosing ? linkQuery.endIdx + 2 : linkQuery.endIdx;
      const insertText = `[[${targetBlockId}]]`;
      const nextPos = linkQuery.startIdx + insertText.length;
      setLinkQuery(null);

      if (editorHandleRef.current) {
        editorHandleRef.current.applyReplacement(
          linkQuery.startIdx,
          replaceEnd,
          insertText,
          nextPos,
        );
      } else {
        updateBlock(
          blockId,
          val.slice(0, linkQuery.startIdx) + insertText + val.slice(replaceEnd),
        );
      }
    };

    const applySuggestionItem = (item: SuggestionItem) => {
      if (item.kind === 'page') {
        applyPageSuggestion(item.title);
      } else {
        applyBlockSuggestion(item.id);
      }
    };

    const handleAutocompleteKey = (
      key: 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Tab' | 'Escape',
    ) => {
      if (slashQuery && slashMatches.length > 0) {
        if (key === 'ArrowDown') {
          setSlashIdx((i) => (i + 1) % slashMatches.length);
        } else if (key === 'ArrowUp') {
          setSlashIdx((i) => (i - 1 + slashMatches.length) % slashMatches.length);
        } else if (key === 'Enter' || key === 'Tab') {
          applySlashCommand(slashMatches[slashIdx]);
        } else if (key === 'Escape') {
          setSlashQuery(null);
        }
        return;
      }

      if (!linkQuery || flatSuggestions.length === 0) {
        if (key === 'Escape') {
          setLinkQuery(null);
          setSlashQuery(null);
        }
        return;
      }
      if (key === 'ArrowDown') {
        setSuggestionIdx((i) => (i + 1) % flatSuggestions.length);
      } else if (key === 'ArrowUp') {
        setSuggestionIdx(
          (i) => (i - 1 + flatSuggestions.length) % flatSuggestions.length,
        );
      } else if (key === 'Enter' || key === 'Tab') {
        applySuggestionItem(flatSuggestions[suggestionIdx]);
      } else if (key === 'Escape') {
        setLinkQuery(null);
      }
    };

    const resolveBlockPreview = (refId: string) => {
      const db = useInwardStore.getState().db;
      const target = db.blocks[refId];
      if (!target || target.deletedAt) {
        return { html: '（已删除的块）', text: '（已删除的块）' };
      }
      const trimmed = target.content.trim();
      if (!trimmed) return { html: '（空块）', text: '（空块）' };
      return {
        html: renderRichInlineToHtml(target.content, db, 1),
        text: trimmed,
      };
    };

    const handleClickBlockRef = (refId: string, shiftKey: boolean) => {
      if (shiftKey) {
        openInRightSidebar('block', refId);
      } else {
        zoomToBlock(refId);
      }
    };

    const handleArrowUpBoundary = (cursor: number) => {
      const store = useInwardStore.getState();
      const visibleOrder = store.getCurrentVisibleOrder();
      const idx = visibleOrder.indexOf(blockId);
      if (idx > 0) {
        const prevId = visibleOrder[idx - 1];
        setActiveBlock(
          prevId,
          Math.min(cursor, store.db.blocks[prevId]?.content.length ?? 0),
        );
      }
    };

    const handleArrowDownBoundary = (cursor: number) => {
      const store = useInwardStore.getState();
      const visibleOrder = store.getCurrentVisibleOrder();
      const idx = visibleOrder.indexOf(blockId);
      if (idx !== -1 && idx < visibleOrder.length - 1) {
        const nextId = visibleOrder[idx + 1];
        setActiveBlock(
          nextId,
          Math.min(cursor, store.db.blocks[nextId]?.content.length ?? 0),
        );
      }
    };

    const handlePreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const exactOffset = resolveRawOffsetFromClick(
        e.clientX,
        e.clientY,
        block.content.length,
      );

      if (!isMobile) {
        startEditingBlock(blockId, exactOffset);
        return;
      }

      // Mobile: first tap selects (no keyboard); tapping the selected block again edits
      if (isSelected) {
        startEditingBlock(blockId, exactOffset);
      } else {
        lastTapRef.current = Date.now();
        selectBlock(blockId);
      }
    };

    // Desktop drag-and-drop handlers
    const handleDragStart = (e: React.DragEvent) => {
      e.dataTransfer.setData('text/plain', blockId);
      e.dataTransfer.effectAllowed = 'move';
      setDraggedBlockId(blockId);
    };

    const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
      const draggingId = useInwardStore.getState().draggedBlockId;
      if (!draggingId || draggingId === blockId) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';

      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = (e.clientY - rect.top) / Math.max(1, rect.height);
      if (ratio < 0.28) {
        setDropPos('before');
      } else if (ratio > 0.72) {
        setDropPos('after');
      } else {
        setDropPos('inside');
      }
    };

    const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        setDropPos(null);
      }
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const sourceId =
        useInwardStore.getState().draggedBlockId ||
        e.dataTransfer.getData('text/plain');
      const pos = dropPos;
      setDropPos(null);
      if (sourceId && pos && sourceId !== blockId) {
        dropBlock(sourceId, blockId, pos);
      }
    };

    // Mobile swipe to indent (right) / outdent (left)
    const handleTouchStart = (e: React.TouchEvent) => {
      if (!isMobile || e.touches.length !== 1) return;
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
      };
    };

    const handleTouchMove = (e: React.TouchEvent) => {
      if (!isMobile || !touchStartRef.current || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - touchStartRef.current.x;
      const dy = e.touches[0].clientY - touchStartRef.current.y;
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 14) {
        setSwipeDelta(Math.max(-64, Math.min(64, dx)));
      }
    };

    const handleTouchEnd = () => {
      if (!isMobile || !touchStartRef.current) return;
      if (swipeDelta > 44) {
        indent(blockId);
      } else if (swipeDelta < -44) {
        outdent(blockId);
      }
      touchStartRef.current = null;
      setSwipeDelta(0);
    };

    const isClampedMobileDepth = isMobile && depth >= MOBILE_MAX_INDENT_DEPTH;

    // Vertical alignment offset for larger heading line heights (H1: 32px, H2: 28px, H3: 26px vs body 24px)
    const headingExtraOffset =
      headingLevel === 1 ? 4 : headingLevel === 2 ? 2 : headingLevel === 3 ? 1 : 0;

    // Bullet threading geometry (connects parent bullet center -> child bullet center)
    const threadLeftClass = isMobile
      ? depth <= MOBILE_MAX_INDENT_DEPTH - 1
        ? '-left-[7.5px]'
        : '-left-[8px]'
      : '-left-[15px]';
    const threadElbowWidthClass = isMobile ? 'w-[21px]' : 'w-[22px]';
    const threadElbowHeightPx = (isMobile ? 21 : 17) + headingExtraOffset;
    const parentStemLeftClass = isMobile ? 'left-[13px]' : 'left-[9px]';
    const parentStemTopPx = (isMobile ? 20 : 16) + headingExtraOffset;
    const chevronTopPx = 6 + headingExtraOffset;
    const bulletMarginTopPx = 4 + headingExtraOffset;

    return (
      <div className={`relative ${isDraggingSelf ? 'opacity-40' : ''}`}>
        {/* Degrande-style Bullet Threading: vertical pass segment for preceding siblings */}
        {threadRole === 'pass' && (
          <div
            className={`pointer-events-none absolute ${threadLeftClass} top-0 bottom-0 z-10 w-[2px] bg-amber-500/90`}
          />
        )}

        {/* Degrande-style Bullet Threading: rounded L-elbow curving into active child's bullet */}
        {threadRole === 'elbow' && (
          <div
            style={{ height: `${threadElbowHeightPx}px` }}
            className={`pointer-events-none absolute ${threadLeftClass} top-0 ${threadElbowWidthClass} z-10 rounded-bl-[9px] border-b-2 border-l-2 border-amber-500/90`}
          />
        )}

        {dropPos === 'before' && (
          <div className="pointer-events-none absolute -top-0.5 right-1 left-5 z-20 h-0.5 rounded-full bg-amber-600" />
        )}

        <div
          data-block-interactive="true"
          className={`group relative flex items-start rounded-lg transition-colors ${
            dropPos === 'inside'
              ? 'bg-amber-100/70 ring-1 ring-amber-400'
              : isMobile && isSelected && !isEditing
                ? 'bg-stone-100/80'
                : 'hover:bg-stone-100/50'
          } ${isMobile ? 'py-1.5 px-1' : 'py-0.5 pr-1'}`}
          style={
            swipeDelta !== 0
              ? { transform: `translateX(${swipeDelta * 0.45}px)`, transition: 'none' }
              : undefined
          }
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          {/* Active parent vertical stem: connects bullet center to children regardless of wrapped line count */}
          {activeChildIdx !== -1 && (
            <div
              style={{ top: `${parentStemTopPx}px` }}
              className={`pointer-events-none absolute ${parentStemLeftClass} bottom-0 z-10 w-[2px] bg-amber-500/90`}
            />
          )}

          {/* Desktop-only collapse chevron, hung in the left gutter so bullets align with the title */}
          {!isMobile && !isZoomRoot && (
            <button
              type="button"
              aria-label={block.collapsed ? '展开子节点' : '折叠子节点'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleCollapseBlock(blockId)}
              style={{ top: `${chevronTopPx}px` }}
              className={`absolute -left-[18px] flex h-5 w-4 items-center justify-center rounded text-stone-400 hover:bg-stone-200/70 hover:text-stone-700 transition-opacity ${
                hasChildren
                  ? block.collapsed
                    ? 'opacity-100'
                    : 'opacity-0 group-hover:opacity-100'
                  : 'pointer-events-none opacity-0'
              }`}
            >
              {block.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            </button>
          )}

          {/* Bullet dot (hidden on zoom root so it reads cleanly as the focused parent) */}
          {!isZoomRoot && (
            <button
              type="button"
              draggable={!isMobile}
              onDragStart={handleDragStart}
              onDragEnd={() => {
                setDraggedBlockId(null);
                setDropPos(null);
              }}
              title={
                isMobile
                  ? hasChildren
                    ? '点击折叠/展开子节点'
                    : '点击选中此块'
                  : '点击聚焦 (Zoom) · Shift+点击右侧打开 · 拖拽排序'
              }
              onClick={(e) => {
                if (isMobile) {
                  if (hasChildren) {
                    toggleCollapseBlock(blockId);
                  } else {
                    selectBlock(blockId);
                  }
                } else if (e.shiftKey) {
                  openInRightSidebar('block', blockId);
                } else {
                  zoomToBlock(blockId);
                }
              }}
              style={{ marginTop: `${bulletMarginTopPx}px` }}
              className={`relative z-20 flex shrink-0 items-center justify-center rounded-full transition-colors hover:bg-amber-100 ${
                isMobile ? 'mr-1 h-5 w-5' : 'mr-1.5 h-5 w-5 cursor-grab active:cursor-grabbing'
              }`}
            >
              <span
                className={`block rounded-full transition-all ${
                  block.collapsed && hasChildren
                    ? 'h-2 w-2 bg-amber-600 ring-3 ring-amber-200'
                    : isSelected
                      ? 'h-2 w-2 bg-amber-600 ring-2 ring-amber-200/90'
                      : isAncestorOfActive
                        ? 'h-1.5 w-1.5 bg-amber-600'
                        : isMobile && hasChildren
                          ? 'h-2 w-2 bg-stone-500 ring-2 ring-stone-200'
                          : 'h-1.5 w-1.5 bg-stone-400 group-hover:bg-amber-600'
                }`}
              />
            </button>
          )}

          {/* Compact depth indicator when mobile indentation is clamped */}
          {isClampedMobileDepth && (
            <span className="mt-1.5 mr-1 shrink-0 rounded bg-amber-100 px-1 text-[10px] font-medium text-amber-700">
              L{depth + 1}
            </span>
          )}

          {/* Block content */}
          <div className="relative min-w-0 flex-1">
            {isEditing ? (
              <>
                <LiveBlockEditor
                  value={block.content}
                  cursorOffset={cursorRequest?.offset}
                  cursorSeq={cursorRequest?.seq}
                  hasAutocomplete={Boolean(
                    (linkQuery && flatSuggestions.length > 0) ||
                      (slashQuery && slashMatches.length > 0),
                  )}
                  editorHandleRef={editorHandleRef}
                  onChange={(val, pos) => {
                    trackCursorOffset(pos);
                    updateBlock(blockId, val);
                    detectTriggers(val, pos);
                  }}
                  onCursorActivity={(val, pos) => {
                    trackCursorOffset(pos);
                    detectTriggers(val, pos);
                  }}
                  onSplit={(pos) =>
                    isZoomRoot ? addChildToBlock(blockId) : split(blockId, pos)
                  }
                  onMergeWithPrev={() => {
                    if (!isZoomRoot) mergeWithPrev(blockId);
                  }}
                  onIndent={(pos) => {
                    if (!isZoomRoot) indent(blockId, pos);
                  }}
                  onOutdent={(pos) => {
                    if (!isZoomRoot) outdent(blockId, pos);
                  }}
                  onMoveUp={(pos) => {
                    if (!isZoomRoot) moveUp(blockId, pos);
                  }}
                  onMoveDown={(pos) => {
                    if (!isZoomRoot) moveDown(blockId, pos);
                  }}
                  onArrowUpBoundary={handleArrowUpBoundary}
                  onArrowDownBoundary={handleArrowDownBoundary}
                  onEscape={() => selectBlock(null)}
                  onToggleTodo={() => toggleTodo(blockId)}
                  onCycleTaskStatus={() => cycleTaskStatus(blockId)}
                  resolveBlockPreview={resolveBlockPreview}
                  onClickBlockRef={handleClickBlockRef}
                  onAutocompleteKey={handleAutocompleteKey}
                  onBlur={() => {
                    setTimeout(() => {
                      setLinkQuery(null);
                      setSlashQuery(null);
                    }, 150);
                  }}
                />

                {/* Lightweight / Slash Command Menu */}
                {slashQuery && slashMatches.length > 0 && (
                  <div className="absolute left-0 top-full z-30 mt-1 w-56 rounded-lg border border-stone-200 bg-white p-1 shadow-lg">
                    {slashMatches.map((cmd, idx) => (
                      <button
                        key={cmd.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applySlashCommand(cmd);
                        }}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] ${
                          idx === slashIdx
                            ? 'bg-stone-100 font-medium text-stone-900'
                            : 'text-stone-700 hover:bg-stone-50'
                        }`}
                      >
                        {cmd.kind === 'status' ? (
                          <CheckSquare size={13} className="shrink-0 text-stone-400" />
                        ) : cmd.id.startsWith('math') ? (
                          <Sigma size={13} className="shrink-0 text-amber-700" />
                        ) : (
                          <Sparkles size={13} className="shrink-0 text-stone-400" />
                        )}
                        <span className="flex-1 truncate">{cmd.label}</span>
                        <span className="font-mono text-[10px] text-stone-400">
                          {cmd.hint}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Unified [[ Reference Autocomplete Dropdown (Pages + Blocks) */}
                {linkQuery && (
                  <div className="absolute left-0 top-full z-30 mt-1 w-80 max-w-[85vw] rounded-xl border border-stone-200 bg-white p-1.5 shadow-xl">
                    {pageItems.length > 0 && (
                      <>
                        <div className="px-2 py-1 text-[11px] font-medium text-stone-400">
                          页面
                        </div>
                        {pageItems.map((item, idx) =>
                          item.kind === 'page' ? (
                            <button
                              key={`p-${item.id}`}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                applyPageSuggestion(item.title);
                              }}
                              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${
                                idx === suggestionIdx
                                  ? 'bg-amber-50 font-medium text-amber-900'
                                  : 'text-stone-700 hover:bg-stone-100'
                              }`}
                            >
                              <FileText size={14} className="shrink-0 text-amber-700" />
                              <span className="truncate">
                                <RichInlineContent
                                  content={item.title}
                                  stripTodoPrefix={false}
                                  inlineOnly={true}
                                  interactiveLinks={false}
                                />
                              </span>
                            </button>
                          ) : null,
                        )}
                      </>
                    )}

                    {linkQuery.query.trim() &&
                      !pageItems.some(
                        (p) =>
                          p.kind === 'page' &&
                          p.title.toLowerCase() === linkQuery.query.trim().toLowerCase(),
                      ) && (
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyPageSuggestion(linkQuery.query.trim());
                          }}
                          className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-amber-700 hover:bg-amber-50"
                        >
                          <span>+ 新建并链接</span>
                          <span className="truncate font-medium">
                            [[{linkQuery.query.trim()}]]
                          </span>
                        </button>
                      )}

                    {blockItems.length > 0 && (
                      <>
                        <div className="mt-1 border-t border-stone-100 px-2 pt-1.5 pb-1 text-[11px] font-medium text-stone-400">
                          引用笔记块（实时同步）
                        </div>
                        {blockItems.map((item, bIdx) => {
                          const globalIdx = pageItems.length + bIdx;
                          if (item.kind !== 'block') return null;
                          return (
                            <button
                              key={`b-${item.id}`}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                applyBlockSuggestion(item.id);
                              }}
                              className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left ${
                                globalIdx === suggestionIdx
                                  ? 'bg-amber-50 text-amber-950'
                                  : 'text-stone-700 hover:bg-stone-100'
                              }`}
                            >
                              <CircleDot
                                size={13}
                                className="mt-0.5 shrink-0 text-stone-400"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-xs leading-snug">
                                  <RichInlineContent
                                    content={item.content}
                                    inlineOnly={true}
                                    interactiveLinks={false}
                                  />
                                </div>
                                <div className="truncate text-[10px] text-stone-400">
                                  <RichInlineContent
                                    content={item.pageTitle}
                                    stripTodoPrefix={false}
                                    inlineOnly={true}
                                    interactiveLinks={false}
                                  />
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div
                onClick={handlePreviewClick}
                className={`min-h-[24px] cursor-text whitespace-pre-wrap break-words ${
                  headingLevel
                    ? `inward-heading inward-h${headingLevel}`
                    : 'text-[15px] leading-[24px] text-[#292524]'
                } ${
                  todoStatus === 'DONE' || todoStatus === 'CANCELED'
                    ? 'inward-done'
                    : ''
                }`}
              >
                {todoStatus && (
                  <>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleTodo(blockId);
                      }}
                      className={`inward-todo-btn ${
                        todoStatus === 'DONE'
                          ? 'is-done'
                          : todoStatus === 'CANCELED'
                            ? 'is-canceled'
                            : ''
                      }`}
                    >
                      {todoStatus === 'DONE' ? (
                        <Check size={10} strokeWidth={3} />
                      ) : todoStatus === 'CANCELED' ? (
                        <X size={10} strokeWidth={2.5} />
                      ) : null}
                    </button>
                    {(todoStatus === 'DOING' ||
                      todoStatus === 'WAITING' ||
                      todoStatus === 'SOMEDAY') && (
                      <span
                        role="button"
                        title="点击流转任务状态 (Ctrl+Enter)"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          cycleTaskStatus(blockId);
                        }}
                        className={`inward-status-badge ${
                          todoStatus === 'DOING'
                            ? 'bg-amber-100/90 text-amber-800'
                            : todoStatus === 'WAITING'
                              ? 'bg-sky-100/80 text-sky-700'
                              : 'bg-violet-100/80 text-violet-700'
                        }`}
                      >
                        {todoStatus === 'DOING'
                          ? '下一步'
                          : todoStatus === 'WAITING'
                            ? '等待中'
                            : '将来也许'}
                      </span>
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
                  </>
                )}

                {block.content === '' ? (
                  <span className="select-none text-stone-300">
                    {'\u200b'}
                  </span>
                ) : (
                  tokens.map((tok, idx) => {
                    switch (tok.type) {
                      case 'page-link':
                        return (
                          <span
                            key={idx}
                            role="button"
                            data-content-start={tok.contentStart}
                            title={
                              tok.alias
                                ? `指向页面「${tok.title}」（点击打开，Shift+点击右侧打开）`
                                : '点击打开页面，Shift+点击在右侧边栏打开'
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              if (e.shiftKey) {
                                openPageTitleInRightSidebar(tok.title);
                              } else {
                                openPageByTitle(tok.title);
                              }
                            }}
                            className="inward-link"
                          >
                            {/[$*`~#]/.test(tok.alias || tok.title) ? (
                              <RichInlineContent
                                content={tok.alias || tok.title}
                                stripTodoPrefix={false}
                                inlineOnly={true}
                                interactiveLinks={false}
                                depth={1}
                              />
                            ) : (
                              tok.alias || tok.title
                            )}
                          </span>
                        );
                      case 'block-ref':
                        return (
                          <BlockRefPill
                            key={idx}
                            targetBlockId={tok.blockId}
                            alias={tok.alias}
                            contentStart={tok.contentStart}
                          />
                        );
                      case 'tag':
                        return (
                          <span
                            key={idx}
                            role="button"
                            data-content-start={tok.contentStart}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (e.shiftKey) {
                                openPageTitleInRightSidebar(tok.tag);
                              } else {
                                openPageByTitle(tok.tag);
                              }
                            }}
                            className="inward-tag"
                          >
                            #{tok.tag}
                          </span>
                        );
                      case 'bold':
                        return (
                          <span
                            key={idx}
                            data-content-start={tok.contentStart}
                            className="inward-bold"
                          >
                            {tok.value}
                          </span>
                        );
                      case 'italic':
                        return (
                          <span
                            key={idx}
                            data-content-start={tok.contentStart}
                            className="inward-italic"
                          >
                            {tok.value}
                          </span>
                        );
                      case 'strike':
                        return (
                          <span
                            key={idx}
                            data-content-start={tok.contentStart}
                            className="inward-strike"
                          >
                            {tok.value}
                          </span>
                        );
                      case 'math-block':
                        return (
                          <span
                            key={idx}
                            data-content-start={tok.contentStart}
                            className="inward-math-block"
                            dangerouslySetInnerHTML={{
                              __html: renderMathToHtml(tok.formula, true),
                            }}
                          />
                        );
                      case 'math-inline':
                        return (
                          <span
                            key={idx}
                            data-content-start={tok.contentStart}
                            className="inward-math-inline"
                            dangerouslySetInnerHTML={{
                              __html: renderMathToHtml(tok.formula, false),
                            }}
                          />
                        );
                      case 'code':
                        return (
                          <span
                            key={idx}
                            data-content-start={tok.contentStart}
                            className="inward-code"
                          >
                            {tok.value}
                          </span>
                        );
                      default:
                        return (
                          <span key={idx} data-content-start={tok.contentStart}>
                            {tok.value}
                          </span>
                        );
                    }
                  })
                )}

                {/* Single unified task schedule/meta trigger:
                    - If scheduled/deadline exists: the inline date pill itself is the sole trigger
                    - If no date yet: a subtle hover-only calendar icon appears inline */}
                {todoStatus && !isZoomRoot && (
                  <span className="inward-task-meta relative ml-1.5">
                    {block.scheduled || block.deadline ? (
                      <>
                        {block.scheduled && (
                          <span
                            role="button"
                            title="点击修改计划日期、状态与优先级"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setTaskMetaOpen((v) => !v);
                            }}
                            className={`inline-flex h-[18px] cursor-pointer items-center gap-0.5 rounded px-1 hover:bg-stone-200/60 ${
                              todoStatus !== 'DONE' &&
                              todoStatus !== 'CANCELED' &&
                              todoStatus !== 'SOMEDAY' &&
                              block.scheduled < getTodayDateString()
                                ? 'text-rose-600'
                                : 'text-stone-400'
                            }`}
                          >
                            <Calendar size={11} />
                            <span>{block.scheduled.slice(5)}</span>
                          </span>
                        )}
                        {block.deadline && (
                          <span
                            role="button"
                            title="点击修改截止日期、状态与优先级"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setTaskMetaOpen((v) => !v);
                            }}
                            className={`inline-flex h-[18px] cursor-pointer items-center gap-0.5 rounded px-1 hover:bg-stone-200/60 ${
                              todoStatus !== 'DONE' &&
                              todoStatus !== 'CANCELED' &&
                              todoStatus !== 'SOMEDAY' &&
                              block.deadline < getTodayDateString()
                                ? 'text-rose-600'
                                : 'text-amber-700/80'
                            }`}
                          >
                            <Clock size={11} />
                            <span>{block.deadline.slice(5)}</span>
                          </span>
                        )}
                      </>
                    ) : (
                      !isMobile && (
                        <button
                          type="button"
                          title="设置任务状态、日期与优先级"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setTaskMetaOpen((v) => !v);
                          }}
                          className={`inline-flex h-[18px] w-[18px] items-center justify-center rounded text-stone-400 transition-opacity hover:bg-stone-200/60 hover:text-stone-700 ${
                            taskMetaOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        >
                          <Calendar size={12} />
                        </button>
                      )
                    )}

                    {taskMetaOpen && (
                      <TaskMetaPopover
                        blockId={blockId}
                        align="left"
                        onClose={() => setTaskMetaOpen(false)}
                      />
                    )}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {dropPos === 'after' && (
          <div className="pointer-events-none absolute -bottom-0.5 right-1 left-5 z-20 h-0.5 rounded-full bg-amber-600" />
        )}

        {/* Recursive children: base subtle vertical guide + active bullet threading overlay */}
        {!isZoomRoot && hasChildren && !block.collapsed && (
          <div
            className={
              isMobile
                ? depth < MOBILE_MAX_INDENT_DEPTH - 1
                  ? 'ml-[13.5px] border-l border-stone-200/90 pl-1.5'
                  : 'ml-0.5 border-l-2 border-amber-400/50 pl-1.5'
                : 'ml-[9.5px] border-l border-stone-200/90 pl-[13.5px]'
            }
          >
            {block.children.map((childId, idx) => (
              <BlockNode
                key={childId}
                blockId={childId}
                isMobile={isMobile}
                depth={depth + 1}
                threadRole={
                  activeChildIdx === -1
                    ? null
                    : idx < activeChildIdx
                      ? 'pass'
                      : idx === activeChildIdx
                        ? 'elbow'
                        : null
                }
              />
            ))}
          </div>
        )}
      </div>
    );
  },
);
