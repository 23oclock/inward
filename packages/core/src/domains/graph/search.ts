import type { InwardDB, InwardNode, SearchResult } from '../../types.ts';
import { normalizeTitle } from '../../parser.ts';
import { getNodeDisplayTitle } from '../node/predicates.ts';

export function searchNodesForRef(
  db: InwardDB,
  query: string,
  excludeNodeId?: string,
  limit = 5,
): Array<{ node: InwardNode; root: InwardNode }> {
  const q = query.trim().toLowerCase();
  const matches: Array<{ node: InwardNode; root: InwardNode }> = [];
  const candidates = Object.values(db.nodes)
    .filter(
      (n) =>
        !n.deletedAt &&
        n.parentId !== null &&
        n.id !== excludeNodeId &&
        n.content.trim().length > 0,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);

  for (const node of candidates) {
    if (q && !node.content.toLowerCase().includes(q)) continue;
    const root = db.nodes[node.rootId];
    if (!root || root.deletedAt) continue;
    matches.push({ node, root });
    if (matches.length >= limit) break;
  }
  return matches;
}

export function searchAll(db: InwardDB, query: string): SearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const results: SearchResult[] = [];
  const activeNodes = Object.values(db.nodes).filter((n) => !n.deletedAt);

  for (const node of activeNodes) {
    if (node.parentId === null) {
      const norm = node.normalizedTitle ?? normalizeTitle(node.content);
      if (norm.includes(q)) {
        results.push({
          kind: 'root',
          root: node,
          node,
          snippet: getNodeDisplayTitle(node),
        });
      }
    }
  }

  for (const node of activeNodes) {
    if (node.parentId === null || !node.content.trim()) continue;
    if (node.content.toLowerCase().includes(q)) {
      const root = db.nodes[node.rootId];
      if (!root || root.deletedAt) continue;
      results.push({
        kind: 'node',
        root,
        node,
        snippet: node.content.slice(0, 120),
      });
    }
  }

  return results.slice(0, 30);
}
