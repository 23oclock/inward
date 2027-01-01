import type {
  GtdTaskBuckets,
  GtdTaskItem,
  InwardDB,
  InwardNode,
  TaskPriority,
  TodoStatus,
} from '../../types.ts';
import {
  cycleGtdStatus,
  extractBlockRefs,
  parseTodoPrefix,
  setTaskStatusInContent,
  toggleTodoStatus,
} from '../../parser.ts';
import { resolveCtx, type PureCtx } from '../../fp.ts';
import { mergeRefsWithTags, mergeStructuredTags } from '../internal.ts';
import { getTodayDateString } from '../node/predicates.ts';
import { settleRunningTimer } from './timer.ts';

export function extractDatePart(value?: string | null): string {
  if (!value) return '';
  const m = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

export function extractTimePart(value?: string | null): string {
  if (!value) return '';
  const m = value.trim().match(/^\d{4}-\d{2}-\d{2}\s+(\d{2}:\d{2})$/);
  return m ? m[1] : '';
}

export function combineDateAndTime(
  datePart?: string | null,
  timePart?: string | null,
): string | null {
  const d = extractDatePart(datePart);
  if (!d) return null;
  const t = (timePart || '').trim();
  if (/^\d{2}:\d{2}$/.test(t)) {
    return `${d} ${t}`;
  }
  return d;
}

export function parseScheduleTimestamp(
  value?: string | null,
  defaultTimeIfDateOnly = '09:00',
): number | null {
  const d = extractDatePart(value);
  if (!d) return null;
  const [y, m, day] = d.split('-').map(Number);
  const t = extractTimePart(value) || defaultTimeIfDateOnly;
  const [hh, mm] = t.split(':').map(Number);
  if (
    !Number.isFinite(y) ||
    !Number.isFinite(m) ||
    !Number.isFinite(day) ||
    !Number.isFinite(hh) ||
    !Number.isFinite(mm)
  ) {
    return null;
  }
  return new Date(y, m - 1, day, hh, mm, 0, 0).getTime();
}

export function computeReminderTimestamp(
  scheduled?: string | null,
  reminderOffset?: number | null,
): number | null {
  if (typeof reminderOffset !== 'number' || !Number.isFinite(reminderOffset) || reminderOffset < 0) {
    return null;
  }
  if (!extractTimePart(scheduled)) {
    return null;
  }
  const baseMs = parseScheduleTimestamp(scheduled);
  if (baseMs === null) return null;
  return baseMs - reminderOffset * 60_000;
}

export function isScheduleOverdue(
  value?: string | null,
  now?: Date,
  ctx?: Partial<PureCtx>,
): boolean {
  const d = extractDatePart(value);
  if (!d) return false;
  const resolved = resolveCtx(ctx);
  const nowDate = now ?? new Date(resolved.now);
  const t = extractTimePart(value);
  if (t) {
    const ts = parseScheduleTimestamp(value);
    return ts !== null && ts < nowDate.getTime();
  }
  const todayStr = now ? getTodayDateString(now) : resolved.today;
  return d < todayStr;
}

function cascadeTerminalStatusToActiveSubtasks(
  nodes: Record<string, InwardNode>,
  parentId: string,
  terminalStatus: 'DONE' | 'CANCELED',
  now: number,
  seen = new Set<string>(),
): void {
  const parent = nodes[parentId];
  if (!parent) return;
  for (const cid of parent.children) {
    if (seen.has(cid)) continue;
    seen.add(cid);
    const child = nodes[cid];
    if (!child || child.deletedAt) continue;

    const childStatus = parseTodoPrefix(child.content).status;
    if (
      childStatus === 'TODO' ||
      childStatus === 'DOING' ||
      childStatus === 'WAITING' ||
      childStatus === 'SOMEDAY'
    ) {
      const nextContent = setTaskStatusInContent(child.content, terminalStatus);
      const childTags = mergeStructuredTags(child.tags, child.content, nextContent);
      nodes[cid] = {
        ...child,
        content: nextContent,
        refs: mergeRefsWithTags(nextContent, childTags),
        nodeRefs: extractBlockRefs(nextContent),
        tags: childTags,
        ...settleRunningTimer(child, now),
        completedAt: terminalStatus === 'DONE' ? now : null,
        updatedAt: now,
      };
    }

    if (child.children.length > 0) {
      cascadeTerminalStatusToActiveSubtasks(nodes, cid, terminalStatus, now, seen);
    }
  }
}

export function toggleNodeTodo(
  db: InwardDB,
  nodeId: string,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;
  const nextContent = toggleTodoStatus(node.content);
  const nextStatus = parseTodoPrefix(nextContent).status;
  const { now } = resolveCtx(ctx);
  const nextTags = mergeStructuredTags(node.tags, node.content, nextContent);
  const nextNodes: Record<string, InwardNode> = {
    ...db.nodes,
    [nodeId]: {
      ...node,
      content: nextContent,
      refs: mergeRefsWithTags(nextContent, nextTags),
      nodeRefs: extractBlockRefs(nextContent),
      tags: nextTags,
      ...(nextStatus === 'DONE' ? settleRunningTimer(node, now) : {}),
      completedAt: nextStatus === 'DONE' ? now : null,
      updatedAt: now,
    },
  };
  if (nextStatus === 'DONE') {
    cascadeTerminalStatusToActiveSubtasks(nextNodes, nodeId, 'DONE', now);
  }
  return { ...db, nodes: nextNodes };
}

export function cycleNodeTaskStatus(
  db: InwardDB,
  nodeId: string,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;
  const nextContent = cycleGtdStatus(node.content);
  const nextStatus = parseTodoPrefix(nextContent).status;
  const { now } = resolveCtx(ctx);
  const nextTags = mergeStructuredTags(node.tags, node.content, nextContent);
  const nextNodes: Record<string, InwardNode> = {
    ...db.nodes,
    [nodeId]: {
      ...node,
      content: nextContent,
      refs: mergeRefsWithTags(nextContent, nextTags),
      nodeRefs: extractBlockRefs(nextContent),
      tags: nextTags,
      ...(nextStatus === 'DONE' || nextStatus === 'CANCELED' || nextStatus === null
        ? settleRunningTimer(node, now)
        : {}),
      completedAt: nextStatus === 'DONE' ? now : null,
      updatedAt: now,
    },
  };
  if (nextStatus === 'DONE') {
    cascadeTerminalStatusToActiveSubtasks(nextNodes, nodeId, 'DONE', now);
  }
  return { ...db, nodes: nextNodes };
}

export function setNodeTaskStatus(
  db: InwardDB,
  nodeId: string,
  status: TodoStatus | null,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;
  const nextContent = setTaskStatusInContent(node.content, status);
  const { now } = resolveCtx(ctx);
  const nextTags = mergeStructuredTags(node.tags, node.content, nextContent);
  const nextNodes: Record<string, InwardNode> = {
    ...db.nodes,
    [nodeId]: {
      ...node,
      content: nextContent,
      refs: mergeRefsWithTags(nextContent, nextTags),
      nodeRefs: extractBlockRefs(nextContent),
      tags: nextTags,
      ...(status === 'DONE' || status === 'CANCELED' || status === null
        ? settleRunningTimer(node, now)
        : {}),
      completedAt: status === 'DONE' ? now : null,
      updatedAt: now,
    },
  };
  if (status === 'DONE' || status === 'CANCELED') {
    cascadeTerminalStatusToActiveSubtasks(nextNodes, nodeId, status, now);
  }
  return { ...db, nodes: nextNodes };
}

export function getSubtaskProgress(
  db: InwardDB,
  nodeId: string,
): { total: number; done: number; noteCount: number } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.children.length === 0) {
    return { total: 0, done: 0, noteCount: 0 };
  }
  let total = 0;
  let done = 0;
  let noteCount = 0;
  const seen = new Set<string>();
  const walk = (ids: string[]) => {
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const n = db.nodes[id];
      if (!n || n.deletedAt) continue;
      const st = parseTodoPrefix(n.content).status;
      if (st && st !== 'CANCELED') {
        total++;
        if (st === 'DONE') done++;
      } else if (!st && n.content.trim()) {
        noteCount++;
      }
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(node.children);
  return { total, done, noteCount };
}

export function updateNodeTaskMeta(
  db: InwardDB,
  nodeId: string,
  meta: {
    scheduled?: string | null;
    deadline?: string | null;
    priority?: TaskPriority | null;
    reminderOffset?: number | null;
  },
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;

  const { now } = resolveCtx(ctx);
  const currentStatus = parseTodoPrefix(node.content).status;
  let nextContent = node.content;
  if (meta.scheduled && currentStatus !== 'DOING') {
    nextContent = setTaskStatusInContent(node.content, 'DOING');
  } else if (!currentStatus && (meta.deadline || meta.priority)) {
    nextContent = setTaskStatusInContent(node.content, 'TODO');
  }

  let nextScheduled =
    meta.scheduled !== undefined ? meta.scheduled : (node.scheduled ?? null);
  let nextReminderOffset: number | null;
  if (meta.reminderOffset !== undefined) {
    nextReminderOffset = meta.reminderOffset;
    if (!nextScheduled) {
      nextReminderOffset = null;
    } else if (typeof nextReminderOffset === 'number' && !extractTimePart(nextScheduled)) {
      // Explicitly materialize default 09:00 so the reminder time is always visible
      nextScheduled = combineDateAndTime(nextScheduled, '09:00');
    }
  } else if (!nextScheduled || !extractTimePart(nextScheduled)) {
    nextReminderOffset = null;
  } else if (
    extractTimePart(nextScheduled) &&
    !extractTimePart(node.scheduled) &&
    (node.reminderOffset === undefined || node.reminderOffset === null)
  ) {
    nextReminderOffset = 0;
  } else {
    nextReminderOffset = node.reminderOffset ?? null;
  }

  const nextTags = mergeStructuredTags(node.tags, node.content, nextContent);
  const nextFieldUpdatedAt: Record<string, number> = {
    ...(node.fieldUpdatedAt ?? {}),
  };
  if (nextContent !== node.content) nextFieldUpdatedAt.content = now;
  if (meta.scheduled !== undefined) nextFieldUpdatedAt.scheduled = now;
  if (meta.deadline !== undefined) nextFieldUpdatedAt.deadline = now;
  if (meta.priority !== undefined) nextFieldUpdatedAt.priority = now;
  if (
    meta.reminderOffset !== undefined ||
    nextReminderOffset !== (node.reminderOffset ?? null)
  ) {
    nextFieldUpdatedAt.reminderOffset = now;
  }

  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...node,
        content: nextContent,
        refs: mergeRefsWithTags(nextContent, nextTags),
        nodeRefs: extractBlockRefs(nextContent),
        tags: nextTags,
        scheduled: nextScheduled,
        deadline: meta.deadline !== undefined ? meta.deadline : node.deadline ?? null,
        priority: meta.priority !== undefined ? meta.priority : node.priority ?? null,
        reminderOffset: nextReminderOffset,
        updatedAt: now,
        fieldUpdatedAt: nextFieldUpdatedAt,
      },
    },
  };
}

const PRIORITY_WEIGHT: Record<TaskPriority, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

function hasActiveTaskAncestor(db: InwardDB, node: InwardNode): boolean {
  let cur = node.parentId ? db.nodes[node.parentId] : undefined;
  const seen = new Set<string>();
  while (cur && !cur.deletedAt && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.parentId !== null) {
      const st = parseTodoPrefix(cur.content).status;
      if (st && st !== 'DONE' && st !== 'CANCELED') {
        return true;
      }
    }
    cur = cur.parentId ? db.nodes[cur.parentId] : undefined;
  }
  return false;
}

export function getGtdTasks(
  db: InwardDB,
  todayStr?: string,
  ctx?: Partial<PureCtx>,
): GtdTaskBuckets {
  const resolved = resolveCtx(ctx);
  const targetToday = todayStr ?? resolved.today;
  const nowDate = new Date(resolved.now);
  const buckets: GtdTaskBuckets = {
    inbox: [],
    today: [],
    doing: [],
    waiting: [],
    scheduled: [],
    someday: [],
    done: [],
    canceled: [],
    all: [],
  };

  for (const node of Object.values(db.nodes)) {
    if (node.deletedAt || node.parentId === null) continue;
    const { status, rest } = parseTodoPrefix(node.content);
    if (!status) continue;
    const root = db.nodes[node.rootId];
    if (!root || root.deletedAt) continue;

    const isOverdue = Boolean(
      status !== 'DONE' &&
        status !== 'CANCELED' &&
        (isScheduleOverdue(node.scheduled, nowDate, resolved) ||
          isScheduleOverdue(node.deadline, nowDate, resolved)),
    );

    const item: GtdTaskItem = {
      node,
      root,
      status,
      text: rest.trim(),
      isOverdue,
    };

    const nestedUnderActiveTask = hasActiveTaskAncestor(db, node);
    buckets.all.push(item);

    if (status === 'DONE') {
      if (!nestedUnderActiveTask) buckets.done.push(item);
      continue;
    }
    if (status === 'CANCELED') {
      if (!nestedUnderActiveTask) buckets.canceled.push(item);
      continue;
    }

    const schedDate = extractDatePart(node.scheduled);
    const deadDate = extractDatePart(node.deadline);
    const dueTodayOrOverdue = Boolean(
      isOverdue || schedDate === targetToday || deadDate === targetToday,
    );
    const hasFutureSchedule = Boolean(
      (schedDate && schedDate > targetToday) || (deadDate && deadDate > targetToday),
    );

    if (dueTodayOrOverdue) {
      buckets.today.push(item);
    }
    if (hasFutureSchedule && !dueTodayOrOverdue) {
      buckets.scheduled.push(item);
    }

    if (nestedUnderActiveTask) continue;

    if (status === 'DOING') {
      buckets.doing.push(item);
    } else if (status === 'WAITING') {
      buckets.waiting.push(item);
    } else if (status === 'SOMEDAY') {
      buckets.someday.push(item);
    } else if (status === 'TODO' && !node.scheduled && !node.deadline) {
      buckets.inbox.push(item);
    }
  }

  const sortActive = (a: GtdTaskItem, b: GtdTaskItem) => {
    if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
    const pa = a.node.priority ? PRIORITY_WEIGHT[a.node.priority] : 0;
    const pb = b.node.priority ? PRIORITY_WEIGHT[b.node.priority] : 0;
    if (pa !== pb) return pb - pa;
    return b.node.updatedAt - a.node.updatedAt;
  };

  buckets.today.sort(sortActive);
  buckets.doing.sort(sortActive);
  buckets.waiting.sort(sortActive);
  buckets.someday.sort(sortActive);
  buckets.inbox.sort(sortActive);
  buckets.scheduled.sort((a, b) => {
    const da = a.node.scheduled || a.node.deadline || '9999-99-99';
    const dbDate = b.node.scheduled || b.node.deadline || '9999-99-99';
    return da.localeCompare(dbDate) || sortActive(a, b);
  });
  const sortFinished = (a: GtdTaskItem, b: GtdTaskItem) =>
    (b.node.completedAt ?? b.node.updatedAt) -
    (a.node.completedAt ?? a.node.updatedAt);
  buckets.done.sort(sortFinished);
  buckets.canceled.sort(sortFinished);

  return buckets;
}
