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
  getDefaultAllPagesView,
  getDefaultTasksView,
  getFavoritedNodes,
  getGtdTasks,
  getJournalNodes,
  getLinkedReferences,
  getNonJournalRootNodes,
  getTagAggregationView,
  getTrashItems,
  indentNode,
  insertNodeSubtrees,
  mergeInwardDB,
  mergeNodeWithPrev,
  moveNodeDown,
  moveNodeToTarget,
  moveNodeUp,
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
  QueryService,
  SchemaService,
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
        (db) => {
          const existing = findRootNodeByTitle(db, title);
          if (existing) {
            node = existing;
            return db;
          }
          created = true;
          const res = ensureRootNode(db, title);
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
        (db) => {
          const existing = Object.values(db.nodes).find(
            (n) => !n.deletedAt && n.parentId === null && n.isJournal && n.journalDate === dateStr,
          );
          if (existing) {
            node = existing;
            return db;
          }
          created = true;
          const res = ensureJournalNode(db, dateStr);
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
        (db) => {
          const r = renameRootNode(db, rootId, newTitle);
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
        (db) => {
          const r = promoteNodeToRoot(db, nodeId);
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
        (db) => {
          const r = createChildNode(db, parentId, content);
          nodeId = r.focusNodeId ?? null;
          return r.db;
        },
        options,
      );
      return { nodeId };
    },

    updateContent: (nodeId, content, options) =>
      txEngine.tx('updateContent', (db) => updateNodeContent(db, nodeId, content), options),

    toggleFavorite: (nodeId, options) =>
      txEngine.tx('toggleFavorite', (db) => toggleNodeFavorite(db, nodeId).db, options),

    toggleFullWidth: (nodeId, options) =>
      txEngine.tx('toggleFullWidth', (db) => toggleNodeFullWidth(db, nodeId).db, options),

    toggleTodo: (nodeId, options) =>
      txEngine.tx('toggleTodo', (db) => toggleNodeTodo(db, nodeId), options),

    cycleTaskStatus: (nodeId, options) =>
      txEngine.tx('cycleTaskStatus', (db) => cycleNodeTaskStatus(db, nodeId), options),

    setTaskStatus: (nodeId, status, options) =>
      txEngine.tx('setTaskStatus', (db) => setNodeTaskStatus(db, nodeId, status), options),

    updateTaskMeta: (nodeId, patch, options) =>
      txEngine.tx('updateTaskMeta', (db) => updateNodeTaskMeta(db, nodeId, patch), options),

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

    moveToTarget: (sourceId, targetId, position, options) =>
      txEngine.tx(
        'moveToTarget',
        (db) => moveNodeToTarget(db, sourceId, targetId, position).db,
        options,
      ),

    toggleCollapse: (nodeId, options) =>
      txEngine.tx('toggleCollapse', (db) => toggleCollapse(db, nodeId), options),

    orgCycle: (nodeId, options) =>
      txEngine.tx('orgCycle', (db) => orgCycleNode(db, nodeId).db, options),

    orgCycleGlobal: (rootId, options) =>
      txEngine.tx('orgCycleGlobal', (db) => orgCycleGlobal(db, [rootId]).db, options),

    insertSubtrees(
      parentId: string,
      _afterChildId: string | null,
      payload: InwardClipboardPayload,
      options?: TxOptions,
    ) {
      let insertedIds: string[] = [];
      txEngine.tx(
        'insertSubtrees',
        (db) => {
          const r = insertNodeSubtrees(db, {
            parentId,
            subtrees: payload.nodes,
            propertyDefs: payload.propertyDefs,
          });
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
        (db) => setNodeProperty(db, nodeId, propId, value),
        options,
      ),

    removeNodeProperty: (nodeId, propId, options) =>
      txEngine.tx('removeNodeProperty', (db) => removeNodeProperty(db, nodeId, propId), options),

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

    getLinkedReferences: (rootId) => getLinkedReferences(txEngine.getDB(), rootId),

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
          const r = deleteNode(db, nodeId, undefined, { todayDate: ctx.today });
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
        (db) => {
          const r = deleteNodes(db, nodeIds);
          focusNodeId = r.focusNodeId;
          return r.db;
        },
        options,
      );
      return { focusNodeId };
    },

    restoreNode: (nodeId, options) =>
      txEngine.tx(
        'restoreNode',
        (db) => {
          const r = restoreNode(db, nodeId);
          if (r.error) {
            return { ok: false, code: 'RESTORE_FAILED', message: r.error };
          }
          return r.db;
        },
        options,
      ),

    purgeNode: (nodeId, options) =>
      txEngine.tx('purgeNode', (db) => purgeNode(db, nodeId), options),

    emptyTrash: (options) =>
      txEngine.tx('emptyTrash', (db) => emptyTrash(db), options),
  };
}

export function createSyncService(
  txEngine: TxEngine,
  hlc: HybridLogicalClock,
  events: TypedEventBus<KernelEvents>,
  initialTransport?: SyncTransport,
): SyncService {
  let transport: SyncTransport | undefined = initialTransport;
  let lastSyncAt = 0;

  return {
    getLastSyncAt: () => lastSyncAt,
    getSyncState: () => txEngine.getSyncState(),
    getPendingOutboxCount: () => Object.keys(txEngine.getSyncState().outbox).length,
    takeOutboxBatch: () => txEngine.takeOutboxBatch(),
    ackOutbox: (versions) => txEngine.ackOutbox(versions),

    setTransport(nextTransport) {
      transport = nextTransport;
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
        (db) => {
          result = mergeInwardDB(db, remote);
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
      const remoteMax = Math.max(
        delta.serverTime ?? 0,
        maxUpdatedAtInNodes(delta.nodes),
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
        (db) => {
          result = applySyncDelta(db, delta);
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

    async syncNow(): Promise<MergeResult | null> {
      if (!transport) return null;
      try {
        const delta = await transport.pull(lastSyncAt);
        const merged = this.applyRemoteDelta(delta);

        const pushDelta = computeDeltaSince(
          txEngine.getDB(),
          lastSyncAt,
          hlc.now(),
        );
        if (pushDelta.nodes.length > 0 || pushDelta.propertyDefs.length > 0) {
          const pushed = await transport.push(pushDelta);
          if (pushed.serverTime > 0) {
            hlc.receive(pushed.serverTime);
            lastSyncAt = pushed.serverTime;
          }
        } else if (delta.serverTime > lastSyncAt) {
          lastSyncAt = delta.serverTime;
        }

        return merged;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        events.emit('sync:error', { error: message });
        return null;
      }
    },
  };
}
