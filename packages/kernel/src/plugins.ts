import type {
  CommandDefinition,
  Disposable,
  DisposableLike,
  ExtensionSlots,
  InwardKernel,
  KernelEvents,
  KernelPlugin,
  PluginContext,
  PluginLocalStorage,
  PluginManagerLike,
} from './types.ts';
import type { TypedEventBus } from './eventBus.ts';
import type { CommandRegistry } from './commands.ts';
import type { ExtensionRegistry } from './extensions.ts';

function toDisposable(item: DisposableLike): Disposable {
  if (typeof item === 'function') {
    return { dispose: item };
  }
  return item;
}

class InMemoryPluginStorage implements PluginLocalStorage {
  private readonly store = new Map<string, unknown>();

  get<T = unknown>(key: string): T | undefined {
    return this.store.get(key) as T | undefined;
  }

  set<T = unknown>(key: string, value: T): void {
    this.store.set(key, value);
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }

  clear(): void {
    this.store.clear();
  }
}

const DATA_VERSION_KEY = '__inward_plugin_data_version__';

/**
 * Plugin lifecycle manager with isolated KV storage, automatic `Disposable`
 * cleanup, `safeMode` filtering, data migration, and error isolation.
 */
export class PluginManager implements PluginManagerLike {
  private readonly registered = new Map<string, KernelPlugin>();
  private readonly activeDisposables = new Map<string, Disposable[]>();
  private readonly storages = new Map<string, PluginLocalStorage>();
  private readonly errors: Array<{ pluginId: string; phase: string; error: string }> = [];
  private readonly timings = new Map<string, number>();

  private readonly getKernel: () => InwardKernel;
  private readonly events: TypedEventBus<KernelEvents>;
  private readonly commands: CommandRegistry;
  private readonly extensions: ExtensionRegistry;

  constructor(deps: {
    getKernel: () => InwardKernel;
    events: TypedEventBus<KernelEvents>;
    commands: CommandRegistry;
    extensions: ExtensionRegistry;
  }) {
    this.getKernel = deps.getKernel;
    this.events = deps.events;
    this.commands = deps.commands;
    this.extensions = deps.extensions;
  }

  register(plugin: KernelPlugin): void {
    this.registered.set(plugin.manifest.id, plugin);
  }

  getStorage(pluginId: string): PluginLocalStorage {
    let storage = this.storages.get(pluginId);
    if (!storage) {
      storage = new InMemoryPluginStorage();
      this.storages.set(pluginId, storage);
    }
    return storage;
  }

  async activateAll(safeMode = false): Promise<void> {
    for (const plugin of this.registered.values()) {
      if (safeMode && !plugin.manifest.builtin) {
        continue;
      }
      await this.activate(plugin.manifest.id);
    }
  }

  async activate(pluginId: string): Promise<boolean> {
    const plugin = this.registered.get(pluginId);
    if (!plugin) return false;
    if (this.activeDisposables.has(pluginId)) return true;

    const tracked: Disposable[] = [];
    this.activeDisposables.set(pluginId, tracked);

    const storage = this.getStorage(pluginId);
    const ctx: PluginContext = {
      kernel: this.getKernel(),
      storage,
      track: (d: DisposableLike) => {
        tracked.push(toDisposable(d));
      },
      registerCommand: <TArgs = unknown>(cmd: CommandDefinition<TArgs>) => {
        const d = this.commands.register(cmd);
        tracked.push(d);
        return d;
      },
      registerExtension: <K extends keyof ExtensionSlots>(
        slot: K,
        contribution: ExtensionSlots[K],
      ) => {
        const d = this.extensions.register(slot, contribution);
        tracked.push(d);
        return d;
      },
      on: <K extends keyof KernelEvents>(
        event: K,
        handler: (payload: KernelEvents[K]) => void,
      ) => {
        const d = this.events.on(event, (payload) => {
          try {
            handler(payload);
          } catch (err) {
            this.recordError(pluginId, 'handler', err);
          }
        });
        tracked.push(d);
        return d;
      },
    };

    const targetVersion = plugin.manifest.dataVersion;
    if (typeof targetVersion === 'number' && plugin.migrateData) {
      const storedVersion = storage.get<number>(DATA_VERSION_KEY) ?? 0;
      if (storedVersion < targetVersion) {
        try {
          await plugin.migrateData(storedVersion, ctx);
          storage.set(DATA_VERSION_KEY, targetVersion);
        } catch (err) {
          this.recordError(pluginId, 'migrate', err);
          this.disposeTracked(pluginId);
          return false;
        }
      }
    }

    const startMs = Date.now();
    try {
      await plugin.activate(ctx);
      const durationMs = Date.now() - startMs;
      this.timings.set(pluginId, durationMs);
      this.events.emit('plugin:activated', { pluginId, durationMs });
      return true;
    } catch (err) {
      this.recordError(pluginId, 'activate', err);
      this.disposeTracked(pluginId);
      return false;
    }
  }

  async deactivate(pluginId: string): Promise<void> {
    if (!this.activeDisposables.has(pluginId)) return;
    const plugin = this.registered.get(pluginId);

    if (plugin?.deactivate) {
      try {
        await plugin.deactivate();
      } catch (err) {
        this.recordError(pluginId, 'deactivate', err);
      }
    }

    this.disposeTracked(pluginId);
    this.events.emit('plugin:deactivated', { pluginId });
  }

  async deactivateAll(): Promise<void> {
    for (const pluginId of Array.from(this.activeDisposables.keys()).reverse()) {
      await this.deactivate(pluginId);
    }
  }

  isActive(pluginId: string): boolean {
    return this.activeDisposables.has(pluginId);
  }

  getErrors(): ReadonlyArray<{ pluginId: string; phase: string; error: string }> {
    return this.errors;
  }

  getTimings(): ReadonlyMap<string, number> {
    return this.timings;
  }

  private disposeTracked(pluginId: string): void {
    const tracked = this.activeDisposables.get(pluginId);
    this.activeDisposables.delete(pluginId);
    if (!tracked) return;
    for (let i = tracked.length - 1; i >= 0; i--) {
      try {
        tracked[i].dispose();
      } catch (err) {
        this.recordError(pluginId, 'deactivate', err);
      }
    }
  }

  private recordError(
    pluginId: string,
    phase: 'activate' | 'deactivate' | 'migrate' | 'handler',
    err: unknown,
  ): void {
    const message = err instanceof Error ? err.message : String(err);
    this.errors.push({ pluginId, phase, error: message });
    this.events.emit('plugin:error', { pluginId, phase, error: message });
  }
}
