import type {
  InwardDB,
  InwardNode,
  NodeViewConfig,
  PropertyDef,
  PropertyValue,
  SerializedNodeSubtree,
} from './types.ts';
import { extractBlockRefs, extractPageRefs, extractTags } from './parser.ts';
import {
  addNodeTag,
  createPropertyDef,
  findPropertyDefByName,
  setNodeProperty,
} from './database.ts';
import {
  findRootNodeByTitle,
  formatDurationMarkdown,
  formatTimeLogsMarkdown,
  getNodeDisplayTitle,
  getNodeTrackedMs,
  normalizeSelectedBlockIds,
  parseDurationMarkdown,
  parseTimeLogsMarkdown,
} from './engine.ts';

function collectReferencedNodeIds(db: InwardDB): Set<string> {
  const set = new Set<string>();
  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt) continue;
    for (const refId of n.nodeRefs ?? extractBlockRefs(n.content)) {
      set.add(refId);
    }
  }
  return set;
}

function formatPropertyValueForMarkdown(
  db: InwardDB,
  def: PropertyDef,
  val: PropertyValue,
): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') {
    if (!val.trim()) return null;
    if (def.type === 'node_link') {
      const target = db.nodes[val];
      return target && !target.deletedAt ? `[[${getNodeDisplayTitle(target)}]]` : `[[${val}]]`;
    }
    return val;
  }
  if (typeof val === 'number') return String(val);
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (Array.isArray(val)) {
    if (val.length === 0) return null;
    return val.join(', ');
  }
  return null;
}

function appendPropertyLines(
  db: InwardDB,
  node: InwardNode,
  prefix: string,
  lines: string[],
): void {
  for (const [propId, val] of Object.entries(node.properties || {})) {
    const def = db.propertyDefs[propId];
    if (!def) continue;
    const formatted = formatPropertyValueForMarkdown(db, def, val);
    if (formatted !== null) {
      lines.push(`${prefix}${def.name}:: ${formatted}`);
    }
  }
}

function renderNodeLines(
  db: InwardDB,
  nodeId: string,
  depth: number,
  lines: string[],
  referencedIds: Set<string>,
): void {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return;

  const indent = '  '.repeat(depth);
  const contentLines = node.content.split('\n');
  lines.push(`${indent}- ${contentLines[0]}`);
  for (let i = 1; i < contentLines.length; i++) {
    lines.push(`${indent}  ${contentLines[i]}`);
  }
  if (node.scheduled) {
    lines.push(`${indent}  SCHEDULED: <${node.scheduled}>`);
  }
  if (node.deadline) {
    lines.push(`${indent}  DEADLINE: <${node.deadline}>`);
  }
  if (node.priority) {
    lines.push(`${indent}  priority:: ${node.priority}`);
  }
  if (typeof node.reminderOffset === 'number') {
    lines.push(`${indent}  reminder:: ${node.reminderOffset}`);
  }
  const trackedMs = getNodeTrackedMs(node);
  if (trackedMs >= 1000) {
    lines.push(`${indent}  duration:: ${formatDurationMarkdown(trackedMs)}`);
  }
  if (node.timeLogs && node.timeLogs.length > 0) {
    lines.push(`${indent}  time-logs:: ${formatTimeLogsMarkdown(node.timeLogs)}`);
  }
  if (node.favorited) {
    lines.push(`${indent}  favorited:: true`);
  }
  const inlineChildTags = new Set(extractTags(node.content));
  const structuredChildTags = node.tags.filter((t) => !inlineChildTags.has(t));
  if (structuredChildTags.length > 0) {
    lines.push(`${indent}  tags:: ${structuredChildTags.join(', ')}`);
  }
  if (node.viewConfig) {
    lines.push(`${indent}  view-query:: ${JSON.stringify(node.viewConfig)}`);
  }
  appendPropertyLines(db, node, `${indent}  `, lines);
  if (referencedIds.has(node.id)) {
    lines.push(`${indent}  id:: ${node.id}`);
  }

  for (const childId of node.children) {
    renderNodeLines(db, childId, depth + 1, lines, referencedIds);
  }
}

/**
 * Export a single top-level root node (Page / Journal / Tag) to Logseq-compatible Markdown.
 */
export function exportRootToMarkdown(db: InwardDB, rootId: string): string {
  const root = db.nodes[rootId];
  if (!root || root.deletedAt || root.parentId !== null) return '';

  const referencedIds = collectReferencedNodeIds(db);
  const lines: string[] = [];
  if (!root.isJournal) {
    lines.push(`# ${root.content}`);
  }

  const propLines: string[] = [];
  if (root.tags.length > 0) {
    propLines.push(`tags:: ${root.tags.join(', ')}`);
  }
  if (root.favorited) {
    propLines.push('favorited:: true');
  }
  if (root.viewConfig) {
    propLines.push(`view-query:: ${JSON.stringify(root.viewConfig)}`);
  }
  appendPropertyLines(db, root, '', propLines);
  if (propLines.length > 0) {
    lines.push(...propLines);
  }
  if (lines.length > 0) {
    lines.push('');
  }

  for (const childId of root.children) {
    renderNodeLines(db, childId, 0, lines, referencedIds);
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
  const roots = Object.values(db.nodes).filter(
    (n) => !n.deletedAt && n.parentId === null,
  );

  for (const root of roots) {
    const md = exportRootToMarkdown(db, root.id);
    if (root.isJournal && root.journalDate) {
      const fileDate = root.journalDate.replace(/-/g, '_');
      bundle[`journals/${fileDate}.md`] = md;
    } else {
      bundle[`pages/${sanitizeFilename(root.content)}.md`] = md;
    }
  }

  return bundle;
}

function parseRawPropertyValue(
  db: InwardDB,
  def: PropertyDef,
  rawVal: string,
): PropertyValue {
  const trimmed = rawVal.trim();
  if (!trimmed) return null;

  switch (def.type) {
    case 'checkbox':
      return trimmed.toLowerCase() === 'true' || trimmed === '1' || trimmed === '是';
    case 'number': {
      const num = Number(trimmed);
      return Number.isNaN(num) ? null : num;
    }
    case 'multi_select':
      return trimmed
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
    case 'node_link': {
      const m = trimmed.match(/^\[\[([^\[\]]+)\]\]$/);
      const inner = m ? m[1].trim() : trimmed;
      if (db.nodes[inner] && !db.nodes[inner].deletedAt) return inner;
      const found = findRootNodeByTitle(db, inner);
      return found ? found.id : inner;
    }
    default:
      return trimmed;
  }
}

function inferPropertyTypeFromRaw(rawVal: string): PropertyDef['type'] {
  const trimmed = rawVal.trim();
  if (/^(true|false)$/i.test(trimmed)) return 'checkbox';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return 'date';
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return 'number';
  if (/^\[\[[^\[\]]+\]\]$/.test(trimmed)) return 'node_link';
  return 'text';
}

/**
 * Parse Logseq-style indented bullet Markdown (including page-level & block-level `key:: value` properties)
 * into child nodes and attach them to a root node.
 */
export function importMarkdownIntoRoot(
  db: InwardDB,
  rootId: string,
  markdown: string,
  createId: () => string,
): InwardDB {
  const root = db.nodes[rootId];
  if (!root || root.deletedAt || root.parentId !== null) return db;

  const rawLines = markdown.replace(/\r\n/g, '\n').split('\n');
  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  const newDirectChildIds: string[] = [];
  const stack: Array<{ depth: number; id: string }> = [];
  const pendingProps: Array<{ nodeId: string; key: string; rawVal: string }> = [];
  const now = Date.now();

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) continue;
    // Skip top-level H1 matching page title
    if (rawLine.startsWith('# ') && stack.length === 0 && newDirectChildIds.length === 0) {
      continue;
    }

    // Root-level page property before any bullets
    if (stack.length === 0 && newDirectChildIds.length === 0) {
      const rootPropMatch = rawLine.match(/^([^\s:][^:]*)::\s*(.*)$/);
      if (rootPropMatch) {
        const key = rootPropMatch[1].trim();
        const rawVal = rootPropMatch[2].trim();
        if (key && key !== 'id' && key !== 'priority') {
          pendingProps.push({ nodeId: rootId, key, rawVal });
          continue;
        }
      }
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
      const node: InwardNode = {
        id,
        parentId: parent ? parent.id : rootId,
        rootId,
        children: [],
        content,
        collapsed: false,
        refs: extractPageRefs(content),
        nodeRefs: extractBlockRefs(content),
        tags: extractTags(content),
        properties: {},
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      nextNodes[id] = node;

      if (parent) {
        const parentNode = nextNodes[parent.id];
        nextNodes[parent.id] = {
          ...parentNode,
          children: [...parentNode.children, id],
        };
      } else {
        newDirectChildIds.push(id);
      }

      stack.push({ depth, id });
    } else if (stack.length > 0) {
      // Metadata, property, or continuation line of previous node
      const prevId = stack[stack.length - 1].id;
      const prevNode = nextNodes[prevId];
      const trimmedLine = rawLine.trim();
      const schedMatch = trimmedLine.match(/^SCHEDULED:\s*<(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)>$/);
      const deadMatch = trimmedLine.match(/^DEADLINE:\s*<(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)>$/);
      const prioMatch = trimmedLine.match(/^priority::\s*(high|medium|low)$/i);
      const reminderMatch = trimmedLine.match(/^reminder::\s*(\d+)$/i);
      const durationMatch = trimmedLine.match(/^duration::\s*(.+)$/i);
      const timeLogsMatch = trimmedLine.match(/^time-logs::\s*(.+)$/i);
      const propMatch = trimmedLine.match(/^([^\s:][^:]*)::\s*(.*)$/);

      if (schedMatch) {
        nextNodes[prevId] = { ...prevNode, scheduled: schedMatch[1], updatedAt: now };
      } else if (deadMatch) {
        nextNodes[prevId] = { ...prevNode, deadline: deadMatch[1], updatedAt: now };
      } else if (prioMatch) {
        nextNodes[prevId] = {
          ...prevNode,
          priority: prioMatch[1].toLowerCase() as 'high' | 'medium' | 'low',
          updatedAt: now,
        };
      } else if (reminderMatch) {
        nextNodes[prevId] = {
          ...prevNode,
          reminderOffset: Number.parseInt(reminderMatch[1], 10),
          updatedAt: now,
        };
      } else if (durationMatch) {
        const parsedMs = parseDurationMarkdown(durationMatch[1]);
        if (parsedMs !== null) {
          nextNodes[prevId] = {
            ...prevNode,
            trackedMs: parsedMs,
            updatedAt: now,
          };
        }
      } else if (timeLogsMatch) {
        const parsedLogs = parseTimeLogsMarkdown(timeLogsMatch[1]);
        if (parsedLogs.length > 0) {
          const sumMs = parsedLogs.reduce((acc, l) => acc + Math.max(0, l.end - l.start), 0);
          nextNodes[prevId] = {
            ...prevNode,
            timeLogs: parsedLogs,
            trackedMs: prevNode.trackedMs ?? sumMs,
            updatedAt: now,
          };
        }
      } else if (propMatch) {
        const key = propMatch[1].trim();
        const rawVal = propMatch[2].trim();
        if (key && key !== 'id') {
          pendingProps.push({ nodeId: prevId, key, rawVal });
        }
      } else {
        const nextContent = `${prevNode.content}\n${trimmedLine}`;
        nextNodes[prevId] = {
          ...prevNode,
          content: nextContent,
          refs: extractPageRefs(nextContent),
          nodeRefs: extractBlockRefs(nextContent),
          tags: extractTags(nextContent),
          updatedAt: now,
        };
      }
    } else {
      // Plain paragraph line without bullet -> create a direct child of root
      const id = createId();
      const content = rawLine.trim();
      nextNodes[id] = {
        id,
        parentId: rootId,
        rootId,
        children: [],
        content,
        collapsed: false,
        refs: extractPageRefs(content),
        nodeRefs: extractBlockRefs(content),
        tags: extractTags(content),
        properties: {},
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      newDirectChildIds.push(id);
      stack.push({ depth: 0, id });
    }
  }

  let nextDb: InwardDB = db;
  if (newDirectChildIds.length > 0) {
    const existingChildren = root.children.filter((id) => {
      const n = nextNodes[id];
      return (
        n &&
        !n.deletedAt &&
        (n.content.trim() !== '' ||
          n.children.length > 0 ||
          Object.keys(n.properties || {}).length > 0)
      );
    });

    nextNodes[rootId] = {
      ...root,
      children: [...existingChildren, ...newDirectChildIds],
      updatedAt: now,
    };
    nextDb = { ...db, nodes: nextNodes };
  }

  // Apply parsed root & child properties (including favorited:: and view-query::)
  for (const { nodeId, key, rawVal } of pendingProps) {
    const lowerKey = key.toLowerCase();
    if (lowerKey === 'favorited') {
      const target = nextDb.nodes[nodeId];
      if (target) {
        nextDb = {
          ...nextDb,
          nodes: {
            ...nextDb.nodes,
            [nodeId]: {
              ...target,
              favorited: rawVal.toLowerCase() === 'true' || rawVal === '1',
            },
          },
        };
      }
      continue;
    }
    if (lowerKey === 'view-query') {
      try {
        const parsedCfg = JSON.parse(rawVal) as NodeViewConfig;
        const target = nextDb.nodes[nodeId];
        if (target && parsedCfg && parsedCfg.scope) {
          nextDb = {
            ...nextDb,
            nodes: {
              ...nextDb.nodes,
              [nodeId]: { ...target, viewConfig: parsedCfg },
            },
          };
        }
      } catch {
        // Ignore malformed view-query JSON
      }
      continue;
    }
    if (lowerKey === 'tags') {
      const tags = rawVal
        .split(/[,，]/)
        .map((s) => s.trim().replace(/^#+/, ''))
        .filter(Boolean);
      for (const t of tags) {
        nextDb = addNodeTag(nextDb, nodeId, t);
      }
      continue;
    }
    let def = findPropertyDefByName(nextDb, key);
    if (!def) {
      const created = createPropertyDef(nextDb, {
        name: key,
        type: inferPropertyTypeFromRaw(rawVal),
      });
      nextDb = created.db;
      def = created.propertyDef;
    }
    const parsedVal = parseRawPropertyValue(nextDb, def, rawVal);
    nextDb = setNodeProperty(nextDb, nodeId, def.id, parsedVal);
  }

  return nextDb;
}

/**
 * Export one or more selected child block subtrees into Logseq-compatible indented Markdown.
 */
export function exportNodesToMarkdown(
  db: InwardDB,
  nodeIds: string[],
): string {
  const normalized = normalizeSelectedBlockIds(db, nodeIds);
  if (normalized.length === 0) return '';
  const referencedIds = collectReferencedNodeIds(db);
  const lines: string[] = [];
  for (const id of normalized) {
    renderNodeLines(db, id, 0, lines, referencedIds);
  }
  return lines.join('\n').trimEnd();
}

function countUnescapedDoubleDollars(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length - 1; i++) {
    if (line[i] === '\\') {
      i++;
      continue;
    }
    if (line[i] === '$' && line[i + 1] === '$') {
      count++;
      i++;
    }
  }
  return count;
}

/**
 * Parse Markdown bullet outlines or multi-line plain text into hierarchical SerializedNodeSubtree[]
 * suitable for clipboard paste via `insertNodeSubtrees`.
 * Keeps multi-line `$$...$$` display math blocks and fenced code blocks intact inside a single node.
 */
export function parseMarkdownToSubtrees(text: string): SerializedNodeSubtree[] {
  const normalizedText = text.replace(/\r\n/g, '\n');
  const rawLines = normalizedText.split('\n');
  const nonEmptyLines = rawLines.filter((l) => l.trim().length > 0);
  if (nonEmptyLines.length === 0) return [];

  const hasBulletLines = nonEmptyLines.some((l) => /^\s*[-*+]\s+/.test(l) || /^\s*[-*+]$/.test(l));
  const roots: SerializedNodeSubtree[] = [];
  const stack: Array<{ indent: number; node: SerializedNodeSubtree }> = [];
  let inDisplayMath = false;
  let inCodeFence = false;

  for (const rawLine of rawLines) {
    // Keep lines inside an open multi-line $$...$$ math block or ``` code fence attached to current node
    if ((inDisplayMath || inCodeFence) && stack.length > 0) {
      const prev = stack[stack.length - 1].node;
      prev.content = prev.content ? `${prev.content}\n${rawLine}` : rawLine;
      if (inCodeFence && /^\s*```/.test(rawLine)) {
        inCodeFence = false;
      } else if (inDisplayMath && countUnescapedDoubleDollars(rawLine) % 2 === 1) {
        inDisplayMath = false;
      }
      continue;
    }

    if (!rawLine.trim()) continue;

    const bulletMatch = rawLine.match(/^(\s*)[-*+](?:\s(.*)|)$/);
    if (bulletMatch) {
      const indent = bulletMatch[1].replace(/\t/g, '  ').length;
      const content = bulletMatch[2] ?? '';
      const node: SerializedNodeSubtree = {
        content,
        children: [],
      };

      while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
        stack.pop();
      }
      if (stack.length > 0) {
        stack[stack.length - 1].node.children.push(node);
      } else {
        roots.push(node);
      }
      stack.push({ indent, node });
      if (/^\s*```/.test(content)) inCodeFence = !inCodeFence;
      else if (countUnescapedDoubleDollars(content) % 2 === 1) inDisplayMath = !inDisplayMath;
      continue;
    }

    if (hasBulletLines && stack.length > 0) {
      const trimmed = rawLine.trim();
      const prev = stack[stack.length - 1].node;
      const schedMatch = trimmed.match(/^SCHEDULED:\s*<(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)>$/);
      const deadMatch = trimmed.match(/^DEADLINE:\s*<(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)>$/);
      const prioMatch = trimmed.match(/^priority::\s*(high|medium|low)$/i);
      const reminderMatch = trimmed.match(/^reminder::\s*(\d+)$/i);
      const durationMatch = trimmed.match(/^duration::\s*(.+)$/i);
      const timeLogsMatch = trimmed.match(/^time-logs::\s*(.+)$/i);
      const tagsMatch = trimmed.match(/^tags::\s*(.*)$/i);
      const viewQueryMatch = trimmed.match(/^view-query::\s*(.*)$/i);
      const idOrFavMatch = trimmed.match(/^(?:id|favorited)::\s*(.*)$/i);

      if (schedMatch) {
        prev.scheduled = schedMatch[1];
      } else if (deadMatch) {
        prev.deadline = deadMatch[1];
      } else if (prioMatch) {
        prev.priority = prioMatch[1].toLowerCase() as 'high' | 'medium' | 'low';
      } else if (reminderMatch) {
        prev.reminderOffset = Number.parseInt(reminderMatch[1], 10);
      } else if (durationMatch) {
        const parsedMs = parseDurationMarkdown(durationMatch[1]);
        if (parsedMs !== null) {
          prev.trackedMs = parsedMs;
        }
      } else if (timeLogsMatch) {
        const parsedLogs = parseTimeLogsMarkdown(timeLogsMatch[1]);
        if (parsedLogs.length > 0) {
          prev.timeLogs = parsedLogs;
          if (prev.trackedMs === undefined) {
            prev.trackedMs = parsedLogs.reduce((acc, l) => acc + Math.max(0, l.end - l.start), 0);
          }
        }
      } else if (tagsMatch) {
        const parsedTags = tagsMatch[1]
          .split(/[,，]/)
          .map((s) => s.trim().replace(/^#+/, ''))
          .filter(Boolean);
        prev.tags = Array.from(new Set([...(prev.tags ?? []), ...parsedTags]));
      } else if (viewQueryMatch) {
        try {
          const parsedCfg = JSON.parse(viewQueryMatch[1].trim()) as NodeViewConfig;
          if (parsedCfg && parsedCfg.layout) {
            prev.viewConfig = parsedCfg;
          }
        } catch {
          // ignore malformed view-query
        }
      } else if (idOrFavMatch) {
        // ignore source-only metadata on paste
      } else {
        const lineIndent = rawLine.match(/^(\s*)/)?.[1].replace(/\t/g, '  ').length ?? 0;
        if (lineIndent > stack[stack.length - 1].indent) {
          prev.content = prev.content ? `${prev.content}\n${trimmed}` : trimmed;
        } else {
          const node: SerializedNodeSubtree = { content: trimmed, children: [] };
          roots.push(node);
          stack.length = 0;
          stack.push({ indent: lineIndent, node });
        }
        if (/^\s*```/.test(trimmed)) inCodeFence = !inCodeFence;
        else if (countUnescapedDoubleDollars(trimmed) % 2 === 1) inDisplayMath = !inDisplayMath;
      }
      continue;
    }

    // Plain multi-line or single-line text without bullets: preserve indentation hierarchy if present
    const leadingMatch = rawLine.match(/^(\s*)(.*)$/);
    const indent = (leadingMatch?.[1] ?? '').replace(/\t/g, '  ').length;
    const content = (leadingMatch?.[2] ?? rawLine).trim();
    const node: SerializedNodeSubtree = { content, children: [] };

    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }
    if (stack.length > 0) {
      stack[stack.length - 1].node.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push({ indent, node });
    if (/^\s*```/.test(content)) inCodeFence = !inCodeFence;
    else if (countUnescapedDoubleDollars(content) % 2 === 1) inDisplayMath = !inDisplayMath;
  }

  return roots;
}
