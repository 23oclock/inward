import { useCallback, useSyncExternalStore } from 'react';
import {
  computeDeltaSince,
  createEmptyDB,
  createId,
  createSeedDB,
  ensureSystemViewNodes,
  type InwardDB,
  type InwardNode,
  type PropertyDef,
  type PureCtx,
  type StorageAdapter,
} from '@inward/core';
import {
  createInwardKernel,
  type ExtensionSlots,
  type InwardKernel,
  type KernelPlugin,
  type SyncTransport,
} from '@inward/kernel';
import '../plugins/slotTypes';
import { BUILTIN_PLUGINS } from '../plugins/builtin';
import { createAdaptiveStorageAdapter } from '../utils/nativeStorage';
import { executeSync, loadSyncConfig, saveSyncConfig } from '../utils/syncClient';

const DEVICE_ID_STORAGE_KEY = 'inward_device_id_v1';
const SAFE_MODE_STORAGE_KEY = 'inward_safe_mode';

let kernelInitialized = false;
let kernelInitPromise: Promise<void> | null = null;
const EMPTY_DB_FALLBACK: InwardDB = createEmptyDB();
const EMPTY_SLOT_LIST: readonly never[] = [];

/**
 * Singleton headless microkernel instance for the client.
 */
export const clientKernel: InwardKernel = createInwardKernel();

export function isKernelInitialized(): boolean {
  return kernelInitialized;
}

/**
 * Returns true when running in Safe Mode (`?safeMode=1` or `localStorage.inward_safe_mode === '1'`).
 * In Safe Mode, non-builtin plugins are skipped during kernel initialization.
 */
export function isSafeMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('safeMode') === '1') return true;
  } catch {
    // ignore malformed URL
  }
  try {
    return window.localStorage?.getItem(SAFE_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSafeMode(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (enabled) {
      window.localStorage?.setItem(SAFE_MODE_STORAGE_KEY, '1');
    } else {
      window.localStorage?.removeItem(SAFE_MODE_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') return 'client-headless';
  try {
    const existing = window.localStorage?.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && existing.trim().length > 0) return existing;
    const next = `dev-${createId()}`;
    window.localStorage?.setItem(DEVICE_ID_STORAGE_KEY, next);
    return next;
  } catch {
    return `dev-${createId()}`;
  }
}

/**
 * Adapts `syncClient.ts` (`executeSync`) to the kernel's `SyncTransport` interface.
 */
export function createClientSyncTransport(kernel: InwardKernel = clientKernel): SyncTransport {
  return {
    async pull(since: number) {
      const cfg = loadSyncConfig();
      if (cfg.provider === 'none') {
        return { since, nodes: [], propertyDefs: [], serverTime: since };
      }
      const res = await executeSync(kernel.getDB(), cfg);
      if (res.syncedAt > 0) {
        saveSyncConfig({ ...cfg, lastSyncedAt: res.syncedAt });
      }
      const delta = computeDeltaSince(res.db, since, res.syncedAt);
      return {
        ...delta,
        serverTime: res.syncedAt,
      };
    },
    async push() {
      const cfg = loadSyncConfig();
      return {
        serverTime: cfg.lastSyncedAt || Date.now(),
        accepted: true,
      };
    },
  };
}

export interface InitClientKernelOptions {
  storage?: StorageAdapter;
  syncTransport?: SyncTransport;
  deviceId?: string;
  plugins?: KernelPlugin[];
  safeMode?: boolean;
  initialDbFactory?: (ctx: PureCtx) => InwardDB;
}

/**
 * Initializes `clientKernel` idempotently (safe under React StrictMode or repeated calls).
 */
export async function initClientKernel(options?: InitClientKernelOptions): Promise<InwardKernel> {
  if (kernelInitialized) return clientKernel;
  if (kernelInitPromise) {
    await kernelInitPromise;
    return clientKernel;
  }

  kernelInitPromise = (async () => {
    const storage = options?.storage ?? createAdaptiveStorageAdapter();
    const syncTransport = options?.syncTransport ?? createClientSyncTransport(clientKernel);
    await clientKernel.init({
      storage,
      syncTransport,
      deviceId: options?.deviceId ?? getOrCreateDeviceId(),
      plugins: [...BUILTIN_PLUGINS, ...(options?.plugins ?? [])],
      safeMode: options?.safeMode ?? isSafeMode(),
      persistDebounceMs: 800,
      syncDebounceMs: -1,
      initialDbFactory: options?.initialDbFactory ?? (() => createEmptyDB()),
    });
    kernelInitialized = true;
  })();

  try {
    await kernelInitPromise;
  } catch (err) {
    kernelInitPromise = null;
    throw err;
  }

  return clientKernel;
}

/**
 * Resets the kernel vault to the built-in seed dataset and ensures today's journal exists.
 */
export function resetClientKernelToSeed(todayStr: string): { rootId: string } {
  clientKernel.tx(
    'resetDemoData',
    () => ensureSystemViewNodes(createSeedDB()),
    { source: 'user', recordHistory: true },
  );
  const todayRes = clientKernel.nodes.ensureJournal(todayStr, {
    source: 'user',
    recordHistory: false,
    triggerSync: false,
  });
  return { rootId: todayRes.node.id };
}

/**
 * Subscribes to a single `InwardNode` via `useSyncExternalStore` and `kernel.subscribeNode` (O(1) per edit).
 */
export function useKernelNode(nodeId: string | null | undefined): InwardNode | undefined {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!nodeId) return () => {};
      return clientKernel.subscribeNode(nodeId, onStoreChange);
    },
    [nodeId],
  );

  const getSnapshot = useCallback(
    () => (nodeId && kernelInitialized ? clientKernel.getNode(nodeId) : undefined),
    [nodeId],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to the kernel's `InwardDB` snapshot via `useSyncExternalStore`.
 */
export function useKernelDB(): InwardDB {
  const subscribe = useCallback((onStoreChange: () => void) => {
    return clientKernel.subscribe(() => onStoreChange());
  }, []);

  const getSnapshot = useCallback(
    () => (kernelInitialized ? clientKernel.getDB() : EMPTY_DB_FALLBACK),
    [],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes only to `db.propertyDefs` so ordinary block text edits cause 0 re-renders.
 */
export function useKernelPropertyDefs(): Record<string, PropertyDef> {
  const subscribe = useCallback((onStoreChange: () => void) => {
    return clientKernel.subscribe(() => onStoreChange());
  }, []);

  const getSnapshot = useCallback(
    () => (kernelInitialized ? clientKernel.getDB().propertyDefs : EMPTY_DB_FALLBACK.propertyDefs),
    [],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to contributions registered in an `ExtensionSlots` slot.
 */
export function useSlotContributions<K extends keyof ExtensionSlots>(
  slot: K,
): readonly ExtensionSlots[K][] {
  const subscribe = useCallback((onStoreChange: () => void) => {
    return clientKernel.extensions.subscribe(onStoreChange);
  }, []);

  const getSnapshot = useCallback(
    () =>
      kernelInitialized
        ? clientKernel.extensions.getSlot(slot)
        : (EMPTY_SLOT_LIST as readonly ExtensionSlots[K][]),
    [slot],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
