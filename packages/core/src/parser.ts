import type { InlineToken, TodoStatus } from './types.ts';

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase();
}

const BLOCK_ID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|id_[a-z0-9_]+)$/i;

export function isBlockIdRef(inner: string): boolean {
  return BLOCK_ID_PATTERN.test(inner.trim());
}

export function splitWikiLinkTarget(inner: string): {
  target: string;
  alias?: string;
  displayOffsetInInner: number;
} {
  const pipeIdx = inner.indexOf('|');
  if (pipeIdx === -1) {
    const leadingSpaces = inner.length - inner.trimStart().length;
    return {
      target: inner.trim(),
      displayOffsetInInner: leadingSpaces,
    };
  }
  const target = inner.slice(0, pipeIdx).trim();
  const aliasRaw = inner.slice(pipeIdx + 1);
  const aliasTrimmed = aliasRaw.trim();
  if (!aliasTrimmed) {
    const leadingSpaces = inner.length - inner.trimStart().length;
    return { target, displayOffsetInInner: leadingSpaces };
  }
  const aliasLeadingSpaces = aliasRaw.length - aliasRaw.trimStart().length;
  return {
    target,
    alias: aliasTrimmed,
    displayOffsetInInner: pipeIdx + 1 + aliasLeadingSpaces,
  };
}

export function extractPageRefs(content: string): string[] {
  const refs = new Set<string>();
  const linkRegex = /\[\[([^\[\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(content)) !== null) {
    const { target } = splitWikiLinkTarget(match[1]);
    if (!target || isBlockIdRef(target)) continue;
    refs.add(normalizeTitle(target));
  }
  const tagRegex = /(?:^|\s)#([\p{L}\p{N}_/-]+)/gu;
  while ((match = tagRegex.exec(content)) !== null) {
    const normalized = normalizeTitle(match[1]);
    if (normalized) refs.add(normalized);
  }
  return Array.from(refs);
}

export function extractBlockRefs(content: string): string[] {
  const refs = new Set<string>();
  const regex = /\[\[([^\[\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const { target } = splitWikiLinkTarget(match[1]);
    if (isBlockIdRef(target)) {
      refs.add(target);
    }
  }
  return Array.from(refs);
}

export function extractTags(content: string): string[] {
  const tags = new Set<string>();
  const tagRegex = /(?:^|\s)#([\p{L}\p{N}_/-]+)/gu;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(content)) !== null) {
    const normalized = normalizeTitle(match[1]);
    if (normalized) tags.add(normalized);
  }
  return Array.from(tags);
}

export function parseTodoPrefix(content: string): {
  status: TodoStatus | null;
  rest: string;
  restOffset: number;
} {
  const match = content.match(
    /^(TODO|DOING|WAITING|SOMEDAY|DONE|CANCELED)(\s+)(.*)$/s,
  );
  if (!match) {
    if (
      content === 'TODO' ||
      content === 'DOING' ||
      content === 'WAITING' ||
      content === 'SOMEDAY' ||
      content === 'DONE' ||
      content === 'CANCELED'
    ) {
      return { status: content as TodoStatus, rest: '', restOffset: content.length };
    }
    return { status: null, rest: content, restOffset: 0 };
  }
  return {
    status: match[1] as TodoStatus,
    rest: match[3],
    restOffset: match[1].length + match[2].length,
  };
}

export function setTaskStatusInContent(
  content: string,
  nextStatus: TodoStatus | null,
): string {
  const { rest } = parseTodoPrefix(content);
  if (!nextStatus) return rest;
  return rest ? `${nextStatus} ${rest}` : `${nextStatus} `;
}

/**
 * Checkbox quick toggle: DONE/CANCELED <-> TODO (or active -> DONE).
 */
export function toggleTodoStatus(content: string): string {
  const { status, rest } = parseTodoPrefix(content);
  if (!status || status === 'DONE' || status === 'CANCELED') {
    return rest ? `TODO ${rest}` : 'TODO ';
  }
  return rest ? `DONE ${rest}` : 'DONE ';
}

/**
 * GTD status cycle (Ctrl/Cmd+Enter):
 * normal -> TODO -> DOING -> WAITING -> SOMEDAY -> DONE -> normal
 */
export function cycleGtdStatus(content: string): string {
  const { status } = parseTodoPrefix(content);
  const order: Array<TodoStatus | null> = [
    null,
    'TODO',
    'DOING',
    'WAITING',
    'SOMEDAY',
    'DONE',
  ];
  const idx = order.indexOf(status);
  const next = order[(idx + 1) % order.length];
  return setTaskStatusInContent(content, next);
}

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export function parseHeadingPrefix(text: string): {
  level: HeadingLevel | null;
  markerLength: number;
  rest: string;
} {
  const match = text.match(/^(#{1,6})([ \t]+)(.*)$/s);
  if (!match) {
    return { level: null, markerLength: 0, rest: text };
  }
  return {
    level: match[1].length as HeadingLevel,
    markerLength: match[1].length + match[2].length,
    rest: match[3],
  };
}

export function tokenizeInline(text: string, baseOffset = 0): InlineToken[] {
  const tokens: InlineToken[] = [];
  // Order matters: [[...]], $$block math$$, $inline math$, `code`, **bold**, ~~strike~~, *italic*, #tag
  const pattern =
    /(\[\[([^\[\]]+)\]\])|(\$\$([\s\S]+?)\$\$)|((?<!\$)\$(?!\$)(?!\s)([^$\n]+?)(?<!\s)\$(?!\$))|(`([^`]+)`)|(\*\*([^*]+)\*\*)|(~~([^~]+)~~)|(\*([^*]+)\*)|((?:^|(?<=\s))#([\p{L}\p{N}_/-]+))/gu;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        type: 'text',
        value: text.slice(lastIndex, match.index),
        rawStart: baseOffset + lastIndex,
        contentStart: baseOffset + lastIndex,
        rawEnd: baseOffset + match.index,
      });
    }

    const rawStart = baseOffset + match.index;
    const rawEnd = baseOffset + pattern.lastIndex;

    if (match[1]) {
      const inner = match[2];
      const { target, alias, displayOffsetInInner } = splitWikiLinkTarget(inner);
      if (isBlockIdRef(target)) {
        tokens.push({
          type: 'block-ref',
          blockId: target,
          alias,
          raw: match[1],
          rawStart,
          contentStart: rawStart + 2 + displayOffsetInInner,
          rawEnd,
        });
      } else {
        tokens.push({
          type: 'page-link',
          title: target,
          alias,
          raw: match[1],
          rawStart,
          contentStart: rawStart + 2 + displayOffsetInInner,
          rawEnd,
        });
      }
    } else if (match[3]) {
      tokens.push({
        type: 'math-block',
        formula: match[4].trim(),
        raw: match[3],
        rawStart,
        contentStart: rawStart + 2,
        rawEnd,
      });
    } else if (match[5]) {
      tokens.push({
        type: 'math-inline',
        formula: match[6],
        raw: match[5],
        rawStart,
        contentStart: rawStart + 1,
        rawEnd,
      });
    } else if (match[7]) {
      tokens.push({
        type: 'code',
        value: match[8],
        rawStart,
        contentStart: rawStart + 1,
        rawEnd,
      });
    } else if (match[9]) {
      tokens.push({
        type: 'bold',
        value: match[10],
        rawStart,
        contentStart: rawStart + 2,
        rawEnd,
      });
    } else if (match[11]) {
      tokens.push({
        type: 'strike',
        value: match[12],
        rawStart,
        contentStart: rawStart + 2,
        rawEnd,
      });
    } else if (match[13]) {
      tokens.push({
        type: 'italic',
        value: match[14],
        rawStart,
        contentStart: rawStart + 1,
        rawEnd,
      });
    } else if (match[15]) {
      tokens.push({
        type: 'tag',
        tag: match[16],
        raw: match[15],
        rawStart,
        contentStart: rawStart,
        rawEnd,
      });
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push({
      type: 'text',
      value: text.slice(lastIndex),
      rawStart: baseOffset + lastIndex,
      contentStart: baseOffset + lastIndex,
      rawEnd: baseOffset + text.length,
    });
  }

  return tokens;
}

/**
 * Strip inline `#tag` tokens from node content while preserving TODO prefixes,
 * Markdown headings (`# Title`), inline code, and LaTeX math untouched.
 */
export function stripInlineTagsFromContent(content: string): {
  cleaned: string;
  tags: string[];
} {
  const todo = parseTodoPrefix(content);
  const heading = parseHeadingPrefix(todo.rest);
  const tokens = tokenizeInline(heading.rest);

  const tags: string[] = [];
  const seen = new Set<string>();
  let hasTag = false;

  for (const tok of tokens) {
    if (tok.type === 'tag') {
      hasTag = true;
      const norm = normalizeTitle(tok.tag);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        tags.push(norm);
      }
    }
  }

  if (!hasTag) {
    return { cleaned: content, tags: [] };
  }

  // Rebuild body without tag tokens, collapsing adjacent spaces cleanly
  let body = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === 'tag') continue;
    const rawPiece =
      tok.type === 'text'
        ? tok.value
        : 'raw' in tok
          ? tok.raw
          : heading.rest.slice(tok.rawStart, tok.rawEnd);
    if (tok.type === 'text' && tok.value.trim() === '') {
      const prevTok = i > 0 ? tokens[i - 1] : null;
      const nextTok = i < tokens.length - 1 ? tokens[i + 1] : null;
      if (prevTok?.type === 'tag' || nextTok?.type === 'tag') {
        if (body.length > 0 && !/\s$/.test(body) && nextTok && nextTok.type !== 'tag') {
          body += ' ';
        }
        continue;
      }
    }
    body += rawPiece;
  }

  body = body.replace(/[ \t]+$/gm, '').replace(/^[ \t]+/, '');
  const prefix =
    (todo.status ? `${todo.status} ` : '') +
    (heading.level ? `${'#'.repeat(heading.level)} ` : '');
  const cleaned = body ? `${prefix}${body}` : todo.status ? `${todo.status} ` : heading.level ? `${'#'.repeat(heading.level)} ` : '';
  return { cleaned, tags };
}
