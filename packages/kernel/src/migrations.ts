import type { PureCtx } from '@inward/core';
import type { Migration } from './types.ts';

function getVersion(raw: unknown): number {
  if (
    raw &&
    typeof raw === 'object' &&
    'version' in raw &&
    typeof (raw as { version?: unknown }).version === 'number'
  ) {
    return (raw as { version: number }).version;
  }
  return 2;
}

/**
 * Run matching migrations sequentially from the snapshot's `version` forward.
 * Each migration runs as a pure transform receiving `PureCtx`.
 */
export function runMigrations(
  raw: unknown,
  migrations: readonly Migration[],
  ctx: PureCtx,
): unknown {
  if (!raw || migrations.length === 0) return raw;

  const sorted = [...migrations].sort((a, b) => a.from - b.from || a.to - b.to);
  let current: unknown = raw;
  let version = getVersion(current);

  const visited = new Set<number>();
  while (!visited.has(version)) {
    const step = sorted.find((m) => m.from === version && m.to > m.from);
    if (!step) break;
    visited.add(version);
    current = step.migrate(current, ctx);
    version = getVersion(current);
  }

  return current;
}
