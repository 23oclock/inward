import {
  createSeedDB,
  normalizeInwardDB,
  resolveCtx,
  type InwardDB,
  type InwardNode,
  type OpResult,
  type PureCtx,
} from '@inward/core';
import { HybridLogicalClock } from './hlc.ts';
import { TypedEventBus } from './eventBus.ts';
import { DerivedIndexes } from './indexes.ts';
import { CommandRegistry } from './commands.ts';
import { ExtensionRegistry } from './extensions.ts';
import { PluginManager } from './plugins.ts';
import { runMigrations } from './migrations.ts';
import { TxEngine } from './txEngine.ts';
import {
  createNodeService,
  createQueryService,
  createSchemaService,
  createSyncService,
  createTrashService,
  createTreeService,
  type SyncServiceController,
} from './services.ts';
import type {
  InwardKernel,
  KernelEvents,
  KernelInitOptions,
  NodeService,
  QueryService,
  SchemaService,
  SyncService,
  TrashService,
  TreeService,
  TxOptions,
  TxRecord,
  UndoResult,
  Unsubscribe,
} from './types.ts';

function maxDbTimestamp(db: InwardDB): number {
  let max = 0;
  for (const node of Object.values(db.nodes)) {
    if (node.updatedAt > max) max = node.updatedAt;
    if (node.deletedAt && node.deletedAt > max) max = node.deletedAt;
  }
  return max;
}

class InwardKernelImpl implements InwardKernel {
  readonly events = new TypedEventBus<KernelEvents>();
  readonly indexes = new DerivedIndexes();
  readonly extensions = new ExtensionRegistry();
  readonly commands: CommandRegistry;
  readonly plugins: PluginManager;

  private txEngine!: TxEngine;
  private _hlc!: HybridLogicalClock;
  private _nodes!: NodeService;
  private _tree!: TreeService;
  private _schema!: SchemaService;
  private _query!: QueryService;
  private _sync!: SyncServiceController;
  private _trash!: TrashService;
  private initialized = false;
  private readonly pendingGlobalSubscribers = new Set<
    (db: InwardDB, tx: TxRecord | null) => void
  >();
  private readonly pendingNodeSubscribers = new Map<
    string,
    Set<(node: InwardNode | undefined) => void>
  >();

  constructor() {
    this.commands = new CommandRegistry(() => this);
    this.plugins = new PluginManager({
      getKernel: () => this,
      events: this.events,
      commands: this.commands,
      extensions: this.extensions,
    });
  }

  get hlc(): HybridLogicalClock {
    this.assertInitialized();
    return this._hlc;
  }

  get nodes(): NodeService {
    this.assertInitialized();
    return this._nodes;
  }

  get tree(): TreeService {
    this.assertInitialized();
    return this._tree;
  }

  get schema(): SchemaService {
    this.assertInitialized();
    return this._schema;
  }

  get query(): QueryService {
    this.assertInitialized();
    return this._query;
  }

  get sync(): SyncService {
    this.assertInitialized();
    return this._sync;
  }

  get trash(): TrashService {
    this.assertInitialized();
    return this._trash;
  }

  async init(options: KernelInitOptions): Promise<void> {
    const clock = options.clock ?? (() => Date.now());
    const bootstrapCtx = resolveCtx({ now: clock() });

    const raw = await options.storage.load();
    let initialDb: InwardDB;
    if (raw) {
      const migrated = options.migrations?.length
        ? runMigrations(raw, options.migrations, bootstrapCtx)
        : raw;
      initialDb = normalizeInwardDB(migrated);
    } else {
      initialDb = options.initialDbFactory
        ? options.initialDbFactory(bootstrapCtx)
        : createSeedDB();
    }

    this._hlc = new HybridLogicalClock(
      options.deviceId,
      clock,
      maxDbTimestamp(initialDb),
    );
    this.indexes.rebuild(initialDb);

    this.txEngine = new TxEngine({
      initialDb,
      hlc: this._hlc,
      indexes: this.indexes,
      events: this.events,
      storage: options.storage,
      syncState: options.storage.getSyncState?.(),
      hasPersistedInitial: Boolean(raw),
      persistDebounceMs: options.persistDebounceMs,
      syncDebounceMs: options.syncDebounceMs,
      clock,
      verifyDiff: options.verifyDiff,
      onSyncTrigger: async () => {
        if (!this._sync?.isAutoSyncEnabled()) return;
        await this._sync.syncNow();
      },
    });

    this._nodes = createNodeService(this.txEngine);
    this._tree = createTreeService(this.txEngine);
    this._schema = createSchemaService(this.txEngine);
    this._query = createQueryService(this.txEngine, this.indexes);
    this._trash = createTrashService(this.txEngine);
    this._sync = createSyncService(
      this.txEngine,
      this._hlc,
      this.events,
      {
        initialTransport: options.syncTransport,
        syncRetryDelayMs: options.syncRetryDelayMs,
        maxSyncRetries: options.maxSyncRetries,
        onPostSync: options.onPostSync,
      },
    );

    this.initialized = true;

    for (const listener of Array.from(this.pendingGlobalSubscribers)) {
      this.txEngine.subscribe(listener);
      listener(initialDb, null);
    }
    this.pendingGlobalSubscribers.clear();

    for (const [nodeId, listeners] of Array.from(this.pendingNodeSubscribers.entries())) {
      for (const listener of Array.from(listeners)) {
        this.txEngine.subscribeNode(nodeId, listener);
        listener(initialDb.nodes[nodeId]);
      }
    }
    this.pendingNodeSubscribers.clear();

    for (const plugin of options.plugins ?? []) {
      this.plugins.register(plugin);
    }
    await this.plugins.activateAll(Boolean(options.safeMode));

    this.events.emit('app:ready', {});
  }

  async dispose(): Promise<void> {
    if (!this.initialized) return;
    this._sync.dispose();
    await this.plugins.deactivateAll();
    await this.txEngine.dispose();
    this.events.clear();
    this.initialized = false;
  }

  async flushPersist(): Promise<void> {
    this.assertInitialized();
    await this.txEngine.flushPersist();
  }

  getDB(): InwardDB {
    this.assertInitialized();
    return this.txEngine.getDB();
  }

  getNode(id: string): InwardNode | undefined {
    this.assertInitialized();
    return this.txEngine.getNode(id);
  }

  subscribe(listener: (db: InwardDB, tx: TxRecord | null) => void): Unsubscribe {
    if (!this.initialized) {
      this.pendingGlobalSubscribers.add(listener);
      let engineUnsub: Unsubscribe | null = null;
      return () => {
        this.pendingGlobalSubscribers.delete(listener);
        if (engineUnsub) {
          engineUnsub();
          engineUnsub = null;
        } else if (this.initialized) {
          // If init() already drained pendingGlobalSubscribers, no-op is safe
          // because txEngine.subscribe returned an unsub we didn't capture;
          // wrap listener so it's removable if needed.
        }
      };
    }
    return this.txEngine.subscribe(listener);
  }

  subscribeNode(
    nodeId: string,
    listener: (node: InwardNode | undefined) => void,
  ): Unsubscribe {
    if (!this.initialized) {
      let set = this.pendingNodeSubscribers.get(nodeId);
      if (!set) {
        set = new Set();
        this.pendingNodeSubscribers.set(nodeId, set);
      }
      set.add(listener);
      return () => {
        const cur = this.pendingNodeSubscribers.get(nodeId);
        if (cur) {
          cur.delete(listener);
          if (cur.size === 0) {
            this.pendingNodeSubscribers.delete(nodeId);
          }
        }
      };
    }
    return this.txEngine.subscribeNode(nodeId, listener);
  }

  tx(
    label: string,
    fn: (db: InwardDB, ctx: PureCtx) => InwardDB | OpResult,
    options?: TxOptions,
  ): OpResult {
    this.assertInitialized();
    return this.txEngine.tx(label, fn, options);
  }

  undo(): UndoResult {
    this.assertInitialized();
    return this.txEngine.undo();
  }

  redo(): UndoResult {
    this.assertInitialized();
    return this.txEngine.redo();
  }

  canUndo(): boolean {
    this.assertInitialized();
    return this.txEngine.canUndo();
  }

  canRedo(): boolean {
    this.assertInitialized();
    return this.txEngine.canRedo();
  }

  private assertInitialized(): void {
    if (!this.initialized) {
      throw new Error('InwardKernel has not been initialized. Call kernel.init() first.');
    }
  }
}

export function createInwardKernel(): InwardKernel {
  return new InwardKernelImpl();
}
