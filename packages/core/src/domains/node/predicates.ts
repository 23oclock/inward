import type { InwardDB, InwardNode, NodeKind, SystemTag } from '../../types.ts';
import {
  extractBlockRefs,
  extractPageRefs,
  extractTags,
  normalizeTitle,
  parseTodoPrefix,
} from '../../parser.ts';
import { formatDateYYYYMMDD, generateRuntimeId, resolveCtx, type PureCtx } from '../../fp.ts';

export const DEFAULT_ALL_PAGES_VIEW_ID = '__all_pages__';
export const DEFAULT_TASKS_VIEW_ID = '__tasks__';

export const SYSTEM_TAG_NODE_IDS: Record<SystemTag, string> = {
  任务: DEFAULT_TASKS_VIEW_ID,
  页面: DEFAULT_ALL_PAGES_VIEW_ID,
  节点: '__tag_node__',
  日记: '__tag_journal__',
  视图: '__tag_view__',
  标签: '__tag_tag__',
};

export const SYSTEM_TAGS: SystemTag[] = [
  '任务',
  '页面',
  '节点',
  '日记',
  '视图',
  '标签',
];

export const NODE_KIND_OPTIONS: NodeKind[] = SYSTEM_TAGS;

export function getSystemTagNodeId(tag: SystemTag): string {
  return SYSTEM_TAG_NODE_IDS[tag];
}

export function isSystemTag(tag: string): tag is SystemTag {
  return (SYSTEM_TAGS as string[]).includes(tag);
}

export function createId(): string {
  return generateRuntimeId();
}

export function getTodayDateString(date = new Date()): string {
  return formatDateYYYYMMDD(date);
}

export function formatJournalDisplayTitle(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(y, m - 1, d);
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${dateStr} ${weekdays[dt.getDay()]}`;
}

export function createEmptyDB(): InwardDB {
  return {
    version: 2,
    nodes: {},
    propertyDefs: {},
  };
}

export function isRootNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && node.parentId === null);
}

export function isJournalNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && (node.isJournal || node.journalDate));
}

export function isViewNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && node.viewConfig);
}

export function isTaskNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && !node.viewConfig && parseTodoPrefix(node.content).status !== null);
}

export function isPageNode(node: InwardNode | undefined | null): boolean {
  return Boolean(node && node.parentId === null && !isJournalNode(node) && !isViewNode(node));
}

export function getNodeDisplayTitle(node: InwardNode): string {
  if (node.isJournal && node.journalDate) {
    return formatJournalDisplayTitle(node.journalDate);
  }
  return node.content;
}

export function makeChildNode(
  rootId: string,
  parentId: string,
  content = '',
  now?: number,
  id?: string,
  ctx?: Partial<PureCtx>,
): InwardNode {
  const resolved = resolveCtx(ctx);
  const ts = now ?? resolved.now;
  const nodeId = id ?? resolved.nextId();
  return {
    id: nodeId,
    parentId,
    rootId,
    children: [],
    content,
    collapsed: false,
    refs: extractPageRefs(content),
    nodeRefs: extractBlockRefs(content),
    tags: extractTags(content),
    properties: {},
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  };
}

export function findRootNodeByTitle(
  db: InwardDB,
  title: string,
): InwardNode | undefined {
  const target = normalizeTitle(title);
  return Object.values(db.nodes).find(
    (n) => !n.deletedAt && n.parentId === null && n.normalizedTitle === target,
  );
}

export function findTagNodeByName(
  db: InwardDB,
  rawName: string,
): InwardNode | undefined {
  const clean = rawName.trim().replace(/^#+/, '');
  if (!clean) return undefined;
  if (isSystemTag(clean)) {
    const sysNode = db.nodes[SYSTEM_TAG_NODE_IDS[clean]];
    if (sysNode && !sysNode.deletedAt) return sysNode;
  }
  return findRootNodeByTitle(db, clean);
}

export function isUserTagNode(
  db: InwardDB,
  node: InwardNode,
  tagUsageSet?: Set<string>,
): boolean {
  if (node.parentId !== null || isJournalNode(node)) return false;
  const norm = node.normalizedTitle ?? normalizeTitle(node.content);
  return (
    node.tags.includes('标签') ||
    Boolean(node.schemaPropertyIds && node.schemaPropertyIds.length > 0) ||
    Boolean(node.extendsTagIds && node.extendsTagIds.length > 0) ||
    (tagUsageSet
      ? tagUsageSet.has(norm)
      : Object.values(db.nodes).some(
          (other) => !other.deletedAt && other.id !== node.id && other.tags.includes(norm),
        ))
  );
}

export function isTagNode(
  db: InwardDB,
  node: InwardNode | undefined | null,
  tagUsageSet?: Set<string>,
): boolean {
  if (!node || node.deletedAt || node.parentId !== null) return false;
  if (node.systemTag) return true;
  return isUserTagNode(db, node, tagUsageSet);
}

/**
 * Return the direct parent tag nodes of a tag node for clean hierarchy display:
 * - Root `标签` itself has no parent above it (`[]`).
 * - If the tag explicitly extends one or more parent tags (`extendsTagIds`), return ONLY those direct parents
 *   (no redundant root `标签`, since root inheritance is transitive through them).
 * - Otherwise (for any built-in or user tag with no explicit parents), return `[rootTagNode]` (`标签`).
 */
export function getDirectParentTagNodes(
  db: InwardDB,
  tagNodeId: string,
): InwardNode[] {
  const node = db.nodes[tagNodeId];
  if (!isTagNode(db, node)) return [];
  const rootTagId = SYSTEM_TAG_NODE_IDS['标签'];
  if (tagNodeId === rootTagId) return [];

  const explicitParents = (node!.extendsTagIds ?? [])
    .filter((pid) => pid !== rootTagId)
    .map((pid) => db.nodes[pid])
    .filter((p): p is InwardNode => Boolean(p && !p.deletedAt && p.parentId === null));

  if (explicitParents.length > 0) {
    return explicitParents;
  }

  const rootTag = db.nodes[rootTagId];
  return rootTag && !rootTag.deletedAt ? [rootTag] : [];
}

export function getNodeKinds(
  db: InwardDB,
  node: InwardNode,
  tagUsageSet?: Set<string>,
): SystemTag[] {
  const kinds: SystemTag[] = [];
  // Canonical built-in system tags are themselves tags carrying the `标签` (Tag) meta-tag
  if (node.systemTag) {
    kinds.push('标签');
    if (node.viewConfig) {
      kinds.push('视图');
    }
    return kinds;
  }
  if (node.viewConfig) {
    kinds.push('视图');
    if (isUserTagNode(db, node, tagUsageSet)) {
      kinds.push('标签');
    }
    return kinds;
  }
  if (isJournalNode(node)) {
    kinds.push('日记');
    return kinds;
  }
  if (parseTodoPrefix(node.content).status !== null) {
    kinds.push('任务');
  }
  if (node.parentId === null) {
    kinds.push('页面');
    if (isUserTagNode(db, node, tagUsageSet)) {
      kinds.push('标签');
    }
  } else {
    kinds.push('节点');
  }
  return kinds;
}
