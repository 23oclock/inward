import {
  formatDateYYYYMMDD,
  resolveCtx,
  type InwardDB,
  type InwardNode,
  type LocalSyncState,
  type OpResult,
  type OutboxEntry,
  type PropertyDef,
  type PureCtx,
  type StorageAdapter,
  type StorageChanges,
} from '@inward/core';
import type { HybridLogicalClock } from './hlc.ts';
import type { DerivedIndexes } from './indexes.ts';
import type { TypedEventBus } from './eventBus.ts';
import type {
  KernelEvents,
  NodePatch,
  OutboxAckResult,
  OutboxBatch,
  PropertyDefPatch,
  TxOptions,
  TxRecord,
  TxSource,
  UndoResult,
  Unsubscribe,
} from './types.ts';

const MAX_HISTORY = 60;
const TYPING_COALESCE_MS = 1000;

export interface TxEngineOptions {
  initialDb: InwardDB;
  hlc: HybridLogicalClock;
  indexes: DerivedIndexes;
  events: TypedEventBus<KernelEvents>;
  storage: StorageAdapter;
  syncState?: LocalSyncState;
  hasPersistedInitial?: boolean;
  persistDebounceMs?: number;
  syncDebounceMs?: number;
  onSyncTrigger?: () => Promise<void>;
  clock?: () => number;
  verifyDiff?: boolean;
}

function isCollapseOnlyPatch(
  before: InwardNode | undefined,
  after: InwardNode | undefined,
): boolean {
  if (!before || !after) return false;
  if (before.updatedAt !== after.updatedAt || before.collapsed === after.collapsed) {
    return false;
  }
  const bRec = before as unknown as Record<string, unknown>;
  const aRec = after as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(bRec), ...Object.keys(aRec)]);
  for (const k of keys) {
    if (k === 'collapsed') continue;
    if (bRec[k] !== aRec[k]) return false;
  }
  return true;
}

function diffNodes(
  prevNodes: Record<string, InwardNode>,
  nextNodes: Record<string, InwardNode>,
): NodePatch[] {
  if (prevNodes === nextNodes) return [];
  const patches: NodePatch[] = [];

  for (const id of Object.keys(prevNodes)) {
    const before = prevNodes[id];
    const after = nextNodes[id];
    if (before !== after) {
      patches.push({ nodeId: id, before, after });
    }
  }

  for (const id of Object.keys(nextNodes)) {
    if (!(id in prevNodes)) {
      patches.push({ nodeId: id, before: undefined, after: nextNodes[id] });
    }
  }

  return patches;
}

function diffNodesSubset(
  prevNodes: Record<string, InwardNode>,
  nextNodes: Record<string, InwardNode>,
  candidateIds: readonly string[],
): NodePatch[] {
  if (prevNodes === nextNodes) return [];
  const patches: NodePatch[] = [];
  const seen = new Set<string>();
  for (const id of candidateIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const before = prevNodes[id];
    const after = nextNodes[id];
    if (before !== after) {
      patches.push({ nodeId: id, before, after });
    }
  }
  return patches;
}

function assertDiffMatchesFull(
  subset: NodePatch[],
  full: NodePatch[],
  label: string,
): void {
  if (subset.length !== full.length) {
    throw new Error(
      `Diff scope mismatch in "${label}": subset=${subset.length}, full=${full.length}`,
    );
  }
  const byId = new Map(subset.map((p) => [p.nodeId, p]));
  for (const fp of full) {
    const sp = byId.get(fp.nodeId);
    if (!sp || sp.before !== fp.before || sp.after !== fp.after) {
      throw new Error(`Diff scope mismatch in "${label}" for node ${fp.nodeId}`);
    }
  }
}

function diffPropertyDefs(
  prevDefs: Record<string, PropertyDef>,
  nextDefs: Record<string, PropertyDef>,
): PropertyDefPatch[] {
  if (prevDefs === nextDefs) return [];
  const patches: PropertyDefPatch[] = [];

  for (const id of Object.keys(prevDefs)) {
    const before = prevDefs[id];
    const after = nextDefs[id];
    if (before !== after) {
      patches.push({ id, before, after });
    }
  }

  for (const id of Object.keys(nextDefs)) {
    if (!(id in prevDefs)) {
      patches.push({ id, before: undefined, after: nextDefs[id] });
    }
  }

  return patches;
}

function mergeNodePatches(existing: NodePatch[], incoming: NodePatch[]): NodePatch[] {
  const byId = new Map<string, NodePatch>();
  for (const p of existing) {
    byId.set(p.nodeId, { ...p });
  }
  for (const p of incoming) {
    const prev = byId.get(p.nodeId);
    if (prev) {
      prev.after = p.after;
    } else {
      byId.set(p.nodeId, { ...p });
    }
  }
  return Array.from(byId.values());
}

function mergePropertyDefPatches(
  existing: PropertyDefPatch[],
  incoming: PropertyDefPatch[],
): PropertyDefPatch[] {
  const byId = new Map<string, PropertyDefPatch>();
  for (const p of existing) {
    byId.set(p.id, { ...p });
  }
  for (const p of incoming) {
    const prev = byId.get(p.id);
    if (prev) {
      prev.after = p.after;
    } else {
      byId.set(p.id, { ...p });
    }
  }
  return Array.from(byId.values());
}

function isOpResult(val: InwardDB | OpResult): val is OpResult {
  return (
    typeof val === 'object' &&
    val !== null &&
    'ok' in val &&
    typeof (val as { ok?: unknown }).ok === 'boolean'
  );
}

/**
 * Patch-based transaction engine with HLC timestamps, reverse-patch undo/redo
 * (P-05), precision per-node subscriptions (P-15), and debounced persistence/sync.
 */
export class TxEngine {
  private db: InwardDB;
  private readonly hlc: HybridLogicalClock;
  private readonly indexes: DerivedIndexes;
  private readonly events: TypedEventBus<KernelEvents>;
  private readonly storage: StorageAdapter;
  private readonly persistDebounceMs: number;
  private readonly syncDebounceMs: number;
  private readonly onSyncTrigger?: () => Promise<void>;
  private readonly clock: () => number;
  private readonly verifyDiff: boolean;

  private readonly past: TxRecord[] = [];
  private readonly future: TxRecord[] = [];
  private readonly dbListeners = new Set<(db: InwardDB, tx: TxRecord | null) => void>();
  private readonly nodeListeners = new Map<
    string,
    Set<(node: InwardNode | undefined) => void>
  >();

  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private editVersion = 0;
  private committedVersion = 0;
  private writing: Promise<void> | null = null;
  private disposed = false;
  private txCounter = 0;
  private syncState: LocalSyncState;
  private hasPersistedOnce: boolean;
  private readonly pendingNodePatches = new Map<
    string,
    { before: InwardNode | undefined; after: InwardNode | undefined; version: number }
  >();
  private readonly pendingDefPatches = new Map<
    string,
    { before: PropertyDef | undefined; after: PropertyDef | undefined; version: number }
  >();

  constructor(options: TxEngineOptions) {
    this.db = options.initialDb;
    this.hlc = options.hlc;
    this.indexes = options.indexes;
    this.events = options.events;
    this.storage = options.storage;
    this.persistDebounceMs = options.persistDebounceMs ?? 800;
    this.syncDebounceMs = options.syncDebounceMs ?? 3000;
    this.onSyncTrigger = options.onSyncTrigger;
    this.clock = options.clock ?? (() => Date.now());
    this.verifyDiff = Boolean(options.verifyDiff);
    this.hasPersistedOnce = Boolean(options.hasPersistedInitial);
    const initSync = options.syncState;
    this.syncState = initSync
      ? {
          localVersion: initSync.localVersion,
          outbox: { ...initSync.outbox },
          cursors: { ...initSync.cursors },
          ...(initSync.outboxAcks ? { outboxAcks: { ...initSync.outboxAcks } } : {}),
        }
      : { localVersion: 0, outbox: {}, cursors: {} };
  }

  getDB(): InwardDB {
    return this.db;
  }

  getNode(id: string): InwardNode | undefined {
    return this.db.nodes[id];
  }

  subscribe(listener: (db: InwardDB, tx: TxRecord | null) => void): Unsubscribe {
    this.dbListeners.add(listener);
    return () => {
      this.dbListeners.delete(listener);
    };
  }

  subscribeNode(
    nodeId: string,
    listener: (node: InwardNode | undefined) => void,
  ): Unsubscribe {
    let set = this.nodeListeners.get(nodeId);
    if (!set) {
      set = new Set();
      this.nodeListeners.set(nodeId, set);
    }
    set.add(listener);
    return () => {
      const current = this.nodeListeners.get(nodeId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.nodeListeners.delete(nodeId);
      }
    };
  }

  createPureCtx(ts = this.hlc.tick()): PureCtx {
    return resolveCtx({
      now: ts,
      today: formatDateYYYYMMDD(new Date(this.clock())),
    });
  }

  tx(
    label: string,
    fn: (db: InwardDB, ctx: PureCtx) => InwardDB | OpResult,
    options?: TxOptions,
  ): OpResult {
    const ts = this.hlc.tick();
    const ctx = this.createPureCtx(ts);
    const rawResult = fn(this.db, ctx);

    let nextDb: InwardDB;
    if (isOpResult(rawResult)) {
      if (!rawResult.ok) {
        return rawResult;
      }
      nextDb = rawResult.db;
    } else {
      nextDb = rawResult;
    }

    if (nextDb === this.db) {
      return { ok: true, db: this.db };
    }

    const candidateIds =
      typeof options?.affectedNodeIds === 'function'
        ? options.affectedNodeIds(this.db, nextDb)
        : options?.affectedNodeIds;
    const patches = candidateIds
      ? diffNodesSubset(this.db.nodes, nextDb.nodes, candidateIds)
      : diffNodes(this.db.nodes, nextDb.nodes);
    if (candidateIds && this.verifyDiff) {
      assertDiffMatchesFull(patches, diffNodes(this.db.nodes, nextDb.nodes), label);
    }
    const propertyDefPatches = diffPropertyDefs(
      this.db.propertyDefs,
      nextDb.propertyDefs,
    );

    this.db = nextDb;

    if (patches.length === 0 && propertyDefPatches.length === 0) {
      return { ok: true, db: this.db };
    }

    const source: TxSource = options?.source ?? 'user';
    const record: TxRecord = {
      id: `tx_${++this.txCounter}_${ts}`,
      label,
      source,
      pluginId: options?.pluginId,
      batchId: options?.batchId,
      timestamp: ts,
      patches,
      propertyDefPatches,
      meta: options?.meta,
    };

    const shouldRecord = options?.recordHistory ?? source !== 'sync';
    const shouldTriggerSync = options?.triggerSync ?? source !== 'sync';
    const queuedSync =
      source !== 'sync' && shouldTriggerSync ? this.queueSyncChanges(record) : false;
    if (shouldRecord) {
      this.future.length = 0;
      this.pushToPast(record);
    }

    this.commitEffects(record, shouldTriggerSync && queuedSync);
    return { ok: true, db: this.db };
  }

  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  undo(): UndoResult {
    const record = this.past.pop();
    if (!record) {
      return { applied: false, conflicts: [] };
    }

    const ts = this.hlc.tick();
    const nextNodes = { ...this.db.nodes };
    const nextDefs = { ...this.db.propertyDefs };
    const conflicts: string[] = [];
    const appliedPatches: NodePatch[] = [];
    const redoPatches: NodePatch[] = [];
    const appliedPropPatches: PropertyDefPatch[] = [];
    const redoPropPatches: PropertyDefPatch[] = [];

    for (const patch of record.patches) {
      const current = this.db.nodes[patch.nodeId];
      if (current !== patch.after) {
        conflicts.push(patch.nodeId);
        continue;
      }

      if (patch.before === undefined) {
        delete nextNodes[patch.nodeId];
        appliedPatches.push({
          nodeId: patch.nodeId,
          before: current,
          after: undefined,
        });
        if (patch.after !== undefined) {
          redoPatches.push({
            nodeId: patch.nodeId,
            before: undefined,
            after: patch.after,
          });
        }
      } else {
        const restored: InwardNode = {
          ...patch.before,
          updatedAt: ts,
        };
        nextNodes[patch.nodeId] = restored;
        appliedPatches.push({
          nodeId: patch.nodeId,
          before: current,
          after: restored,
        });
        redoPatches.push({
          nodeId: patch.nodeId,
          before: restored,
          after: patch.after,
        });
      }
    }

    for (const pp of record.propertyDefPatches) {
      const current = this.db.propertyDefs[pp.id];
      if (current !== pp.after) continue;
      if (pp.before === undefined) {
        delete nextDefs[pp.id];
      } else {
        nextDefs[pp.id] = pp.before;
      }
      appliedPropPatches.push({ id: pp.id, before: current, after: pp.before });
      redoPropPatches.push({ id: pp.id, before: pp.before, after: pp.after });
    }

    if (appliedPatches.length === 0 && appliedPropPatches.length === 0) {
      return {
        applied: false,
        conflicts,
        meta: record.meta?.before,
      };
    }

    this.db = {
      ...this.db,
      nodes: nextNodes,
      propertyDefs: nextDefs,
    };

    const undoTx: TxRecord = {
      id: `tx_${++this.txCounter}_${ts}`,
      label: `undo:${record.label}`,
      source: 'user',
      timestamp: ts,
      patches: appliedPatches,
      propertyDefPatches: appliedPropPatches,
      meta: record.meta,
    };

    if (redoPatches.length > 0 || redoPropPatches.length > 0) {
      this.future.push({
        id: record.id,
        label: record.label,
        source: record.source,
        pluginId: record.pluginId,
        batchId: record.batchId,
        timestamp: ts,
        patches: redoPatches,
        propertyDefPatches: redoPropPatches,
        meta: record.meta,
      });
    }

    const queuedSync = this.queueSyncChanges(undoTx);
    this.commitEffects(undoTx, queuedSync, false);
    this.events.emit('tx:undone', { tx: undoTx, conflicts });

    return {
      applied: true,
      tx: undoTx,
      conflicts,
      meta: record.meta?.before,
    };
  }

  redo(): UndoResult {
    const record = this.future.pop();
    if (!record) {
      return { applied: false, conflicts: [] };
    }

    const ts = this.hlc.tick();
    const nextNodes = { ...this.db.nodes };
    const nextDefs = { ...this.db.propertyDefs };
    const conflicts: string[] = [];
    const appliedPatches: NodePatch[] = [];
    const undoPatches: NodePatch[] = [];
    const appliedPropPatches: PropertyDefPatch[] = [];
    const undoPropPatches: PropertyDefPatch[] = [];

    for (const patch of record.patches) {
      const current = this.db.nodes[patch.nodeId];
      if (current !== patch.before) {
        conflicts.push(patch.nodeId);
        continue;
      }

      if (patch.after === undefined) {
        delete nextNodes[patch.nodeId];
        appliedPatches.push({
          nodeId: patch.nodeId,
          before: current,
          after: undefined,
        });
        undoPatches.push({
          nodeId: patch.nodeId,
          before: undefined,
          after: undefined,
        });
      } else {
        const reapplied: InwardNode = {
          ...patch.after,
          updatedAt: ts,
        };
        nextNodes[patch.nodeId] = reapplied;
        appliedPatches.push({
          nodeId: patch.nodeId,
          before: current,
          after: reapplied,
        });
        undoPatches.push({
          nodeId: patch.nodeId,
          before: patch.before,
          after: reapplied,
        });
      }
    }

    for (const pp of record.propertyDefPatches) {
      const current = this.db.propertyDefs[pp.id];
      if (current !== pp.before) continue;
      if (pp.after === undefined) {
        delete nextDefs[pp.id];
      } else {
        nextDefs[pp.id] = pp.after;
      }
      appliedPropPatches.push({ id: pp.id, before: current, after: pp.after });
      undoPropPatches.push({ id: pp.id, before: pp.before, after: pp.after });
    }

    if (appliedPatches.length === 0 && appliedPropPatches.length === 0) {
      return {
        applied: false,
        conflicts,
        meta: record.meta?.after,
      };
    }

    this.db = {
      ...this.db,
      nodes: nextNodes,
      propertyDefs: nextDefs,
    };

    const redoTx: TxRecord = {
      id: `tx_${++this.txCounter}_${ts}`,
      label: `redo:${record.label}`,
      source: 'user',
      timestamp: ts,
      patches: appliedPatches,
      propertyDefPatches: appliedPropPatches,
      meta: record.meta,
    };

    this.past.push({
      id: record.id,
      label: record.label,
      source: record.source,
      pluginId: record.pluginId,
      batchId: record.batchId,
      timestamp: ts,
      patches: undoPatches,
      propertyDefPatches: undoPropPatches,
      meta: record.meta,
    });
    if (this.past.length > MAX_HISTORY) {
      this.past.shift();
    }

    const queuedSync = this.queueSyncChanges(redoTx);
    this.commitEffects(redoTx, queuedSync, false);
    this.events.emit('tx:redone', { tx: redoTx, conflicts });

    return {
      applied: true,
      tx: redoTx,
      conflicts,
      meta: record.meta?.after,
    };
  }

  getSyncState(): LocalSyncState {
    return {
      localVersion: this.syncState.localVersion,
      outbox: { ...this.syncState.outbox },
      cursors: { ...this.syncState.cursors },
      ...(this.syncState.outboxAcks ? { outboxAcks: { ...this.syncState.outboxAcks } } : {}),
    };
  }

  setSyncState(state: LocalSyncState): void {
    this.syncState = {
      localVersion: state.localVersion,
      outbox: { ...state.outbox },
      cursors: { ...state.cursors },
      ...(state.outboxAcks ? { outboxAcks: { ...state.outboxAcks } } : {}),
    };
    this.schedulePersist();
  }

  restoreSyncState(state: LocalSyncState): void {
    this.syncState = {
      localVersion: state.localVersion,
      outbox: { ...state.outbox },
      cursors: { ...state.cursors },
      ...(state.outboxAcks ? { outboxAcks: { ...state.outboxAcks } } : {}),
    };
  }

  takeOutboxBatch(): OutboxBatch {
    const keys = Object.keys(this.syncState.outbox).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const versions: Record<string, number> = {};
    const entries: OutboxEntry[] = [];
    const nodes: InwardNode[] = [];
    const propertyDefs: PropertyDef[] = [];

    for (const key of keys) {
      const entry = this.syncState.outbox[key];
      if (!entry) continue;
      versions[key] = entry.version;
      entries.push(entry);
      if (entry.kind === 'node') {
        nodes.push(entry.value as InwardNode);
      } else {
        propertyDefs.push(entry.value as PropertyDef);
      }
    }

    return {
      localVersion: this.syncState.localVersion,
      versions,
      entries,
      delta: {
        since: 0,
        serverTime: this.hlc.now(),
        nodes,
        propertyDefs,
      },
    };
  }

  ackOutbox(sentVersions: Record<string, number>): OutboxAckResult {
    const nextOutbox = { ...this.syncState.outbox };
    const acknowledged: string[] = [];
    const retained: string[] = [];

    for (const [key, sentVersion] of Object.entries(sentVersions)) {
      const current = nextOutbox[key];
      if (!current) continue;
      if (current.version <= sentVersion) {
        delete nextOutbox[key];
        acknowledged.push(key);
      } else {
        retained.push(key);
      }
    }

    if (acknowledged.length > 0) {
      this.syncState = { ...this.syncState, outbox: nextOutbox };
      this.schedulePersist();
    }

    return { acknowledged, retained };
  }

  private queueSyncChanges(tx: TxRecord): boolean {
    const nextVersion = this.syncState.localVersion + 1;
    const nextOutbox = { ...this.syncState.outbox };
    let mutated = false;

    for (const patch of tx.patches) {
      if (isCollapseOnlyPatch(patch.before, patch.after)) continue;
      if (patch.after !== undefined) {
        nextOutbox[`node:${patch.nodeId}`] = {
          version: nextVersion,
          kind: 'node',
          id: patch.nodeId,
          value: patch.after,
        };
        mutated = true;
      } else if (patch.before !== undefined) {
        const tombstone: InwardNode = patch.before.deletedAt
          ? {
              ...patch.before,
              updatedAt: Math.max(patch.before.updatedAt, tx.timestamp),
            }
          : {
              ...patch.before,
              deletedAt: tx.timestamp,
              autoPruned: true,
              updatedAt: Math.max(patch.before.updatedAt, tx.timestamp),
            };
        nextOutbox[`node:${patch.nodeId}`] = {
          version: nextVersion,
          kind: 'node',
          id: patch.nodeId,
          value: tombstone,
        };
        mutated = true;
      }
    }

    for (const pp of tx.propertyDefPatches) {
      const key = `propertyDef:${pp.id}`;
      if (pp.after !== undefined) {
        nextOutbox[key] = {
          version: nextVersion,
          kind: 'propertyDef',
          id: pp.id,
          value: pp.after,
        };
        mutated = true;
      } else if (key in nextOutbox) {
        delete nextOutbox[key];
        mutated = true;
      }
    }

    if (mutated) {
      this.syncState = {
        ...this.syncState,
        localVersion: nextVersion,
        outbox: nextOutbox,
      };
    }
    return mutated;
  }

  async flushPersist(): Promise<void> {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    // Wait for this caller's target. Later edits can share the next snapshot.
    const target = this.editVersion;
    while (this.committedVersion < target) {
      if (!this.writing) {
        const version = this.editVersion;
        let changes: StorageChanges | undefined;
        if (this.hasPersistedOnce) {
          const nodeIds: string[] = [];
          for (const [id, entry] of this.pendingNodePatches.entries()) {
            if (entry.version <= version) nodeIds.push(id);
          }
          const propertyDefIds: string[] = [];
          for (const [id, entry] of this.pendingDefPatches.entries()) {
            if (entry.version <= version) propertyDefIds.push(id);
          }
          changes = { nodeIds, propertyDefIds };
        }
        this.writing = this.writeSnapshot(this.db, version, this.syncState, changes);
      }
      await this.writing;
    }
  }

  private async writeSnapshot(
    snapshot: InwardDB,
    version: number,
    syncState: LocalSyncState,
    changes?: StorageChanges,
  ): Promise<void> {
    // Install the shared promise before invoking even a synchronous adapter.
    await Promise.resolve();
    try {
      await this.storage.save(snapshot, syncState, changes);
    } catch (error) {
      this.writing = null;
      this.events.emit('persist:error', { error });
      throw error;
    }
    this.hasPersistedOnce = true;
    for (const [id, entry] of this.pendingNodePatches.entries()) {
      if (entry.version <= version) this.pendingNodePatches.delete(id);
    }
    for (const [id, entry] of this.pendingDefPatches.entries()) {
      if (entry.version <= version) this.pendingDefPatches.delete(id);
    }
    this.committedVersion = version;
    this.writing = null;
    this.events.emit('persist:saved', { version });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.syncTimer !== null) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    // Stop timers but include edits made while closing. A failed close remains retryable.
    try {
      do {
        await this.flushPersist();
      } while (this.committedVersion < this.editVersion);
    } catch (error) {
      this.disposed = false;
      throw error;
    }
    this.dbListeners.clear();
    this.nodeListeners.clear();
  }

  private pushToPast(record: TxRecord): void {
    const prev = this.past[this.past.length - 1];
    if (prev && this.shouldCoalesce(prev, record)) {
      prev.patches = mergeNodePatches(prev.patches, record.patches);
      prev.propertyDefPatches = mergePropertyDefPatches(
        prev.propertyDefPatches,
        record.propertyDefPatches,
      );
      prev.timestamp = record.timestamp;
      if (record.meta?.after !== undefined) {
        prev.meta = {
          before: prev.meta?.before,
          after: record.meta.after,
        };
      }
      return;
    }

    this.past.push(record);
    if (this.past.length > MAX_HISTORY) {
      this.past.shift();
    }
  }

  private shouldCoalesce(prev: TxRecord, next: TxRecord): boolean {
    if (next.batchId !== undefined && prev.batchId === next.batchId) {
      return true;
    }
    if (
      prev.source === 'user' &&
      next.source === 'user' &&
      prev.label === next.label &&
      prev.patches.length === 1 &&
      next.patches.length === 1 &&
      prev.patches[0].nodeId === next.patches[0].nodeId &&
      prev.patches[0].before !== undefined &&
      prev.patches[0].after !== undefined &&
      next.patches[0].before !== undefined &&
      next.patches[0].after !== undefined &&
      next.timestamp - prev.timestamp <= TYPING_COALESCE_MS
    ) {
      return true;
    }
    return false;
  }

  private commitEffects(
    tx: TxRecord,
    triggerSync: boolean,
    emitApplied = true,
  ): void {
    this.indexes.applyPatches(tx.patches, this.db);
    this.schedulePersist(tx);

    for (const patch of tx.patches) {
      const listeners = this.nodeListeners.get(patch.nodeId);
      if (!listeners || listeners.size === 0) continue;
      for (const listener of Array.from(listeners)) {
        listener(patch.after);
      }
    }

    for (const listener of Array.from(this.dbListeners)) {
      listener(this.db, tx);
    }

    if (emitApplied) {
      this.events.emit('tx:applied', { tx });
    }

    if (triggerSync && this.onSyncTrigger) {
      this.scheduleSync();
    }
  }

  private schedulePersist(tx?: TxRecord): void {
    this.editVersion++;
    if (tx) {
      for (const patch of tx.patches) {
        const prev = this.pendingNodePatches.get(patch.nodeId);
        if (prev) {
          prev.after = patch.after;
          prev.version = this.editVersion;
        } else {
          this.pendingNodePatches.set(patch.nodeId, {
            before: patch.before,
            after: patch.after,
            version: this.editVersion,
          });
        }
      }
      for (const pp of tx.propertyDefPatches) {
        const prev = this.pendingDefPatches.get(pp.id);
        if (prev) {
          prev.after = pp.after;
          prev.version = this.editVersion;
        } else {
          this.pendingDefPatches.set(pp.id, {
            before: pp.before,
            after: pp.after,
            version: this.editVersion,
          });
        }
      }
    }
    if (this.disposed) return;
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      // The shared writer reports failures once, even with multiple waiters.
      void this.flushPersist().catch(() => {});
    }, this.persistDebounceMs);
  }

  private scheduleSync(): void {
    if (this.disposed || !this.onSyncTrigger || this.syncDebounceMs < 0) return;
    if (this.syncTimer !== null) {
      clearTimeout(this.syncTimer);
    }
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      if (this.disposed) return;
      void this.onSyncTrigger?.();
    }, this.syncDebounceMs);
  }
}
