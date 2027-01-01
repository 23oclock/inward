import type {
  Disposable,
  ExtensionRegistryLike,
  ExtensionSlots,
  Unsubscribe,
} from './types.ts';

interface SlotEntry {
  token: symbol;
  contribution: unknown;
}

const EMPTY_SLOT: readonly unknown[] = Object.freeze([]);

/**
 * Strongly-typed extension slot registry keyed by `keyof ExtensionSlots`.
 */
export class ExtensionRegistry implements ExtensionRegistryLike {
  private readonly slots = new Map<keyof ExtensionSlots, SlotEntry[]>();
  private readonly snapshotCache = new Map<keyof ExtensionSlots, readonly unknown[]>();
  private readonly listeners = new Set<() => void>();

  register<K extends keyof ExtensionSlots>(
    slot: K,
    contribution: ExtensionSlots[K],
  ): Disposable {
    const token = Symbol(String(slot));
    const list = this.slots.get(slot) ?? [];
    const next = [...list, { token, contribution }];
    this.slots.set(slot, next);
    this.snapshotCache.set(
      slot,
      Object.freeze(next.map((item) => item.contribution)),
    );
    this.notify();

    return {
      dispose: () => {
        const current = this.slots.get(slot);
        if (!current) return;
        const filtered = current.filter((item) => item.token !== token);
        if (filtered.length === 0) {
          this.slots.delete(slot);
          this.snapshotCache.delete(slot);
        } else {
          this.slots.set(slot, filtered);
          this.snapshotCache.set(
            slot,
            Object.freeze(filtered.map((item) => item.contribution)),
          );
        }
        this.notify();
      },
    };
  }

  getSlot<K extends keyof ExtensionSlots>(slot: K): readonly ExtensionSlots[K][] {
    return (this.snapshotCache.get(slot) ?? EMPTY_SLOT) as readonly ExtensionSlots[K][];
  }

  subscribe(listener: () => void): Unsubscribe {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    }.dispose;
  }

  private notify(): void {
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }
}
