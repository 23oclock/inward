import type { InwardDB, InwardNode, TaskTimeLog } from '../../types.ts';
import { extractBlockRefs, parseTodoPrefix, setTaskStatusInContent } from '../../parser.ts';
import { resolveCtx, type PureCtx } from '../../fp.ts';
import { mergeRefsWithTags, mergeStructuredTags } from '../internal.ts';

export function getNodeTrackedMs(
  node: Pick<InwardNode, 'trackedMs' | 'timerStartedAt'> | undefined,
  nowMs?: number,
  ctx?: Partial<PureCtx>,
): number {
  if (!node) return 0;
  const base = Math.max(0, node.trackedMs ?? 0);
  if (typeof node.timerStartedAt === 'number' && node.timerStartedAt > 0) {
    const resolvedNow = nowMs ?? resolveCtx(ctx).now;
    return base + Math.max(0, resolvedNow - node.timerStartedAt);
  }
  return base;
}

export function formatTrackedDuration(
  ms: number,
  options?: { showSeconds?: boolean },
): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (options?.showSeconds) {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }
  if (totalSec === 0) return '0s';
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin > 0 ? `${h}h ${remMin}m` : `${h}h`;
}

export function formatDurationMarkdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec === 0) return '';
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0) parts.push(`${s}s`);
  return parts.join(' ');
}

export function parseDurationMarkdown(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const mins = Number.parseInt(trimmed, 10);
    return mins > 0 ? mins * 60_000 : null;
  }
  let totalSec = 0;
  let matched = false;
  const regex = /(\d+)\s*(h|m|s)/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(trimmed)) !== null) {
    matched = true;
    const val = Number.parseInt(m[1], 10);
    const unit = m[2].toLowerCase();
    if (unit === 'h') totalSec += val * 3600;
    else if (unit === 'm') totalSec += val * 60;
    else if (unit === 's') totalSec += val;
  }
  if (!matched || totalSec <= 0) return null;
  return totalSec * 1000;
}

export function settleRunningTimer(
  node: InwardNode,
  now: number,
): Partial<Pick<InwardNode, 'trackedMs' | 'timerStartedAt' | 'timeLogs'>> {
  if (typeof node.timerStartedAt === 'number' && node.timerStartedAt > 0) {
    const base = Math.max(0, node.trackedMs ?? 0);
    const elapsed = Math.max(0, now - node.timerStartedAt);
    if (elapsed >= 1000) {
      const nextLogs = [...(node.timeLogs ?? []), { start: node.timerStartedAt, end: now }];
      return { trackedMs: base + elapsed, timerStartedAt: null, timeLogs: nextLogs };
    }
    return { trackedMs: base + elapsed, timerStartedAt: null };
  }
  return {};
}

export function getNodeTimeBounds(
  node: Pick<InwardNode, 'timeLogs' | 'timerStartedAt' | 'completedAt'> | undefined,
): { startedAt: number | null; endedAt: number | null } {
  if (!node) return { startedAt: null, endedAt: null };
  let startedAt: number | null = null;
  let endedAt: number | null = null;
  for (const log of node.timeLogs ?? []) {
    if (startedAt === null || log.start < startedAt) startedAt = log.start;
    if (endedAt === null || log.end > endedAt) endedAt = log.end;
  }
  if (typeof node.timerStartedAt === 'number' && node.timerStartedAt > 0) {
    if (startedAt === null || node.timerStartedAt < startedAt) {
      startedAt = node.timerStartedAt;
    }
    // While actively running, there is no finalized end time yet
    endedAt = null;
  } else if (endedAt === null && typeof node.completedAt === 'number') {
    endedAt = node.completedAt;
  }
  return { startedAt, endedAt };
}

export function formatDateTimeShort(
  ts: number,
  referenceYear?: number,
  showSeconds = false,
  ctx?: Partial<PureCtx>,
): string {
  const refYear = referenceYear ?? new Date(resolveCtx(ctx).now).getFullYear();
  const dt = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = dt.getFullYear();
  const m = pad(dt.getMonth() + 1);
  const d = pad(dt.getDate());
  const hh = pad(dt.getHours());
  const mm = pad(dt.getMinutes());
  const timeStr = showSeconds ? `${hh}:${mm}:${pad(dt.getSeconds())}` : `${hh}:${mm}`;
  return y === refYear ? `${m}/${d} ${timeStr}` : `${y}/${m}/${d} ${timeStr}`;
}

export function formatTimeLogsMarkdown(logs: TaskTimeLog[]): string {
  const fmt = (ts: number) => {
    const dt = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  };
  return logs.map((l) => `${fmt(l.start)}--${fmt(l.end)}`).join(', ');
}

export function parseTimeLogsMarkdown(raw: string): TaskTimeLog[] {
  const logs: TaskTimeLog[] = [];
  const parts = raw.split(',');
  const re =
    /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})--(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/;
  for (const part of parts) {
    const m = part.trim().match(re);
    if (!m) continue;
    const start = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6]),
    ).getTime();
    const end = new Date(
      Number(m[7]),
      Number(m[8]) - 1,
      Number(m[9]),
      Number(m[10]),
      Number(m[11]),
      Number(m[12]),
    ).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      logs.push({ start, end });
    }
  }
  return logs;
}

export function startNodeTimer(
  db: InwardDB,
  nodeId: string,
  now?: number,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt) return db;
  if (typeof target.timerStartedAt === 'number' && target.timerStartedAt > 0) {
    return db;
  }

  const ts = now ?? resolveCtx(ctx).now;
  const nextNodes: Record<string, InwardNode> = { ...db.nodes };
  // Single-focus: auto-pause any other currently running task timer
  for (const [id, n] of Object.entries(db.nodes)) {
    if (id !== nodeId && !n.deletedAt && typeof n.timerStartedAt === 'number' && n.timerStartedAt > 0) {
      nextNodes[id] = {
        ...n,
        ...settleRunningTimer(n, ts),
        updatedAt: ts,
      };
    }
  }

  const currentStatus = parseTodoPrefix(target.content).status;
  const shouldPromoteToDoing =
    currentStatus !== null &&
    currentStatus !== 'DOING' &&
    currentStatus !== 'DONE' &&
    currentStatus !== 'CANCELED';
  const nextContent = shouldPromoteToDoing
    ? setTaskStatusInContent(target.content, 'DOING')
    : target.content;
  const nextTags = shouldPromoteToDoing
    ? mergeStructuredTags(target.tags, target.content, nextContent)
    : target.tags;

  nextNodes[nodeId] = {
    ...target,
    ...(shouldPromoteToDoing
      ? {
          content: nextContent,
          refs: mergeRefsWithTags(nextContent, nextTags),
          nodeRefs: extractBlockRefs(nextContent),
          tags: nextTags,
        }
      : {}),
    trackedMs: Math.max(0, target.trackedMs ?? 0),
    timerStartedAt: ts,
    updatedAt: ts,
  };
  return { ...db, nodes: nextNodes };
}

export function pauseNodeTimer(
  db: InwardDB,
  nodeId: string,
  now?: number,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt) return db;
  if (typeof target.timerStartedAt !== 'number' || target.timerStartedAt <= 0) {
    return db;
  }
  const ts = now ?? resolveCtx(ctx).now;
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...target,
        ...settleRunningTimer(target, ts),
        updatedAt: ts,
      },
    },
  };
}

export function toggleNodeTimer(
  db: InwardDB,
  nodeId: string,
  now?: number,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt) return db;
  const ts = now ?? resolveCtx(ctx).now;
  if (typeof target.timerStartedAt === 'number' && target.timerStartedAt > 0) {
    return pauseNodeTimer(db, nodeId, ts, ctx);
  }
  return startNodeTimer(db, nodeId, ts, ctx);
}

export function resetNodeTimer(
  db: InwardDB,
  nodeId: string,
  now?: number,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt) return db;
  if (
    (target.trackedMs ?? 0) === 0 &&
    !target.timerStartedAt &&
    !(target.timeLogs && target.timeLogs.length > 0)
  ) {
    return db;
  }
  const ts = now ?? resolveCtx(ctx).now;
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...target,
        trackedMs: 0,
        timerStartedAt: null,
        timeLogs: [],
        updatedAt: ts,
      },
    },
  };
}

export function deleteNodeTimeLog(
  db: InwardDB,
  nodeId: string,
  logIndex: number,
  now?: number,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const target = db.nodes[nodeId];
  if (!target || target.deletedAt || !target.timeLogs) return db;
  if (logIndex < 0 || logIndex >= target.timeLogs.length) return db;
  const ts = now ?? resolveCtx(ctx).now;
  const removed = target.timeLogs[logIndex];
  const nextLogs = target.timeLogs.filter((_, i) => i !== logIndex);
  const removedMs = Math.max(0, removed.end - removed.start);
  const nextTrackedMs = Math.max(0, (target.trackedMs ?? 0) - removedMs);
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...target,
        timeLogs: nextLogs,
        trackedMs: nextTrackedMs,
        updatedAt: ts,
      },
    },
  };
}
