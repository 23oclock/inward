import {
  addNodeTag,
  applySyncDelta,
  computeDeltaSince,
  createChildNode,
  createPropertyDef,
  createViewNode,
  cycleNodeTaskStatus,
  deleteNode,
  deleteNodeTimeLog,
  deleteNodes,
  deletePropertyDef,
  emptyTrash,
  ensureJournalNode,
  ensureRootNode,
  findRootNodeByTitle,
  getAllActiveRootNodes,
  getAncestors,
  getDefaultAllPagesView,
  getDefaultTasksView,
  getFavoritedNodes,
  getGtdTasks,
  getJournalNodes,
  getNonJournalRootNodes,
  getTagAggregationView,
  getTrashItems,
  indentNode,
  insertNodeSubtrees,
  mergeInwardDB,
  mergeNodeWithPrev,
  moveNodeDown,
  moveNodeUp,
  moveNodeToTarget,
  normalizeTitle,
  orgCycleGlobal,
  orgCycleNode,
  outdentNode,
  pauseNodeTimer,
  promoteNodeToRoot,
  purgeNode,
  queryTableRows,
  removeNodeProperty,
  removeNodeTag,
  renameRootNode,
  resetNodeTimer,
  restoreNode,
  searchAll,
  setNodeExtendsTags,
  setNodeProperty,
  setNodeSchemaProperties,
  setNodeTaskStatus,
  splitNode,
  startNodeTimer,
  toggleCollapse,
  toggleNodeFavorite,
  toggleNodeFullWidth,
  toggleNodeTimer,
  toggleNodeTodo,
  updateNodeContent,
  updateNodeTaskMeta,
  updateNodeViewConfig,
  updatePropertyDef,
  type DatabaseView,
  type InwardClipboardPayload,
  type InwardDB,
  type InwardNode,
  type LinkedReferenceGroup,
  type LocalSyncState,
  type MergeResult,
  type NodeOperationResult,
  type NodeViewConfig,
  type OpResult,
  type PropertyDef,
  type PropertyType,
  type PropertyValue,
  type SelectOption,
  type SyncDelta,
  type TableGroup,
  type TableRow,
  type TaskPriority,
  type TodoStatus,
} from '@inward/core';
import type { TxEngine } from './txEngine.ts';
import type { HybridLogicalClock } from './hlc.ts';
import type { DerivedIndexes } from './indexes.ts';
import type { TypedEventBus } from './eventBus.ts';
import type {
  KernelEvents,
  NodeService,
  PasteSubtreesParams,
  QueryService,
  SchemaService,
  SyncExchangeRequest,
  SyncService,
  SyncTransport,
  TrashService,
  TreeService,
  TxOptions,
} from './types.ts';

function maxUpdatedAtInNodes(nodes: Iterable<InwardNode>): number {
  let max = 0;
  for (const n of nodes) {
    if (n.updatedAt > max) max = n.updatedAt;
    if (n.deletedAt && n.deletedAt > max) max = n.deletedAt;
  }
  return max;
}

export function createNodeService(txEngine: TxEngine): NodeService {
  return {
    get: (id) => txEngine.getNode(id),
    findByTitle: (title) => findRootNodeByTitle(txEngine.getDB(), title),

    ensureRoot(title, options) {
      let node!: InwardNode;
      let created = false;
      txEngine.tx(
        'ensureRoot',
        (db, ctx) => {
          const existing = findRootNodeByTitle(db, title);
          if (existing) {
            node = existing;
            return db;
          }
          created = true;
          const res = ensureRootNode(db, title, undefined, ctx);
          node = res.node;
          return res.db;
        },
        options,
      );
      return { node, created };
    },

    ensureJournal(dateStr, options) {
      let node!: InwardNode;
      let created = false;
      txEngine.tx(
        'ensureJournal',
        (db, ctx) => {
          const existing = Object.values(db.nodes).find(
            (n) => !n.deletedAt && n.parentId === null && n.isJournal && n.journalDate === dateStr,
          );
          if (existing) {
            node = existing;
            return db;
          }
          created = true;
          const res = ensureJournalNode(db, dateStr, ctx);
          node = res.node;
          return res.db;
        },
        options,
      );
      return { node, created };
    },

    renameRoot(rootId, newTitle, options) {
      let errorMsg: string | undefined;
      const res = txEngine.tx(
        'renameRoot',
        (db, ctx) => {
          const r = renameRootNode(db, rootId, newTitle, ctx);
          if (r.error) {
            errorMsg = r.error;
            return { ok: false, code: 'RENAME_FAILED', message: r.error };
          }
          return r.db;
        },
        options,
      );
      if (errorMsg) {
        return { ok: false, code: 'RENAME_FAILED', message: errorMsg };
      }
      return res;
    },

    promoteToRoot(nodeId, options) {
      let rootId: string | null = null;
      txEngine.tx(
        'promoteToRoot',
        (db, ctx) => {
          const r = promoteNodeToRoot(db, nodeId, ctx);
          rootId = r.rootNode?.id ?? null;
          return r.db;
        },
        options,
      );
      return { rootId };
    },

    createChild(parentId, _afterChildId, content = '', options) {
      let nodeId: string | null = null;
      txEngine.tx(
        'createChild',
        (db, ctx) => {
          const r = createChildNode(db, parentId, content, ctx);
          nodeId = r.focusNodeId ?? null;
          return r.db;
        },
        options,
      );
      return { nodeId };
    },

    updateContent: (nodeId, content, options) =>
      txEngine.tx('updateContent', (db, ctx) => updateNodeContent(db, nodeId, content, ctx), {
        affectedNodeIds: [nodeId],
        ...options,
      }),

    toggleFavorite: (nodeId, options) =>
      txEngine.tx('toggleFavorite', (db, ctx) => toggleNodeFavorite(db, nodeId, undefined, ctx).db, {
        affectedNodeIds: [nodeId],
        ...options,
      }),

    toggleFullWidth: (nodeId, options) =>
      txEngine.tx('toggleFullWidth', (db, ctx) => toggleNodeFullWidth(db, nodeId, undefined, ctx).db, {
        affectedNodeIds: [nodeId],
        ...options,
      }),

    toggleTodo: (nodeId, options) =>
      txEngine.tx('toggleTodo', (db) => toggleNodeTodo(db, nodeId), options),

    cycleTaskStatus: (nodeId, options) =>
      txEngine.tx('cycleTaskStatus', (db) => cycleNodeTaskStatus(db, nodeId), options),

    setTaskStatus: (nodeId, status, options) =>
      txEngine.tx('setTaskStatus', (db) => setNodeTaskStatus(db, nodeId, status), options),

    updateTaskMeta: (nodeId, patch, options) =>
      txEngine.tx('updateTaskMeta', (db, ctx) => updateNodeTaskMeta(db, nodeId, patch, ctx), {
        affectedNodeIds: [nodeId],
        ...options,
      }),

    startTimer: (nodeId, options) =>
      txEngine.tx('startTimer', (db) => startNodeTimer(db, nodeId), options),

    pauseTimer: (nodeId, options) =>
      txEngine.tx('pauseTimer', (db) => pauseNodeTimer(db, nodeId), options),

    toggleTimer: (nodeId, options) =>
      txEngine.tx('toggleTimer', (db) => toggleNodeTimer(db, nodeId), options),

    resetTimer: (nodeId, options) =>
      txEngine.tx('resetTimer', (db) => resetNodeTimer(db, nodeId), options),

    deleteTimeLog: (nodeId, index, options) =>
      txEngine.tx('deleteTimeLog', (db) => deleteNodeTimeLog(db, nodeId, index), options),

    getAllRoots: () => getAllActiveRootNodes(txEngine.getDB()),
    getJournals: () => getJournalNodes(txEngine.getDB()),
    getNonJournalRoots: () => getNonJournalRootNodes(txEngine.getDB()),
    getFavorited: () => getFavoritedNodes(txEngine.getDB()),
  };
}

export function createTreeService(txEngine: TxEngine): TreeService {
  return {
    split(nodeId, offset, options) {
      let result: NodeOperationResult = { db: txEngine.getDB() };
      txEngine.tx(
        'splitNode',
        (db) => {
          result = splitNode(db, nodeId, offset);
          return result.db;
        },
        options,
      );
      return result;
    },

    mergeWithPrev(nodeId, visibleOrder, options) {
      let result: NodeOperationResult = { db: txEngine.getDB() };
      txEngine.tx(
        'mergeWithPrev',
        (db) => {
          result = mergeNodeWithPrev(db, nodeId, visibleOrder);
          return result.db;
        },
        options,
      );
      return result;
    },

    indent: (nodeId, options) =>
      txEngine.tx('indentNode', (db) => indentNode(db, nodeId).db, options),

    outdent: (nodeId, options) =>
      txEngine.tx('outdentNode', (db) => outdentNode(db, nodeId).db, options),

    moveUp: (nodeId, options) =>
      txEngine.tx('moveNodeUp', (db) => moveNodeUp(db, nodeId).db, options),

    moveDown: (nodeId, options) =>
      txEngine.tx('moveNodeDown', (db) => moveNodeDown(db, nodeId).db, options),

    moveToTarget(sourceId, targetId, position, options) {
      let focusNodeId: string | undefined;
      let cursorOffset: number | undefined;
      const res = txEngine.tx(
        'moveToTarget',
        (db, ctx) => {
          const r = moveNodeToTarget(db, sourceId, targetId, position, ctx);
          focusNodeId = r.focusNodeId;
          cursorOffset = r.cursorOffset;
          return r.db;
        },
        {
          affectedNodeIds: (prevDb, nextDb) => {
            const source = prevDb.nodes[sourceId];
            const target = prevDb.nodes[targetId];
            if (!source || !target) return [];
            const ids: string[] = [sourceId, targetId];
            const oldParentId = source.parentId;
            if (oldParentId) {
              ids.push(oldParentId);
              const nextOldParent = nextDb.nodes[oldParentId];
              if (nextOldParent) {
                for (const cid of nextOldParent.children) {
                  if (!(cid in prevDb.nodes)) {
                    ids.push(cid);
                  }
                }
              }
            }
            const newParentId = position === 'inside' ? targetId : target.parentId;
            if (newParentId) ids.push(newParentId);
            if (source.rootId !== target.rootId) {
              const stack = [...source.children];
              const seen = new Set<string>();
              while (stack.length > 0) {
                const cid = stack.pop()!;
                if (seen.has(cid)) continue;
                seen.add(cid);
                ids.push(cid);
                const child = prevDb.nodes[cid];
                if (child) {
                  for (const gcid of child.children) stack.push(gcid);
                }
              }
            }
            return ids;
          },
          ...options,
        },
      );
      return { ...res, focusNodeId, cursorOffset };
    },

    toggleCollapse: (nodeId, options) =>
      txEngine.tx('toggleCollapse', (db) => toggleCollapse(db, nodeId), {
        affectedNodeIds: [nodeId],
        ...options,
      }),

    orgCycle: (nodeId, options) =>
      txEngine.tx('orgCycle', (db) => orgCycleNode(db, nodeId).db, options),

    orgCycleGlobal: (rootId, options) =>
      txEngine.tx('orgCycleGlobal', (db) => orgCycleGlobal(db, [rootId]).db, options),

    pasteSubtrees(params: PasteSubtreesParams, options?: TxOptions) {
      let insertedIds: string[] = [];
      let focusNodeId: string | undefined;
      let cursorOffset: number | undefined;
      txEngine.tx(
        'pasteSubtrees',
        (db, ctx) => {
          const r = insertNodeSubtrees(db, params, ctx);
          insertedIds = r.insertedIds;
          focusNodeId = r.focusNodeId;
          cursorOffset = r.cursorOffset;
          return r.db;
        },
        options,
      );
      return { insertedIds, focusNodeId, cursorOffset };
    },

    insertSubtrees(
      parentId: string,
      _afterChildId: string | null,
      payload: InwardClipboardPayload,
      options?: TxOptions,
    ) {
      let insertedIds: string[] = [];
      txEngine.tx(
        'insertSubtrees',
        (db, ctx) => {
          const r = insertNodeSubtrees(
            db,
            {
              parentId,
              subtrees: payload.nodes,
              propertyDefs: payload.propertyDefs,
            },
            ctx,
          );
          insertedIds = r.insertedIds;
          return r.db;
        },
        options,
      );
      return { insertedIds };
    },
  };
}

export function createSchemaService(txEngine: TxEngine): SchemaService {
  return {
    createPropertyDef(
      input: {
        id?: string;
        name: string;
        type: PropertyType;
        options?: SelectOption[];
      },
      options?: TxOptions,
    ) {
      let propertyDef!: PropertyDef;
      txEngine.tx(
        'createPropertyDef',
        (db) => {
          const r = createPropertyDef(db, input);
          propertyDef = r.propertyDef;
          return r.db;
        },
        options,
      );
      return propertyDef;
    },

    updatePropertyDef: (propId, patch, options) =>
      txEngine.tx('updatePropertyDef', (db) => updatePropertyDef(db, propId, patch), options),

    deletePropertyDef: (propId, options) =>
      txEngine.tx('deletePropertyDef', (db) => deletePropertyDef(db, propId), options),

    setNodeProperty: (nodeId, propId, value, options) =>
      txEngine.tx(
        'setNodeProperty',
        (db, ctx) => setNodeProperty(db, nodeId, propId, value, ctx),
        { affectedNodeIds: [nodeId], ...options },
      ),

    removeNodeProperty: (nodeId, propId, options) =>
      txEngine.tx(
        'removeNodeProperty',
        (db, ctx) => removeNodeProperty(db, nodeId, propId, ctx),
        { affectedNodeIds: [nodeId], ...options },
      ),

    setNodeSchemaProperties: (nodeId, propIds, options) =>
      txEngine.tx(
        'setNodeSchemaProperties',
        (db) => setNodeSchemaProperties(db, nodeId, propIds),
        options,
      ),

    setNodeExtendsTags: (nodeId, tagIds, options) =>
      txEngine.tx('setNodeExtendsTags', (db) => setNodeExtendsTags(db, nodeId, tagIds), options),

    addNodeTag: (nodeId, rawTag, options) =>
      txEngine.tx('addNodeTag', (db) => addNodeTag(db, nodeId, rawTag), options),

    removeNodeTag: (nodeId, rawTag, options) =>
      txEngine.tx('removeNodeTag', (db) => removeNodeTag(db, nodeId, rawTag), options),

    createViewNode(
      input: {
        id?: string;
        name: string;
        config?: Partial<NodeViewConfig>;
        favorited?: boolean;
        parentId?: string | null;
      },
      options?: TxOptions,
    ) {
      let node!: InwardNode;
      txEngine.tx(
        'createViewNode',
        (db) => {
          const r = createViewNode(db, {
            name: input.name,
            parentId: input.parentId,
            favorited: input.favorited,
            layout: input.config?.layout,
            filters: input.config?.filters,
            sorts: input.config?.sorts,
            groupBy: input.config?.groupBy,
            columns: input.config?.columns,
          });
          node = r.node;
          return r.db;
        },
        options,
      );
      return node;
    },

    updateViewConfig: (nodeId, patch, options) =>
      txEngine.tx('updateViewConfig', (db) => updateNodeViewConfig(db, nodeId, patch), options),
  };
}

export function createQueryService(
  txEngine: TxEngine,
  indexes: DerivedIndexes,
): QueryService {
  return {
    searchAll: (query) => searchAll(txEngine.getDB(), query),

    searchTokens(query) {
      const db = txEngine.getDB();
      const ids = indexes.searchTokens(query);
      const out: InwardNode[] = [];
      for (const id of ids) {
        const node = db.nodes[id];
        if (node && !node.deletedAt) out.push(node);
      }
      return out;
    },

    getBacklinks(targetIdOrTitle) {
      const db = txEngine.getDB();
      const ids = indexes.getBacklinkIds(targetIdOrTitle);
      const out: InwardNode[] = [];
      for (const id of ids) {
        const node = db.nodes[id];
        if (node && !node.deletedAt) out.push(node);
      }
      return out;
    },

    getLinkedReferences(rootId) {
      const db = txEngine.getDB();
      const target = db.nodes[rootId];
      if (!target || target.deletedAt || target.parentId !== null) return [];

      const targetNorm = target.normalizedTitle ?? normalizeTitle(target.content);
      const candidateIds = indexes.getBacklinkIds(targetNorm);
      const groups = new Map<string, LinkedReferenceGroup>();

      for (const id of candidateIds) {
        const node = db.nodes[id];
        if (!node || node.deletedAt || node.parentId === null) continue;
        if (node.rootId === rootId) continue;
        if (!node.refs.includes(targetNorm)) continue;

        const sourceRoot = db.nodes[node.rootId];
        if (!sourceRoot || sourceRoot.deletedAt) continue;

        let group = groups.get(sourceRoot.id);
        if (!group) {
          group = { sourceRoot, items: [] };
          groups.set(sourceRoot.id, group);
        }
        const blockAncestors = getAncestors(db, node.id).filter((a) => a.parentId !== null);
        group.items.push({
          node,
          ancestors: blockAncestors,
        });
      }

      return Array.from(groups.values()).sort(
        (a, b) => b.sourceRoot.updatedAt - a.sourceRoot.updatedAt,
      );
    },

    getNodesByTag(tag) {
      const db = txEngine.getDB();
      const ids = indexes.getTagNodeIds(tag);
      const out: InwardNode[] = [];
      for (const id of ids) {
        const node = db.nodes[id];
        if (node && !node.deletedAt) out.push(node);
      }
      return out;
    },

    getJournalByDate(date) {
      const id = indexes.getJournalId(date);
      return id ? txEngine.getDB().nodes[id] : undefined;
    },

    getGtdTasks: (todayStr) => getGtdTasks(txEngine.getDB(), todayStr),

    queryTableRows(config: NodeViewConfig, todayStr?: string) {
      const db = txEngine.getDB();
      const view: DatabaseView = {
        id: '__query__',
        name: '__query__',
        ...config,
        createdAt: 0,
        updatedAt: 0,
      };
      const groups: TableGroup[] = queryTableRows(db, view, { todayStr });
      const rows: TableRow[] = groups.flatMap((g) => g.rows);
      return { rows, groups };
    },

    getTagAggregationView: (tagNodeId) => {
      const db = txEngine.getDB();
      const node = db.nodes[tagNodeId];
      return node ? getTagAggregationView(db, node) : null;
    },
    getDefaultAllPagesView: () => getDefaultAllPagesView(txEngine.getDB()),
    getDefaultTasksView: () => getDefaultTasksView(txEngine.getDB()),
  };
}

export function createTrashService(txEngine: TxEngine): TrashService {
  return {
    getItems: () => getTrashItems(txEngine.getDB()),

    deleteNode(nodeId, options) {
      let focusNodeId: string | undefined;
      let cursorOffset: number | undefined;
      txEngine.tx(
        'deleteNode',
        (db, ctx) => {
          const r = deleteNode(db, nodeId, undefined, { todayDate: ctx.today }, ctx);
          focusNodeId = r.focusNodeId;
          cursorOffset = r.cursorOffset;
          return r.db;
        },
        options,
      );
      return { focusNodeId, cursorOffset };
    },

    deleteNodes(nodeIds, options) {
      let focusNodeId: string | undefined;
      txEngine.tx(
        'deleteNodes',
        (db, ctx) => {
          const r = deleteNodes(db, nodeIds, undefined, ctx);
          focusNodeId = r.focusNodeId;
          return r.db;
        },
        options,
      );
      return { focusNodeId };
    },

    batchDelete(nodeIds, options) {
      let deletedCount = 0;
      let skippedCount = 0;
      let focusNodeId: string | undefined;
      let cursorOffset: number | undefined;

      txEngine.tx(
        'batchDelete',
        (db, ctx) => {
          const rootIds: string[] = [];
          const childIds: string[] = [];
          for (const id of nodeIds) {
            const n = db.nodes[id];
            if (!n || n.deletedAt) continue;
            if (n.parentId === null) rootIds.push(id);
            else childIds.push(id);
          }

          let curDb = db;
          if (childIds.length > 0) {
            const childRes = deleteNodes(curDb, childIds, options?.visibleOrder, ctx);
            curDb = childRes.db;
            deletedCount += childRes.deletedCount;
            focusNodeId = childRes.focusNodeId;
            cursorOffset = childRes.cursorOffset;
          }

          for (const rid of rootIds) {
            const node = curDb.nodes[rid];
            if (!node || node.deletedAt) continue;
            if (node.isSystem || (node.isJournal && node.journalDate === ctx.today)) {
              skippedCount++;
              continue;
            }
            const rootRes = deleteNode(curDb, rid, undefined, { todayDate: ctx.today }, ctx);
            curDb = rootRes.db;
            if (curDb.nodes[rid]?.deletedAt) {
              deletedCount++;
            } else {
              skippedCount++;
            }
          }

          return curDb;
        },
        options,
      );

      return { deletedCount, skippedCount, focusNodeId, cursorOffset };
    },

    restoreNode(nodeId, options) {
      let restoredNodeId: string | undefined;
      let isRoot: boolean | undefined;
      const res = txEngine.tx(
        'restoreNode',
        (db, ctx) => {
          const r = restoreNode(db, nodeId, ctx);
          if (r.error) {
            return { ok: false, code: 'RESTORE_FAILED', message: r.error };
          }
          restoredNodeId = r.restoredNode?.id ?? nodeId;
          isRoot = r.restoredNode ? r.restoredNode.parentId === null : undefined;
          return r.db;
        },
        options,
      );
      return { ...res, restoredNodeId, isRoot };
    },

    purgeNode: (nodeId, options) =>
      txEngine.tx('purgeNode', (db) => purgeNode(db, nodeId), options),

    emptyTrash: (options) =>
      txEngine.tx('emptyTrash', (db) => emptyTrash(db), options),
  };
}

export interface SyncServiceOptions {
  initialTransport?: SyncTransport;
  syncRetryDelayMs?: number;
  maxSyncRetries?: number;
  onPostSync?: (result: MergeResult) => void;
}

export type SyncServiceController = SyncService & {
  dispose(): void;
};

export function createSyncService(
  txEngine: TxEngine,
  hlc: HybridLogicalClock,
  events: TypedEventBus<KernelEvents>,
  initialTransportOrOptions?: SyncTransport | SyncServiceOptions,
): SyncServiceController {
  const opts: SyncServiceOptions =
    initialTransportOrOptions &&
    ('initialTransport' in initialTransportOrOptions ||
      'syncRetryDelayMs' in initialTransportOrOptions ||
      'maxSyncRetries' in initialTransportOrOptions ||
      'onPostSync' in initialTransportOrOptions)
      ? initialTransportOrOptions
      : { initialTransport: initialTransportOrOptions as SyncTransport | undefined };

  let transport: SyncTransport | undefined = opts.initialTransport;
  let postSyncHook: ((result: MergeResult) => void) | undefined = opts.onPostSync;
  const baseRetryDelayMs = opts.syncRetryDelayMs ?? 5000;
  const maxSyncRetries = opts.maxSyncRetries ?? 3;
  let transportEpoch = 0;
  let lastSyncAt = 0;
  let inFlight: Promise<MergeResult | null> | null = null;
  let queued = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryCount = 0;
  let disposed = false;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const isAutoEnabled = () =>
    Boolean(transport && (transport.isAutoSyncEnabled ? transport.isAutoSyncEnabled() : true));

  const scheduleRetry = () => {
    if (disposed || !isAutoEnabled() || retryCount >= maxSyncRetries) return;
    clearRetryTimer();
    const delay = baseRetryDelayMs * 2 ** retryCount;
    retryCount++;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!disposed && isAutoEnabled()) {
        void service.syncNow();
      }
    }, delay);
  };

  const runPostSyncHook = (merged: MergeResult) => {
    if (!merged.changedLocal || !postSyncHook) return;
    try {
      postSyncHook(merged);
    } catch {
      // Non-fatal post-sync cleanup must not corrupt sync state
    }
  };

  const mergeResponseDelta = (delta: SyncDelta): MergeResult => {
    const remoteMax = Math.max(
      delta.serverTime ?? 0,
      maxUpdatedAtInNodes(delta.nodes ?? []),
    );
    if (remoteMax > 0) {
      hlc.receive(remoteMax);
    }

    let result: MergeResult = {
      db: txEngine.getDB(),
      changedLocal: false,
      changedRemote: false,
      mergedCount: 0,
    };

    txEngine.tx(
      'sync:applyDelta',
      (db, ctx) => {
        result = applySyncDelta(db, delta, ctx);
        return result.db;
      },
      { source: 'sync', recordHistory: false, triggerSync: false },
    );

    return result;
  };

  const buildUploadDelta = (state: LocalSyncState, stateKey: string, fullSync: boolean): SyncDelta => {
    if (fullSync) {
      return computeDeltaSince(txEngine.getDB(), 0, hlc.now());
    }
    const ackedVersion = state.outboxAcks?.[stateKey] ?? 0;
    const keys = Object.keys(state.outbox).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const nodes: InwardNode[] = [];
    const propertyDefs: PropertyDef[] = [];
    for (const key of keys) {
      const entry = state.outbox[key];
      if (!entry || entry.version <= ackedVersion) continue;
      if (entry.kind === 'node') {
        nodes.push(entry.value as InwardNode);
      } else {
        propertyDefs.push(entry.value as PropertyDef);
      }
    }
    return {
      since: 0,
      serverTime: hlc.now(),
      nodes,
      propertyDefs,
    };
  };

  const runOneRound = async (): Promise<MergeResult | null> => {
    const current = transport;
    const startEpoch = transportEpoch;
    if (!current) return null;

    try {
      if (current.exchange) {
        await txEngine.flushPersist();
        if (startEpoch !== transportEpoch || transport !== current) return null;

        const stateKey = current.getStateKey?.() ?? 'default';
        const initialState = txEngine.getSyncState();
        const initialCursor = initialState.cursors[stateKey];
        const firstRequest: SyncExchangeRequest = {
          stateKey,
          cursor: initialCursor,
          delta: buildUploadDelta(initialState, stateKey, !initialCursor),
          fullSync: !initialCursor,
          localVersion: initialState.localVersion,
          outbox: initialState.outbox,
        };

        let response = await current.exchange(firstRequest);
        if (
          startEpoch !== transportEpoch ||
          transport !== current ||
          (current.getStateKey?.() ?? 'default') !== stateKey
        ) {
          return null;
        }

        let merged = mergeResponseDelta(response.delta);
        let ackLocalVersion = initialState.localVersion;
        let ackOutbox = initialState.outbox;

        if (response.fullSync && initialCursor) {
          const midState = txEngine.getSyncState();
          ackLocalVersion = midState.localVersion;
          ackOutbox = midState.outbox;
          response = await current.exchange({
            stateKey,
            cursor: response.cursor,
            delta: buildUploadDelta(midState, stateKey, true),
            fullSync: true,
            localVersion: midState.localVersion,
            outbox: midState.outbox,
          });
          if (
            startEpoch !== transportEpoch ||
            transport !== current ||
            (current.getStateKey?.() ?? 'default') !== stateKey
          ) {
            return null;
          }
          const finalMerge = mergeResponseDelta(response.delta);
          merged = {
            db: finalMerge.db,
            changedLocal: merged.changedLocal || finalMerge.changedLocal,
            changedRemote: merged.changedRemote || finalMerge.changedRemote,
            mergedCount: merged.mergedCount + finalMerge.mergedCount,
          };
        }

        const previousState = txEngine.getSyncState();
        const nextCursors = { ...previousState.cursors, [stateKey]: response.cursor };
        const nextAcks = { ...(previousState.outboxAcks ?? {}), [stateKey]: ackLocalVersion };
        const nextOutbox = { ...previousState.outbox };
        const scopes = Object.keys(nextCursors);
        for (const [key, sent] of Object.entries(ackOutbox)) {
          const currentEntry = nextOutbox[key];
          if (
            currentEntry &&
            currentEntry.version <= sent.version &&
            scopes.every((scope) => (nextAcks[scope] ?? -1) >= sent.version)
          ) {
            delete nextOutbox[key];
          }
        }

        const nextState: LocalSyncState = {
          localVersion: previousState.localVersion,
          outbox: nextOutbox,
          cursors: nextCursors,
          outboxAcks: nextAcks,
        };
        txEngine.setSyncState(nextState);

        try {
          await txEngine.flushPersist();
        } catch (persistErr) {
          const currentAfterFail = txEngine.getSyncState();
          const rolledBackOutbox = { ...currentAfterFail.outbox };
          for (const [key, entry] of Object.entries(previousState.outbox)) {
            if (!rolledBackOutbox[key]) {
              rolledBackOutbox[key] = entry;
            }
          }
          const rolledBackCursors = { ...currentAfterFail.cursors };
          if (previousState.cursors[stateKey]) {
            rolledBackCursors[stateKey] = previousState.cursors[stateKey];
          } else {
            delete rolledBackCursors[stateKey];
          }
          const rolledBackAcks = { ...(currentAfterFail.outboxAcks ?? {}) };
          if (previousState.outboxAcks && stateKey in previousState.outboxAcks) {
            rolledBackAcks[stateKey] = previousState.outboxAcks[stateKey];
          } else {
            delete rolledBackAcks[stateKey];
          }
          txEngine.restoreSyncState({
            localVersion: currentAfterFail.localVersion,
            outbox: rolledBackOutbox,
            cursors: rolledBackCursors,
            ...(Object.keys(rolledBackAcks).length > 0 ? { outboxAcks: rolledBackAcks } : {}),
          });
          throw persistErr;
        }

        lastSyncAt = Math.max(lastSyncAt, response.delta.serverTime || 0);
        retryCount = 0;
        clearRetryTimer();
        runPostSyncHook(merged);
        events.emit('sync:completed', {
          mergedCount: merged.mergedCount,
          changedLocal: merged.changedLocal,
          changedRemote: merged.changedRemote,
        });
        return merged;
      }

      if (!current.pull || !current.push) return null;
      await txEngine.flushPersist();
      const delta = await current.pull(lastSyncAt);
      if (startEpoch !== transportEpoch || transport !== current) return null;
      const merged = mergeResponseDelta(delta);

      const pushDelta = computeDeltaSince(txEngine.getDB(), lastSyncAt, hlc.now());
      if (pushDelta.nodes.length > 0 || pushDelta.propertyDefs.length > 0) {
        const pushed = await current.push(pushDelta);
        if (pushed.serverTime > 0) {
          hlc.receive(pushed.serverTime);
          lastSyncAt = pushed.serverTime;
        }
      } else if (delta.serverTime > lastSyncAt) {
        lastSyncAt = delta.serverTime;
      }

      await txEngine.flushPersist();
      retryCount = 0;
      clearRetryTimer();
      runPostSyncHook(merged);
      events.emit('sync:completed', {
        mergedCount: merged.mergedCount,
        changedLocal: merged.changedLocal,
        changedRemote: merged.changedRemote,
      });
      return merged;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      events.emit('sync:error', { error: message });
      scheduleRetry();
      return null;
    }
  };

  const service: SyncServiceController = {
    getLastSyncAt: () => lastSyncAt,
    isAutoSyncEnabled: isAutoEnabled,
    setPostSyncHook(hook) {
      postSyncHook = hook;
    },
    getSyncState: () => txEngine.getSyncState(),
    getPendingOutboxCount: () => Object.keys(txEngine.getSyncState().outbox).length,
    takeOutboxBatch: () => txEngine.takeOutboxBatch(),
    ackOutbox: (versions) => txEngine.ackOutbox(versions),

    setTransport(nextTransport) {
      transportEpoch++;
      transport = nextTransport;
      retryCount = 0;
      clearRetryTimer();
    },

    dispose() {
      disposed = true;
      queued = false;
      clearRetryTimer();
    },

    applyRemoteDB(remote: InwardDB): MergeResult {
      const remoteMax = maxUpdatedAtInNodes(Object.values(remote.nodes));
      if (remoteMax > 0) {
        hlc.receive(remoteMax);
      }

      let result: MergeResult = {
        db: txEngine.getDB(),
        changedLocal: false,
        changedRemote: false,
        mergedCount: 0,
      };

      txEngine.tx(
        'sync:mergeDB',
        (db, ctx) => {
          result = mergeInwardDB(db, remote, ctx);
          return result.db;
        },
        { source: 'sync', recordHistory: false, triggerSync: false },
      );

      events.emit('sync:completed', {
        mergedCount: result.mergedCount,
        changedLocal: result.changedLocal,
        changedRemote: result.changedRemote,
      });

      return result;
    },

    applyRemoteDelta(delta: SyncDelta): MergeResult {
      const result = mergeResponseDelta(delta);

      events.emit('sync:completed', {
        mergedCount: result.mergedCount,
        changedLocal: result.changedLocal,
        changedRemote: result.changedRemote,
      });

      return result;
    },

    async syncNow(): Promise<MergeResult | null> {
      if (disposed || !transport) return null;
      clearRetryTimer();
      if (inFlight) {
        queued = true;
        return inFlight;
      }
      const runLoop = async (): Promise<MergeResult | null> => {
        let lastResult: MergeResult | null = null;
        do {
          queued = false;
          if (disposed || !transport) break;
          lastResult = await runOneRound();
        } while (queued && !disposed);
        return lastResult;
      };
      inFlight = runLoop().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };

  return service;
}
