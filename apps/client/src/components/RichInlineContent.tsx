import React, { useMemo } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import {
  type InwardDB,
  parseHeadingPrefix,
  parseTodoPrefix,
  tokenizeInline,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { clientKernel } from '../kernel/clientKernel';
import { renderMathToHtml } from '../utils/katexRender';
import { InwardImage } from './InwardImage';

interface RichInlineContentProps {
  content: string;
  /** Strip leading TODO/DOING/etc. prefix (e.g. inside TasksView where checkbox is rendered separately) */
  stripTodoPrefix?: boolean;
  /** Hide inline #tag tokens (e.g. inside table title cells where $tags has its own column) */
  hideInlineTags?: boolean;
  /** Keep display math compact/inline (e.g. inside inline block-ref pills or breadcrumbs) */
  inlineOnly?: boolean;
  /** Disable nested link clicks (when parent element itself is a click target) */
  interactiveLinks?: boolean;
  /** Recursion depth guard for nested block references */
  depth?: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const HAS_INLINE_SYNTAX = /[$*`~#]/;

/**
 * Render inline Markdown & KaTeX inside plain titles/labels (no nested [[...]] or TODO).
 */
export function renderPlainInlineToHtml(text: string): string {
  const { level: headingLevel, rest } = parseHeadingPrefix(text);
  const tokens = tokenizeInline(rest);
  const innerHtml = tokens
    .map((tok) => {
      switch (tok.type) {
        case 'image':
          return `<span class="inward-image-chip">[${escapeHtml(tok.alt || '图片')}]</span>`;
        case 'tag':
          return `<span class="inward-tag">#${escapeHtml(tok.tag)}</span>`;
        case 'bold':
          return `<span class="inward-bold">${escapeHtml(tok.value)}</span>`;
        case 'italic':
          return `<span class="inward-italic">${escapeHtml(tok.value)}</span>`;
        case 'strike':
          return `<span class="inward-strike">${escapeHtml(tok.value)}</span>`;
        case 'code':
          return `<span class="inward-code">${escapeHtml(tok.value)}</span>`;
        case 'math-inline':
        case 'math-block':
          return `<span class="inward-math-inline">${renderMathToHtml(tok.formula, false)}</span>`;
        default:
          return escapeHtml('value' in tok ? tok.value : 'raw' in tok ? tok.raw : '');
      }
    })
    .join('');
  return headingLevel
    ? `<span class="inward-heading-inline">${innerHtml}</span>`
    : innerHtml;
}

/**
 * Render block content to safe HTML string for non-React widgets (e.g. CM6 BlockRefWidget).
 */
export function renderRichInlineToHtml(
  content: string,
  db: InwardDB,
  depth = 0,
): string {
  const { rest: todoRest } = parseTodoPrefix(content);
  const { level: headingLevel, rest } = parseHeadingPrefix(todoRest);
  const tokens = tokenizeInline(rest);
  const innerHtml = tokens
    .map((tok) => {
      switch (tok.type) {
        case 'image':
          return `<span class="inward-image-chip">[${escapeHtml(tok.alt || '图片')}]</span>`;
        case 'page-link': {
          const label = tok.alias || tok.title;
          const rendered = HAS_INLINE_SYNTAX.test(label)
            ? renderPlainInlineToHtml(label)
            : escapeHtml(label);
          return `<span class="inward-link">${rendered}</span>`;
        }
        case 'block-ref': {
          if (tok.alias) {
            return `<span class="inward-block-ref">${escapeHtml(tok.alias)}</span>`;
          }
          if (depth >= 2) {
            return `<span class="inward-block-ref">...</span>`;
          }
          const target = db.nodes[tok.blockId];
          const inner =
            target && !target.deletedAt
              ? renderRichInlineToHtml(target.content, db, depth + 1)
              : '（已删除的节点）';
          return `<span class="inward-block-ref">${inner}</span>`;
        }
        case 'tag':
          return `<span class="inward-tag">#${escapeHtml(tok.tag)}</span>`;
        case 'bold':
          return `<span class="inward-bold">${escapeHtml(tok.value)}</span>`;
        case 'italic':
          return `<span class="inward-italic">${escapeHtml(tok.value)}</span>`;
        case 'strike':
          return `<span class="inward-strike">${escapeHtml(tok.value)}</span>`;
        case 'code':
          return `<span class="inward-code">${escapeHtml(tok.value)}</span>`;
        case 'math-inline':
        case 'math-block':
          return `<span class="inward-math-inline">${renderMathToHtml(tok.formula, false)}</span>`;
        default:
          return escapeHtml(tok.value);
      }
    })
    .join('');
  return headingLevel
    ? `<span class="inward-heading-inline">${innerHtml}</span>`
    : innerHtml;
}

export const RichInlineContent: React.FC<RichInlineContentProps> = React.memo(
  ({
    content,
    stripTodoPrefix = true,
    hideInlineTags = false,
    inlineOnly = false,
    interactiveLinks = false,
    depth = 0,
  }) => {
    const openPageByTitle = useInwardStore((s) => s.openPageByTitle);
    const openPageTitleInRightSidebar = useInwardStore(
      (s) => s.openPageTitleInRightSidebar,
    );
    const zoomToBlock = useInwardStore((s) => s.zoomToBlock);
    const openInRightSidebar = useInwardStore((s) => s.openInRightSidebar);

    const { status, rest: todoRest } = useMemo(
      () => parseTodoPrefix(content),
      [content],
    );
    const { level: headingLevel, rest: headingRest } = useMemo(
      () => parseHeadingPrefix(stripTodoPrefix ? todoRest : content),
      [content, stripTodoPrefix, todoRest],
    );
    const tokens = useMemo(() => tokenizeInline(headingRest), [headingRest]);

    const wrapperClass = [
      headingLevel ? 'inward-heading-inline' : '',
      status === 'DONE' || status === 'CANCELED' ? 'inward-done' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <span className={wrapperClass || undefined}>
        {tokens.map((tok, idx) => {
          switch (tok.type) {
            case 'image':
              if (inlineOnly) {
                return (
                  <span
                    key={idx}
                    className="inward-image-chip inline-flex items-center gap-0.5 align-baseline text-stone-500"
                    title={tok.alt || tok.src}
                  >
                    <ImageIcon size={12} className="inline shrink-0 translate-y-[1px] text-stone-400" />
                    <span>{tok.alt || '图片'}</span>
                  </span>
                );
              }
              return (
                <InwardImage
                  key={idx}
                  src={tok.src}
                  alt={tok.alt}
                  width={tok.width}
                />
              );
            case 'page-link': {
              const label = tok.alias || tok.title;
              return (
                <span
                  key={idx}
                  className="inward-link"
                  onClick={
                    interactiveLinks
                      ? (e) => {
                          e.stopPropagation();
                          if (e.shiftKey) {
                            openPageTitleInRightSidebar(tok.title);
                          } else {
                            openPageByTitle(tok.title);
                          }
                        }
                      : undefined
                  }
                >
                  {depth < 2 && HAS_INLINE_SYNTAX.test(label) ? (
                    <RichInlineContent
                      content={label}
                      stripTodoPrefix={false}
                      inlineOnly={true}
                      interactiveLinks={false}
                      depth={depth + 1}
                    />
                  ) : (
                    label
                  )}
                </span>
              );
            }
            case 'block-ref': {
              const target = clientKernel.getNode(tok.blockId);
              return (
                <span
                  key={idx}
                  className="inward-block-ref"
                  onClick={
                    interactiveLinks && target && !target.deletedAt
                      ? (e) => {
                          e.stopPropagation();
                          if (e.shiftKey) {
                            openInRightSidebar(tok.blockId);
                          } else {
                            zoomToBlock(tok.blockId);
                          }
                        }
                      : undefined
                  }
                >
                  {tok.alias ? (
                    tok.alias
                  ) : depth >= 2 ? (
                    '...'
                  ) : target && !target.deletedAt ? (
                    <RichInlineContent
                      content={target.content}
                      inlineOnly={true}
                      interactiveLinks={false}
                      depth={depth + 1}
                    />
                  ) : (
                    '（已删除的节点）'
                  )}
                </span>
              );
            }
            case 'tag':
              if (hideInlineTags) return null;
              return (
                <span
                  key={idx}
                  className="inward-tag"
                  onClick={
                    interactiveLinks
                      ? (e) => {
                          e.stopPropagation();
                          if (e.shiftKey) {
                            openPageTitleInRightSidebar(tok.tag);
                          } else {
                            openPageByTitle(tok.tag);
                          }
                        }
                      : undefined
                  }
                >
                  #{tok.tag}
                </span>
              );
            case 'bold':
              return (
                <span key={idx} className="inward-bold">
                  {tok.value}
                </span>
              );
            case 'italic':
              return (
                <span key={idx} className="inward-italic">
                  {tok.value}
                </span>
              );
            case 'strike':
              return (
                <span key={idx} className="inward-strike">
                  {tok.value}
                </span>
              );
            case 'code':
              return (
                <span key={idx} className="inward-code">
                  {tok.value}
                </span>
              );
            case 'math-block':
              return (
                <span
                  key={idx}
                  className={inlineOnly ? 'inward-math-inline' : 'inward-math-block'}
                  dangerouslySetInnerHTML={{
                    __html: renderMathToHtml(tok.formula, !inlineOnly),
                  }}
                />
              );
            case 'math-inline':
              return (
                <span
                  key={idx}
                  className="inward-math-inline"
                  dangerouslySetInnerHTML={{
                    __html: renderMathToHtml(tok.formula, false),
                  }}
                />
              );
            default:
              return <React.Fragment key={idx}>{tok.value}</React.Fragment>;
          }
        })}
      </span>
    );
  },
);
