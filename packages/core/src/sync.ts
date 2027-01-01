import type {
  InwardDB,
  InwardNode,
  PropertyDef,
  SelectOption,
} from './types.ts';
import { normalizeTitle } from './parser.ts';
import { resolveCtx, type PureCtx } from './fp.ts';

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

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareStringArrays(a: readonly string[], b: readonly string[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const cmp = compareStrings(a[i], b[i]);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stableStringify(item))).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(compareStrings);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function canonicalSyncNodeSignature(node: InwardNode): string {
  const { collapsed: _collapsed, ...syncable } = node;
  return stableStringify(syncable);
}

function compareNodeVersions(a: InwardNode, b: InwardNode): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
  const aDel = Boolean(a.deletedAt);
  const bDel = Boolean(b.deletedAt);
  if (aDel !== bDel) return aDel ? 1 : -1;
  if ((a.deletedAt ?? 0) !== (b.deletedAt ?? 0)) {
    return (a.deletedAt ?? 0) - (b.deletedAt ?? 0);
  }
  const contentCmp = compareStrings(a.content, b.content);
  if (contentCmp !== 0) return contentCmp;
  const parentCmp = compareStrings(a.parentId ?? '', b.parentId ?? '');
  if (parentCmp !== 0) return parentCmp;
  const rootCmp = compareStrings(a.rootId, b.rootId);
  if (rootCmp !== 0) return rootCmp;
  const childrenCmp = compareStringArrays(a.children, b.children);
  if (childrenCmp !== 0) return childrenCmp;
  return compareStrings(canonicalSyncNodeSignature(a), canonicalSyncNodeSignature(b));
}

function getFieldTimestamp(node: InwardNode, key: string): number {
  if (node.fieldUpdatedAt) {
    const ts = node.fieldUpdatedAt[key];
    return typeof ts === 'number' ? ts : node.createdAt;
  }
  return node.updatedAt;
}

function mergeNodeWithFieldLWW(
  l: InwardNode,
  r: InwardNode,
  baseWinner: InwardNode,
): { node: InwardNode; changedLocal: boolean; changedRemote: boolean } {
  const pickWinner = (key: string): InwardNode => {
    const lTs = getFieldTimestamp(l, key);
    const rTs = getFieldTimestamp(r, key);
    if (rTs > lTs) return r;
    if (lTs > rTs) return l;
    return baseWinner;
  };

  const contentWinner = pickWinner('content');
  const scheduledWinner = pickWinner('scheduled');
  const deadlineWinner = pickWinner('deadline');
  const priorityWinner = pickWinner('priority');
  const reminderWinner = pickWinner('reminderOffset');

  // Merge custom properties key-by-key
  const propKeys = new Set<string>([
    ...Object.keys(l.properties ?? {}),
    ...Object.keys(r.properties ?? {}),
  ]);
  for (const fk of [
    ...Object.keys(l.fieldUpdatedAt ?? {}),
    ...Object.keys(r.fieldUpdatedAt ?? {}),
  ]) {
    if (fk.startsWith('properties.')) {
      propKeys.add(fk.slice('properties.'.length));
    }
  }

  const mergedProperties: InwardNode['properties'] = {};
  for (const propId of [...propKeys].sort(compareStrings)) {
    const winner = pickWinner(`properties.${propId}`);
    if (winner.properties && propId in winner.properties) {
      mergedProperties[propId] = winner.properties[propId];
    }
  }

  const mergedFieldUpdatedAt: Record<string, number> = {
    ...(l.fieldUpdatedAt ?? {}),
  };
  for (const [k, v] of Object.entries(r.fieldUpdatedAt ?? {})) {
    mergedFieldUpdatedAt[k] =
      typeof mergedFieldUpdatedAt[k] === 'number'
        ? Math.max(mergedFieldUpdatedAt[k], v)
        : v;
  }

  const candidate: InwardNode = {
    ...baseWinner,
    collapsed: l.collapsed,
    content: contentWinner.content,
    ...(contentWinner.normalizedTitle !== undefined
      ? { normalizedTitle: contentWinner.normalizedTitle }
      : {}),
    refs: contentWinner.refs,
    nodeRefs: contentWinner.nodeRefs,
    tags: contentWinner.tags,
    scheduled: scheduledWinner.scheduled,
    deadline: deadlineWinner.deadline,
    priority: priorityWinner.priority,
    reminderOffset: reminderWinner.reminderOffset,
    properties: mergedProperties,
    updatedAt: Math.max(l.updatedAt, r.updatedAt),
    fieldUpdatedAt: mergedFieldUpdatedAt,
  };

  const candSig = canonicalSyncNodeSignature(candidate);
  const changedLocal = candSig !== canonicalSyncNodeSignature(l);
  const changedRemote = candSig !== canonicalSyncNodeSignature(r);

  if (!changedLocal) {
    return { node: l, changedLocal: false, changedRemote };
  }

  return { node: candidate, changedLocal: true, changedRemote };
}

/**
 * Deterministic LWW (Last-Write-Wins) per-record merge with field-level LWW support
 * and tree child-list reconciliation.
 * Handles offline concurrent edits, concurrent sibling additions, view config/favorite updates,
 * and soft-delete tombstones uniformly across all nodes.
 */
export function mergeInwardDB(
  local: InwardDB,
  remote: InwardDB,
  ctx?: Partial<PureCtx>,
): MergeResult {
  const nextNodes: Record<string, InwardNode> = {};
  let changedLocal = false;
  let changedRemote = false;
  let mergedCount = 0;

  const isUntouchedEmpty = (n: InwardNode | undefined): boolean =>
    Boolean(
      n &&
        !n.deletedAt &&
        n.content.trim() === '' &&
        n.children.length === 0 &&
        n.tags.length === 0 &&
        !n.viewConfig &&
        Object.keys(n.properties ?? {}).length === 0,
    );

  const isUntouchedJournalInit = (n: InwardNode | undefined): boolean =>
    Boolean(n?.id?.startsWith('journal_init_') && isUntouchedEmpty(n));

  const isEmptyJournalInit = (n: InwardNode | undefined): boolean =>
    Boolean(
      n?.id?.startsWith('journal_init_') &&
        n.content.trim() === '' &&
        n.children.length === 0 &&
        n.tags.length === 0 &&
        !n.viewConfig &&
        Object.keys(n.properties ?? {}).length === 0,
    );

  const hasRealJournalInitData = (n: InwardNode | undefined): boolean =>
    Boolean(n?.id?.startsWith('journal_init_') && !isEmptyJournalInit(n));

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
      const lEmptyInit = isEmptyJournalInit(l);
      const rEmptyInit = isEmptyJournalInit(r);
      const lRealInit = hasRealJournalInitData(l);
      const rRealInit = hasRealJournalInitData(r);
      const lInit = isUntouchedJournalInit(l);
      const rInit = isUntouchedJournalInit(r);
      if (lEmptyInit && rRealInit) {
        nextNodes[id] = r.collapsed === l.collapsed ? r : { ...r, collapsed: l.collapsed };
        changedLocal = true;
        mergedCount++;
      } else if (rEmptyInit && lRealInit) {
        nextNodes[id] = l;
        changedRemote = true;
      } else if (lInit && !rInit) {
        nextNodes[id] = r.collapsed === l.collapsed ? r : { ...r, collapsed: l.collapsed };
        changedLocal = true;
        mergedCount++;
      } else if (rInit && !lInit) {
        nextNodes[id] = l;
        changedRemote = true;
      } else if (
        (l.fieldUpdatedAt || r.fieldUpdatedAt) &&
        !l.deletedAt &&
        !r.deletedAt
      ) {
        const baseWinner = compareNodeVersions(r, l) > 0 ? r : l;
        const res = mergeNodeWithFieldLWW(l, r, baseWinner);
        nextNodes[id] = res.node;
        if (res.changedLocal) {
          changedLocal = true;
          mergedCount++;
        }
        if (res.changedRemote) {
          changedRemote = true;
        }
      } else {
        const cmp = compareNodeVersions(r, l);
        if (cmp > 0) {
          nextNodes[id] = r.collapsed === l.collapsed ? r : { ...r, collapsed: l.collapsed };
          changedLocal = true;
          mergedCount++;
        } else if (cmp < 0) {
          nextNodes[id] = l;
          changedRemote = true;
        } else {
          nextNodes[id] = l;
        }
      }
    }
  }

  // Break any active parentId cycle caused by concurrent mutual moves before reconciling children.
  const activeIds = Object.keys(nextNodes)
    .filter((id) => !nextNodes[id]?.deletedAt)
    .sort(compareStrings);
  for (const startId of activeIds) {
    const chain: string[] = [];
    const indexById = new Map<string, number>();
    let curId: string | null = startId;
    while (curId) {
      const cur: InwardNode | undefined = nextNodes[curId];
      if (!cur || cur.deletedAt) break;
      const seenAt = indexById.get(curId);
      if (seenAt !== undefined) {
        const cycleIds = chain.slice(seenAt);
        const cycleSet = new Set(cycleIds);
        const breakId = [...cycleIds].sort(compareStrings)[0];
        const breakNode = nextNodes[breakId];
        const fallbackRootId = breakNode.rootId;
        const fallbackRoot = nextNodes[fallbackRootId];
        if (
          fallbackRoot &&
          !fallbackRoot.deletedAt &&
          fallbackRoot.parentId === null &&
          !cycleSet.has(fallbackRootId)
        ) {
          nextNodes[breakId] = { ...breakNode, parentId: fallbackRootId };
        } else {
          nextNodes[breakId] = { ...breakNode, parentId: null, rootId: breakId };
        }
        changedLocal = true;
        changedRemote = true;
        break;
      }
      indexById.set(curId, chain.length);
      chain.push(curId);
      curId = cur.parentId;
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
    // Append any active child nodes created/moved here on the other device, sorted deterministically
    const missing = Array.from(actualActiveKids)
      .filter((cid) => !seen.has(cid))
      .sort((a, b) => (nextNodes[a]?.createdAt ?? 0) - (nextNodes[b]?.createdAt ?? 0) || compareStrings(a, b));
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

  // Align rootId across all active descendants of each active root without bumping updatedAt.
  for (const root of Object.values(nextNodes)) {
    if (root.deletedAt || root.parentId !== null) continue;
    if (root.rootId !== root.id) {
      nextNodes[root.id] = { ...root, rootId: root.id };
      changedLocal = true;
      changedRemote = true;
    }
    const queue = [...(nextNodes[root.id]?.children ?? [])];
    const visited = new Set<string>([root.id]);
    while (queue.length > 0) {
      const cid = queue.shift()!;
      if (visited.has(cid)) continue;
      visited.add(cid);
      const child = nextNodes[cid];
      if (!child || child.deletedAt) continue;
      if (child.rootId !== root.id) {
        nextNodes[cid] = { ...child, rootId: root.id };
        changedLocal = true;
        changedRemote = true;
      }
      for (const grandChildId of child.children) {
        queue.push(grandChildId);
      }
    }
  }

  // Deduplicate active journals sharing the same journalDate (e.g. legacy random IDs created offline)
  // and prune redundant untouched journal_init_* placeholders when real content exists
  const rewriteSubtreeRootId = (nodeId: string, newRootId: string, ts: number) => {
    const stack = [nodeId];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const curId = stack.pop()!;
      if (visited.has(curId)) continue;
      visited.add(curId);
      const cur: InwardNode | undefined = nextNodes[curId];
      if (!cur) continue;
      if (cur.rootId !== newRootId) {
        nextNodes[curId] = { ...cur, rootId: newRootId, updatedAt: Math.max(cur.updatedAt, ts) };
      }
      for (const cid of cur.children) stack.push(cid);
    }
  };

  const journalsByDate = new Map<string, InwardNode[]>();
  for (const node of Object.values(nextNodes)) {
    if (!node.deletedAt && node.parentId === null && node.isJournal && node.journalDate) {
      const group = journalsByDate.get(node.journalDate) ?? [];
      group.push(node);
      journalsByDate.set(node.journalDate, group);
    }
  }

  const { now } = resolveCtx(ctx);
  for (const [dateStr, group] of journalsByDate.entries()) {
    if (group.length === 1) {
      const survivor = group[0];
      const activeKids = survivor.children.filter((cid) => nextNodes[cid] && !nextNodes[cid].deletedAt);
      const hasNonEmpty = activeKids.some((cid) => !isUntouchedEmpty(nextNodes[cid]));
      if (hasNonEmpty) {
        const redundantInits = activeKids.filter((cid) => isUntouchedJournalInit(nextNodes[cid]));
        if (redundantInits.length > 0) {
          const redundantSet = new Set(redundantInits);
          for (const cid of redundantInits) {
            const child = nextNodes[cid];
            nextNodes[cid] = {
              ...child,
              deletedAt: now,
              autoPruned: true,
              updatedAt: Math.max(child.updatedAt, now),
            };
          }
          nextNodes[survivor.id] = {
            ...survivor,
            children: activeKids.filter((cid) => !redundantSet.has(cid)),
            updatedAt: Math.max(survivor.updatedAt, now),
          };
          changedLocal = true;
          changedRemote = true;
        }
      }
      continue;
    }
    const canonicalId = `journal_${dateStr}`;
    group.sort((a, b) => {
      if (a.id === canonicalId) return -1;
      if (b.id === canonicalId) return 1;
      return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
    });

    const survivor = group[0];
    const mergedChildren = [...survivor.children];
    const seenChildIds = new Set(mergedChildren);

    for (let i = 1; i < group.length; i++) {
      const dup = group[i];
      for (const cid of dup.children) {
        const child = nextNodes[cid];
        if (!child || child.deletedAt) continue;
        if (!seenChildIds.has(cid)) {
          seenChildIds.add(cid);
          mergedChildren.push(cid);
        }
        nextNodes[cid] = {
          ...child,
          parentId: survivor.id,
          rootId: survivor.id,
          updatedAt: Math.max(child.updatedAt, now),
        };
        rewriteSubtreeRootId(cid, survivor.id, now);
      }
      nextNodes[dup.id] = {
        ...dup,
        children: [],
        deletedAt: now,
        updatedAt: Math.max(dup.updatedAt, now),
      };
    }

    // Drop redundant untouched empty placeholder children after merging duplicate journals
    const activeMerged = mergedChildren.filter((cid) => nextNodes[cid] && !nextNodes[cid].deletedAt);
    const hasNonEmpty = activeMerged.some((cid) => !isUntouchedEmpty(nextNodes[cid]));
    const cleanedChildren: string[] = [];
    let keptOneEmpty = false;
    for (const cid of activeMerged) {
      const child = nextNodes[cid];
      if (isUntouchedEmpty(child)) {
        if (!hasNonEmpty && !keptOneEmpty) {
          keptOneEmpty = true;
          cleanedChildren.push(cid);
        } else {
          nextNodes[cid] = {
            ...child,
            deletedAt: now,
            updatedAt: Math.max(child.updatedAt, now),
          };
        }
      } else {
        cleanedChildren.push(cid);
      }
    }

    nextNodes[survivor.id] = {
      ...nextNodes[survivor.id],
      children: cleanedChildren,
      updatedAt: Math.max(survivor.updatedAt, now),
    };
    changedLocal = true;
    changedRemote = true;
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
  serverTime?: number,
  ctx?: Partial<PureCtx>,
): SyncDelta {
  const resolvedServerTime = serverTime ?? resolveCtx(ctx).now;
  const nodes = Object.values(db.nodes).filter(
    (n) => since <= 0 || n.updatedAt > since || (n.deletedAt ?? 0) > since,
  );
  const propertyDefs = Object.values(db.propertyDefs ?? {}).filter(
    (p) => since <= 0 || p.createdAt > since || true, // PropertyDefs are tiny; always include so options stay in sync
  );
  return {
    since,
    serverTime: resolvedServerTime,
    nodes,
    propertyDefs,
  };
}

/**
 * Apply an incoming SyncDelta onto a local InwardDB using LWW merge semantics.
 */
export function applySyncDelta(
  local: InwardDB,
  delta: SyncDelta,
  ctx?: Partial<PureCtx>,
): MergeResult {
  const partialRemote: InwardDB = {
    version: 2,
    nodes: Object.fromEntries((delta.nodes ?? []).map((n) => [n.id, n])),
    propertyDefs: Object.fromEntries((delta.propertyDefs ?? []).map((p) => [p.id, p])),
  };
  return mergeInwardDB(local, partialRemote, ctx);
}
