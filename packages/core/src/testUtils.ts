/**
 * Deterministic clock & ID generator helpers for pure `@inward/core` tests.
 * Kept pure ES2022 (no DOM or Node-only APIs) so it compiles under `lib: ["ES2022"]`.
 */

export interface PureTestSnapshot {
  readonly now: number;
  readonly today: string;
  readonly nextId: () => string;
}

export interface DeterministicTestCtx {
  readonly now: number;
  readonly today: string;
  readonly nextId: () => string;
  advance(ms: number): number;
  setNow(ms: number): void;
  setToday(dateStr: string): void;
  snapshot(): PureTestSnapshot;
}

export function createDeterministicClock(
  startMs = 1_700_000_000_000,
  stepMs = 1000,
): {
  now: () => number;
  advance: (ms?: number) => number;
  set: (ms: number) => void;
} {
  let current = startMs;
  return {
    now: () => current,
    advance: (ms = stepMs) => {
      current += ms;
      return current;
    },
    set: (ms: number) => {
      current = ms;
    },
  };
}

export function createDeterministicIdGen(prefix = 'test_id'): () => string {
  let seq = 0;
  return () => {
    seq += 1;
    return `${prefix}_${seq}`;
  };
}

export function createTestPureCtx(options?: {
  startMs?: number;
  today?: string;
  idPrefix?: string;
}): DeterministicTestCtx {
  const clock = createDeterministicClock(options?.startMs ?? 1_700_000_000_000);
  const nextId = createDeterministicIdGen(options?.idPrefix ?? 'test_id');
  let today = options?.today ?? '2026-01-01';

  return {
    get now() {
      return clock.now();
    },
    get today() {
      return today;
    },
    nextId,
    advance(ms: number) {
      return clock.advance(ms);
    },
    setNow(ms: number) {
      clock.set(ms);
    },
    setToday(dateStr: string) {
      today = dateStr;
    },
    snapshot(): PureTestSnapshot {
      return Object.freeze({
        now: clock.now(),
        today,
        nextId,
      });
    },
  };
}
