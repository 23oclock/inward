import type { HybridLogicalClockLike } from './types.ts';

/**
 * Hybrid Logical Clock generating monotonic, millisecond-compatible numeric timestamps.
 * Ensures local edits made on a device with a lagging wall clock still supersede
 * previously observed remote timestamps.
 */
export class HybridLogicalClock implements HybridLogicalClockLike {
  readonly deviceId: string;
  private readonly physicalClock: () => number;
  private lastTs: number;

  constructor(
    deviceId: string,
    physicalClock: () => number = () => Date.now(),
    initialLastTs = 0,
  ) {
    this.deviceId = deviceId;
    this.physicalClock = physicalClock;
    this.lastTs = initialLastTs;
  }

  /** Advance clock for a local event and return a strictly monotonic timestamp. */
  tick(): number {
    const phys = this.physicalClock();
    const next = phys > this.lastTs ? phys : this.lastTs + 1;
    this.lastTs = next;
    return next;
  }

  /** Merge a remote timestamp into the local clock without regressing. */
  receive(remoteTs: number): number {
    if (!Number.isFinite(remoteTs)) return this.now();
    const phys = this.physicalClock();
    this.lastTs = Math.max(this.lastTs, phys, remoteTs);
    return this.lastTs;
  }

  /** Read current logical time without advancing the counter. */
  now(): number {
    return Math.max(this.physicalClock(), this.lastTs);
  }
}

export function compareHlc(
  aTs: number,
  aDeviceId: string,
  bTs: number,
  bDeviceId: string,
): number {
  if (aTs !== bTs) return aTs - bTs;
  return aDeviceId.localeCompare(bDeviceId);
}
