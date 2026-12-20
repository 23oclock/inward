import type {
  InwardDB,
  InwardNode,
  PropertyDef,
  SelectOption,
} from './types.ts';
import { normalizeTitle } from './parser.ts';

export interface SyncDelta {
  since: number;
  serverTime: number;
  nodes: InwardNode[];
  propertyDefs: PropertyDef[];
}

export interface MergeResult {
  db: InwardDB;
  changedLocal: boolean;
  changedRemote: boolean;
  mergedCount: number;
}

function mergeSelectOptions(
  localOpts: SelectOption[] | undefined,
  remoteOpts: SelectOption[] | undefined,
): SelectOption[] | undefined {
  if (!localOpts && !remoteOpts) return undefined;
  const merged: SelectOption[] = [];
  const seenLabels = new Set<string>();
  const seenIds = new Set<string>();

  for (const list of [localOpts ?? [], remoteOpts ?? []]) {
    for (const opt of list) {
      const normLabel = normalizeTitle(opt.label);
      if (seenIds.has(opt.id) || seenLabels.has(normLabel)) continue;
      seenIds.add(opt.id);
      seenLabels.add(normLabel);
      merged.push(opt);
    }
  }
  return merged;
}

function mergePropertyDefs(
  localDefs: Record<string, PropertyDef>,
  remoteDefs: Record<string, PropertyDef>,
): { defs: Record<string, PropertyDef>; changedLocal: boolean; changedRemote: boolean } {
  const defs: Record<string, PropertyDef> = {};
  let changedLocal = false;
  let changedRemote = false;

  const allIds = new Set([...Object.keys(localDefs), ...Object.keys(remoteDefs)]);
  for (const id of allIds) {
    const l = localDefs[id];
    const r = remoteDefs[id];
    if (l && !r) {
      defs[id] = l;
      changedRemote = true;
    } else if (!l && r) {
      defs[id] = r;
      changedLocal = true;
    } else if (l && r) {
      const mergedOptions = mergeSelectOptions(l.options, r.options);
      const winner = r.createdAt > l.createdAt ? r : l;
      const combined: PropertyDef = {
        ...winner,
        ...(mergedOptions ? { options: mergedOptions } : {}),
      };
      defs[id] = combined;
      if (JSON.stringify(combined) !== JSON.stringify(l)) changedLocal = true;
      if (JSON.stringify(combined) !== JSON.stringify(r)) changedRemote = true;
    }
  }

  return { defs, changedLocal, changedRemote };
}

/**
 * Deterministic LWW (Last-Write-Wins) per-record merge with tree child-list reconciliation.
 * Handles offline concurrent edits, concurrent sibling additions, view config/favorite updates,
 * and soft-delete tombstones uniformly across all nodes.
 */
export function mergeInwardDB(local: InwardDB, remote: InwardDB): MergeResult {
  const nextNodes: Record<string, InwardNode> = {};
  let changedLocal = false;
  let changedRemote = false;
  let mergedCount = 0;

  const allNodeIds = new Set([
    ...Object.keys(local.nodes),
    ...Object.keys(remote.nodes),
  ]);

  for (const id of allNodeIds) {
    const l = local.nodes[id];
    const r = remote.nodes[id];
    if (l && !r) {
      nextNodes[id] = l;
      changedRemote = true;
    } else if (!l && r) {
      nextNodes[id] = r;
      changedLocal = true;
      mergedCount++;
    } else if (l && r) {
      if (r.updatedAt > l.updatedAt) {
        nextNodes[id] = r;
        changedLocal = true;
        mergedCount++;
      } else if (l.updatedAt > r.updatedAt) {
        nextNodes[id] = l;
        changedRemote = true;
      } else {
        // Deterministic tie-breaker if timestamps match exactly
        const lDeleted = Boolean(l.deletedAt);
        const rDeleted = Boolean(r.deletedAt);
        if (rDeleted !== lDeleted) {
          // Prefer tombstone on exact timestamp tie to prevent zombie resurrection
          nextNodes[id] = rDeleted ? r : l;
        } else {
          nextNodes[id] = r.content >= l.content ? r : l;
        }
        if (nextNodes[id] !== l) {
          changedLocal = true;
          mergedCount++;
        }
        if (nextNodes[id] !== r) changedRemote = true;
      }
    }
  }

  // Reconcile parent.children lists so concurrently added child nodes from both devices are preserved
  // and deleted/reparented child IDs are cleanly removed from stale parent lists.
  const activeChildrenByParent = new Map<string, string[]>();
  for (const node of Object.values(nextNodes)) {
    if (node.deletedAt || !node.parentId) continue;
    let list = activeChildrenByParent.get(node.parentId);
    if (!list) {
      list = [];
      activeChildrenByParent.set(node.parentId, list);
    }
    list.push(node.id);
  }

  for (const [id, node] of Object.entries(nextNodes)) {
    if (node.deletedAt) continue;
    const actualActiveKids = new Set(activeChildrenByParent.get(id) ?? []);

    // Preserve winning parent's existing order first, keeping only active children still pointing here
    const reconciled: string[] = [];
    const seen = new Set<string>();
    for (const cid of node.children) {
      if (actualActiveKids.has(cid) && !seen.has(cid)) {
        seen.add(cid);
        reconciled.push(cid);
      }
    }
    // Append any active child nodes created/moved here on the other device, sorted by createdAt
    const missing = Array.from(actualActiveKids)
      .filter((cid) => !seen.has(cid))
      .sort((a, b) => (nextNodes[a]?.createdAt ?? 0) - (nextNodes[b]?.createdAt ?? 0));
    reconciled.push(...missing);

    if (
      reconciled.length !== node.children.length ||
      reconciled.some((cid, idx) => cid !== node.children[idx])
    ) {
      nextNodes[id] = { ...node, children: reconciled };
      changedLocal = true;
      changedRemote = true;
    }
  }

  const propRes = mergePropertyDefs(local.propertyDefs ?? {}, remote.propertyDefs ?? {});

  return {
    db: {
      version: 2,
      nodes: nextNodes,
      propertyDefs: propRes.defs,
    },
    changedLocal: changedLocal || propRes.changedLocal,
    changedRemote: changedRemote || propRes.changedRemote,
    mergedCount,
  };
}

/**
 * Extract all records created/updated/deleted strictly after `since` (or all records when since === 0).
 */
export function computeDeltaSince(
  db: InwardDB,
  since: number,
  serverTime = Date.now(),
): SyncDelta {
  const nodes = Object.values(db.nodes).filter(
    (n) => since <= 0 || n.updatedAt > since || (n.deletedAt ?? 0) > since,
  );
  const propertyDefs = Object.values(db.propertyDefs ?? {}).filter(
    (p) => since <= 0 || p.createdAt > since || true, // PropertyDefs are tiny; always include so options stay in sync
  );
  return {
    since,
    serverTime,
    nodes,
    propertyDefs,
  };
}

/**
 * Apply an incoming SyncDelta onto a local InwardDB using LWW merge semantics.
 */
export function applySyncDelta(local: InwardDB, delta: SyncDelta): MergeResult {
  const partialRemote: InwardDB = {
    version: 2,
    nodes: Object.fromEntries((delta.nodes ?? []).map((n) => [n.id, n])),
    propertyDefs: Object.fromEntries((delta.propertyDefs ?? []).map((p) => [p.id, p])),
  };
  return mergeInwardDB(local, partialRemote);
}
