import type { Block, InwardDB, Page } from './types.ts';
import { extractBlockRefs, extractPageRefs, extractTags } from './parser.ts';

function collectReferencedBlockIds(db: InwardDB): Set<string> {
  const set = new Set<string>();
  for (const b of Object.values(db.blocks)) {
    if (b.deletedAt) continue;
    for (const refId of b.blockRefs ?? extractBlockRefs(b.content)) {
      set.add(refId);
    }
  }
  return set;
}

function renderBlockLines(
  db: InwardDB,
  blockId: string,
  depth: number,
  lines: string[],
  referencedIds: Set<string>,
): void {
  const block = db.blocks[blockId];
  if (!block || block.deletedAt) return;

  const indent = '  '.repeat(depth);
  const contentLines = block.content.split('\n');
  lines.push(`${indent}- ${contentLines[0]}`);
  for (let i = 1; i < contentLines.length; i++) {
    lines.push(`${indent}  ${contentLines[i]}`);
  }
  if (block.scheduled) {
    lines.push(`${indent}  SCHEDULED: <${block.scheduled}>`);
  }
  if (block.deadline) {
    lines.push(`${indent}  DEADLINE: <${block.deadline}>`);
  }
  if (block.priority) {
    lines.push(`${indent}  priority:: ${block.priority}`);
  }
  if (referencedIds.has(block.id)) {
    lines.push(`${indent}  id:: ${block.id}`);
  }

  for (const childId of block.children) {
    renderBlockLines(db, childId, depth + 1, lines, referencedIds);
  }
}

/**
 * Export a single page to Logseq-compatible Markdown.
 */
export function exportPageToMarkdown(db: InwardDB, pageId: string): string {
  const page = db.pages[pageId];
  if (!page || page.deletedAt) return '';

  const referencedIds = collectReferencedBlockIds(db);
  const lines: string[] = [];
  if (!page.isJournal) {
    lines.push(`# ${page.title}`, '');
  }

  for (const rootId of page.rootBlockIds) {
    renderBlockLines(db, rootId, 0, lines, referencedIds);
  }

  return lines.join('\n').trimEnd() + '\n';
}

function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*]+/g, '_').trim() || 'untitled';
}

/**
 * Export the entire database into a map of relative file paths -> Markdown contents.
 * Compatible with Logseq's journals/ and pages/ folder structure.
 */
export function exportAllToMarkdownBundle(db: InwardDB): Record<string, string> {
  const bundle: Record<string, string> = {};
  const pages = Object.values(db.pages).filter((p) => !p.deletedAt);

  for (const page of pages) {
    const md = exportPageToMarkdown(db, page.id);
    if (page.isJournal && page.journalDate) {
      const fileDate = page.journalDate.replace(/-/g, '_');
      bundle[`journals/${fileDate}.md`] = md;
    } else {
      bundle[`pages/${sanitizeFilename(page.title)}.md`] = md;
    }
  }

  return bundle;
}

/**
 * Parse Logseq-style indented bullet Markdown into blocks and attach them to a page.
 */
export function importMarkdownIntoPage(
  db: InwardDB,
  pageId: string,
  markdown: string,
  createId: () => string,
): InwardDB {
  const page = db.pages[pageId];
  if (!page) return db;

  const rawLines = markdown.replace(/\r\n/g, '\n').split('\n');
  const nextBlocks: Record<string, Block> = { ...db.blocks };
  const newRootIds: string[] = [];
  const stack: Array<{ depth: number; id: string }> = [];
  const now = Date.now();

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) continue;
    // Skip top-level H1 matching page title
    if (rawLine.startsWith('# ') && stack.length === 0 && newRootIds.length === 0) {
      continue;
    }

    const bulletMatch = rawLine.match(/^(\s*)[-*+]\s?(.*)$/);
    if (bulletMatch) {
      const indentSpaces = bulletMatch[1].replace(/\t/g, '  ').length;
      const depth = Math.floor(indentSpaces / 2);
      const content = bulletMatch[2];
      const id = createId();

      while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
        stack.pop();
      }

      const parent = stack.length > 0 ? stack[stack.length - 1] : null;
      const block: Block = {
        id,
        pageId,
        parentId: parent ? parent.id : null,
        children: [],
        content,
        collapsed: false,
        refs: extractPageRefs(content),
        tags: extractTags(content),
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      nextBlocks[id] = block;

      if (parent) {
        const parentBlock = nextBlocks[parent.id];
        nextBlocks[parent.id] = {
          ...parentBlock,
          children: [...parentBlock.children, id],
        };
      } else {
        newRootIds.push(id);
      }

      stack.push({ depth, id });
    } else if (stack.length > 0) {
      // Metadata or continuation line of previous block
      const prevId = stack[stack.length - 1].id;
      const prevBlock = nextBlocks[prevId];
      const trimmedLine = rawLine.trim();
      const schedMatch = trimmedLine.match(/^SCHEDULED:\s*<(\d{4}-\d{2}-\d{2})>$/);
      const deadMatch = trimmedLine.match(/^DEADLINE:\s*<(\d{4}-\d{2}-\d{2})>$/);
      const prioMatch = trimmedLine.match(/^priority::\s*(high|medium|low)$/i);

      if (schedMatch) {
        nextBlocks[prevId] = { ...prevBlock, scheduled: schedMatch[1], updatedAt: now };
      } else if (deadMatch) {
        nextBlocks[prevId] = { ...prevBlock, deadline: deadMatch[1], updatedAt: now };
      } else if (prioMatch) {
        nextBlocks[prevId] = {
          ...prevBlock,
          priority: prioMatch[1].toLowerCase() as 'high' | 'medium' | 'low',
          updatedAt: now,
        };
      } else if (!/^id::\s*\S+$/.test(trimmedLine)) {
        const nextContent = `${prevBlock.content}\n${trimmedLine}`;
        nextBlocks[prevId] = {
          ...prevBlock,
          content: nextContent,
          refs: extractPageRefs(nextContent),
          blockRefs: extractBlockRefs(nextContent),
          tags: extractTags(nextContent),
          updatedAt: now,
        };
      }
    } else {
      // Plain paragraph line without bullet -> create a root block
      const id = createId();
      const content = rawLine.trim();
      nextBlocks[id] = {
        id,
        pageId,
        parentId: null,
        children: [],
        content,
        collapsed: false,
        refs: extractPageRefs(content),
        tags: extractTags(content),
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      newRootIds.push(id);
      stack.push({ depth: 0, id });
    }
  }

  if (newRootIds.length === 0) return db;

  const existingRoots = page.rootBlockIds.filter((id) => {
    const b = nextBlocks[id];
    return b && !b.deletedAt && (b.content.trim() !== '' || b.children.length > 0);
  });

  const nextPage: Page = {
    ...page,
    rootBlockIds: [...existingRoots, ...newRootIds],
    updatedAt: now,
  };

  return {
    ...db,
    pages: {
      ...db.pages,
      [pageId]: nextPage,
    },
    blocks: nextBlocks,
  };
}
