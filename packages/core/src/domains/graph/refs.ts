import type { InwardDB, InwardNode, LinkedReferenceGroup } from '../../types.ts';
import { normalizeTitle } from '../../parser.ts';
import { getAncestors } from '../tree/outline.ts';

export function getLinkedReferences(
  db: InwardDB,
  rootId: string,
): LinkedReferenceGroup[] {
  const target = db.nodes[rootId];
  if (!target || target.deletedAt || target.parentId !== null) return [];

  const targetNorm = target.normalizedTitle ?? normalizeTitle(target.content);
  const groups = new Map<string, LinkedReferenceGroup>();

  for (const node of Object.values(db.nodes)) {
    if (node.deletedAt || node.parentId === null) continue;
    if (node.rootId === rootId) continue;
    if (!node.refs.includes(targetNorm)) continue;

    const sourceRoot = db.nodes[node.rootId];
    if (!sourceRoot || sourceRoot.deletedAt) continue;

    let group = groups.get(sourceRoot.id);
    if (!group) {
      group = { sourceRoot, items: [] };
      groups.set(sourceRoot.id, group);
    }
    const allAncestors = getAncestors(db, node.id);
    // Exclude sourceRoot itself from inline block breadcrumbs
    const blockAncestors = allAncestors.filter((a) => a.parentId !== null);
    group.items.push({
      node,
      ancestors: blockAncestors,
    });
  }

  return Array.from(groups.values()).sort(
    (a, b) => b.sourceRoot.updatedAt - a.sourceRoot.updatedAt,
  );
}

export function getNodeReferences(db: InwardDB, targetNodeId: string): InwardNode[] {
  return Object.values(db.nodes).filter(
    (n) =>
      !n.deletedAt &&
      n.id !== targetNodeId &&
      (n.nodeRefs.includes(targetNodeId) || n.content.includes(`[[${targetNodeId}]]`)),
  );
}
