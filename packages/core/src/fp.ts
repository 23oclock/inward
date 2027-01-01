import type { InwardDB } from './types.ts';

/**
 * Explicit side-effect context injected into pure `@inward/core` functions
 * so every state transformation is 100% deterministic.
 */
export interface PureCtx {
  readonly now: number;
  readonly today: string;
  readonly nextId: () => string;
}

/** Explicit result wrapper for operations that can fail predictably without throwing. */
export type OpResult<T = InwardDB> =
  | { ok: true; db: T }
  | { ok: false; code: string; message: string };

/** Composable state transform function. */
export type DbTransform = (db: InwardDB, ctx: PureCtx) => InwardDB;

/** Compose multiple pure DB transforms left-to-right. */
export function pipeDb(
  initial: InwardDB,
  ctx: PureCtx,
  ...fns: DbTransform[]
): InwardDB {
  return fns.reduce((acc, fn) => fn(acc, ctx), initial);
}

export function formatDateYYYYMMDD(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function generateRuntimeId(): string {
  const gCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof gCrypto?.randomUUID === 'function') {
    return gCrypto.randomUUID();
  }
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Transitional default context reading wall-clock time and runtime IDs.
 * Tests and `@inward/kernel` pass an explicit `PureCtx` (HLC + deterministic IDs).
 */
export function defaultCtx(now = Date.now()): PureCtx {
  return {
    now,
    today: formatDateYYYYMMDD(new Date(now)),
    nextId: generateRuntimeId,
  };
}

export function resolveCtx(ctx?: Partial<PureCtx>): PureCtx {
  if (
    ctx &&
    typeof ctx.now === 'number' &&
    typeof ctx.today === 'string' &&
    typeof ctx.nextId === 'function'
  ) {
    return ctx as PureCtx;
  }
  const base = defaultCtx(ctx?.now);
  return {
    now: ctx?.now ?? base.now,
    today: ctx?.today ?? base.today,
    nextId: ctx?.nextId ?? base.nextId,
  };
}
