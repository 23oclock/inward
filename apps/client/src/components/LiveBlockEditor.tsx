import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  RangeSetBuilder,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  WidgetType,
  keymap,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import {
  type InwardClipboardPayload,
  type TodoStatus,
  parseHeadingPrefix,
  parseTodoPrefix,
  tokenizeInline,
} from '@inward/core';
import {
  isSimpleSingleNodePayload,
  readBlocksFromClipboardData,
} from '../utils/blockClipboard';
import { renderMathToHtml } from '../utils/katexRender';
import { saveImageAsset } from '../utils/assetStore';
import { getCurrentUiZoom } from '../utils/uiPrefs';
import { useSlotContributions } from '../kernel/clientKernel';
import { renderPlainInlineToHtml } from './RichInlineContent';
import {
  type LatexSnippet,
  computeMathShiftTabPosition,
  computeMathTabOutPosition,
  detectLatexCommandQuery,
  expandTemplate,
  filterLatexSnippets,
  findMathRangeAt,
  tryMatchTabSnippet,
} from '../utils/latexSuite';

class TodoCheckboxWidget extends WidgetType {
  private readonly status: TodoStatus;
  private readonly onToggle: () => void;
  private readonly onCycle: () => void;

  constructor(
    status: TodoStatus,
    onToggle: () => void,
    onCycle: () => void,
  ) {
    super();
    this.status = status;
    this.onToggle = onToggle;
    this.onCycle = onCycle;
  }

  eq(other: TodoCheckboxWidget): boolean {
    return this.status === other.status;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = 'inward-todo-wrap';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `inward-todo-btn ${
      this.status === 'DONE'
        ? 'is-done'
        : this.status === 'CANCELED'
          ? 'is-canceled'
          : ''
    }`;
    if (this.status === 'DONE') {
      btn.innerHTML =
        '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2 5 8.7 9.5 3.5"/></svg>';
    } else if (this.status === 'CANCELED') {
      btn.innerHTML =
        '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3.2 3.2 8.8 8.8M8.8 3.2 3.2 8.8"/></svg>';
    }
    btn.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onToggle();
    };
    wrap.appendChild(btn);

    if (
      this.status === 'DOING' ||
      this.status === 'WAITING' ||
      this.status === 'SOMEDAY'
    ) {
      const badge = document.createElement('span');
      badge.className =
        this.status === 'DOING'
          ? 'inward-status-badge bg-amber-100/90 text-amber-800'
          : this.status === 'WAITING'
            ? 'inward-status-badge bg-sky-100/80 text-sky-700'
            : 'inward-status-badge bg-violet-100/80 text-violet-700';
      badge.textContent =
        this.status === 'DOING'
          ? '下一步'
          : this.status === 'WAITING'
            ? '等待中'
            : '将来也许';
      badge.title = '点击流转任务状态 (Ctrl+Enter)';
      badge.onmousedown = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.onCycle();
      };
      wrap.appendChild(badge);
    }

    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class BlockRefWidget extends WidgetType {
  private readonly blockId: string;
  private readonly displayHtml: string | null;
  private readonly displayText: string;
  private readonly fullText: string;
  private readonly onClick: (blockId: string, shiftKey: boolean) => void;

  constructor(
    blockId: string,
    displayHtml: string | null,
    displayText: string,
    fullText: string,
    onClick: (blockId: string, shiftKey: boolean) => void,
  ) {
    super();
    this.blockId = blockId;
    this.displayHtml = displayHtml;
    this.displayText = displayText;
    this.fullText = fullText;
    this.onClick = onClick;
  }

  eq(other: BlockRefWidget): boolean {
    return (
      this.blockId === other.blockId &&
      this.displayHtml === other.displayHtml &&
      this.displayText === other.displayText &&
      this.fullText === other.fullText
    );
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'inward-block-ref';
    if (this.displayHtml !== null) {
      span.innerHTML = this.displayHtml;
    } else {
      span.textContent = this.displayText;
    }
    span.title = `${this.fullText}\n（点击跳转，Shift+点击在右侧打开）`;
    span.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onClick(this.blockId, e.shiftKey);
    };
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class RichPageLinkWidget extends WidgetType {
  private readonly html: string;
  private readonly posInside: number;

  constructor(html: string, posInside: number) {
    super();
    this.html = html;
    this.posInside = posInside;
  }

  eq(other: RichPageLinkWidget): boolean {
    return this.html === other.html && this.posInside === other.posInside;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = 'inward-link';
    span.innerHTML = this.html;
    span.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const targetPos = Math.min(this.posInside, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(targetPos) });
      view.contentDOM.focus({ preventScroll: true });
    };
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class InlineImageChipWidget extends WidgetType {
  private readonly alt: string;
  private readonly src: string;
  private readonly targetOffset: number;

  constructor(alt: string, src: string, targetOffset: number) {
    super();
    this.alt = alt;
    this.src = src;
    this.targetOffset = targetOffset;
  }

  eq(other: InlineImageChipWidget): boolean {
    return (
      this.alt === other.alt &&
      this.src === other.src &&
      this.targetOffset === other.targetOffset
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = 'inward-image-chip';
    span.title = this.src;
    span.textContent = `[图片${this.alt ? `: ${this.alt}` : ''}]`;
    span.onmousedown = (e) => {
      e.preventDefault();
      const pos = Math.min(this.targetOffset, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      view.focus();
    };
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class MathWidget extends WidgetType {
  private readonly formula: string;
  private readonly displayMode: boolean;
  private readonly posInside: number;

  constructor(formula: string, displayMode: boolean, posInside: number) {
    super();
    this.formula = formula;
    this.displayMode = displayMode;
    this.posInside = posInside;
  }

  eq(other: MathWidget): boolean {
    return (
      this.formula === other.formula &&
      this.displayMode === other.displayMode &&
      this.posInside === other.posInside
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.displayMode ? 'div' : 'span');
    el.className = this.displayMode ? 'inward-math-block' : 'inward-math-inline';
    el.innerHTML = renderMathToHtml(this.formula, this.displayMode);
    el.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const targetPos = Math.min(this.posInside, view.state.doc.length);
      view.dispatch({ selection: EditorSelection.cursor(targetPos) });
      view.contentDOM.focus({ preventScroll: true });
    };
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildLivePreviewDecorations(
  state: EditorState,
  onToggleTodo: () => void,
  onCycleTaskStatus: () => void,
  resolveBlockPreview: (blockId: string) => { html: string; text: string },
  onClickBlockRef: (blockId: string, shiftKey: boolean) => void,
): DecorationSet {
  const docText = state.doc.toString();
  const sel = state.selection.main;
  const selFrom = Math.min(sel.from, sel.to);
  const selTo = Math.max(sel.from, sel.to);

  const ranges: Array<{ from: number; to: number; deco: Decoration }> = [];
  const overlapsSelection = (from: number, to: number) =>
    selFrom <= to && selTo >= from;

  const { status: todoStatus, rest: todoRest, restOffset } = parseTodoPrefix(docText);

  if (todoStatus) {
    const todoEnd = Math.min(restOffset, docText.length);
    if (!overlapsSelection(0, todoEnd)) {
      ranges.push({
        from: 0,
        to: todoEnd,
        deco: Decoration.replace({
          widget: new TodoCheckboxWidget(
            todoStatus,
            onToggleTodo,
            onCycleTaskStatus,
          ),
        }),
      });
    } else if (todoEnd > 0) {
      ranges.push({
        from: 0,
        to: todoEnd,
        deco: Decoration.mark({ class: 'inward-syntax' }),
      });
    }
    if (
      (todoStatus === 'DONE' || todoStatus === 'CANCELED') &&
      todoEnd < docText.length
    ) {
      ranges.push({
        from: todoEnd,
        to: docText.length,
        deco: Decoration.mark({ class: 'inward-done' }),
      });
    }
  }

  const {
    level: headingLevel,
    markerLength: headingMarkerLen,
    rest: headingRest,
  } = parseHeadingPrefix(todoRest);
  const headingStart = restOffset;
  const headingEnd = restOffset + headingMarkerLen;

  if (headingLevel) {
    const headingClass = `inward-heading inward-h${headingLevel}`;
    for (let ln = 1; ln <= state.doc.lines; ln++) {
      const line = state.doc.line(ln);
      ranges.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: headingClass }),
      });
    }
    if (headingStart < headingEnd) {
      if (overlapsSelection(headingStart, headingEnd)) {
        ranges.push({
          from: headingStart,
          to: headingEnd,
          deco: Decoration.mark({ class: 'inward-syntax' }),
        });
      } else {
        ranges.push({
          from: headingStart,
          to: headingEnd,
          deco: Decoration.replace({}),
        });
      }
    }
  }

  const tokens = tokenizeInline(headingRest, headingEnd);
  for (const tok of tokens) {
    if (tok.type === 'text') continue;

    const active = overlapsSelection(tok.rawStart, tok.rawEnd);

    if (tok.type === 'tag') {
      ranges.push({
        from: tok.rawStart,
        to: tok.rawEnd,
        deco: Decoration.mark({ class: 'inward-tag' }),
      });
      continue;
    }

    if (tok.type === 'block-ref') {
      if (active) {
        ranges.push({
          from: tok.rawStart,
          to: tok.rawEnd,
          deco: Decoration.mark({ class: 'inward-syntax' }),
        });
      } else {
        const preview = resolveBlockPreview(tok.blockId);
        ranges.push({
          from: tok.rawStart,
          to: tok.rawEnd,
          deco: Decoration.replace({
            widget: new BlockRefWidget(
              tok.blockId,
              tok.alias ? null : preview.html,
              tok.alias || preview.text,
              preview.text,
              onClickBlockRef,
            ),
          }),
        });
      }
      continue;
    }

    if (tok.type === 'image') {
      const spansLines = tok.raw.includes('\n');
      if (active || spansLines) {
        const bracketEnd = tok.rawStart + 2 + tok.alt.length;
        if (tok.rawStart < tok.rawStart + 2) {
          ranges.push({
            from: tok.rawStart,
            to: tok.rawStart + 2,
            deco: Decoration.mark({ class: 'inward-syntax' }),
          });
        }
        if (bracketEnd < tok.rawEnd) {
          ranges.push({
            from: bracketEnd,
            to: tok.rawEnd,
            deco: Decoration.mark({ class: 'inward-syntax' }),
          });
        }
      } else {
        ranges.push({
          from: tok.rawStart,
          to: tok.rawEnd,
          deco: Decoration.replace({
            widget: new InlineImageChipWidget(
              tok.alt,
              tok.src,
              tok.contentStart,
            ),
          }),
        });
      }
      continue;
    }

    if (tok.type === 'math-inline' || tok.type === 'math-block') {
      const isDisplay = tok.type === 'math-block';
      const delimLen = isDisplay ? 2 : 1;
      if (active) {
        if (tok.rawStart < tok.rawStart + delimLen) {
          ranges.push({
            from: tok.rawStart,
            to: tok.rawStart + delimLen,
            deco: Decoration.mark({ class: 'inward-syntax' }),
          });
        }
        if (tok.rawStart + delimLen < tok.rawEnd - delimLen) {
          ranges.push({
            from: tok.rawStart + delimLen,
            to: tok.rawEnd - delimLen,
            deco: Decoration.mark({ class: 'inward-math-source' }),
          });
        }
        if (tok.rawEnd - delimLen < tok.rawEnd) {
          ranges.push({
            from: tok.rawEnd - delimLen,
            to: tok.rawEnd,
            deco: Decoration.mark({ class: 'inward-syntax' }),
          });
        }
      } else {
        ranges.push({
          from: tok.rawStart,
          to: tok.rawEnd,
          deco: Decoration.replace({
            widget: new MathWidget(
              tok.formula,
              isDisplay,
              tok.rawStart + delimLen,
            ),
          }),
        });
      }
      continue;
    }

    if (tok.type === 'page-link' && !active) {
      const label = tok.alias || tok.title;
      if (/[$*`~#]/.test(label)) {
        ranges.push({
          from: tok.rawStart,
          to: tok.rawEnd,
          deco: Decoration.replace({
            widget: new RichPageLinkWidget(
              renderPlainInlineToHtml(label),
              tok.contentStart,
            ),
          }),
        });
        continue;
      }
    }

    const closeLen =
      tok.type === 'bold' || tok.type === 'strike' || tok.type === 'page-link'
        ? 2
        : 1;
    const innerStart = tok.contentStart;
    const innerEnd = tok.rawEnd - closeLen;
    if (innerStart > innerEnd) continue;

    const innerClass =
      tok.type === 'bold'
        ? 'inward-bold'
        : tok.type === 'italic'
          ? 'inward-italic'
          : tok.type === 'strike'
            ? 'inward-strike'
            : tok.type === 'code'
              ? 'inward-code'
              : 'inward-link';

    if (active) {
      if (tok.rawStart < innerStart) {
        ranges.push({
          from: tok.rawStart,
          to: innerStart,
          deco: Decoration.mark({ class: 'inward-syntax' }),
        });
      }
      if (innerStart < innerEnd) {
        ranges.push({
          from: innerStart,
          to: innerEnd,
          deco: Decoration.mark({ class: innerClass }),
        });
      }
      if (innerEnd < tok.rawEnd) {
        ranges.push({
          from: innerEnd,
          to: tok.rawEnd,
          deco: Decoration.mark({ class: 'inward-syntax' }),
        });
      }
    } else {
      if (tok.rawStart < innerStart) {
        ranges.push({
          from: tok.rawStart,
          to: innerStart,
          deco: Decoration.replace({}),
        });
      }
      if (innerStart < innerEnd) {
        ranges.push({
          from: innerStart,
          to: innerEnd,
          deco: Decoration.mark({ class: innerClass }),
        });
      }
      if (innerEnd < tok.rawEnd) {
        ranges.push({
          from: innerEnd,
          to: tok.rawEnd,
          deco: Decoration.replace({}),
        });
      }
    }
  }

  ranges.sort(
    (a, b) =>
      a.from - b.from ||
      a.deco.startSide - b.deco.startSide ||
      a.to - b.to,
  );

  const builder = new RangeSetBuilder<Decoration>();
  let lastReplaceEnd = -1;
  for (const r of ranges) {
    if (r.from < lastReplaceEnd && r.deco.spec.widget !== undefined) continue;
    builder.add(r.from, r.to, r.deco);
    if (r.deco.spec.inclusive === false || r.deco.spec.widget !== undefined) {
      lastReplaceEnd = Math.max(lastReplaceEnd, r.to);
    }
  }
  return builder.finish();
}

export interface LiveBlockEditorHandle {
  applyReplacement: (from: number, to: number, insert: string, cursorOffset: number) => void;
  focus: () => void;
}

interface LiveBlockEditorProps {
  value: string;
  placeholder?: string;
  cursorOffset?: number;
  cursorSeq?: number;
  hasAutocomplete: boolean;
  onChange: (value: string, cursorPos: number) => void;
  onCursorActivity: (value: string, cursorPos: number) => void;
  onSplit: (cursorPos: number) => void;
  onMergeWithPrev: () => void;
  onIndent: (cursorPos: number) => void;
  onOutdent: (cursorPos: number) => void;
  onMoveUp: (cursorPos: number) => void;
  onMoveDown: (cursorPos: number) => void;
  onArrowUpBoundary: (cursorPos: number) => void;
  onArrowDownBoundary: (cursorPos: number) => void;
  onShiftArrowBoundary?: (direction: 'up' | 'down') => void;
  onEscape: () => void;
  onToggleTodo: () => void;
  onCycleTaskStatus: () => void;
  onDeleteBlock: () => void;
  onExpandSelection: () => void;
  onPasteNodes: (input: {
    payload: InwardClipboardPayload | null;
    plainText: string;
    selectionFrom: number;
    selectionTo: number;
    docLength: number;
  }) => boolean;
  resolveBlockPreview: (blockId: string) => { html: string; text: string };
  onClickBlockRef: (blockId: string, shiftKey: boolean) => void;
  onAutocompleteKey: (key: 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Tab' | 'Escape') => void;
  onImageError?: (message: string) => void;
  vimMode?: boolean;
  isMobile?: boolean;
  nodeId?: string;
  onVimExitInsert?: () => void;
  onBlur?: () => void;
  editorHandleRef?: React.MutableRefObject<LiveBlockEditorHandle | null>;
}

const inwardTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    fontSize: 'var(--inward-font-size, 15px)',
    lineHeight: 'var(--inward-line-height, 24px)',
    color: '#292524',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: 'var(--inward-line-height, 24px)',
    overflow: 'visible',
  },
  '.cm-content': {
    padding: '0',
    minHeight: 'var(--inward-line-height, 24px)',
    caretColor: '#b45309',
  },
  '.cm-line': {
    padding: '0',
  },
  '.cm-line.inward-h1': {
    fontSize: '22px',
    lineHeight: '32px',
    fontWeight: '700',
    letterSpacing: '-0.015em',
    color: '#1c1917',
  },
  '.cm-line.inward-h2': {
    fontSize: '19px',
    lineHeight: '28px',
    fontWeight: '600',
    letterSpacing: '-0.01em',
    color: '#1c1917',
  },
  '.cm-line.inward-h3': {
    fontSize: '17px',
    lineHeight: '26px',
    fontWeight: '600',
    letterSpacing: '-0.005em',
    color: '#1c1917',
  },
  '.cm-line.inward-h4': {
    fontSize: '15.5px',
    lineHeight: '24px',
    fontWeight: '600',
    color: '#292524',
  },
  '.cm-line.inward-h5': {
    fontSize: '15px',
    lineHeight: '24px',
    fontWeight: '600',
    color: '#44403c',
  },
  '.cm-line.inward-h6': {
    fontSize: '14px',
    lineHeight: '24px',
    fontWeight: '600',
    color: '#57534e',
  },
  '.cm-placeholder': {
    color: '#a8a29e',
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'rgba(253, 230, 138, 0.7) !important',
  },
});

const MATH_OPEN_PAIRS: Record<string, string> = {
  '{': '}',
  '(': ')',
  '[': ']',
};

const MATH_CLOSE_CHARS = new Set(['}', ')', ']']);

export const LiveBlockEditor: React.FC<LiveBlockEditorProps> = ({
  value,
  placeholder = '',
  cursorOffset,
  cursorSeq,
  hasAutocomplete,
  onChange,
  onCursorActivity,
  onSplit,
  onMergeWithPrev,
  onIndent,
  onOutdent,
  onMoveUp,
  onMoveDown,
  onArrowUpBoundary,
  onArrowDownBoundary,
  onShiftArrowBoundary,
  onEscape,
  onToggleTodo,
  onCycleTaskStatus,
  onDeleteBlock,
  onExpandSelection,
  onPasteNodes,
  resolveBlockPreview,
  onClickBlockRef,
  onAutocompleteKey,
  onImageError,
  vimMode = false,
  isMobile = false,
  nodeId = '',
  onVimExitInsert,
  onBlur,
  editorHandleRef,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastAppliedSeqRef = useRef<number | undefined>(undefined);
  const pluginExtensionsCompartmentRef = useRef(new Compartment());

  const editorExtensionContributions = useSlotContributions('editor.extensions');
  const isLatexSuiteActive = useMemo(
    () =>
      editorExtensionContributions.some(
        (c) => c.id === 'inward.latex-suite.cm',
      ),
    [editorExtensionContributions],
  );

  const buildPluginExtensions = () =>
    [...editorExtensionContributions]
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
      .flatMap((c) => {
        try {
          const res = c.create({ nodeId, isMobile });
          return Array.isArray(res) ? res : [res];
        } catch (err) {
          console.warn(`[editor.extensions:${c.id}]`, err);
          return [];
        }
      });

  const [activeMath, setActiveMath] = useState<{
    formula: string;
    displayMode: boolean;
    left: number;
    top: number;
  } | null>(null);

  const [latexQuery, setLatexQuery] = useState<{
    query: string;
    from: number;
    to: number;
    left: number;
    bottom: number;
  } | null>(null);
  const [latexIdx, setLatexIdx] = useState(0);

  const latexSuggestions = useMemo(
    () => (latexQuery ? filterLatexSnippets(latexQuery.query, 7) : []),
    [latexQuery],
  );

  const applyLatexSnippet = (snippet: LatexSnippet, queryRange?: { from: number; to: number }) => {
    const view = viewRef.current;
    const range = queryRange ?? latexQuery;
    if (!view || !range) return;
    const { insert, cursorOffset: relCursor } = expandTemplate(snippet.template);
    const nextPos = range.from + relCursor;
    view.dispatch({
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.cursor(nextPos),
    });
    setLatexQuery(null);
    view.contentDOM.focus({ preventScroll: true });
  };

  // Ref for latest callbacks & LaTeX autocomplete state inside CM6 keymap
  const cbRef = useRef({
    hasAutocomplete,
    isLatexSuiteActive,
    latexQuery,
    latexSuggestions,
    latexIdx,
    applyLatexSnippet,
    onChange,
    onCursorActivity,
    onSplit,
    onMergeWithPrev,
    onIndent,
    onOutdent,
    onMoveUp,
    onMoveDown,
    onArrowUpBoundary,
    onArrowDownBoundary,
    onShiftArrowBoundary,
    onEscape,
    onToggleTodo,
    onCycleTaskStatus,
    onDeleteBlock,
    onExpandSelection,
    onPasteNodes,
    resolveBlockPreview,
    onClickBlockRef,
    onAutocompleteKey,
    onImageError,
    vimMode,
    onVimExitInsert,
    onBlur,
  });
  cbRef.current = {
    hasAutocomplete,
    isLatexSuiteActive,
    latexQuery,
    latexSuggestions,
    latexIdx,
    applyLatexSnippet,
    onChange,
    onCursorActivity,
    onSplit,
    onMergeWithPrev,
    onIndent,
    onOutdent,
    onMoveUp,
    onMoveDown,
    onArrowUpBoundary,
    onArrowDownBoundary,
    onShiftArrowBoundary,
    onEscape,
    onToggleTodo,
    onCycleTaskStatus,
    onDeleteBlock,
    onExpandSelection,
    onPasteNodes,
    resolveBlockPreview,
    onClickBlockRef,
    onAutocompleteKey,
    onImageError,
    vimMode,
    onVimExitInsert,
    onBlur,
  };

  useLayoutEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    // Use a StateField (not ViewPlugin) so decorations that replace line breaks
    // (e.g. multi-line `$$...\n...$$` display math) are valid in CodeMirror 6.
    const livePreviewField = StateField.define<DecorationSet>({
      create(editorState) {
        return buildLivePreviewDecorations(
          editorState,
          () => cbRef.current.onToggleTodo(),
          () => cbRef.current.onCycleTaskStatus(),
          (id) => cbRef.current.resolveBlockPreview(id),
          (id, shift) => cbRef.current.onClickBlockRef(id, shift),
        );
      },
      update(decos, tr) {
        if (tr.docChanged || tr.selection) {
          return buildLivePreviewDecorations(
            tr.state,
            () => cbRef.current.onToggleTodo(),
            () => cbRef.current.onCycleTaskStatus(),
            (id) => cbRef.current.resolveBlockPreview(id),
            (id, shift) => cbRef.current.onClickBlockRef(id, shift),
          );
        }
        return decos;
      },
      provide: (field) => EditorView.decorations.from(field),
    });

    // LaTeX Suite auto-pairing for $, {, (, [ and smart overtype inside math
    const mathInputHandler = EditorView.inputHandler.of(
      (view, from, to, text) => {
        if (!cbRef.current.isLatexSuiteActive || view.composing || text.length !== 1) return false;
        const doc = view.state.doc.toString();

        // Smart `$` pairing: `$` -> `$|$`, second `$` inside `$|$` -> `$$|$$`, overtype before closing `$`
        if (text === '$' && from === to && doc[from - 1] !== '\\') {
          if (doc[from - 1] === '$' && doc[from] === '$') {
            view.dispatch({
              changes: { from, to, insert: '$$' },
              selection: EditorSelection.cursor(from + 1),
            });
            return true;
          }
          const inMath = findMathRangeAt(doc, from, to);
          if (inMath && doc[from] === '$') {
            view.dispatch({ selection: EditorSelection.cursor(from + 1) });
            return true;
          }
          if (!inMath) {
            view.dispatch({
              changes: { from, to, insert: '$$' },
              selection: EditorSelection.cursor(from + 1),
            });
            return true;
          }
        }

        const mathRange = findMathRangeAt(doc, from, to);
        if (!mathRange) return false;

        // Auto-pair `{`, `(`, `[` inside math; if typing `\{`, pair with `\}`
        if (text in MATH_OPEN_PAIRS) {
          const close = MATH_OPEN_PAIRS[text];
          const selected = doc.slice(from, to);
          const isEscapedBrace =
            text === '{' && from >= 1 && doc[from - 1] === '\\' && doc[from - 2] !== '\\';
          const closingInsert = isEscapedBrace ? '\\}' : close;
          view.dispatch({
            changes: { from, to, insert: `${text}${selected}${closingInsert}` },
            selection: EditorSelection.cursor(from + 1 + selected.length),
          });
          return true;
        }

        // Overtype closing bracket `}`, `)`, `]` (or escaped `\}`) if already right ahead
        if (from === to && MATH_CLOSE_CHARS.has(text)) {
          if (doc[from] === text) {
            view.dispatch({ selection: EditorSelection.cursor(from + 1) });
            return true;
          }
          if (text === '}' && doc[from] === '\\' && doc[from + 1] === '}') {
            view.dispatch({ selection: EditorSelection.cursor(from + 2) });
            return true;
          }
        }

        return false;
      },
    );

    const outlinerKeymap = Prec.highest(
      keymap.of([
        {
          key: 'Mod-a',
          run: (view) => {
            if (view.composing) return false;
            const docLen = view.state.doc.length;
            const sel = view.state.selection.main;
            const isAllTextSelected =
              docLen === 0 || (sel.from === 0 && sel.to === docLen);
            if (!isAllTextSelected) {
              view.dispatch({
                selection: EditorSelection.single(0, docLen),
              });
              return true;
            }
            cbRef.current.onExpandSelection();
            return true;
          },
        },
        {
          key: 'Mod-Enter',
          run: (view) => {
            if (view.composing) return false;
            cbRef.current.onCycleTaskStatus();
            return true;
          },
        },
        {
          key: 'Enter',
          run: (view) => {
            if (view.composing) return false;
            // Inside display math ($$...$$), Enter inserts a newline instead of splitting the block
            const doc = view.state.doc.toString();
            const sel = view.state.selection.main;
            const mathRange = findMathRangeAt(doc, sel.from, sel.to);
            if (
              mathRange &&
              mathRange.displayMode &&
              sel.from >= mathRange.innerFrom &&
              sel.to <= mathRange.innerTo
            ) {
              setLatexQuery(null);
              view.dispatch({
                changes: { from: sel.from, to: sel.to, insert: '\n' },
                selection: EditorSelection.cursor(sel.from + 1),
              });
              return true;
            }
            // Note: LaTeX \command autocomplete is confirmed with Tab only, never hijacking Enter
            if (cbRef.current.hasAutocomplete) {
              cbRef.current.onAutocompleteKey('Enter');
              return true;
            }
            cbRef.current.onSplit(sel.head);
            return true;
          },
        },
        {
          key: 'Shift-Enter',
          run: (view) => {
            if (view.composing) return false;
            const head = view.state.selection.main.head;
            view.dispatch({
              changes: { from: head, to: view.state.selection.main.to, insert: '\n' },
              selection: EditorSelection.cursor(head + 1),
            });
            return true;
          },
        },
        {
          key: 'Tab',
          run: (view) => {
            if (view.composing) return false;
            const {
              isLatexSuiteActive: latexOn,
              latexQuery: lq,
              latexSuggestions: ls,
              latexIdx: li,
            } = cbRef.current;
            if (latexOn && lq && ls.length > 0) {
              cbRef.current.applyLatexSnippet(ls[li] ?? ls[0], lq);
              return true;
            }
            if (cbRef.current.hasAutocomplete) {
              cbRef.current.onAutocompleteKey('Tab');
              return true;
            }

            // LaTeX Suite Tab inside math: 1) expand short snippet, 2) smart Tab-out
            const doc = view.state.doc.toString();
            const sel = view.state.selection.main;
            if (latexOn) {
              const mathRange = findMathRangeAt(doc, sel.from, sel.to);
              if (mathRange && sel.from === sel.to) {
                const snippetHit = tryMatchTabSnippet(doc, sel.head, mathRange);
                if (snippetHit) {
                  view.dispatch({
                    changes: {
                      from: snippetHit.from,
                      to: snippetHit.to,
                      insert: snippetHit.insert,
                    },
                    selection: EditorSelection.cursor(snippetHit.cursorOffset),
                  });
                  return true;
                }
                const nextPos = computeMathTabOutPosition(doc, sel.head, mathRange);
                if (nextPos !== null && nextPos !== sel.head) {
                  view.dispatch({ selection: EditorSelection.cursor(nextPos) });
                  return true;
                }
              }
            }

            cbRef.current.onIndent(sel.head);
            return true;
          },
        },
        {
          key: 'Shift-Tab',
          run: (view) => {
            if (view.composing) return false;
            const doc = view.state.doc.toString();
            const sel = view.state.selection.main;
            if (cbRef.current.isLatexSuiteActive) {
              const mathRange = findMathRangeAt(doc, sel.from, sel.to);
              if (mathRange && sel.from === sel.to) {
                const prevPos = computeMathShiftTabPosition(doc, sel.head, mathRange);
                if (prevPos !== null && prevPos !== sel.head) {
                  view.dispatch({ selection: EditorSelection.cursor(prevPos) });
                  return true;
                }
              }
            }
            cbRef.current.onOutdent(sel.head);
            return true;
          },
        },
        {
          key: 'Mod-Shift-Backspace',
          run: (view) => {
            if (view.composing) return false;
            cbRef.current.onDeleteBlock();
            return true;
          },
        },
        {
          key: 'Delete',
          run: (view) => {
            if (view.composing) return false;
            const sel = view.state.selection.main;
            if (!sel.empty) {
              view.dispatch({
                changes: { from: sel.from, to: sel.to, insert: '' },
                selection: EditorSelection.cursor(sel.from),
              });
              return true;
            }
            const docLen = view.state.doc.length;
            if (sel.head >= docLen) return true;
            const nextChar = view.state.sliceDoc(sel.head, sel.head + 1);
            const to =
              nextChar === '\n'
                ? sel.head + 1
                : Math.min(docLen, Math.max(sel.head + 1, view.moveByChar(sel, true).head));
            view.dispatch({
              changes: { from: sel.head, to, insert: '' },
              selection: EditorSelection.cursor(sel.head),
            });
            return true;
          },
        },
        {
          key: 'Backspace',
          run: (view) => {
            if (view.composing) return false;
            const sel = view.state.selection.main;
            if (sel.from === 0 && sel.to === 0) {
              cbRef.current.onMergeWithPrev();
              return true;
            }
            if (!sel.empty) {
              view.dispatch({
                changes: { from: sel.from, to: sel.to, insert: '' },
                selection: EditorSelection.cursor(sel.from),
              });
              return true;
            }
            // Pair-delete empty `\{|\}`, `{|}`, `(|)`, `[|]`, `$|$`
            if (cbRef.current.isLatexSuiteActive && sel.from === sel.to && sel.from > 0) {
              const doc = view.state.doc.toString();
              const prev = doc[sel.from - 1];
              const next = doc[sel.from];
              if (
                sel.from >= 2 &&
                doc[sel.from - 2] === '\\' &&
                prev === '{' &&
                next === '\\' &&
                doc[sel.from + 1] === '}' &&
                findMathRangeAt(doc, sel.from, sel.to)
              ) {
                view.dispatch({
                  changes: { from: sel.from - 2, to: sel.from + 2, insert: '' },
                  selection: EditorSelection.cursor(sel.from - 2),
                });
                return true;
              }
              if (
                (prev === '$' && next === '$') ||
                (prev in MATH_OPEN_PAIRS &&
                  MATH_OPEN_PAIRS[prev] === next &&
                  findMathRangeAt(doc, sel.from, sel.to))
              ) {
                view.dispatch({
                  changes: { from: sel.from - 1, to: sel.from + 1, insert: '' },
                  selection: EditorSelection.cursor(sel.from - 1),
                });
                return true;
              }
            }
            if (sel.head > 0) {
              const prevChar = view.state.sliceDoc(sel.head - 1, sel.head);
              const from =
                prevChar === '\n'
                  ? sel.head - 1
                  : Math.max(0, Math.min(sel.head - 1, view.moveByChar(sel, false).head));
              view.dispatch({
                changes: { from, to: sel.head, insert: '' },
                selection: EditorSelection.cursor(from),
              });
              return true;
            }
            return false;
          },
        },
        {
          key: 'Alt-ArrowUp',
          run: (view) => {
            cbRef.current.onMoveUp(view.state.selection.main.head);
            return true;
          },
        },
        {
          key: 'Alt-ArrowDown',
          run: (view) => {
            cbRef.current.onMoveDown(view.state.selection.main.head);
            return true;
          },
        },
        {
          key: 'Ctrl-p',
          run: (view) => {
            if (view.composing) return false;
            const { latexQuery: lq, latexSuggestions: ls } = cbRef.current;
            if (lq && ls.length > 0) {
              setLatexIdx((i) => (i - 1 + ls.length) % ls.length);
              return true;
            }
            if (cbRef.current.hasAutocomplete) {
              cbRef.current.onAutocompleteKey('ArrowUp');
              return true;
            }
            return false;
          },
        },
        {
          key: 'Ctrl-n',
          run: (view) => {
            if (view.composing) return false;
            const { latexQuery: lq, latexSuggestions: ls } = cbRef.current;
            if (lq && ls.length > 0) {
              setLatexIdx((i) => (i + 1) % ls.length);
              return true;
            }
            if (cbRef.current.hasAutocomplete) {
              cbRef.current.onAutocompleteKey('ArrowDown');
              return true;
            }
            return false;
          },
        },
        {
          key: 'ArrowUp',
          run: (view) => {
            if (view.composing) return false;
            const { latexQuery: lq, latexSuggestions: ls } = cbRef.current;
            if (lq && ls.length > 0) {
              setLatexIdx((i) => (i - 1 + ls.length) % ls.length);
              return true;
            }
            if (cbRef.current.hasAutocomplete) {
              cbRef.current.onAutocompleteKey('ArrowUp');
              return true;
            }
            const head = view.state.selection.main.head;
            const headCoords = view.coordsAtPos(head);
            const startCoords = view.coordsAtPos(0);
            if (
              head === 0 ||
              (headCoords && startCoords && Math.abs(headCoords.top - startCoords.top) < 4)
            ) {
              cbRef.current.onArrowUpBoundary(head);
              return true;
            }
            return false;
          },
        },
        {
          key: 'ArrowDown',
          run: (view) => {
            if (view.composing) return false;
            const { latexQuery: lq, latexSuggestions: ls } = cbRef.current;
            if (lq && ls.length > 0) {
              setLatexIdx((i) => (i + 1) % ls.length);
              return true;
            }
            if (cbRef.current.hasAutocomplete) {
              cbRef.current.onAutocompleteKey('ArrowDown');
              return true;
            }
            const head = view.state.selection.main.head;
            const endPos = view.state.doc.length;
            const headCoords = view.coordsAtPos(head);
            const endCoords = view.coordsAtPos(endPos);
            if (
              head === endPos ||
              (headCoords && endCoords && Math.abs(headCoords.top - endCoords.top) < 4)
            ) {
              cbRef.current.onArrowDownBoundary(head);
              return true;
            }
            return false;
          },
        },
        {
          key: 'Shift-ArrowUp',
          run: (view) => {
            if (view.composing || !cbRef.current.onShiftArrowBoundary) return false;
            const head = view.state.selection.main.head;
            const headCoords = view.coordsAtPos(head);
            const startCoords = view.coordsAtPos(0);
            if (
              head === 0 ||
              (headCoords && startCoords && Math.abs(headCoords.top - startCoords.top) < 4)
            ) {
              view.contentDOM.blur();
              cbRef.current.onShiftArrowBoundary('up');
              return true;
            }
            return false;
          },
        },
        {
          key: 'Shift-ArrowDown',
          run: (view) => {
            if (view.composing || !cbRef.current.onShiftArrowBoundary) return false;
            const head = view.state.selection.main.head;
            const endPos = view.state.doc.length;
            const headCoords = view.coordsAtPos(head);
            const endCoords = view.coordsAtPos(endPos);
            if (
              head === endPos ||
              (headCoords && endCoords && Math.abs(headCoords.top - endCoords.top) < 4)
            ) {
              view.contentDOM.blur();
              cbRef.current.onShiftArrowBoundary('down');
              return true;
            }
            return false;
          },
        },
        {
          key: 'Escape',
          run: () => {
            if (cbRef.current.latexQuery) {
              setLatexQuery(null);
              return true;
            }
            if (cbRef.current.hasAutocomplete) {
              cbRef.current.onAutocompleteKey('Escape');
              return true;
            }
            if (cbRef.current.vimMode && cbRef.current.onVimExitInsert) {
              cbRef.current.onVimExitInsert();
              return true;
            }
            cbRef.current.onEscape();
            return true;
          },
        },
        {
          key: 'Ctrl-[',
          run: () => {
            if (cbRef.current.vimMode && cbRef.current.onVimExitInsert) {
              cbRef.current.onVimExitInsert();
              return true;
            }
            return false;
          },
        },
      ]),
    );

    const mathMeasureKey = {};

    const syncMathUi = (editorView: EditorView, text: string, from: number, to: number) => {
      if (!cbRef.current.isLatexSuiteActive) {
        setActiveMath((prev) => (prev === null ? null : null));
        setLatexQuery(null);
        return;
      }
      const range = findMathRangeAt(text, Math.min(from, to), Math.max(from, to));
      const hasPreview = Boolean(range && range.formula.trim());
      const cmdQuery =
        range && from === to ? detectLatexCommandQuery(text, from, range) : null;

      if (!hasPreview) {
        setActiveMath((prev) => (prev === null ? null : null));
      }
      if (!cmdQuery) {
        setLatexQuery(null);
      } else {
        setLatexIdx(0);
      }

      if (!hasPreview && !cmdQuery) return;

      editorView.requestMeasure({
        key: mathMeasureKey,
        read(v) {
          const container = containerRef.current;
          const cRect = container?.getBoundingClientRect();
          if (!container || !cRect) return null;
          const cssWidth = container.offsetWidth || cRect.width;
          const scale =
            container.offsetWidth > 0
              ? cRect.width / container.offsetWidth
              : getCurrentUiZoom() || 1;
          const docLen = v.state.doc.length;
          const headPos = Math.max(0, Math.min(to, docLen));
          const startPos = Math.max(0, Math.min(range!.from, docLen));
          const headCoords = v.coordsAtPos(headPos, -1) ?? v.coordsAtPos(headPos, 1);
          const startCoords = v.coordsAtPos(startPos, 1) ?? v.coordsAtPos(startPos, -1);
          const cmdPos = cmdQuery ? Math.max(0, Math.min(cmdQuery.from, docLen)) : headPos;
          const cmdFromCoords = cmdQuery
            ? (v.coordsAtPos(cmdPos, 1) ?? v.coordsAtPos(cmdPos, -1) ?? headCoords)
            : headCoords;
          const anchor = headCoords ?? startCoords;
          if (!anchor) return null;

          const headX = (anchor.left - cRect.left) / scale;
          const startX = startCoords ? (startCoords.left - cRect.left) / scale : headX;
          const sameLineAsStart = Boolean(
            startCoords && headCoords && Math.abs(startCoords.top - headCoords.top) < 6 * scale,
          );
          // For short single-line formulas keep aligned with opening `$`; for long or wrapped formulas follow near the cursor
          const rawPreviewLeft =
            sameLineAsStart && headX - startX <= 120
              ? startX
              : Math.max(0, headX - 40);
          const clampedLeft = Math.max(
            0,
            Math.min(rawPreviewLeft, Math.max(0, cssWidth - 160)),
          );

          const cmdSameLine = Boolean(
            cmdFromCoords && headCoords && Math.abs(cmdFromCoords.top - headCoords.top) < 6 * scale,
          );
          const rawCmdLeft =
            cmdSameLine && cmdFromCoords
              ? (cmdFromCoords.left - cRect.left) / scale
              : headX;
          const clampedCmdLeft = Math.max(
            0,
            Math.min(rawCmdLeft, Math.max(0, cssWidth - 256)),
          );

          const topCss = Math.max(0, Math.round((anchor.top - cRect.top) / scale));
          const bottomCss = Math.max(18, Math.round((anchor.bottom - cRect.top) / scale));
          return {
            left: Math.round(clampedLeft),
            top: topCss,
            bottom: bottomCss,
            cmdLeft: Math.round(clampedCmdLeft),
          };
        },
        write(pos) {
          if (!pos) return;
          if (hasPreview && range) {
            setActiveMath((prev) =>
              prev?.formula === range.formula &&
              prev?.displayMode === range.displayMode &&
              prev?.left === pos.left &&
              prev?.top === pos.top
                ? prev
                : {
                    formula: range.formula,
                    displayMode: range.displayMode,
                    left: pos.left,
                    top: pos.top,
                  },
            );
          }
          if (cmdQuery) {
            setLatexQuery({
              ...cmdQuery,
              left: pos.cmdLeft,
              bottom: pos.bottom,
            });
          }
        },
      });
    };

    const isYen = (ch: string | undefined) => ch === '￥' || ch === '¥';

    const tryConvertYenToMath = (view: EditorView): boolean => {
      if (!cbRef.current.isLatexSuiteActive || view.composing) return false;
      const text = view.state.doc.toString();
      const sel = view.state.selection.main;
      if (sel.from !== sel.to) return false;
      const pos = sel.head;

      // Case A: fast 3x yen `￥￥￥|` -> block math `$$|$$`
      if (
        pos >= 3 &&
        isYen(text[pos - 3]) &&
        isYen(text[pos - 2]) &&
        isYen(text[pos - 1])
      ) {
        view.dispatch({
          changes: { from: pos - 3, to: pos, insert: '$$$$' },
          selection: EditorSelection.cursor(pos - 1),
        });
        return true;
      }

      // Case B: 3rd yen typed inside `$|$` -> `$￥|$` -> block math `$$|$$`
      if (
        pos >= 2 &&
        text[pos - 2] === '$' &&
        isYen(text[pos - 1]) &&
        text[pos] === '$'
      ) {
        view.dispatch({
          changes: { from: pos - 1, to: pos, insert: '$$' },
          selection: EditorSelection.cursor(pos),
        });
        return true;
      }

      // Case C: 2x yen `￥￥|` -> inline math `$|$`
      if (pos >= 2 && isYen(text[pos - 2]) && isYen(text[pos - 1])) {
        view.dispatch({
          changes: { from: pos - 2, to: pos, insert: '$$' },
          selection: EditorSelection.cursor(pos - 1),
        });
        return true;
      }

      return false;
    };

    const updateListener = EditorView.updateListener.of((update) => {
      // Run yen-to-math conversion as soon as IME composition is idle (even if docChanged fired during composing)
      if (!update.view.composing) {
        const text = update.state.doc.toString();
        const sel = update.state.selection.main;
        if (sel.from === sel.to) {
          const pos = sel.head;
          const hasYenPattern =
            (pos >= 2 && isYen(text[pos - 2]) && isYen(text[pos - 1])) ||
            (pos >= 2 &&
              text[pos - 2] === '$' &&
              isYen(text[pos - 1]) &&
              text[pos] === '$');
          if (hasYenPattern) {
            queueMicrotask(() => {
              const cur = viewRef.current;
              if (cur) tryConvertYenToMath(cur);
            });
            return;
          }
        }
      }

      if (update.docChanged || update.selectionSet) {
        const text = update.state.doc.toString();
        const sel = update.state.selection.main;
        syncMathUi(update.view, text, sel.from, sel.to);
      }
      if (update.docChanged) {
        const text = update.state.doc.toString();
        const head = update.state.selection.main.head;
        cbRef.current.onChange(text, head);
      } else if (update.selectionSet) {
        const text = update.state.doc.toString();
        const head = update.state.selection.main.head;
        cbRef.current.onCursorActivity(text, head);
      }
    });

    const insertImageFiles = async (
      view: EditorView,
      files: File[],
      fromPos: number,
      toPos: number,
    ) => {
      const markdowns: string[] = [];
      for (const file of files) {
        try {
          const saved = await saveImageAsset(file, file.name);
          markdowns.push(saved.markdown);
        } catch (err) {
          cbRef.current.onImageError?.(
            err instanceof Error ? err.message : '图片保存失败',
          );
        }
      }
      if (markdowns.length === 0) return;
      if (viewRef.current !== view) return;
      const insertText = markdowns.join(' ');
      const docLen = view.state.doc.length;
      const safeFrom = Math.max(0, Math.min(fromPos, docLen));
      const safeTo = Math.max(safeFrom, Math.min(toPos, docLen));
      view.dispatch({
        changes: { from: safeFrom, to: safeTo, insert: insertText },
        selection: EditorSelection.cursor(safeFrom + insertText.length),
      });
    };

    const blurHandler = EditorView.domEventHandlers({
      paste: (event, view) => {
        // 1. Check clipboard for image files (screenshots / copied images) first
        const clipFiles: File[] = [];
        if (event.clipboardData?.items) {
          for (const item of Array.from(event.clipboardData.items)) {
            if (item.kind === 'file' && item.type.startsWith('image/')) {
              const f = item.getAsFile();
              if (f) clipFiles.push(f);
            }
          }
        }
        if (clipFiles.length === 0 && event.clipboardData?.files) {
          for (const f of Array.from(event.clipboardData.files)) {
            if (f.type.startsWith('image/')) clipFiles.push(f);
          }
        }
        if (clipFiles.length > 0) {
          event.preventDefault();
          const sel = view.state.selection.main;
          void insertImageFiles(
            view,
            clipFiles,
            Math.min(sel.from, sel.to),
            Math.max(sel.from, sel.to),
          );
          return true;
        }

        const { payload, plainText } = readBlocksFromClipboardData(
          event.clipboardData,
        );
        if (!payload && !plainText) return false;

        const docText = view.state.doc.toString();
        const docLength = docText.length;
        const sel = view.state.selection.main;
        const selFrom = Math.min(sel.from, sel.to);
        const selTo = Math.max(sel.from, sel.to);

        // Structured Inward clipboard nodes
        if (payload) {
          const isFullSelected = docLength > 0 && selFrom === 0 && selTo === docLength;
          if (
            isSimpleSingleNodePayload(payload) &&
            docLength > 0 &&
            !isFullSelected
          ) {
            // Single plain leaf node pasted mid-sentence -> insert clean text inline
            const inlineText = payload.nodes[0].content;
            event.preventDefault();
            view.dispatch({
              changes: { from: selFrom, to: selTo, insert: inlineText },
              selection: EditorSelection.cursor(selFrom + inlineText.length),
            });
            return true;
          }
          const handled = cbRef.current.onPasteNodes({
            payload,
            plainText,
            selectionFrom: selFrom,
            selectionTo: selTo,
            docLength,
          });
          if (handled) {
            event.preventDefault();
            return true;
          }
          return false;
        }

        // External plain text / Markdown: keep native paste inside display math $$...$$
        const mathRange = findMathRangeAt(docText, selFrom, selTo);
        if (mathRange && mathRange.displayMode) {
          return false;
        }

        const hasMultiLineOrBullets =
          plainText.includes('\n') || /^\s*[-*+]\s+/.test(plainText);
        if (!hasMultiLineOrBullets) {
          return false;
        }

        const handled = cbRef.current.onPasteNodes({
          payload: null,
          plainText,
          selectionFrom: selFrom,
          selectionTo: selTo,
          docLength,
        });
        if (handled) {
          event.preventDefault();
          return true;
        }
        return false;
      },
      drop: (event, view) => {
        const dtFiles = event.dataTransfer?.files;
        if (!dtFiles || dtFiles.length === 0) return false;
        const imgFiles = Array.from(dtFiles).filter((f) =>
          f.type.startsWith('image/'),
        );
        if (imgFiles.length === 0) return false;
        event.preventDefault();
        event.stopPropagation();
        const dropPos =
          view.posAtCoords({ x: event.clientX, y: event.clientY }) ??
          view.state.selection.main.to;
        void insertImageFiles(view, imgFiles, dropPos, dropPos);
        return true;
      },
      compositionend: (_event, view) => {
        setTimeout(() => {
          const cur = viewRef.current;
          if (cur === view) tryConvertYenToMath(cur);
        }, 0);
        return false;
      },
      blur: () => {
        setTimeout(() => {
          setLatexQuery(null);
          setActiveMath(null);
        }, 150);
        cbRef.current.onBlur?.();
        return false;
      },
    });

    const initialPos = Math.max(
      0,
      Math.min(cursorOffset ?? value.length, value.length),
    );
    lastAppliedSeqRef.current = cursorSeq;

    const state = EditorState.create({
      doc: value,
      selection: EditorSelection.cursor(initialPos),
      extensions: [
        inwardTheme,
        EditorView.lineWrapping,
        cmPlaceholder(placeholder),
        livePreviewField,
        mathInputHandler,
        outlinerKeymap,
        updateListener,
        blurHandler,
        pluginExtensionsCompartmentRef.current.of(buildPluginExtensions()),
      ],
    });

    const view = new EditorView({ state, parent });
    viewRef.current = view;

    syncMathUi(view, value, initialPos, initialPos);

    view.contentDOM.focus({ preventScroll: true });

    if (editorHandleRef) {
      editorHandleRef.current = {
        applyReplacement: (from, to, insert, nextCursor) => {
          const curView = viewRef.current;
          if (!curView) return;
          curView.dispatch({
            changes: { from, to, insert },
            selection: EditorSelection.cursor(nextCursor),
          });
          curView.contentDOM.focus({ preventScroll: true });
        },
        focus: () => {
          viewRef.current?.contentDOM.focus({ preventScroll: true });
        },
      };
    }

    return () => {
      if (editorHandleRef) editorHandleRef.current = null;
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external document updates
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentText = view.state.doc.toString();
    if (currentText !== value) {
      const oldHead = view.state.selection.main.head;
      const delta = value.length - currentText.length;
      const isPrefixChange =
        (delta > 0 && value.endsWith(currentText)) ||
        (delta < 0 && currentText.endsWith(value));
      const nextHead = isPrefixChange
        ? Math.max(0, Math.min(oldHead + delta, value.length))
        : Math.min(oldHead, value.length);
      view.dispatch({
        changes: { from: 0, to: currentText.length, insert: value },
        selection: EditorSelection.cursor(nextHead),
      });
    }
  }, [value]);

  // Apply explicit cursor placement requests
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || cursorSeq === undefined || cursorSeq === lastAppliedSeqRef.current) {
      return;
    }
    lastAppliedSeqRef.current = cursorSeq;
    const pos = Math.max(
      0,
      Math.min(cursorOffset ?? view.state.doc.length, view.state.doc.length),
    );
    view.dispatch({ selection: EditorSelection.cursor(pos) });
    if (document.activeElement !== view.contentDOM) {
      view.contentDOM.focus({ preventScroll: true });
    }
  }, [cursorSeq, cursorOffset]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: pluginExtensionsCompartmentRef.current.reconfigure(
        buildPluginExtensions(),
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorExtensionContributions, nodeId, isMobile]);

  useEffect(() => {
    if (!isLatexSuiteActive) {
      setLatexQuery(null);
      setActiveMath(null);
    }
  }, [isLatexSuiteActive]);

  const showLatexMenu = Boolean(
    isLatexSuiteActive && latexQuery && latexSuggestions.length > 0,
  );

  return (
    <div className="relative w-full">
      <div ref={containerRef} className="w-full" />

      {/* Clean floating KaTeX live preview anchored directly above the active formula / editing line */}
      {isLatexSuiteActive && activeMath && (
        <div
          style={{
            left: `${activeMath.left}px`,
            top: `${activeMath.top}px`,
            transform: 'translateY(calc(-100% - 6px))',
          }}
          className="pointer-events-none absolute z-30 max-w-full overflow-x-auto rounded-md border border-stone-200/70 bg-[#fbfaf8]/96 px-2.5 py-1 shadow-xs backdrop-blur-sm"
        >
          <div
            className={
              activeMath.displayMode
                ? 'inward-math-block !m-0 !p-0'
                : 'inward-math-inline !m-0'
            }
            dangerouslySetInnerHTML={{
              __html: renderMathToHtml(activeMath.formula, activeMath.displayMode),
            }}
          />
        </div>
      )}

      {/* LaTeX \ Command Autocomplete Popup */}
      {showLatexMenu && latexQuery && (
        <div
          data-block-interactive="true"
          style={{
            left: `${latexQuery.left}px`,
            top: `${latexQuery.bottom + 4}px`,
          }}
          className="absolute z-40 w-64 rounded-lg border border-stone-200/90 bg-[#fbfaf8]/98 p-1 shadow-lg backdrop-blur-md"
        >
          {latexSuggestions.map((item, idx) => (
            <button
              key={item.trigger}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applyLatexSnippet(item);
              }}
              className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors ${
                idx === latexIdx
                  ? 'bg-stone-200/75 text-stone-950'
                  : 'text-stone-700 hover:bg-stone-100'
              }`}
            >
              <span className="font-mono text-[12px] font-medium text-amber-800">
                {item.trigger}
              </span>
              <span className="truncate text-[11px] text-stone-400">
                {item.label}
              </span>
              <span
                className="ml-auto shrink-0 text-[12px] text-stone-700"
                dangerouslySetInnerHTML={{
                  __html: renderMathToHtml(item.preview, false),
                }}
              />
            </button>
          ))}
          <div className="mt-0.5 border-t border-stone-200/60 px-2 pt-1 text-[10px] text-stone-400">
            Tab 补全 · 公式内按 Tab 跳出括号
          </div>
        </div>
      )}
    </div>
  );
};
