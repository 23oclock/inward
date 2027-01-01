import type {
  DatabaseView,
  GtdTaskBuckets,
  InwardClipboardPayload,
  InwardDB,
  InwardNode,
  LinkedReferenceGroup,
  LocalSyncState,
  MergeResult,
  NodeOperationResult,
  NodeViewConfig,
  OpResult,
  OutboxEntry,
  PropertyDef,
  PropertyType,
  PropertyValue,
  PureCtx,
  SearchResult,
  SelectOption,
  SerializedNodeSubtree,
  StorageAdapter,
  SyncCursorState,
  SyncDelta,
  TableGroup,
  TableRow,
  TaskPriority,
  TodoStatus,
  TrashSummary,
} from '@inward/core';

export type Unsubscribe = () => void;

export interface Disposable {
  dispose(): void;
}

export type DisposableLike = Disposable | (() => void);

/**
 * Strongly-typed extension slot registry.
 * Intentionally empty in `@inward/kernel` (zero React/DOM dependencies);
 * consumer packages (e.g. `@inward/client`) augment this interface via declaration merging.
 */
export interface ExtensionSlots {}

export interface NodePatch {
  nodeId: string;
  before: InwardNode | undefined;
  after: InwardNode | undefined;
}

export interface PropertyDefPatch {
  id: string;
  before: PropertyDef | undefined;
  after: PropertyDef | undefined;
}

export type TxSource = 'user' | 'plugin' | 'ai' | 'sync';

export interface TxOptions {
  source?: TxSource;
  pluginId?: string;
  /** Transactions sharing the same `batchId` coalesce into a single undo entry. */
  batchId?: string;
  /** Whether to push onto the undo stack. Defaults to `source !== 'sync'`. */
  recordHistory?: boolean;
  /** Whether to schedule auto-sync. Defaults to `true` (and `false` for `source === 'sync'`). */
  triggerSync?: boolean;
  /** Opaque UI metadata (e.g., cursor/selection state) returned verbatim on undo/redo. */
  meta?: { before?: unknown; after?: unknown };
  /** Optional candidate node IDs touched by this transaction to avoid full-DB diffing. */
  affectedNodeIds?:
    | readonly string[]
    | ((prevDb: InwardDB, nextDb: InwardDB) => readonly string[] | undefined);
}

export interface TxRecord {
  id: string;
  label: string;
  source: TxSource;
  pluginId?: string;
  batchId?: string;
  timestamp: number;
  patches: NodePatch[];
  propertyDefPatches: PropertyDefPatch[];
  meta?: TxOptions['meta'];
}

export interface UndoResult {
  applied: boolean;
  tx?: TxRecord;
  conflicts: string[];
  meta?: unknown;
}

export interface KernelEvents {
  'persist:error': { error: unknown };
  'persist:saved': { version: number };
  'tx:applied': { tx: TxRecord };
  'tx:undone': { tx: TxRecord; conflicts: string[] };
  'tx:redone': { tx: TxRecord; conflicts: string[] };
  'sync:completed': { mergedCount: number; changedLocal: boolean; changedRemote: boolean };
  'sync:error': { error: string };
  'plugin:activated': { pluginId: string; durationMs: number };
  'plugin:deactivated': { pluginId: string };
  'plugin:error': {
    pluginId: string;
    phase: 'activate' | 'deactivate' | 'migrate' | 'handler';
    error: string;
  };
  'app:ready': Record<string, never>;
}

export type PluginCapability =
  | 'nodes:read'
  | 'nodes:write'
  | 'ui:slots'
  | 'commands'
  | 'network'
  | 'storage';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  engine: string;
  builtin?: boolean;
  capabilities?: PluginCapability[];
  dataVersion?: number;
}

export interface PluginLocalStorage {
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
  delete(key: string): void;
  keys(): string[];
  clear(): void;
}

export interface PluginContext {
  readonly kernel: InwardKernel;
  readonly storage: PluginLocalStorage;
  track(disposable: DisposableLike): void;
  registerCommand<TArgs = unknown>(cmd: CommandDefinition<TArgs>): Disposable;
  registerExtension<K extends keyof ExtensionSlots>(
    slot: K,
    contribution: ExtensionSlots[K],
  ): Disposable;
  on<K extends keyof KernelEvents>(
    event: K,
    handler: (payload: KernelEvents[K]) => void,
  ): Disposable;
}

export interface KernelPlugin {
  readonly manifest: PluginManifest;
  activate(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
  migrateData?(fromVersion: number, ctx: PluginContext): void | Promise<void>;
}

export interface CommandContext {
  kernel: InwardKernel;
  ui: Readonly<Record<string, unknown>>;
}

export interface CommandDefinition<TArgs = unknown> {
  id: string;
  title: string;
  description?: string;
  category?: string;
  argsSchema?: Record<string, unknown>;
  defaultShortcut?: string;
  when?: (ctx: CommandContext) => boolean;
  run: (ctx: CommandContext, args: TArgs) => void | Promise<void>;
}

export interface SyncExchangeRequest {
  stateKey: string;
  cursor?: SyncCursorState;
  delta: SyncDelta;
  fullSync: boolean;
  localVersion: number;
  outbox: LocalSyncState['outbox'];
}

export interface SyncExchangeResponse {
  cursor: SyncCursorState;
  fullSync: boolean;
  delta: SyncDelta;
}

export interface SyncTransport {
  exchange?(request: SyncExchangeRequest): Promise<SyncExchangeResponse>;
  getStateKey?(): string;
  isAutoSyncEnabled?(): boolean;
  pull?(since: number): Promise<SyncDelta>;
  push?(delta: SyncDelta): Promise<{ serverTime: number; accepted?: boolean }>;
}

export interface Migration {
  from: number;
  to: number;
  migrate: (raw: unknown, ctx: PureCtx) => unknown;
}

export interface KernelInitOptions {
  storage: StorageAdapter;
  syncTransport?: SyncTransport;
  deviceId: string;
  plugins?: KernelPlugin[];
  migrations?: Migration[];
  safeMode?: boolean;
  clock?: () => number;
  persistDebounceMs?: number;
  syncDebounceMs?: number;
  syncRetryDelayMs?: number;
  maxSyncRetries?: number;
  onPostSync?: (result: MergeResult) => void;
  verifyDiff?: boolean;
  initialDbFactory?: (ctx: PureCtx) => InwardDB;
}

export interface NodeService {
  get(id: string): InwardNode | undefined;
  findByTitle(title: string): InwardNode | undefined;
  ensureRoot(title: string, options?: TxOptions): { node: InwardNode; created: boolean };
  ensureJournal(dateStr: string, options?: TxOptions): { node: InwardNode; created: boolean };
  renameRoot(rootId: string, newTitle: string, options?: TxOptions): OpResult;
  promoteToRoot(nodeId: string, options?: TxOptions): { rootId: string | null };
  createChild(
    parentId: string,
    afterChildId?: string | null,
    content?: string,
    options?: TxOptions,
  ): { nodeId: string | null };
  updateContent(nodeId: string, content: string, options?: TxOptions): OpResult;
  toggleFavorite(nodeId: string, options?: TxOptions): OpResult;
  toggleFullWidth(nodeId: string, options?: TxOptions): OpResult;
  toggleTodo(nodeId: string, options?: TxOptions): OpResult;
  cycleTaskStatus(nodeId: string, options?: TxOptions): OpResult;
  setTaskStatus(nodeId: string, status: TodoStatus | null, options?: TxOptions): OpResult;
  updateTaskMeta(
    nodeId: string,
    patch: {
      scheduled?: string | null;
      deadline?: string | null;
      priority?: TaskPriority | null;
      reminderOffset?: number | null;
    },
    options?: TxOptions,
  ): OpResult;
  startTimer(nodeId: string, options?: TxOptions): OpResult;
  pauseTimer(nodeId: string, options?: TxOptions): OpResult;
  toggleTimer(nodeId: string, options?: TxOptions): OpResult;
  resetTimer(nodeId: string, options?: TxOptions): OpResult;
  deleteTimeLog(nodeId: string, index: number, options?: TxOptions): OpResult;
  getAllRoots(): InwardNode[];
  getJournals(): InwardNode[];
  getNonJournalRoots(): InwardNode[];
  getFavorited(): InwardNode[];
}

export interface PasteSubtreesParams {
  parentId?: string;
  insertIndex?: number;
  replaceIds?: string[];
  subtrees: SerializedNodeSubtree[];
  propertyDefs?: Record<string, PropertyDef>;
}

export interface TreeService {
  split(nodeId: string, offset: number, options?: TxOptions): NodeOperationResult;
  mergeWithPrev(nodeId: string, visibleOrder: string[], options?: TxOptions): NodeOperationResult;
  indent(nodeId: string, options?: TxOptions): OpResult;
  outdent(nodeId: string, options?: TxOptions): OpResult;
  moveUp(nodeId: string, options?: TxOptions): OpResult;
  moveDown(nodeId: string, options?: TxOptions): OpResult;
  moveToTarget(
    sourceId: string,
    targetId: string,
    position: 'before' | 'after' | 'inside',
    options?: TxOptions,
  ): OpResult & { focusNodeId?: string; cursorOffset?: number };
  toggleCollapse(nodeId: string, options?: TxOptions): OpResult;
  orgCycle(nodeId: string, options?: TxOptions): OpResult;
  orgCycleGlobal(rootId: string, options?: TxOptions): OpResult;
  pasteSubtrees(
    params: PasteSubtreesParams,
    options?: TxOptions,
  ): { insertedIds: string[]; focusNodeId?: string; cursorOffset?: number };
  insertSubtrees(
    parentId: string,
    afterChildId: string | null,
    payload: InwardClipboardPayload,
    options?: TxOptions,
  ): { insertedIds: string[] };
}

export interface SchemaService {
  createPropertyDef(
    input: {
      id?: string;
      name: string;
      type: PropertyType;
      options?: SelectOption[];
    },
    options?: TxOptions,
  ): PropertyDef;
  updatePropertyDef(
    propId: string,
    patch: Partial<Pick<PropertyDef, 'name' | 'type' | 'options'>>,
    options?: TxOptions,
  ): OpResult;
  deletePropertyDef(propId: string, options?: TxOptions): OpResult;
  setNodeProperty(
    nodeId: string,
    propId: string,
    value: PropertyValue,
    options?: TxOptions,
  ): OpResult;
  removeNodeProperty(nodeId: string, propId: string, options?: TxOptions): OpResult;
  setNodeSchemaProperties(nodeId: string, propIds: string[], options?: TxOptions): OpResult;
  setNodeExtendsTags(nodeId: string, tagIds: string[], options?: TxOptions): OpResult;
  addNodeTag(nodeId: string, rawTag: string, options?: TxOptions): OpResult;
  removeNodeTag(nodeId: string, rawTag: string, options?: TxOptions): OpResult;
  createViewNode(
    input: {
      id?: string;
      name: string;
      config?: Partial<NodeViewConfig>;
      favorited?: boolean;
      parentId?: string | null;
    },
    options?: TxOptions,
  ): InwardNode;
  updateViewConfig(
    nodeId: string,
    patch: Partial<NodeViewConfig>,
    options?: TxOptions,
  ): OpResult;
}

export interface QueryService {
  searchAll(query: string): SearchResult[];
  searchTokens(query: string): InwardNode[];
  getBacklinks(targetIdOrTitle: string): InwardNode[];
  getLinkedReferences(rootId: string): LinkedReferenceGroup[];
  getNodesByTag(tag: string): InwardNode[];
  getJournalByDate(date: string): InwardNode | undefined;
  getGtdTasks(todayStr?: string): GtdTaskBuckets;
  queryTableRows(config: NodeViewConfig, todayStr?: string): {
    rows: TableRow[];
    groups: TableGroup[];
  };
  getTagAggregationView(tagNodeId: string): DatabaseView | null;
  getDefaultAllPagesView(): DatabaseView;
  getDefaultTasksView(): DatabaseView;
}

export interface TrashService {
  getItems(): TrashSummary;
  deleteNode(nodeId: string, options?: TxOptions): { focusNodeId?: string; cursorOffset?: number };
  deleteNodes(nodeIds: string[], options?: TxOptions): { focusNodeId?: string };
  batchDelete(
    nodeIds: string[],
    options?: TxOptions & { visibleOrder?: string[] },
  ): { deletedCount: number; skippedCount: number; focusNodeId?: string; cursorOffset?: number };
  restoreNode(
    nodeId: string,
    options?: TxOptions,
  ): OpResult & { restoredNodeId?: string; isRoot?: boolean };
  purgeNode(nodeId: string, options?: TxOptions): OpResult;
  emptyTrash(options?: TxOptions): OpResult;
}

export interface OutboxBatch {
  localVersion: number;
  versions: Record<string, number>;
  entries: OutboxEntry[];
  delta: SyncDelta;
}

export interface OutboxAckResult {
  acknowledged: string[];
  retained: string[];
}

export interface SyncService {
  getLastSyncAt(): number;
  isAutoSyncEnabled(): boolean;
  setPostSyncHook(hook: ((result: MergeResult) => void) | undefined): void;
  getSyncState(): LocalSyncState;
  getPendingOutboxCount(): number;
  takeOutboxBatch(): OutboxBatch;
  ackOutbox(versions: Record<string, number>): OutboxAckResult;
  setTransport(transport: SyncTransport | undefined): void;
  applyRemoteDB(remote: InwardDB): MergeResult;
  applyRemoteDelta(delta: SyncDelta): MergeResult;
  syncNow(): Promise<MergeResult | null>;
}

export interface EventBusLike<TEvents> {
  on<K extends keyof TEvents>(
    event: K,
    handler: (payload: TEvents[K]) => void,
  ): Disposable;
  once<K extends keyof TEvents>(
    event: K,
    handler: (payload: TEvents[K]) => void,
  ): Disposable;
  emit<K extends keyof TEvents>(event: K, payload: TEvents[K]): void;
}

export interface HybridLogicalClockLike {
  readonly deviceId: string;
  tick(): number;
  receive(remoteTs: number): number;
  now(): number;
}

export interface DerivedIndexesLike {
  rebuild(db: InwardDB): void;
  applyPatches(patches: NodePatch[], db: InwardDB): void;
  getBacklinkIds(targetIdOrTitle: string): ReadonlySet<string>;
  getTagNodeIds(tag: string): ReadonlySet<string>;
  getJournalId(date: string): string | undefined;
  searchTokens(query: string): string[];
}

export interface CommandRegistryLike {
  register<TArgs = unknown>(cmd: CommandDefinition<TArgs>): Disposable;
  get(id: string): CommandDefinition | undefined;
  list(ctx?: CommandContext): CommandDefinition[];
  execute<TArgs = unknown>(
    id: string,
    args?: TArgs,
    ui?: Readonly<Record<string, unknown>>,
  ): Promise<void>;
}

export interface ExtensionRegistryLike {
  register<K extends keyof ExtensionSlots>(
    slot: K,
    contribution: ExtensionSlots[K],
  ): Disposable;
  getSlot<K extends keyof ExtensionSlots>(slot: K): readonly ExtensionSlots[K][];
  subscribe(listener: () => void): Unsubscribe;
}

export interface PluginManagerLike {
  register(plugin: KernelPlugin): void;
  activateAll(safeMode?: boolean): Promise<void>;
  activate(pluginId: string): Promise<boolean>;
  deactivate(pluginId: string): Promise<void>;
  deactivateAll(): Promise<void>;
  isActive(pluginId: string): boolean;
  getErrors(): ReadonlyArray<{ pluginId: string; phase: string; error: string }>;
  getTimings(): ReadonlyMap<string, number>;
}

export interface InwardKernel {
  init(options: KernelInitOptions): Promise<void>;
  dispose(): Promise<void>;
  flushPersist(): Promise<void>;

  getDB(): InwardDB;
  getNode(id: string): InwardNode | undefined;
  subscribe(listener: (db: InwardDB, tx: TxRecord | null) => void): Unsubscribe;
  subscribeNode(
    nodeId: string,
    listener: (node: InwardNode | undefined) => void,
  ): Unsubscribe;

  tx(
    label: string,
    fn: (db: InwardDB, ctx: PureCtx) => InwardDB | OpResult,
    options?: TxOptions,
  ): OpResult;
  undo(): UndoResult;
  redo(): UndoResult;
  canUndo(): boolean;
  canRedo(): boolean;

  readonly nodes: NodeService;
  readonly tree: TreeService;
  readonly schema: SchemaService;
  readonly query: QueryService;
  readonly sync: SyncService;
  readonly trash: TrashService;

  readonly events: EventBusLike<KernelEvents>;
  readonly commands: CommandRegistryLike;
  readonly extensions: ExtensionRegistryLike;
  readonly plugins: PluginManagerLike;
  readonly indexes: DerivedIndexesLike;
  readonly hlc: HybridLogicalClockLike;
}
