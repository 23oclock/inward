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
  for (const propId of propKeys) {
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

  const sameProps = (
    a: InwardNode['properties'],
    b: InwardNode['properties'],
  ): boolean => {
    const keysA = Object.keys(a ?? {});
    const keysB = Object.keys(b ?? {});
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
  };

  const differsFrom = (target: InwardNode): boolean =>
    contentWinner.content !== target.content ||
    (scheduledWinner.scheduled ?? null) !== (target.scheduled ?? null) ||
    (deadlineWinner.deadline ?? null) !== (target.deadline ?? null) ||
    (priorityWinner.priority ?? null) !== (target.priority ?? null) ||
    (reminderWinner.reminderOffset ?? null) !== (target.reminderOffset ?? null) ||
    !sameProps(mergedProperties, target.properties ?? {}) ||
    baseWinner.parentId !== target.parentId ||
    baseWinner.rootId !== target.rootId ||
    Boolean(baseWinner.deletedAt) !== Boolean(target.deletedAt);

  const changedLocal = differsFrom(l);
  const changedRemote = differsFrom(r);

  if (!changedLocal) {
    return { node: l, changedLocal: false, changedRemote };
  }

  const node: InwardNode = {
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

  return { node, changedLocal, changedRemote };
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
        const baseWinner =
          r.updatedAt > l.updatedAt
            ? r
            : l.updatedAt > r.updatedAt
              ? l
              : r.content > l.content
                ? r
                : l;
        const res = mergeNodeWithFieldLWW(l, r, baseWinner);
        nextNodes[id] = res.node;
        if (res.changedLocal) {
          changedLocal = true;
          mergedCount++;
        }
        if (res.changedRemote) {
          changedRemote = true;
        }
      } else if (r.updatedAt > l.updatedAt) {
        nextNodes[id] = r.collapsed === l.collapsed ? r : { ...r, collapsed: l.collapsed };
        changedLocal = true;
        mergedCount++;
      } else if (l.updatedAt > r.updatedAt) {
        nextNodes[id] = l;
        changedRemote = true;
      } else {
        // Deterministic tie-breaker if timestamps match exactly, always preserving local collapsed view state
        const lDeleted = Boolean(l.deletedAt);
        const rDeleted = Boolean(r.deletedAt);
        if (rDeleted !== lDeleted) {
          // Prefer tombstone on exact timestamp tie to prevent zombie resurrection
          const winner = rDeleted ? r : l;
          nextNodes[id] =
            winner.collapsed === l.collapsed ? winner : { ...winner, collapsed: l.collapsed };
          if (rDeleted) {
            changedLocal = true;
            mergedCount++;
          } else {
            changedRemote = true;
          }
        } else if (r.content !== l.content) {
          const remoteWins = r.content > l.content;
          const winner = remoteWins ? r : l;
          nextNodes[id] =
            winner.collapsed === l.collapsed ? winner : { ...winner, collapsed: l.collapsed };
          if (remoteWins) {
            changedLocal = true;
            mergedCount++;
          } else {
            changedRemote = true;
          }
        } else {
          nextNodes[id] = l;
        }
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

  // Deduplicate active journals sharing the same journalDate (e.g. legacy random IDs created offline)
  // and prune redundant untouched journal_init_* placeholders when real content exists
  const rewriteSubtreeRootId = (nodeId: string, newRootId: string, ts: number) => {
    const stack = [nodeId];
    const visited = new Set<string>();
    while (stack.length > 0) {
      const curId = stack.pop()!;
      if (visited.has(curId)) continue;
      visited.add(curId);
      const cur = nextNodes[curId];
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
