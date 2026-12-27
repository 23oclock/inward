import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  Check,
  CheckSquare,
  ClipboardPaste,
  Copy,
  CornerDownRight,
  Hash,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  ListChecks,
  Maximize2,
  Plus,
  Scissors,
  Sigma,
  SquareDashedBottom,
  Trash2,
  X,
} from 'lucide-react';
import {
  type TodoStatus,
  deriveInitialFieldsFromFilters,
  extractAssetIds,
  getAllActiveRootNodes,
  getNodeDisplayTitle,
  isTagNode,
  nodeToDatabaseView,
  parseTodoPrefix,
  setTaskStatusInContent,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import {
  getAssetObjectUrl,
  getCachedAssetObjectUrl,
  isLikelyImageFile,
  saveImageAsset,
} from '../utils/assetStore';
import { TaskMetaPopover } from './TaskMetaPopover';

/**
 * Flomo-style unified mobile editor card + sleek resting bottom bar.
 * Create, Reply (add child), and Edit all share the EXACT same bottom-up editor card,
 * toolbar placement, "+" tool tray, tag chips, and keyboard-preserving interactions.
 */
export const MobileChatComposer: React.FC = () => {
  const db = useInwardStore((s) => s.db);
  const viewMode = useInwardStore((s) => s.viewMode);
  const activePageId = useInwardStore((s) => s.activePageId);
  const zoomedBlockId = useInwardStore((s) => s.zoomedBlockId);
  const activeBlockId = useInwardStore((s) => s.activeBlockId);
  const mode = useInwardStore((s) => s.mobileComposerMode);
  const setMobileComposerMode = useInwardStore((s) => s.setMobileComposerMode);
  const selectBlock = useInwardStore((s) => s.selectBlock);
  const updateBlock = useInwardStore((s) => s.updateBlock);
  const addTagToNode = useInwardStore((s) => s.addTagToNode);
  const removeTagFromNode = useInwardStore((s) => s.removeTagFromNode);
  const cycleTaskStatus = useInwardStore((s) => s.cycleTaskStatus);
  const removeBlock = useInwardStore((s) => s.removeBlock);
  const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
  const moveUp = useInwardStore((s) => s.moveUp);
  const moveDown = useInwardStore((s) => s.moveDown);
  const selectedBlockIds = useInwardStore((s) => s.selectedBlockIds);
  const setSelectedBlocks = useInwardStore((s) => s.setSelectedBlocks);
  const clearBlockSelection = useInwardStore((s) => s.clearBlockSelection);
  const moveSelectedBlocksUp = useInwardStore((s) => s.moveSelectedBlocksUp);
  const moveSelectedBlocksDown = useInwardStore((s) => s.moveSelectedBlocksDown);
  const indentSelectedBlocks = useInwardStore((s) => s.indentSelectedBlocks);
  const outdentSelectedBlocks = useInwardStore((s) => s.outdentSelectedBlocks);
  const copySelectedBlocks = useInwardStore((s) => s.copySelectedBlocks);
  const cutSelectedBlocks = useInwardStore((s) => s.cutSelectedBlocks);
  const deleteSelectedBlocks = useInwardStore((s) => s.deleteSelectedBlocks);
  const clipboardBadge = useInwardStore((s) => s.clipboardBadge);
  const clearMobileClipboard = useInwardStore((s) => s.clearMobileClipboard);
  const mobileCopyNode = useInwardStore((s) => s.mobileCopyNode);
  const mobileCutNode = useInwardStore((s) => s.mobileCutNode);
  const pasteCachedBlocksAt = useInwardStore((s) => s.pasteCachedBlocksAt);
  const createChildUnderParentWithFields = useInwardStore(
    (s) => s.createChildUnderParentWithFields,
  );
  const createSiblingAfterWithFields = useInwardStore(
    (s) => s.createSiblingAfterWithFields,
  );
  const createChildInTodayWithFields = useInwardStore(
    (s) => s.createChildInTodayWithFields,
  );
  const createRootWithFields = useInwardStore((s) => s.createRootWithFields);
  const createView = useInwardStore((s) => s.createView);
  const openPageById = useInwardStore((s) => s.openPageById);
  const showToast = useInwardStore((s) => s.showToast);

  // Whether the unified editor card is open for Create / Reply (Edit always opens the card)
  const [composeOpen, setComposeOpen] = useState(false);

  // Unified editor card state (shared layout across Create, Reply, Edit)
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState('');
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const [asTask, setAsTask] = useState(false);
  const [pendingTags, setPendingTags] = useState<string[]>([]);
  const [tagTrayOpen, setTagTrayOpen] = useState(false);
  const [customTagInput, setCustomTagInput] = useState('');
  const [metaOpen, setMetaOpen] = useState(false);
  const [vvBox, setVvBox] = useState<{ top: number; height: number } | null>(null);
  const [cardVisible, setCardVisible] = useState(true);

  // Native Tauri Android/iOS shells handle systemBars + IME natively via WindowInsets,
  // so `fixed inset-0` already fits cleanly above the keyboard with zero JS/CSS hacks.
  // Android mobile browsers use `interactive-widget=resizes-content` natively;
  // only iOS Safari (which shrinks visualViewport without resizing layout viewport) needs vvBox.
  useEffect(() => {
    const isTauriNative = '__TAURI_INTERNALS__' in window;
    const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isTauriNative || !isIos) return;

    const vv = window.visualViewport;
    if (!vv) return;
    let rafId = 0;
    const syncViewport = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (vv.height < window.innerHeight - 60) {
          setVvBox({
            top: Math.round(vv.offsetTop),
            height: Math.round(vv.height),
          });
        } else {
          setVvBox(null);
        }
      });
    };
    syncViewport();
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', syncViewport);
    return () => {
      cancelAnimationFrame(rafId);
      vv.removeEventListener('resize', syncViewport);
      vv.removeEventListener('scroll', syncViewport);
    };
  }, []);

  const editingNode =
    mode.kind === 'edit' ? db.nodes[mode.nodeId] ?? null : null;
  const replyParentNode =
    mode.kind === 'reply' ? db.nodes[mode.parentId] ?? null : null;
  const insertAfterNode =
    mode.kind === 'insertAfter' ? db.nodes[mode.afterNodeId] ?? null : null;
  const menuNode =
    mode.kind === 'menu' ? db.nodes[mode.nodeId] ?? null : null;

  const isCardOpen =
    (mode.kind === 'edit' && Boolean(editingNode)) ||
    (mode.kind === 'insertAfter' && Boolean(insertAfterNode)) ||
    (mode.kind === 'reply' && Boolean(replyParentNode)) ||
    composeOpen;

  // Focus synchronously and wait for mobile browser IME resize before revealing card
  useLayoutEffect(() => {
    if (!isCardOpen) {
      setCardVisible(true);
      return;
    }

    const el = editorRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      if (mode.kind === 'edit') {
        el.selectionStart = el.value.length;
        el.selectionEnd = el.value.length;
      }
    }

    const isTauriNative = '__TAURI_INTERNALS__' in window;
    if (isTauriNative) {
      setCardVisible(true);
      return;
    }

    setCardVisible(false);
    const initialHeight = window.visualViewport?.height ?? window.innerHeight;
    let revealed = false;
    let rafId = 0;
    const revealNow = () => {
      if (revealed) return;
      revealed = true;
      rafId = requestAnimationFrame(() => {
        setCardVisible(true);
      });
    };

    const onResize = () => {
      const curH = window.visualViewport?.height ?? window.innerHeight;
      if (curH < initialHeight - 60) {
        revealNow();
      }
    };

    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    const timer = window.setTimeout(revealNow, 170);

    return () => {
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      window.clearTimeout(timer);
      cancelAnimationFrame(rafId);
    };
  }, [isCardOpen, mode.kind]);

  // Populate editor card when entering Edit mode; close stale compose state on page switch
  useEffect(() => {
    setMetaOpen(false);
    setTagTrayOpen(false);
    setCustomTagInput('');

    if (mode.kind === 'edit') {
      const n = useInwardStore.getState().db.nodes[mode.nodeId];
      if (!n || n.deletedAt) {
        setMobileComposerMode({ kind: 'create' });
        return;
      }
      const parsed = parseTodoPrefix(n.content);
      setDraft(parsed.status ? parsed.rest : n.content);
      setAsTask(Boolean(parsed.status));
      setPendingTags([]);
    } else if (mode.kind === 'insertAfter') {
      const n = useInwardStore.getState().db.nodes[mode.afterNodeId];
      if (!n || n.deletedAt) {
        setMobileComposerMode({ kind: 'create' });
        return;
      }
      setDraft('');
      setAsTask(false);
      setPendingTags([]);
    } else if (mode.kind === 'reply') {
      const n = useInwardStore.getState().db.nodes[mode.parentId];
      if (!n || n.deletedAt) {
        setMobileComposerMode({ kind: 'create' });
        return;
      }
      setDraft('');
      setAsTask(false);
      setPendingTags([]);
    } else if (mode.kind === 'menu') {
      const n = useInwardStore.getState().db.nodes[mode.nodeId];
      if (!n || n.deletedAt) {
        setMobileComposerMode({ kind: 'create' });
      }
      setComposeOpen(false);
      setDraft('');
      setAsTask(false);
      setPendingTags([]);
    } else {
      setComposeOpen(false);
      setDraft('');
      setAsTask(false);
      setPendingTags([]);
    }
  }, [mode, setMobileComposerMode]);

  // Close card on navigation
  useEffect(() => {
    setComposeOpen(false);
    setMetaOpen(false);
    setTagTrayOpen(false);
  }, [viewMode, activePageId, zoomedBlockId]);

  const activePage = activePageId ? db.nodes[activePageId] ?? null : null;
  const zoomedBlock = zoomedBlockId ? db.nodes[zoomedBlockId] ?? null : null;
  const activeCanvasNode = viewMode === 'page' ? zoomedBlock ?? activePage : null;

  const activeView = useMemo(
    () => (activeCanvasNode?.viewConfig ? nodeToDatabaseView(db, activeCanvasNode) : null),
    [db, activeCanvasNode],
  );
  const derivedViewDefaults = useMemo(
    () => (activeView ? deriveInitialFieldsFromFilters(db, activeView.filters) : null),
    [db, activeView],
  );

  const isTagOnlyPage = Boolean(
    viewMode === 'page' &&
      !zoomedBlock &&
      activePage &&
      !activePage.isJournal &&
      !activePage.viewConfig &&
      isTagNode(db, activePage) &&
      activePage.children.filter((cid) => db.nodes[cid] && !db.nodes[cid].deletedAt).length === 0,
  );

  const activeTags =
    mode.kind === 'edit' && editingNode ? editingNode.tags : pendingTags;

  const suggestedTags = useMemo(() => {
    const activeSet = new Set(activeTags.map((t) => t.toLowerCase()));
    return getAllActiveRootNodes(db)
      .filter(
        (n) =>
          !n.isJournal &&
          !n.isSystem &&
          !activeSet.has((n.normalizedTitle ?? '').toLowerCase()),
      )
      .sort(
        (a, b) =>
          (b.schemaPropertyIds?.length ?? 0) - (a.schemaPropertyIds?.length ?? 0) ||
          b.updatedAt - a.updatedAt,
      )
      .slice(0, 10);
  }, [db, activeTags]);

  const contextLabel = useMemo(() => {
    if (mode.kind === 'edit') return '编辑节点';
    if (mode.kind === 'insertAfter' && insertAfterNode) {
      const clean = insertAfterNode.content
        .trim()
        .replace(/^(?:TODO|DOING|WAITING|SOMEDAY|DONE|CANCELED)\s+/, '');
      return `在「${clean.slice(0, 14) || '当前节点'}」下方插入`;
    }
    if (mode.kind === 'reply' && replyParentNode) {
      const clean = replyParentNode.content
        .trim()
        .replace(/^(?:TODO|DOING|WAITING|SOMEDAY|DONE|CANCELED)\s+/, '');
      return `回复：${clean.slice(0, 20) || '当前节点'}`;
    }
    if (viewMode === 'journals') return '今日日记';
    if (zoomedBlock) {
      const clean = zoomedBlock.content
        .trim()
        .replace(/^(?:TODO|DOING|WAITING|SOMEDAY|DONE|CANCELED)\s+/, '');
      return clean.slice(0, 20) || '当前节点';
    }
    if (derivedViewDefaults) {
      if (derivedViewDefaults.systemTag === '任务' || derivedViewDefaults.status) {
        return '新建任务';
      }
      if (derivedViewDefaults.systemTag === '页面' || derivedViewDefaults.systemTag === '标签') {
        return '新建页面';
      }
      if (derivedViewDefaults.systemTag === '视图') {
        return '新建视图';
      }
      return '今日日记';
    }
    if (isTagOnlyPage && activePage) {
      return `#${activePage.content}`;
    }
    if (activePage) {
      return getNodeDisplayTitle(activePage).slice(0, 20);
    }
    return '今日日记';
  }, [mode, replyParentNode, viewMode, zoomedBlock, derivedViewDefaults, isTagOnlyPage, activePage]);

  const openComposeCard = () => {
    flushSync(() => {
      setMetaOpen(false);
      setComposeOpen(true);
    });
    editorRef.current?.focus({ preventScroll: true });
  };

  const closeCard = () => {
    setMetaOpen(false);
    setTagTrayOpen(false);
    setCustomTagInput('');
    setComposeOpen(false);
    setMobileComposerMode({ kind: 'create' });
    selectBlock(null);
  };

  const closeMenuSheet = () => {
    setMetaOpen(false);
    setMobileComposerMode({ kind: 'create' });
    selectBlock(null);
  };

  // Prevent toolbar/tray buttons from stealing focus & dismissing the mobile soft keyboard
  const keepKeyboardProps = {
    tabIndex: -1,
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    onPointerDown: (e: React.PointerEvent) => e.preventDefault(),
  };

  const insertSnippet = (snippet: string, cursorDelta: number) => {
    const el = editorRef.current;
    const start = el ? el.selectionStart ?? draft.length : draft.length;
    const end = el ? el.selectionEnd ?? draft.length : draft.length;
    const next = draft.slice(0, start) + snippet + draft.slice(end);
    setDraft(next);
    setTagTrayOpen(false);
    setTimeout(() => {
      if (el) {
        el.focus({ preventScroll: true });
        const pos = start + cursorDelta;
        el.selectionStart = pos;
        el.selectionEnd = pos;
      }
    }, 10);
  };

  const handleToggleTag = (tagName: string) => {
    const clean = tagName.trim().replace(/^#+/, '');
    if (!clean) return;
    if (mode.kind === 'edit' && editingNode) {
      const exists = editingNode.tags.some((t) => t.toLowerCase() === clean.toLowerCase());
      if (exists) removeTagFromNode(editingNode.id, clean);
      else addTagToNode(editingNode.id, clean);
    } else {
      setPendingTags((prev) =>
        prev.some((t) => t.toLowerCase() === clean.toLowerCase())
          ? prev.filter((t) => t.toLowerCase() !== clean.toLowerCase())
          : [...prev, clean],
      );
    }
  };

  const handleSubmit = () => {
    // 1. Edit mode: save node and close card
    if (mode.kind === 'edit' && editingNode) {
      const prevStatus = parseTodoPrefix(editingNode.content).status;
      const nextStatus: TodoStatus | null = asTask ? prevStatus ?? 'TODO' : null;
      const trimmed = draft.trimEnd();
      const nextContent = nextStatus ? setTaskStatusInContent(trimmed, nextStatus) : trimmed;
      updateBlock(editingNode.id, nextContent);
      setDraft('');
      setAsTask(false);
      setPendingTags([]);
      setTagTrayOpen(false);
      setCustomTagInput('');
      setMetaOpen(false);
      setMobileComposerMode({ kind: 'create' });
      selectBlock(null);
      return;
    }

    const trimmed = draft.trim();
    if (!trimmed) return;

    // 2. Insert-after mode: insert a sibling right below anchor node (between two nodes)
    if (mode.kind === 'insertAfter' && insertAfterNode) {
      const createdId = createSiblingAfterWithFields(insertAfterNode.id, trimmed, {
        tags: pendingTags.length > 0 ? pendingTags : undefined,
        status: asTask ? 'TODO' : undefined,
      });
      setDraft('');
      setAsTask(false);
      setPendingTags([]);
      setTagTrayOpen(false);
      setCustomTagInput('');
      setMetaOpen(false);
      setComposeOpen(false);
      if (createdId) {
        setMobileComposerMode({ kind: 'reply', parentId: createdId });
      } else {
        setMobileComposerMode({ kind: 'create' });
      }
      return;
    }

    // 3. Reply mode: attach as child under replyParentNode
    if (mode.kind === 'reply' && replyParentNode) {
      createChildUnderParentWithFields(replyParentNode.id, trimmed, {
        tags: pendingTags.length > 0 ? pendingTags : undefined,
        status: asTask ? 'TODO' : undefined,
      });
    } else if (viewMode === 'journals') {
      // 3. Create mode: route smartly by current context
      createChildInTodayWithFields(trimmed, {
        tags: pendingTags.length > 0 ? pendingTags : undefined,
        status: asTask ? 'TODO' : undefined,
      });
    } else if (zoomedBlock) {
      createChildUnderParentWithFields(zoomedBlock.id, trimmed, {
        tags: pendingTags.length > 0 ? pendingTags : undefined,
        status: asTask ? 'TODO' : undefined,
      });
    } else if (derivedViewDefaults) {
      const isTaskTarget =
        derivedViewDefaults.systemTag === '任务' || Boolean(derivedViewDefaults.status) || asTask;
      const isPageTarget =
        derivedViewDefaults.systemTag === '页面' || derivedViewDefaults.systemTag === '标签';
      const isViewTarget = derivedViewDefaults.systemTag === '视图';
      const mergedTags = Array.from(new Set([...derivedViewDefaults.tags, ...pendingTags]));

      if (isViewTarget) {
        const created = createView({ name: trimmed, favorited: true });
        showToast(`已新建视图「${created.name}」`);
        openPageById(created.id);
      } else if (isPageTarget && !asTask) {
        createRootWithFields(trimmed, {
          properties: derivedViewDefaults.properties,
          tags: mergedTags,
        });
        showToast(`已新建页面「${trimmed}」`);
      } else {
        createChildInTodayWithFields(trimmed, {
          properties: derivedViewDefaults.properties,
          tags: mergedTags,
          status: isTaskTarget ? derivedViewDefaults.status ?? 'TODO' : undefined,
          priority: derivedViewDefaults.priority,
          scheduled: derivedViewDefaults.scheduled,
        });
      }
    } else if (isTagOnlyPage && activePage) {
      createChildInTodayWithFields(trimmed, {
        tags: Array.from(new Set([activePage.content, ...pendingTags])),
        status: asTask ? 'TODO' : undefined,
      });
    } else if (activePage) {
      createChildUnderParentWithFields(activePage.id, trimmed, {
        tags: pendingTags.length > 0 ? pendingTags : undefined,
        status: asTask ? 'TODO' : undefined,
      });
    } else {
      createChildInTodayWithFields(trimmed, {
        tags: pendingTags.length > 0 ? pendingTags : undefined,
        status: asTask ? 'TODO' : undefined,
      });
    }

    // Clear all composer state & close card so the new node is immediately visible
    setDraft('');
    setAsTask(false);
    setPendingTags([]);
    setTagTrayOpen(false);
    setCustomTagInput('');
    setMetaOpen(false);
    setComposeOpen(false);
  };

  const canSubmit = mode.kind === 'edit' ? true : Boolean(draft.trim());

  const draftAssetIds = useMemo(() => extractAssetIds(draft), [draft]);

  useEffect(() => {
    if (draftAssetIds.length === 0) return;
    let cancelled = false;
    (async () => {
      const updates: Record<string, string> = {};
      for (const id of draftAssetIds) {
        if (thumbUrls[id]) continue;
        const url = getCachedAssetObjectUrl(id) ?? (await getAssetObjectUrl(id));
        if (url) updates[id] = url;
      }
      if (!cancelled && Object.keys(updates).length > 0) {
        setThumbUrls((prev) => ({ ...prev, ...updates }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [draftAssetIds, thumbUrls]);

  const handleMobilePickImages = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    const rawFiles = Array.from(inputEl.files ?? []);
    const files = rawFiles.filter(isLikelyImageFile);
    if (files.length === 0) {
      inputEl.value = '';
      if (rawFiles.length > 0) {
        showToast('所选文件不是支持的图片格式');
      }
      return;
    }

    const markdowns: string[] = [];
    const newThumbs: Record<string, string> = {};
    try {
      for (const file of files) {
        try {
          const saved = await saveImageAsset(file, file.name);
          markdowns.push(saved.markdown);
          const url = getCachedAssetObjectUrl(saved.assetId);
          if (url) newThumbs[saved.assetId] = url;
        } catch (err) {
          showToast(err instanceof Error ? err.message : '图片保存失败');
        }
      }
    } finally {
      // Clear input ONLY after all File blobs have been fully read (prevents Android WebView URI invalidation)
      inputEl.value = '';
    }
    if (Object.keys(newThumbs).length > 0) {
      setThumbUrls((prev) => ({ ...prev, ...newThumbs }));
    }
    if (markdowns.length === 0) return;

    const insertText = markdowns.join(' ');
    setDraft((prev) => {
      const sep = prev && !/\s$/.test(prev) ? ' ' : '';
      return `${prev}${sep}${insertText}`;
    });
    setTimeout(() => {
      const el = editorRef.current;
      if (el) {
        el.focus({ preventScroll: true });
        el.selectionStart = el.value.length;
        el.selectionEnd = el.value.length;
      }
    }, 30);
  };

  const handleRemoveDraftImage = (assetId: string) => {
    const escaped = assetId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\s*!\\[[^\\[\\]]*\\]\\((?:\\./|\\.\\./)?assets/${escaped}\\)\\s*`, 'g');
    setDraft((prev) => prev.replace(re, ' ').replace(/^[ \t]+|[ \t]+$/g, ''));
  };

  // 100% Unified Flomo-style Editor Card (identical for Create, Reply, and Edit)
  if (isCardOpen) {
    const cardContent = (
      <div
        data-block-interactive="true"
        style={
          vvBox
            ? { top: `${vvBox.top}px`, height: `${vvBox.height}px`, bottom: 'auto' }
            : undefined
        }
        className={`fixed inset-0 z-50 flex flex-col justify-end bg-stone-900/20 transition-opacity duration-150 ${
          cardVisible ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={closeCard}
      >
        <div
          className="safe-bottom flex h-[220px] max-h-[80%] flex-col overscroll-contain rounded-t-2xl border-t border-stone-200 bg-[#fbfaf8] shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Unified slim header */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-stone-200/60 px-4 py-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-stone-500">
              {mode.kind === 'reply' && (
                <CornerDownRight size={13} className="shrink-0 text-amber-700" />
              )}
              <span className="truncate font-medium text-stone-600">{contextLabel}</span>
            </div>

            <button
              type="button"
              aria-label="关闭"
              onClick={closeCard}
              className="shrink-0 rounded-lg p-1.5 text-stone-400 active:bg-stone-200/70"
            >
              <X size={16} />
            </button>
          </div>

          {/* Unified spacious scrollable textarea */}
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={handleMobilePickImages}
          />
          <textarea
            ref={editorRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder=""
            className="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-3 text-[length:var(--inward-font-size,15px)] leading-relaxed text-stone-800 outline-none"
          />

          {/* Compact horizontal image thumbnails strip when draft contains images */}
          {draftAssetIds.length > 0 && (
            <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-t border-stone-200/50 px-4 py-1.5">
              {draftAssetIds.map((assetId) => (
                <div
                  key={assetId}
                  className="relative h-12 w-12 shrink-0 overflow-hidden rounded-md border border-stone-200/80 bg-stone-100"
                >
                  {thumbUrls[assetId] ? (
                    <img
                      src={thumbUrls[assetId]}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : null}
                  <button
                    type="button"
                    aria-label="移除图片"
                    {...keepKeyboardProps}
                    onClick={() => handleRemoveDraftImage(assetId)}
                    className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-stone-900/70 text-white"
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Unified active task / tag chips strip */}
          {(asTask || activeTags.length > 0) && (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-stone-200/50 px-4 py-1.5">
              {asTask && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100/90 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  待办
                  <button
                    type="button"
                    {...keepKeyboardProps}
                    onClick={() => setAsTask(false)}
                  >
                    <X size={10} />
                  </button>
                </span>
              )}
              {activeTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-0.5 text-[11.5px] text-amber-800/85"
                >
                  <span>#{tag}</span>
                  <button
                    type="button"
                    {...keepKeyboardProps}
                    onClick={() => handleToggleTag(tag)}
                    className="text-amber-700/60"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Expandable tag picker tray (toggled by # button below) */}
          {tagTrayOpen && (
            <div className="shrink-0 border-t border-stone-200/60 bg-[#f6f4f0] px-3 py-2 text-xs text-stone-600">
              <div className="mb-1.5 flex items-center gap-1.5">
                <input
                  type="text"
                  value={customTagInput}
                  onChange={(e) => setCustomTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      if (customTagInput.trim()) {
                        handleToggleTag(customTagInput);
                        setCustomTagInput('');
                        editorRef.current?.focus({ preventScroll: true });
                      }
                    }
                  }}
                  placeholder="输入新标签名..."
                  className="min-w-0 flex-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs text-stone-800 outline-none focus:border-amber-400"
                />
                {customTagInput.trim() && (
                  <button
                    type="button"
                    {...keepKeyboardProps}
                    onClick={() => {
                      handleToggleTag(customTagInput);
                      setCustomTagInput('');
                      editorRef.current?.focus({ preventScroll: true });
                    }}
                    className="rounded-lg bg-stone-900 px-2.5 py-1 text-xs text-white"
                  >
                    添加
                  </button>
                )}
              </div>
              {suggestedTags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {suggestedTags.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      {...keepKeyboardProps}
                      onClick={() => handleToggleTag(t.content)}
                      className="rounded-md bg-white/90 px-2 py-0.5 text-xs text-stone-600 active:bg-amber-100"
                    >
                      #{t.content}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Unified bottom action row: direct quick shortcuts on left, [Send / Save] on right */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-stone-200/70 bg-[#f6f4f0]/95 px-2.5 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
              <button
                type="button"
                aria-label="切换任务"
                {...keepKeyboardProps}
                onClick={() => {
                  if (mode.kind === 'edit' && editingNode && asTask) {
                    cycleTaskStatus(editingNode.id);
                  } else {
                    setAsTask((v) => !v);
                  }
                }}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                  asTask
                    ? 'bg-amber-100 text-amber-800'
                    : 'text-stone-500 active:bg-stone-200/70'
                }`}
              >
                <CheckSquare size={18} />
              </button>
              <button
                type="button"
                aria-label="标签"
                {...keepKeyboardProps}
                onClick={() => {
                  if (tagTrayOpen) {
                    editorRef.current?.focus({ preventScroll: true });
                  }
                  setTagTrayOpen((v) => !v);
                }}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                  tagTrayOpen || activeTags.length > 0
                    ? 'bg-amber-100 text-amber-800'
                    : 'text-stone-500 active:bg-stone-200/70'
                }`}
              >
                <Hash size={18} />
              </button>
              <button
                type="button"
                aria-label="插入图片"
                onClick={() => imageInputRef.current?.click()}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                  draftAssetIds.length > 0
                    ? 'bg-amber-100 text-amber-800'
                    : 'text-stone-500 active:bg-stone-200/70'
                }`}
              >
                <ImagePlus size={18} />
              </button>
              <button
                type="button"
                aria-label="插入双链"
                {...keepKeyboardProps}
                onClick={() => insertSnippet('[[]]', 2)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-stone-500 active:bg-stone-200/70"
              >
                <SquareDashedBottom size={18} />
              </button>
              <button
                type="button"
                aria-label="插入行内公式"
                {...keepKeyboardProps}
                onClick={() => insertSnippet('$$', 1)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-stone-500 active:bg-stone-200/70"
              >
                <Sigma size={18} />
              </button>
              <button
                type="button"
                aria-label="插入块级公式"
                {...keepKeyboardProps}
                onClick={() => insertSnippet('$$$$', 2)}
                className="flex h-9 shrink-0 items-center justify-center rounded-full px-2 text-[13px] font-medium text-stone-500 active:bg-stone-200/70"
              >
                $$
              </button>
            </div>

            <button
              type="button"
              aria-label={mode.kind === 'edit' ? '保存' : '发送'}
              disabled={!canSubmit}
              {...keepKeyboardProps}
              onClick={handleSubmit}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                canSubmit
                  ? 'bg-stone-900 text-white active:bg-stone-700'
                  : 'bg-stone-200/80 text-stone-400'
              }`}
            >
              {mode.kind === 'edit' ? <Check size={17} /> : <ArrowUp size={17} />}
            </button>
          </div>
        </div>
      </div>
    );

    return createPortal(cardContent, document.body);
  }

  // Route B State 2: Compact 4 + 4 + 2 Long-Press / Bullet-Tap Action Sheet
  if (mode.kind === 'menu' && menuNode) {
    const sheetPortal = (
      <div
        data-block-interactive="true"
        className={`fixed inset-0 z-50 flex flex-col justify-end bg-stone-900/20 transition-opacity duration-150 ${
          cardVisible ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={closeMenuSheet}
      >
        <div
          className="safe-bottom relative rounded-t-2xl border-t border-stone-200 bg-[#fbfaf8] px-4 pb-5 pt-2.5 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          {metaOpen && (
            <div
              className="absolute right-4 bottom-full z-[70] mb-2"
              onClick={(e) => e.stopPropagation()}
            >
              <TaskMetaPopover
                blockId={menuNode.id}
                onClose={() => setMetaOpen(false)}
                align="right"
                placement="up"
              />
            </div>
          )}

          <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-stone-300/80" />

          {/* Row 1 (4-cell): Copy / Cut / Multi-Select / Delete */}
          <div className="mb-2 grid grid-cols-4 gap-2">
            <button
              type="button"
              onClick={() => {
                const targetId = menuNode.id;
                closeMenuSheet();
                mobileCopyNode(targetId);
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-[#f3f0ea] py-2.5 text-[12px] text-stone-700 active:bg-stone-200/80"
            >
              <Copy size={17} />
              <span>复制</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const targetId = menuNode.id;
                mobileCutNode(targetId);
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-[#f3f0ea] py-2.5 text-[12px] text-stone-700 active:bg-stone-200/80"
            >
              <Scissors size={17} />
              <span>剪切</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const targetId = menuNode.id;
                closeMenuSheet();
                setSelectedBlocks([targetId]);
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-[#f3f0ea] py-2.5 text-[12px] text-stone-700 active:bg-stone-200/80"
            >
              <ListChecks size={17} />
              <span>多选</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const targetId = menuNode.id;
                closeMenuSheet();
                removeBlock(targetId);
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-rose-50/80 py-2.5 text-[12px] text-rose-600 active:bg-rose-100"
            >
              <Trash2 size={17} />
              <span>删除</span>
            </button>
          </div>

          {/* Row 2 (4-cell): Insert below / Add child / Move up / Move down */}
          <div className="mb-2 grid grid-cols-4 gap-2">
            <button
              type="button"
              onClick={() => {
                const targetId = menuNode.id;
                setMetaOpen(false);
                flushSync(() => {
                  setMobileComposerMode({ kind: 'insertAfter', afterNodeId: targetId });
                });
                editorRef.current?.focus({ preventScroll: true });
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-[#f3f0ea] py-2.5 text-[12px] text-stone-700 active:bg-stone-200/80"
            >
              <Plus size={17} />
              <span>下方插入</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const targetId = menuNode.id;
                setMetaOpen(false);
                flushSync(() => {
                  setMobileComposerMode({ kind: 'reply', parentId: targetId });
                });
                editorRef.current?.focus({ preventScroll: true });
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-[#f3f0ea] py-2.5 text-[12px] text-stone-700 active:bg-stone-200/80"
            >
              <CornerDownRight size={17} />
              <span>子节点</span>
            </button>
            <button
              type="button"
              onClick={() => moveUp(menuNode.id)}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-[#f3f0ea] py-2.5 text-[12px] text-stone-700 active:bg-stone-200/80"
            >
              <ArrowUp size={17} />
              <span>上移</span>
            </button>
            <button
              type="button"
              onClick={() => moveDown(menuNode.id)}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-[#f3f0ea] py-2.5 text-[12px] text-stone-700 active:bg-stone-200/80"
            >
              <ArrowDown size={17} />
              <span>下移</span>
            </button>
          </div>

          {/* Row 3 (2-cell): Schedule & Status / Zoom (same card height as Row 1 & Row 2) */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              data-task-meta-trigger="true"
              onClick={() => setMetaOpen((v) => !v)}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl py-2.5 text-[12px] ${
                metaOpen
                  ? 'bg-amber-100 text-amber-900'
                  : 'bg-[#f3f0ea] text-stone-700 active:bg-stone-200/80'
              }`}
            >
              <Calendar size={17} />
              <span>排期与状态</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const targetId = menuNode.id;
                closeMenuSheet();
                zoomToBlock(targetId);
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-xl bg-[#f3f0ea] py-2.5 text-[12px] text-stone-700 active:bg-stone-200/80"
            >
              <Maximize2 size={17} />
              <span>聚焦此节点</span>
            </button>
          </div>

          {/* Conditional paste row when clipboard has copied/cut nodes */}
          {clipboardBadge && (
            <div className="mt-2 grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => {
                  const targetId = menuNode.id;
                  closeMenuSheet();
                  pasteCachedBlocksAt({ kind: 'before', nodeId: targetId });
                }}
                className="flex items-center justify-center gap-1 rounded-xl border border-amber-300/70 bg-amber-50/80 py-2.5 text-[12.5px] font-medium text-amber-900 active:bg-amber-100"
              >
                <ArrowUp size={14} />
                <span>上方</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetId = menuNode.id;
                  closeMenuSheet();
                  pasteCachedBlocksAt({ kind: 'after', nodeId: targetId });
                }}
                className="flex items-center justify-center gap-1 rounded-xl border border-amber-300/70 bg-amber-50/80 py-2.5 text-[12.5px] font-medium text-amber-900 active:bg-amber-100"
              >
                <ArrowDown size={14} />
                <span>下方</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetId = menuNode.id;
                  closeMenuSheet();
                  pasteCachedBlocksAt({ kind: 'child', parentId: targetId });
                }}
                className="flex items-center justify-center gap-1 rounded-xl border border-amber-300/70 bg-amber-50/80 py-2.5 text-[12.5px] font-medium text-amber-900 active:bg-amber-100"
              >
                <CornerDownRight size={14} />
                <span>子节点</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
    return createPortal(sheetPortal, document.body);
  }

  // Route B State 3: Multi-Select labeled dock
  if (selectedBlockIds.length > 0) {
    return (
      <div
        data-block-interactive="true"
        style={{ bottom: 0 }}
        className="safe-bottom pointer-events-none fixed left-0 right-0 z-30 px-3 pb-2.5"
      >
        <div className="pointer-events-auto overflow-hidden rounded-2xl border border-stone-200/80 bg-[#fbfaf8]/98 shadow-[0_4px_20px_rgba(28,25,23,0.1)] backdrop-blur-sm">
          <div className="flex items-center justify-between gap-2 px-3 py-1.5">
            <span className="shrink-0 text-[12px] font-medium text-amber-900">
              已选 {selectedBlockIds.length} 项
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                title="上移"
                aria-label="上移"
                onClick={moveSelectedBlocksUp}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-600 active:bg-stone-200/70"
              >
                <ArrowUp size={15} />
              </button>
              <button
                type="button"
                title="下移"
                aria-label="下移"
                onClick={moveSelectedBlocksDown}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-600 active:bg-stone-200/70"
              >
                <ArrowDown size={15} />
              </button>
              <button
                type="button"
                title="反缩进"
                aria-label="反缩进"
                onClick={outdentSelectedBlocks}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-600 active:bg-stone-200/70"
              >
                <IndentDecrease size={15} />
              </button>
              <button
                type="button"
                title="缩进"
                aria-label="缩进"
                onClick={indentSelectedBlocks}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-600 active:bg-stone-200/70"
              >
                <IndentIncrease size={15} />
              </button>
            </div>
            <button
              type="button"
              title="退出多选"
              aria-label="退出多选"
              onClick={clearBlockSelection}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-400 active:bg-stone-200/70"
            >
              <X size={15} />
            </button>
          </div>
          <div className="mx-3 h-px bg-stone-200/60" />
          <div className="grid grid-cols-3 text-[12.5px]">
            <button
              type="button"
              onClick={() => {
                copySelectedBlocks();
                clearBlockSelection();
              }}
              className="flex items-center justify-center gap-1.5 py-2.5 text-stone-700 active:bg-stone-200/50"
            >
              <Copy size={14} />
              <span>复制</span>
            </button>
            <button
              type="button"
              onClick={() => {
                cutSelectedBlocks();
              }}
              className="flex items-center justify-center gap-1.5 py-2.5 text-stone-700 active:bg-stone-200/50"
            >
              <Scissors size={14} />
              <span>剪切</span>
            </button>
            <button
              type="button"
              onClick={() => deleteSelectedBlocks()}
              className="flex items-center justify-center gap-1.5 py-2.5 text-rose-600 active:bg-rose-50"
            >
              <Trash2 size={14} />
              <span>删除</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Route B State 4: Dedicated Paste Dock when clipboard has copied/cut nodes, or minimal "+" FAB
  const pasteTargetNode = (() => {
    if (!clipboardBadge || !activeBlockId) return null;
    const n = db.nodes[activeBlockId];
    if (!n || n.deletedAt || n.parentId === null || n.id === zoomedBlockId) return null;
    return n;
  })();

  if (clipboardBadge) {
    const targetPreview = pasteTargetNode
      ? pasteTargetNode.content
          .trim()
          .replace(/^(?:TODO|DOING|WAITING|SOMEDAY|DONE|CANCELED)\s+/, '')
          .slice(0, 14) || '当前节点'
      : '';

    return (
      <div
        data-block-interactive="true"
        style={{ bottom: 0 }}
        className="safe-bottom pointer-events-none fixed left-0 right-0 z-30 px-3 pb-2.5"
      >
        <div className="pointer-events-auto overflow-hidden rounded-2xl border border-amber-300/80 bg-[#fbfaf8]/98 shadow-[0_4px_20px_rgba(28,25,23,0.12)] backdrop-blur-sm">
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-amber-900">
              <ClipboardPaste size={14} className="shrink-0" />
              <span className="truncate">
                {pasteTargetNode
                  ? `粘贴 ${clipboardBadge.count} 项到「${targetPreview}」`
                  : `已${clipboardBadge.mode === 'cut' ? '剪切' : '复制'} ${clipboardBadge.count} 项 · 点选任意行选位置`}
              </span>
            </div>
            <button
              type="button"
              aria-label="取消粘贴"
              onClick={clearMobileClipboard}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-stone-400 active:bg-stone-200/70 active:text-stone-700"
            >
              <X size={15} />
            </button>
          </div>
          <div className="mx-3 h-px bg-amber-200/60" />
          {pasteTargetNode ? (
            <div className="grid grid-cols-3 text-[12.5px] font-medium text-amber-950">
              <button
                type="button"
                onClick={() => pasteCachedBlocksAt({ kind: 'before', nodeId: pasteTargetNode.id })}
                className="flex items-center justify-center gap-1.5 py-2.5 active:bg-amber-100/70"
              >
                <ArrowUp size={14} />
                <span>上方</span>
              </button>
              <button
                type="button"
                onClick={() => pasteCachedBlocksAt({ kind: 'after', nodeId: pasteTargetNode.id })}
                className="flex items-center justify-center gap-1.5 border-x border-amber-200/50 py-2.5 active:bg-amber-100/70"
              >
                <ArrowDown size={14} />
                <span>下方</span>
              </button>
              <button
                type="button"
                onClick={() => pasteCachedBlocksAt({ kind: 'child', parentId: pasteTargetNode.id })}
                className="flex items-center justify-center gap-1.5 py-2.5 active:bg-amber-100/70"
              >
                <CornerDownRight size={14} />
                <span>子级</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => pasteCachedBlocksAt({ kind: 'page' })}
              className="flex w-full items-center justify-center gap-1.5 py-2.5 text-[12.5px] font-medium text-amber-950 active:bg-amber-100/70"
            >
              <ClipboardPaste size={14} />
              <span>粘贴到当前页末尾 ({clipboardBadge.count})</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-block-interactive="true"
      className="safe-bottom pointer-events-none fixed bottom-5 right-4 z-30 flex items-center gap-2.5"
    >
      <button
        type="button"
        aria-label="新建节点"
        onClick={openComposeCard}
        className="pointer-events-auto flex h-12 w-12 items-center justify-center rounded-full bg-stone-900 text-white shadow-[0_4px_16px_rgba(28,25,23,0.22)] transition-transform active:scale-95"
      >
        <Plus size={22} />
      </button>
    </div>
  );
};
