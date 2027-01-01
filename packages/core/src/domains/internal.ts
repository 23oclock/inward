import type { InwardDB, InwardNode } from '../types.ts';
import { extractPageRefs, extractTags } from '../parser.ts';

export function mergeStructuredTags(
  existingTags: string[],
  prevContent: string,
  nextContent: string,
): string[] {
  const prevInline = new Set(extractTags(prevContent));
  const structuredOnly = existingTags.filter((t) => !prevInline.has(t));
  const nextInline = extractTags(nextContent);
  return Array.from(new Set([...structuredOnly, ...nextInline]));
}

export function mergeRefsWithTags(content: string, tags: string[]): string[] {
  return Array.from(new Set([...extractPageRefs(content), ...tags]));
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function rewriteSubtreeRootId(
  nodes: Record<string, InwardNode>,
  nodeId: string,
  newRootId: string,
  now: number,
  seen = new Set<string>(),
): void {
  if (seen.has(nodeId)) return;
  const n = nodes[nodeId];
  if (!n) return;
  seen.add(nodeId);
  nodes[nodeId] = { ...n, rootId: newRootId, updatedAt: now };
  for (const cid of n.children) {
    rewriteSubtreeRootId(nodes, cid, newRootId, now, seen);
  }
}

export function isDescendant(
  db: InwardDB,
  ancestorId: string,
  candidateId: string,
): boolean {
  let cur = db.nodes[candidateId];
  const seen = new Set<string>();
  while (cur && cur.parentId && !seen.has(cur.parentId)) {
    if (cur.parentId === ancestorId) return true;
    seen.add(cur.parentId);
    cur = db.nodes[cur.parentId];
  }
  return false;
}

export function collectSubtreeIds(
  db: InwardDB,
  nodeId: string,
  out: string[],
  seen = new Set<string>(),
): void {
  if (seen.has(nodeId)) return;
  const n = db.nodes[nodeId];
  if (!n) return;
  seen.add(nodeId);
  out.push(nodeId);
  for (const cid of n.children) {
    collectSubtreeIds(db, cid, out, seen);
  }
}

export function collectDeletedSubtreeIds(
  db: InwardDB,
  nodeId: string,
  deletedAt: number,
  out: string[],
  seen = new Set<string>(),
): void {
  if (seen.has(nodeId)) return;
  const n = db.nodes[nodeId];
  if (!n || n.deletedAt !== deletedAt) return;
  seen.add(nodeId);
  out.push(nodeId);
  for (const cid of n.children) {
    collectDeletedSubtreeIds(db, cid, deletedAt, out, seen);
  }
}

export function isUntouchedEmptyPlaceholder(node: InwardNode | undefined): boolean {
  if (!node || node.deletedAt) return false;
  return (
    node.content === '' &&
    node.children.length === 0 &&
    node.tags.length === 0 &&
    !node.scheduled &&
    !node.deadline &&
    !node.priority &&
    !node.viewConfig &&
    Object.keys(node.properties || {}).length === 0
  );
}
