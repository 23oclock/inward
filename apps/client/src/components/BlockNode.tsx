import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clock,
  Copy,
  FilePlus2,
  FileText,
  ImagePlus,
  Maximize2,
  PanelRight,
  Plus,
  Sigma,
  SlidersHorizontal,
  Sparkles,
  Star,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import {
  type TodoStatus,
  DEFAULT_TASKS_VIEW_ID,
  formatImageMarkdown,
  getAllActiveRootNodes,
  getAncestors,
  getNodeDisplayTitle,
  getTodayDateString,
  parseHeadingPrefix,
  parseTodoPrefix,
  searchNodesForRef,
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
import { InwardImage } from './InwardImage';
import { isLikelyImageFile, saveImageAsset } from '../utils/assetStore';
import {
  getZoomedViewportSize,
  toZoomedPoint,
  toZoomedRect,
} from '../utils/uiPrefs';
import { renderMathToHtml } from '../utils/katexRender';
import { PropertyCell } from './PropertyCell';
import { AddPropertyPopover } from './NodePropertiesBar';
import { NodeViewSection } from './NodeViewSection';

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
  kind: 'status' | 'insert' | 'delete' | 'property' | 'view' | 'image';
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
    id: 'image',
    label: '插入图片',
    hint: 'Img',
    keywords: 'image img photo pic picture 图片 照片 插图',
    kind: 'image',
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
  {
    id: 'embed-view',
    label: '嵌入多维表格视图',
    hint: 'View',
    keywords: 'view table query database 视图 表格 查询 嵌入',
    kind: 'view',
  },
  {
    id: 'property',
    label: '添加节点属性',
    hint: 'Prop',
    keywords: 'prop property field meta 属性 字段',
    kind: 'property',
  },
  {
    id: 'delete',
    label: '删除当前节点',
    hint: 'Del',
    keywords: 'delete remove trash 删除 移除',
    kind: 'delete',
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
  const target = useInwardStore((s) => s.db.nodes[targetBlockId]);
  const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
  const openInRightSidebar = useInwardStore((s) => s.openInRightSidebar);

  const fullText =
    target && !target.deletedAt
      ? target.content.trim() || '（空节点）'
      : '（已删除的节点）';

  return (
    <span
      role="button"
      data-content-start={contentStart}
      title={`${fullText}\n（点击跳转到原节点，Shift+点击在右侧边栏打开）`}
      onClick={(e) => {
        e.stopPropagation();
        if (!target || target.deletedAt) return;
        if (e.shiftKey) {
          openInRightSidebar(targetBlockId);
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
    const block = useInwardStore((s) => s.db.nodes[blockId]);
    const isSelected = useInwardStore((s) => s.activeBlockId === blockId);
    const isBlockSelected = useInwardStore((s) =>
      s.selectedBlockIdSet.has(blockId),
    );
    const isAncestorOfActive = useInwardStore((s) =>
      s.activeAncestorIds.has(blockId),
    );
    const activeChildIdx = useInwardStore((s) => {
      if (isZoomRoot || !s.activeAncestorIds.has(blockId)) return -1;
      const b = s.db.nodes[blockId];
      if (!b || b.collapsed) return -1;
      return b.children.findIndex(
        (cid) => cid === s.activeBlockId || s.activeAncestorIds.has(cid),
      );
    });
    const isEditing = useInwardStore(
      (s) => !isMobile && s.activeBlockId === blockId && s.isEditingBlock,
    );
    const isMobileComposerTarget = useInwardStore((s) => {
      if (!isMobile) return false;
      const m = s.mobileComposerMode;
      return (
        (m.kind === 'edit' && m.nodeId === blockId) ||
        (m.kind === 'reply' && m.parentId === blockId) ||
        (m.kind === 'insertAfter' && m.afterNodeId === blockId)
      );
    });
    const setMobileComposerMode = useInwardStore((s) => s.setMobileComposerMode);
    const isDraggingSelf = useInwardStore((s) => s.draggedBlockId === blockId);
    const cursorRequest = useInwardStore((s) =>
      s.cursorRequest?.blockId === blockId ? s.cursorRequest : null,
    );
    const selectBlock = useInwardStore((s) => s.selectBlock);
    const startEditingBlock = useInwardStore((s) => s.startEditingBlock);
    const stopEditingBlock = useInwardStore((s) => s.stopEditingBlock);
    const setActiveBlock = useInwardStore((s) => s.setActiveBlock);
    const expandBlockSelection = useInwardStore((s) => s.expandBlockSelection);
    const toggleBlockInSelection = useInwardStore(
      (s) => s.toggleBlockInSelection,
    );
    const selectBlockRangeTo = useInwardStore((s) => s.selectBlockRangeTo);
    const pasteNodesAtEditingBlock = useInwardStore(
      (s) => s.pasteNodesAtEditingBlock,
    );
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
    const openPageById = useInwardStore((s) => s.openPageById);
    const openPageByTitle = useInwardStore((s) => s.openPageByTitle);
    const openInRightSidebar = useInwardStore((s) => s.openInRightSidebar);
    const openPageTitleInRightSidebar = useInwardStore(
      (s) => s.openPageTitleInRightSidebar,
    );
    const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
    const addChildToBlock = useInwardStore((s) => s.addChildToBlock);
    const removeBlock = useInwardStore((s) => s.removeBlock);
    const promoteToPage = useInwardStore((s) => s.promoteToPage);
    const toggleFavoriteNode = useInwardStore((s) => s.toggleFavoriteNode);
    const createView = useInwardStore((s) => s.createView);
    const setNodeProp = useInwardStore((s) => s.setNodeProp);
    const removeNodeProp = useInwardStore((s) => s.removeNodeProp);
    const addTagToNode = useInwardStore((s) => s.addTagToNode);
    const removeTagFromNode = useInwardStore((s) => s.removeTagFromNode);
    const propertyDefs = useInwardStore((s) => s.db.propertyDefs);
    const showToast = useInwardStore((s) => s.showToast);
    const vimMode = useInwardStore((s) => s.vimMode);
    const setDraggedBlockId = useInwardStore((s) => s.setDraggedBlockId);
    const dropBlock = useInwardStore((s) => s.dropBlock);

    const rowRef = useRef<HTMLDivElement | null>(null);
    const editorHandleRef = useRef<LiveBlockEditorHandle | null>(null);
    const lastTapRef = useRef<number>(0);
    const bulletMenuRef = useRef<HTMLDivElement | null>(null);
    const bulletMenuPortalRef = useRef<HTMLDivElement | null>(null);
    const blockTagInputRef = useRef<HTMLInputElement | null>(null);
    const imageFileInputRef = useRef<HTMLInputElement | null>(null);
    const pendingImagePosRef = useRef<number | null>(null);

    // Drag-and-drop visual indicator
    const [dropPos, setDropPos] = useState<DropPosition>(null);
    const [taskMetaOpen, setTaskMetaOpen] = useState(false);
    const [taskMetaAnchor, setTaskMetaAnchor] = useState<{
      top: number;
      bottom: number;
      left: number;
      right: number;
    } | null>(null);
    const [bulletMenuOpen, setBulletMenuOpen] = useState(false);
    const [bulletMenuPos, setBulletMenuPos] = useState<{ left: number; top: number } | null>(
      null,
    );
    const [blockPropsOpen, setBlockPropsOpen] = useState(false);
    const [propAdderOpen, setPropAdderOpen] = useState(false);
    const [blockTagOpen, setBlockTagOpen] = useState(false);
    const [blockTagDraft, setBlockTagDraft] = useState('');
    const [tagOverflowOpen, setTagOverflowOpen] = useState(false);
    const tagOverflowRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      if (blockTagOpen) {
        setTagOverflowOpen(false);
        setTimeout(() => blockTagInputRef.current?.focus(), 10);
      }
    }, [blockTagOpen]);

    useEffect(() => {
      if (!tagOverflowOpen) return;
      const onPointerDown = (e: PointerEvent) => {
        if (tagOverflowRef.current && !tagOverflowRef.current.contains(e.target as Node)) {
          setTagOverflowOpen(false);
        }
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setTagOverflowOpen(false);
      };
      window.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('keydown', onKey);
      };
    }, [tagOverflowOpen]);

    useEffect(() => {
      if (!bulletMenuOpen) return;
      const onPointerDown = (e: PointerEvent) => {
        const target = e.target as Node;
        if (
          bulletMenuRef.current &&
          !bulletMenuRef.current.contains(target) &&
          (!bulletMenuPortalRef.current || !bulletMenuPortalRef.current.contains(target))
        ) {
          setBulletMenuOpen(false);
        }
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          setBulletMenuOpen(false);
        }
      };
      const onScroll = () => setBulletMenuOpen(false);
      window.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('keydown', onKey);
      window.addEventListener('scroll', onScroll, true);
      return () => {
        window.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('keydown', onKey);
        window.removeEventListener('scroll', onScroll, true);
      };
    }, [bulletMenuOpen]);

    // Mobile horizontal swipe & long-press drag-to-reorder state
    const touchStartRef = useRef<{ x: number; y: number } | null>(null);
    const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const touchDragActiveRef = useRef(false);
    const [swipeDelta, setSwipeDelta] = useState(0);
    const [touchDragUi, setTouchDragUi] = useState<{
      y: number;
      label: string;
      indicator?: {
        top: number;
        left: number;
        width: number;
        height: number;
        mode: 'before' | 'after' | 'inside';
      };
    } | null>(null);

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
      const pages: SuggestionItem[] = getAllActiveRootNodes(db)
        .filter((p) => !p.isJournal && (!q || (p.normalizedTitle ?? '').includes(q)))
        .slice(0, 5)
        .map((p) => ({ kind: 'page', id: p.id, title: p.content }));

      const blocks: SuggestionItem[] = searchNodesForRef(db, q, blockId, 5).map(
        ({ node: b, root: p }) => ({
          kind: 'block',
          id: b.id,
          content: b.content,
          pageTitle: getNodeDisplayTitle(p),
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

      if (cmd.kind === 'delete') {
        const cleaned = (val.slice(0, startIdx) + val.slice(endIdx)).trimEnd();
        removeBlock(blockId, cleaned);
        return;
      }

      if (cmd.kind === 'view') {
        const cleaned = (val.slice(0, startIdx) + val.slice(endIdx)).trimEnd();
        const wasEmpty =
          cleaned.trim() === '' &&
          block.children.length === 0 &&
          Object.keys(block.properties || {}).length === 0;
        const created = createView({
          name: '嵌入视图',
          scope: 'all',
          parentId: block.parentId,
          afterNodeId: blockId,
          favorited: false,
        });
        if (wasEmpty) {
          removeBlock(blockId, '');
        } else {
          updateBlock(blockId, cleaned);
        }
        selectBlock(created.id);
        return;
      }

      if (cmd.kind === 'image') {
        const cleaned = val.slice(0, startIdx) + val.slice(endIdx);
        pendingImagePosRef.current = startIdx;
        if (editorHandleRef.current) {
          editorHandleRef.current.applyReplacement(startIdx, endIdx, '', startIdx);
        } else {
          updateBlock(blockId, cleaned);
        }
        setTimeout(() => {
          imageFileInputRef.current?.click();
        }, 0);
        return;
      }

      if (cmd.kind === 'property') {
        const cleaned = val.slice(0, startIdx) + val.slice(endIdx);
        if (editorHandleRef.current) {
          editorHandleRef.current.applyReplacement(startIdx, endIdx, '', startIdx);
        } else {
          updateBlock(blockId, cleaned);
        }
        setBlockPropsOpen(true);
        setPropAdderOpen(true);
        return;
      }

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
      const target = db.nodes[refId];
      if (!target || target.deletedAt) {
        return { html: '（已删除的节点）', text: '（已删除的节点）' };
      }
      const trimmed = target.content.trim();
      if (!trimmed) return { html: '（空节点）', text: '（空节点）' };
      return {
        html: renderRichInlineToHtml(target.content, db, 1),
        text: trimmed,
      };
    };

    const handleClickBlockRef = (refId: string, shiftKey: boolean) => {
      if (shiftKey) {
        openInRightSidebar(refId);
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
          Math.min(cursor, store.db.nodes[prevId]?.content.length ?? 0),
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
          Math.min(cursor, store.db.nodes[nextId]?.content.length ?? 0),
        );
      }
    };

    useEffect(() => {
      if (!isMobile && vimMode && isSelected && !isEditing) {
        rowRef.current?.scrollIntoView({ block: 'nearest' });
      }
    }, [isMobile, vimMode, isSelected, isEditing]);

    const handlePreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (!isMobile && !isZoomRoot) {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          e.stopPropagation();
          toggleBlockInSelection(blockId);
          return;
        }
        if (e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          selectBlockRangeTo(blockId);
          return;
        }
      }

      const exactOffset = resolveRawOffsetFromClick(
        e.clientX,
        e.clientY,
        block.content.length,
      );

      if (!isMobile) {
        startEditingBlock(blockId, exactOffset);
        return;
      }

      // Mobile: if multi-select mode is active, tapping any block toggles its selection cleanly
      const storeState = useInwardStore.getState();
      if (storeState.selectedBlockIds.length > 0 && !isZoomRoot) {
        e.stopPropagation();
        toggleBlockInSelection(blockId);
        return;
      }

      // Mobile: single tap selects node for reply/action bar (without dumping text into composer);
      // double tap opens the spacious Edit Sheet directly.
      const now = Date.now();
      const curMode = storeState.mobileComposerMode;
      if (
        curMode.kind === 'reply' &&
        curMode.parentId === blockId &&
        now - lastTapRef.current < 380
      ) {
        lastTapRef.current = 0;
        setMobileComposerMode({ kind: 'edit', nodeId: blockId });
      } else {
        lastTapRef.current = now;
        setMobileComposerMode({ kind: 'reply', parentId: blockId });
      }
    };

    // Desktop drag-and-drop handlers
    const handleDragStart = (e: React.DragEvent) => {
      e.dataTransfer.setData('text/plain', blockId);
      e.dataTransfer.effectAllowed = 'move';
      setDraggedBlockId(blockId);
    };

    const handlePickImageFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const inputEl = e.currentTarget;
      const files = Array.from(inputEl.files ?? []).filter(isLikelyImageFile);
      if (files.length === 0) {
        inputEl.value = '';
        return;
      }

      const markdowns: string[] = [];
      try {
        for (const file of files) {
          try {
            const saved = await saveImageAsset(file, file.name);
            markdowns.push(saved.markdown);
          } catch (err) {
            showToast(err instanceof Error ? err.message : '图片保存失败');
          }
        }
      } finally {
        inputEl.value = '';
      }
      if (markdowns.length === 0) return;

      const insertText = markdowns.join(' ');
      const curNode = useInwardStore.getState().db.nodes[blockId];
      const curText = curNode?.content ?? '';
      const rawPos = pendingImagePosRef.current ?? curText.length;
      const safePos = Math.max(0, Math.min(rawPos, curText.length));
      pendingImagePosRef.current = null;

      if (editorHandleRef.current) {
        editorHandleRef.current.applyReplacement(
          safePos,
          safePos,
          insertText,
          safePos + insertText.length,
        );
      } else {
        const prefix = curText.slice(0, safePos);
        const suffix = curText.slice(safePos);
        const sepBefore = prefix && !/\s$/.test(prefix) ? ' ' : '';
        const sepAfter = suffix && !/^\s/.test(suffix) ? ' ' : '';
        updateBlock(blockId, `${prefix}${sepBefore}${insertText}${sepAfter}${suffix}`);
      }
    };

    const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
      const hasExternalFiles =
        !useInwardStore.getState().draggedBlockId &&
        Array.from(e.dataTransfer.types || []).includes('Files');
      if (hasExternalFiles) {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        return;
      }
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
      const dtFiles = Array.from(e.dataTransfer.files ?? []).filter((f) =>
        f.type.startsWith('image/'),
      );
      if (dtFiles.length > 0 && !useInwardStore.getState().draggedBlockId) {
        setDropPos(null);
        void (async () => {
          const markdowns: string[] = [];
          for (const f of dtFiles) {
            try {
              const saved = await saveImageAsset(f, f.name);
              markdowns.push(saved.markdown);
            } catch (err) {
              showToast(err instanceof Error ? err.message : '图片保存失败');
            }
          }
          if (markdowns.length === 0) return;
          const cur = useInwardStore.getState().db.nodes[blockId]?.content ?? '';
          const sep = cur && !/\s$/.test(cur) ? ' ' : '';
          updateBlock(blockId, `${cur}${sep}${markdowns.join(' ')}`);
        })();
        return;
      }
      const sourceId =
        useInwardStore.getState().draggedBlockId ||
        e.dataTransfer.getData('text/plain');
      const pos = dropPos;
      setDropPos(null);
      if (sourceId && pos && sourceId !== blockId) {
        dropBlock(sourceId, blockId, pos);
      }
    };

    // Mobile swipe to indent (right) / outdent (left) + long-press drag to reorder
    const cancelLongPressTimer = () => {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    };

    const handleTouchStart = (e: React.TouchEvent) => {
      if (!isMobile || e.touches.length !== 1) return;
      const startX = e.touches[0].clientX;
      const startY = e.touches[0].clientY;
      touchStartRef.current = { x: startX, y: startY };

      if (isZoomRoot || isEditing) return;
      cancelLongPressTimer();
      longPressTimerRef.current = setTimeout(() => {
        touchDragActiveRef.current = true;
        setSwipeDelta(0);
        setDraggedBlockId(blockId);
        try {
          navigator.vibrate?.(18);
        } catch {
          // ignore unsupported vibrate
        }
        const dragLabel =
          block.content.trim().replace(/^(?:TODO|DOING|WAITING|SOMEDAY|DONE|CANCELED)\s+/, '').slice(0, 26) ||
          '移动节点';
        setTouchDragUi({ y: startY, label: dragLabel });

        let latestTarget: { id: string; mode: 'before' | 'after' | 'inside' } | null = null;

        const onWindowTouchMove = (ev: TouchEvent) => {
          if (!touchDragActiveRef.current || ev.touches.length !== 1) return;
          ev.preventDefault();
          const touch = ev.touches[0];
          const cy = touch.clientY;
          const allEls = document.querySelectorAll<HTMLElement>('[data-marquee-block-id]');
          let hit: {
            id: string;
            rect: DOMRect;
            mode: 'before' | 'after' | 'inside';
          } | null = null;
          allEls.forEach((el) => {
            const tid = el.dataset.marqueeBlockId;
            if (!tid || tid === blockId) return;
            const r = el.getBoundingClientRect();
            if (cy >= r.top - 4 && cy <= r.bottom + 4) {
              const ratio = (cy - r.top) / Math.max(1, r.height);
              const mode: 'before' | 'after' | 'inside' =
                ratio < 0.3 ? 'before' : ratio > 0.7 ? 'after' : 'inside';
              hit = { id: tid, rect: r, mode };
            }
          });

          if (hit) {
            const h = hit as {
              id: string;
              rect: DOMRect;
              mode: 'before' | 'after' | 'inside';
            };
            latestTarget = { id: h.id, mode: h.mode };
            setTouchDragUi({
              y: cy,
              label: dragLabel,
              indicator: {
                top: h.mode === 'after' ? h.rect.bottom : h.rect.top,
                left: h.rect.left,
                width: h.rect.width,
                height: h.rect.height,
                mode: h.mode,
              },
            });
          } else {
            latestTarget = null;
            setTouchDragUi({ y: cy, label: dragLabel });
          }
        };

        const cleanupTouchDrag = (commitDrop: boolean) => {
          window.removeEventListener('touchmove', onWindowTouchMove);
          window.removeEventListener('touchend', onWindowTouchEnd);
          window.removeEventListener('touchcancel', onWindowTouchCancel);
          touchDragActiveRef.current = false;
          touchStartRef.current = null;
          setTouchDragUi(null);
          setDraggedBlockId(null);
          if (commitDrop && latestTarget && latestTarget.id !== blockId) {
            dropBlock(blockId, latestTarget.id, latestTarget.mode);
          }
        };

        const onWindowTouchEnd = () => cleanupTouchDrag(true);
        const onWindowTouchCancel = () => cleanupTouchDrag(false);

        window.addEventListener('touchmove', onWindowTouchMove, { passive: false });
        window.addEventListener('touchend', onWindowTouchEnd);
        window.addEventListener('touchcancel', onWindowTouchCancel);
      }, 380);
    };

    const handleTouchMove = (e: React.TouchEvent) => {
      if (!isMobile || !touchStartRef.current || e.touches.length !== 1) return;
      if (touchDragActiveRef.current) return;
      const dx = e.touches[0].clientX - touchStartRef.current.x;
      const dy = e.touches[0].clientY - touchStartRef.current.y;
      if (Math.hypot(dx, dy) > 8) {
        cancelLongPressTimer();
      }
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 14) {
        setSwipeDelta(Math.max(-64, Math.min(64, dx)));
      }
    };

    const handleTouchEnd = () => {
      cancelLongPressTimer();
      if (touchDragActiveRef.current) return;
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
    const threadElbowHeightPx = 17 + headingExtraOffset;
    const parentStemLeftClass = isMobile ? 'left-[13px]' : 'left-[9px]';
    const parentStemTopPx = 16 + headingExtraOffset;
    const chevronTopPx = 6 + headingExtraOffset;
    const bulletMarginTopPx = 4 + headingExtraOffset;

    return (
      <div
        className={`relative transition-colors ${isDraggingSelf ? 'opacity-40' : ''} ${
          isBlockSelected ? 'rounded-lg bg-amber-100/55' : ''
        }`}
      >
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
          ref={rowRef}
          data-block-interactive="true"
          data-block-row-id={blockId}
          data-marquee-block-id={isZoomRoot ? undefined : blockId}
          className={`group relative flex items-start rounded-lg transition-colors ${
            dropPos === 'inside'
              ? 'bg-amber-100/70 ring-1 ring-amber-400'
              : isBlockSelected
                ? ''
                : isMobileComposerTarget
                  ? 'bg-stone-200/45'
                  : !isMobile && vimMode && isSelected && !isEditing
                    ? 'bg-stone-200/45'
                    : isMobile && isSelected && !isEditing
                      ? 'bg-stone-100/80'
                      : 'hover:bg-stone-100/50'
          } ${isMobile ? 'py-0.5 px-1' : 'py-0.5 pr-1'}`}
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
          onTouchCancel={handleTouchEnd}
        >
          {/* Base vertical guide stem connecting parent bullet seamlessly to children with subtle breathing room */}
          {!isZoomRoot &&
            hasChildren &&
            !block.collapsed &&
            activeChildIdx === -1 &&
            (!isMobile || depth < MOBILE_MAX_INDENT_DEPTH - 1) && (
              <div
                style={{ top: `${23 + headingExtraOffset}px` }}
                className={`pointer-events-none absolute ${
                  isMobile ? 'left-[13.5px]' : 'left-[9.5px]'
                } bottom-0 z-10 w-px bg-stone-200/90`}
              />
            )}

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
                hasChildren || Boolean(block.viewConfig)
                  ? 'opacity-0 group-hover:opacity-100'
                  : 'pointer-events-none opacity-0'
              }`}
            >
              {block.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            </button>
          )}

          {/* Bullet dot (hidden on zoom root so it reads cleanly as the focused parent) */}
          {!isZoomRoot && (
            <div ref={bulletMenuRef} className="relative z-20 shrink-0">
              <button
                type="button"
                draggable={!isMobile}
                onDragStart={handleDragStart}
                onDragEnd={() => {
                  setDraggedBlockId(null);
                  setDropPos(null);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (bulletMenuOpen) {
                    setBulletMenuOpen(false);
                    return;
                  }
                  const rawRect = bulletMenuRef.current?.getBoundingClientRect();
                  const rect = rawRect ? toZoomedRect(rawRect) : null;
                  const pt = toZoomedPoint(e.clientX, e.clientY);
                  const vp = getZoomedViewportSize();
                  const menuW = 196;
                  const menuH = 268;
                  const left = rect
                    ? Math.max(8, Math.min(rect.left, vp.width - menuW - 8))
                    : Math.max(8, Math.min(pt.x, vp.width - menuW - 8));
                  const top = rect
                    ? rect.bottom + 4 + menuH > vp.height
                      ? Math.max(8, rect.top - menuH - 4)
                      : rect.bottom + 4
                    : Math.max(8, Math.min(pt.y, vp.height - menuH - 8));
                  setBulletMenuPos({ left, top });
                  setBulletMenuOpen(true);
                }}
                title={
                  isMobile
                    ? '点击选中此块'
                    : '点击聚焦 (Zoom) · Ctrl/Shift+点击多选 · Alt+点击右侧打开 · 右键菜单 · 拖拽排序'
                }
                onClick={(e) => {
                  if (bulletMenuOpen) {
                    setBulletMenuOpen(false);
                    return;
                  }
                  if (isMobile) {
                    if (hasChildren || Boolean(block.viewConfig)) {
                      toggleCollapseBlock(blockId);
                    } else {
                      selectBlock(blockId);
                    }
                  } else if (e.ctrlKey || e.metaKey) {
                    toggleBlockInSelection(blockId);
                  } else if (e.shiftKey) {
                    selectBlockRangeTo(blockId);
                  } else if (e.altKey) {
                    openInRightSidebar(blockId);
                  } else {
                    zoomToBlock(blockId);
                  }
                }}
                style={{ marginTop: `${bulletMarginTopPx}px` }}
                className={`flex items-center justify-center rounded-full transition-colors hover:bg-amber-100 ${
                  isMobile ? 'mr-1 h-5 w-5' : 'mr-1.5 h-5 w-5 cursor-grab active:cursor-grabbing'
                }`}
              >
                <span
                  className={`block rounded-full transition-all ${
                    block.collapsed && hasChildren
                      ? isMobile
                        ? 'h-1.5 w-1.5 bg-amber-600'
                        : 'h-2 w-2 bg-amber-600 ring-3 ring-amber-200'
                      : isSelected || isBlockSelected
                        ? isMobile
                          ? 'h-1.5 w-1.5 bg-amber-600'
                          : 'h-2 w-2 bg-amber-600 ring-2 ring-amber-200/90'
                        : isAncestorOfActive
                          ? 'h-1.5 w-1.5 bg-amber-600'
                          : 'h-1.5 w-1.5 bg-stone-400 group-hover:bg-amber-600'
                  }`}
                />
              </button>

              {bulletMenuOpen && bulletMenuPos && createPortal((() => {
                const allBlocks = useInwardStore.getState().db.nodes;
                let descCount = 0;
                const stack = [...block.children];
                const seen = new Set<string>();
                while (stack.length > 0) {
                  const cid = stack.pop()!;
                  if (seen.has(cid)) continue;
                  seen.add(cid);
                  const child = allBlocks[cid];
                  if (!child || child.deletedAt) continue;
                  descCount++;
                  for (const gcid of child.children) stack.push(gcid);
                }
                const menuItemClass =
                  'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-stone-700 hover:bg-stone-100';
                return (
                  <div
                    ref={bulletMenuPortalRef}
                    data-block-interactive="true"
                    style={{ left: bulletMenuPos.left, top: bulletMenuPos.top }}
                    className="fixed z-[100] w-48 rounded-lg border border-stone-200 bg-white p-1 shadow-lg"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setBulletMenuOpen(false);
                        zoomToBlock(blockId);
                      }}
                      className={menuItemClass}
                    >
                      <Maximize2 size={14} className="text-stone-400" />
                      <span>聚焦此节点</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBulletMenuOpen(false);
                        openInRightSidebar(blockId);
                      }}
                      className={menuItemClass}
                    >
                      <PanelRight size={14} className="text-stone-400" />
                      <span>在右侧栏打开</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBulletMenuOpen(false);
                        toggleFavoriteNode(blockId);
                      }}
                      className={menuItemClass}
                    >
                      <Star
                        size={14}
                        className={block.favorited ? 'text-amber-500' : 'text-stone-400'}
                        fill={block.favorited ? 'currentColor' : 'none'}
                      />
                      <span>{block.favorited ? '取消收藏' : '收藏到左侧栏'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBulletMenuOpen(false);
                        setBlockPropsOpen(true);
                        setPropAdderOpen(true);
                      }}
                      className={menuItemClass}
                    >
                      <SlidersHorizontal size={14} className="text-stone-400" />
                      <span>添加属性</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBulletMenuOpen(false);
                        promoteToPage(blockId);
                      }}
                      className={menuItemClass}
                    >
                      <FilePlus2 size={14} className="text-stone-400" />
                      <span>{block.viewConfig ? '提升为独立视图' : '提升为独立页面'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBulletMenuOpen(false);
                        void navigator.clipboard
                          ?.writeText(`[[${blockId}]]`)
                          .then(() => showToast('已复制块引用'))
                          .catch(() => showToast('复制失败'));
                      }}
                      className={menuItemClass}
                    >
                      <Copy size={14} className="text-stone-400" />
                      <span>复制块引用</span>
                    </button>
                    <div className="my-1 h-px bg-stone-100" />
                    <button
                      type="button"
                      onClick={() => {
                        setBulletMenuOpen(false);
                        removeBlock(blockId);
                      }}
                      className={`${menuItemClass} text-rose-600 hover:bg-rose-50`}
                    >
                      <Trash2 size={14} className="text-rose-400" />
                      <span className="flex-1">删除节点</span>
                      {descCount > 0 && (
                        <span className="text-[11px] text-rose-400">+{descCount}</span>
                      )}
                    </button>
                  </div>
                );
              })(), document.body)}
            </div>
          )}

          {/* Compact depth indicator when mobile indentation is clamped */}
          {isClampedMobileDepth && (
            <span className="mt-1.5 mr-1 shrink-0 rounded bg-amber-100 px-1 text-[10px] font-medium text-amber-700">
              L{depth + 1}
            </span>
          )}

          {/* Block content + persistent right-margin tag rail (visible in BOTH preview & edit modes) */}
          <div className="relative min-w-0 flex-1">
            {(() => {
              const inlineTagKeys = new Set<string>();
              const liftedTags: string[] = [];
              const seenTags = new Set<string>();
              const hasAutoTaskTag = !isZoomRoot && Boolean(todoStatus);
              if (hasAutoTaskTag) {
                seenTags.add('任务');
                liftedTags.push('任务');
              }
              for (const tok of tokens) {
                if (tok.type === 'tag') {
                  const key = tok.tag.toLowerCase();
                  inlineTagKeys.add(key);
                  if (!isEditing && !seenTags.has(key)) {
                    seenTags.add(key);
                    liftedTags.push(tok.tag);
                  }
                }
              }
              for (const t of block.tags) {
                const key = t.toLowerCase();
                if (isEditing && inlineTagKeys.has(key)) continue;
                if (!seenTags.has(key)) {
                  seenTags.add(key);
                  liftedTags.push(t);
                }
              }
              const blockPropCount = Object.keys(block.properties || {}).length;
              const hasVisibleTags = liftedTags.length > 0 || blockTagOpen;

              const commitBlockTag = (raw: string) => {
                const clean = raw.trim().replace(/^#+/, '');
                if (clean) {
                  addTagToNode(blockId, clean);
                }
                setBlockTagDraft('');
                setBlockTagOpen(false);
              };

              const suggestedBlockTags = blockTagOpen
                ? (() => {
                    const curDb = useInwardStore.getState().db;
                    const q = blockTagDraft.trim().toLowerCase();
                    return getAllActiveRootNodes(curDb)
                      .filter(
                        (r) =>
                          !r.isJournal &&
                          !r.isSystem &&
                          !seenTags.has((r.normalizedTitle ?? '').toLowerCase()) &&
                          (!q || (r.normalizedTitle ?? '').includes(q)),
                      )
                      .sort(
                        (a, b) =>
                          (b.schemaPropertyIds?.length ?? 0) -
                          (a.schemaPropertyIds?.length ?? 0),
                      )
                      .slice(0, 6);
                  })()
                : [];

              const MAX_INLINE_RAIL_TAGS = 2;
              const visibleInlineTags = liftedTags.slice(0, MAX_INLINE_RAIL_TAGS);
              const overflowTagCount = Math.max(0, liftedTags.length - MAX_INLINE_RAIL_TAGS);

              const mainNodeBody = isEditing ? (
                <div className="relative min-w-0 flex-1">
                  <input
                    ref={imageFileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={handlePickImageFiles}
                  />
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
                  onShiftArrowBoundary={(dir) =>
                    useInwardStore.getState().extendBlockSelectionByStep(dir)
                  }
                  onEscape={() => selectBlock(null)}
                  onToggleTodo={() => toggleTodo(blockId)}
                  onCycleTaskStatus={() => cycleTaskStatus(blockId)}
                  onDeleteBlock={() => removeBlock(blockId)}
                  onExpandSelection={() => expandBlockSelection(blockId)}
                  onPasteNodes={(input) =>
                    pasteNodesAtEditingBlock(blockId, input)
                  }
                  resolveBlockPreview={resolveBlockPreview}
                  onClickBlockRef={handleClickBlockRef}
                  onAutocompleteKey={handleAutocompleteKey}
                  onImageError={(msg) => showToast(msg)}
                  vimMode={!isMobile && vimMode}
                  onVimExitInsert={() => selectBlock(blockId)}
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
                          cmd.kind === 'delete'
                            ? idx === slashIdx
                              ? 'bg-rose-50 font-medium text-rose-700'
                              : 'text-rose-600 hover:bg-rose-50'
                            : idx === slashIdx
                              ? 'bg-stone-100 font-medium text-stone-900'
                              : 'text-stone-700 hover:bg-stone-50'
                        }`}
                      >
                        {cmd.kind === 'delete' ? (
                          <Trash2 size={13} className="shrink-0 text-rose-400" />
                        ) : cmd.kind === 'image' ? (
                          <ImagePlus size={13} className="shrink-0 text-amber-700" />
                        ) : cmd.kind === 'view' ? (
                          <Table2 size={13} className="shrink-0 text-amber-600" />
                        ) : cmd.kind === 'property' ? (
                          <SlidersHorizontal size={13} className="shrink-0 text-stone-400" />
                        ) : cmd.kind === 'status' ? (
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
                </div>
              ) : (
                <div
                  onClick={!hasVisibleTags && isMobile ? handlePreviewClick : undefined}
                  className={`min-h-[var(--inward-line-height,24px)] cursor-text whitespace-pre-wrap break-words ${
                    hasVisibleTags || !isMobile ? 'min-w-0 flex-1' : ''
                  } ${
                    headingLevel
                      ? `inward-heading inward-h${headingLevel}`
                      : 'text-[length:var(--inward-font-size,15px)] leading-[var(--inward-line-height,24px)] text-[#292524]'
                  } ${
                    todoStatus === 'DONE' || todoStatus === 'CANCELED'
                      ? 'inward-done'
                      : ''
                  }`}
                >
                {block.viewConfig && !isZoomRoot && (
                  <span className="mr-1.5 inline-flex items-center gap-1 rounded bg-stone-100 px-1.5 py-0.5 align-middle text-[11px] font-medium text-stone-500">
                    <Table2 size={11} className="text-stone-400" />
                    <span>视图</span>
                  </span>
                )}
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
                  <span className="select-none">{'\u200b'}</span>
                ) : (
                  tokens.map((tok, idx) => {
                    switch (tok.type) {
                      case 'image':
                        return (
                          <InwardImage
                            key={idx}
                            src={tok.src}
                            alt={tok.alt}
                            width={tok.width}
                            onNotify={(msg) => showToast(msg)}
                            onResize={(nextWidth) => {
                              const cur =
                                useInwardStore.getState().db.nodes[blockId]?.content ??
                                block.content;
                              const replacement = formatImageMarkdown(
                                tok.alt,
                                tok.src,
                                nextWidth,
                              );
                              const nextContent =
                                cur.slice(0, tok.rawStart) +
                                replacement +
                                cur.slice(tok.rawEnd);
                              updateBlock(blockId, nextContent);
                            }}
                            onDelete={() => {
                              const cur =
                                useInwardStore.getState().db.nodes[blockId]?.content ??
                                block.content;
                              const before = cur.slice(0, tok.rawStart);
                              const after = cur.slice(tok.rawEnd);
                              const joined =
                                before.endsWith(' ') && after.startsWith(' ')
                                  ? before + after.slice(1)
                                  : before + after;
                              updateBlock(blockId, joined.replace(/^[ \t]+|[ \t]+$/g, ''));
                            }}
                          />
                        );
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
                        // Lifted out of inline body and rendered uniformly on the right side of the node (Logseq style)
                        return null;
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
                      default: {
                        // Trim trailing whitespace right before trailing/adjacent lifted #tags
                        const restTokens = tokens.slice(idx + 1);
                        const onlyTagsOrSpacesAfter =
                          restTokens.length > 0 &&
                          restTokens.every(
                            (t) =>
                              t.type === 'tag' ||
                              (t.type === 'text' && t.value.trim() === ''),
                          );
                        const prevTok = idx > 0 ? tokens[idx - 1] : null;
                        const nextTok = idx < tokens.length - 1 ? tokens[idx + 1] : null;
                        if (
                          tok.value.trim() === '' &&
                          (prevTok?.type === 'tag' || nextTok?.type === 'tag')
                        ) {
                          return null;
                        }
                        const displayVal = onlyTagsOrSpacesAfter
                          ? tok.value.trimEnd()
                          : tok.value;
                        if (!displayVal) return null;
                        return (
                          <span key={idx} data-content-start={tok.contentStart}>
                            {displayVal}
                          </span>
                        );
                      }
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
                            data-task-meta-trigger="true"
                            title="点击修改计划日期、状态与优先级"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              e.stopPropagation();
                              const r =
                                (e.currentTarget as HTMLElement).getBoundingClientRect();
                              setTaskMetaAnchor({
                                top: r.top,
                                bottom: r.bottom,
                                left: r.left,
                                right: r.right,
                              });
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
                            data-task-meta-trigger="true"
                            title="点击修改截止日期、状态与优先级"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              e.stopPropagation();
                              const r =
                                (e.currentTarget as HTMLElement).getBoundingClientRect();
                              setTaskMetaAnchor({
                                top: r.top,
                                bottom: r.bottom,
                                left: r.left,
                                right: r.right,
                              });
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
                          data-task-meta-trigger="true"
                          title="设置任务状态、日期与优先级"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.stopPropagation();
                            const r =
                              (e.currentTarget as HTMLElement).getBoundingClientRect();
                            setTaskMetaAnchor({
                              top: r.top,
                              bottom: r.bottom,
                              left: r.left,
                              right: r.right,
                            });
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
                        anchorRect={taskMetaAnchor}
                        onClose={() => setTaskMetaOpen(false)}
                      />
                    )}
                  </span>
                )}
              </div>
              );

              if (!hasVisibleTags && isMobile) {
                return mainNodeBody;
              }

              const showMobileTagBar =
                isMobile &&
                (isMobileComposerTarget || isSelected) &&
                liftedTags.length > 0;

              return (
                <div
                  onClick={isEditing ? undefined : handlePreviewClick}
                  className={`relative ${
                    isMobile
                      ? 'flex flex-col'
                      : 'flex items-start justify-between gap-3'
                  } ${isEditing ? '' : 'cursor-text'}`}
                >
                  {mainNodeBody}
                  {showMobileTagBar && (
                    <div
                      data-block-interactive="true"
                      onClick={(e) => e.stopPropagation()}
                      className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5"
                    >
                      {liftedTags.map((tag) => {
                        const isAutoTask = hasAutoTaskTag && tag === '任务';
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isAutoTask) {
                                openPageById(DEFAULT_TASKS_VIEW_ID);
                              } else {
                                openPageByTitle(tag);
                              }
                            }}
                            className="inline-flex items-center text-[11.5px] leading-4 text-amber-800/75 active:text-amber-950"
                          >
                            <span className="opacity-55">#</span>
                            <span>{tag}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {!isMobile && (
                  <div
                    onMouseDown={(e) => {
                      if (isEditing && (e.target as HTMLElement)?.tagName !== 'INPUT') {
                        e.preventDefault();
                      }
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className={`${
                      hasVisibleTags ? 'inward-tag-rail' : 'inward-tag-rail inward-tag-rail-empty'
                    } ${
                      blockTagOpen || tagOverflowOpen ? 'z-30' : ''
                    } ${
                      blockTagOpen || tagOverflowOpen || blockPropsOpen
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                    } flex shrink-0 flex-nowrap items-center justify-end gap-1 pt-[3px] transition-opacity duration-150`}
                  >
                    {visibleInlineTags.map((tag) => {
                      const isAutoTask = hasAutoTaskTag && tag === '任务';
                      return (
                      <span
                        key={tag}
                        className="group/btag inline-flex max-w-[76px] items-center gap-0.5 px-0.5 text-[12.5px] leading-[18px] text-amber-800/75 transition-colors hover:text-amber-950"
                      >
                        <span
                          role="button"
                          title={`#${tag}（点击打开标签页，Shift+点击右侧打开）`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isAutoTask) {
                              if (e.shiftKey) {
                                openInRightSidebar(DEFAULT_TASKS_VIEW_ID);
                              } else {
                                openPageById(DEFAULT_TASKS_VIEW_ID);
                              }
                            } else if (e.shiftKey) {
                              openPageTitleInRightSidebar(tag);
                            } else {
                              openPageByTitle(tag);
                            }
                          }}
                          className="cursor-pointer truncate"
                        >
                          <span className="opacity-55">#</span>
                          {tag}
                        </span>
                        {!isAutoTask && (
                          <button
                            type="button"
                            title="移除标签"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeTagFromNode(blockId, tag);
                            }}
                            className="ml-0.5 hidden shrink-0 text-amber-600/60 hover:text-rose-600 group-hover/btag:inline-flex"
                          >
                            <X size={10} />
                          </button>
                        )}
                      </span>
                    );
                    })}

                    {overflowTagCount > 0 && (
                      <div
                        ref={tagOverflowRef}
                        className="relative shrink-0"
                        onMouseEnter={() => setTagOverflowOpen(true)}
                        onMouseLeave={() => setTagOverflowOpen(false)}
                      >
                        <button
                          type="button"
                          title={`还有 ${overflowTagCount} 个标签（共 ${liftedTags.length} 个）`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setTagOverflowOpen((v) => !v);
                          }}
                          className="inline-flex items-center px-1 text-[11.5px] font-medium leading-[18px] text-stone-400 transition-colors hover:text-stone-700"
                        >
                          +{overflowTagCount}
                        </button>

                        {tagOverflowOpen && (
                          <div className="absolute right-0 top-full z-40 pt-1">
                            <div className="w-56 whitespace-normal rounded-xl border border-stone-200/90 bg-white p-2 shadow-lg">
                              <div className="mb-1.5 px-0.5 text-[10.5px] font-medium text-stone-400">
                                全部标签 ({liftedTags.length})
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {liftedTags.map((tag) => {
                                  const isAutoTask = hasAutoTaskTag && tag === '任务';
                                  return (
                                  <span
                                    key={tag}
                                    className="group/otag inline-flex items-center gap-0.5 px-0.5 py-0.5 text-[12.5px] leading-4 text-amber-800/80 transition-colors hover:text-amber-950"
                                  >
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setTagOverflowOpen(false);
                                        if (isAutoTask) {
                                          if (e.shiftKey) {
                                            openInRightSidebar(DEFAULT_TASKS_VIEW_ID);
                                          } else {
                                            openPageById(DEFAULT_TASKS_VIEW_ID);
                                          }
                                        } else if (e.shiftKey) {
                                          openPageTitleInRightSidebar(tag);
                                        } else {
                                          openPageByTitle(tag);
                                        }
                                      }}
                                    >
                                      <span className="opacity-55">#</span>
                                      {tag}
                                    </button>
                                    {!isAutoTask && (
                                      <button
                                        type="button"
                                        title="移除标签"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          removeTagFromNode(blockId, tag);
                                        }}
                                        className="ml-0.5 text-amber-600/55 hover:text-rose-600"
                                      >
                                        <X size={10} />
                                      </button>
                                    )}
                                  </span>
                                );
                                })}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {!isMobile &&
                      (blockTagOpen ? (
                        <div className="relative shrink-0" data-block-interactive="true">
                          <input
                            ref={blockTagInputRef}
                            type="text"
                            value={blockTagDraft}
                            onChange={(e) => setBlockTagDraft(e.target.value)}
                            onBlur={() => setTimeout(() => setBlockTagOpen(false), 150)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                commitBlockTag(blockTagDraft);
                              } else if (e.key === 'Escape') {
                                e.stopPropagation();
                                setBlockTagDraft('');
                                setBlockTagOpen(false);
                              }
                            }}
                            placeholder="添加标签..."
                            className="w-24 rounded border border-amber-400 bg-white px-1.5 py-0.5 text-[11.5px] leading-4 text-stone-800 outline-none"
                          />
                          {suggestedBlockTags.length > 0 && (
                            <div className="absolute right-0 top-full z-40 mt-1 w-44 whitespace-normal rounded-lg border border-stone-200 bg-white p-1 shadow-lg">
                              {suggestedBlockTags.map((t) => (
                                <button
                                  key={t.id}
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    commitBlockTag(t.content);
                                  }}
                                  className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs text-stone-700 hover:bg-stone-100"
                                >
                                  <span className="truncate">{t.content}</span>
                                  {(t.schemaPropertyIds?.length ?? 0) > 0 && (
                                    <span className="text-[10px] text-amber-600">模板</span>
                                  )}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="flex shrink-0 items-center gap-0.5">
                          {!isZoomRoot && blockPropCount > 0 && (
                            <button
                              type="button"
                              title={
                                blockPropsOpen
                                  ? '收起节点属性'
                                  : `展开节点属性 (${blockPropCount})`
                              }
                              aria-label={blockPropsOpen ? '收起节点属性' : '展开节点属性'}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setBlockPropsOpen((v) => !v);
                              }}
                              className={`inline-flex h-[19px] shrink-0 items-center gap-0.5 rounded px-1 text-[10.5px] transition-opacity hover:bg-stone-200/70 hover:text-stone-700 ${
                                blockPropsOpen
                                  ? 'bg-stone-200/60 text-stone-700 opacity-100'
                                  : 'pointer-events-none text-stone-400 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus:pointer-events-auto focus:opacity-100'
                              }`}
                            >
                              <SlidersHorizontal size={11} />
                              <span>{blockPropCount}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            title="添加标签"
                            aria-label="添加标签"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setBlockTagOpen(true);
                            }}
                            className="pointer-events-none inline-flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded text-stone-400 opacity-0 transition-opacity hover:bg-stone-200/70 hover:text-stone-700 group-hover:pointer-events-auto group-hover:opacity-100 focus:pointer-events-auto focus:opacity-100"
                          >
                            <Plus size={12} />
                          </button>
                        </div>
                      ))}
                  </div>
                  )}
                </div>
              );
            })()}

            {/* Custom property strip: hidden by default for a clean outline, revealed when toggled or adding */}
            {!isZoomRoot &&
              ((blockPropsOpen && Object.keys(block.properties || {}).length > 0) ||
                propAdderOpen) && (
                <div
                  data-block-interactive="true"
                  onClick={(e) => e.stopPropagation()}
                  className="relative mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]"
                >
                  {Object.keys(block.properties || {}).map((propId) => {
                    const def = propertyDefs[propId];
                    if (!def) return null;
                    return (
                      <div
                        key={propId}
                        className="group/bprop inline-flex items-center gap-1 rounded bg-stone-100/80 px-1.5 py-0.5"
                      >
                        <span className="shrink-0 whitespace-nowrap text-[11px] text-stone-400">
                          {def.name}:
                        </span>
                        <PropertyCell
                          def={def}
                          value={block.properties[propId] ?? null}
                          compact={true}
                          onChange={(nextVal) => setNodeProp(blockId, propId, nextVal)}
                        />
                        <button
                          type="button"
                          title="移除属性"
                          onClick={() => removeNodeProp(blockId, propId)}
                          className="text-stone-300 opacity-0 transition-opacity hover:text-rose-600 group-hover/bprop:opacity-100"
                        >
                          <X size={10} />
                        </button>
                      </div>
                    );
                  })}

                  <div className="relative">
                    <button
                      type="button"
                      title="添加属性"
                      onClick={() => setPropAdderOpen((v) => !v)}
                      className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] text-stone-400 hover:bg-stone-200/60 hover:text-stone-700"
                    >
                      <Plus size={11} />
                    </button>
                    {propAdderOpen && (
                      <AddPropertyPopover
                        nodeId={blockId}
                        existingPropIds={Object.keys(block.properties || {})}
                        onClose={() => setPropAdderOpen(false)}
                      />
                    )}
                  </div>
                </div>
              )}
            {/* Inline embedded live multi-dimensional view when this child node carries viewConfig */}
            {!isZoomRoot && block.viewConfig && !block.collapsed && (
              <div
                data-block-interactive="true"
                onClick={(e) => e.stopPropagation()}
                className="mt-2 mb-1 rounded-xl border border-stone-200/80 bg-[#f9f7f3] p-3"
              >
                <NodeViewSection
                  nodeId={blockId}
                  isMobile={isMobile}
                  compact={true}
                  excludeNodeIds={
                    new Set<string>([
                      blockId,
                      block.rootId,
                      ...getAncestors(useInwardStore.getState().db, blockId).map((a) => a.id),
                    ])
                  }
                />
              </div>
            )}
          </div>

          {/* Mobile: consistent right-edge gutter; show chevron for both expanded (subtle) and collapsed states */}
          {isMobile && !isZoomRoot && (
            hasChildren || Boolean(block.viewConfig) ? (
              <button
                type="button"
                aria-label={block.collapsed ? '展开子节点' : '折叠子节点'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleCollapseBlock(blockId);
                }}
                style={{ marginTop: `${Math.max(0, bulletMarginTopPx - 1)}px` }}
                className={`ml-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors active:bg-stone-200/70 ${
                  block.collapsed ? 'text-amber-700/75' : 'text-stone-300/80'
                }`}
              >
                {block.collapsed ? (
                  <ChevronRight size={12} strokeWidth={1.75} />
                ) : (
                  <ChevronDown size={12} strokeWidth={1.6} />
                )}
              </button>
            ) : (
              <span className="ml-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            )
          )}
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
                  : 'ml-0.5 border-l border-stone-200/90 pl-1.5'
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

        {touchDragUi &&
          typeof document !== 'undefined' &&
          createPortal(
            <>
              {touchDragUi.indicator &&
                (touchDragUi.indicator.mode === 'inside' ? (
                  <div
                    style={{
                      top: touchDragUi.indicator.top,
                      left: touchDragUi.indicator.left,
                      width: touchDragUi.indicator.width,
                      height: touchDragUi.indicator.height,
                    }}
                    className="pointer-events-none fixed z-50 rounded-lg bg-amber-200/40 ring-1 ring-amber-500"
                  />
                ) : (
                  <div
                    style={{
                      top: touchDragUi.indicator.top - 1,
                      left: touchDragUi.indicator.left + 12,
                      width: Math.max(40, touchDragUi.indicator.width - 16),
                    }}
                    className="pointer-events-none fixed z-50 h-0.5 rounded-full bg-amber-600"
                  />
                ))}
              <div
                style={{ top: Math.max(16, touchDragUi.y - 36) }}
                className="pointer-events-none fixed left-1/2 z-50 max-w-[82vw] -translate-x-1/2 truncate rounded-full border border-amber-300 bg-white/95 px-3 py-1 text-xs font-medium text-stone-800 shadow-lg"
              >
                {touchDragUi.label}
              </div>
            </>,
            document.body,
          )}
      </div>
    );
  },
);
