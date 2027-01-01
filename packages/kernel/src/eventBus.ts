import type { Disposable, EventBusLike } from './types.ts';

export type EventErrorHandler = (event: string, error: unknown) => void;

/**
 * Strongly-typed in-memory event bus with per-listener error isolation and Disposable handles.
 */
export class TypedEventBus<TEvents extends object>
  implements EventBusLike<TEvents>
{
  private readonly listeners = new Map<
    keyof TEvents,
    Set<(payload: never) => void>
  >();
  private readonly onError?: EventErrorHandler;

  constructor(onError?: EventErrorHandler) {
    this.onError = onError;
  }

  on<K extends keyof TEvents>(
    event: K,
    handler: (payload: TEvents[K]) => void,
  ): Disposable {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const fn = handler as (payload: never) => void;
    set.add(fn);

    return {
      dispose: () => {
        const current = this.listeners.get(event);
        if (!current) return;
        current.delete(fn);
        if (current.size === 0) {
          this.listeners.delete(event);
        }
      },
    };
  }

  once<K extends keyof TEvents>(
    event: K,
    handler: (payload: TEvents[K]) => void,
  ): Disposable {
    let handle: Disposable | null = null;
    handle = this.on(event, (payload) => {
      handle?.dispose();
      handler(payload);
    });
    return handle;
  }

  emit<K extends keyof TEvents>(event: K, payload: TEvents[K]): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;

    // Snapshot listeners so unsubscribes inside handlers do not skip siblings.
    for (const fn of Array.from(set)) {
      try {
        (fn as (p: TEvents[K]) => void)(payload);
      } catch (err) {
        this.onError?.(String(event), err);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
