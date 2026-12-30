import {
  type InwardDB,
  computeReminderTimestamp,
  parseTodoPrefix,
} from '@inward/core';

const FIRED_STORAGE_KEY = 'inward_fired_reminders_v1';
const MAX_FIRED_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DUE_LOOKBACK_MS = 12 * 60 * 60 * 1000;
const UPCOMING_HORIZON_MS = 30 * 24 * 60 * 60 * 1000;

export interface DueReminderItem {
  nodeId: string;
  rootId: string;
  title: string;
  scheduled: string;
  triggerAt: number;
  reminderOffset: number;
}

export interface NativeScheduledReminder {
  id: string;
  title: string;
  body: string;
  triggerAt: number;
}

function loadFiredMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(FIRED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    const cutoff = Date.now() - MAX_FIRED_AGE_MS;
    const cleaned: Record<string, number> = {};
    for (const [k, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number' && ts >= cutoff) {
        cleaned[k] = ts;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

function saveFiredMap(map: Record<string, number>): void {
  try {
    localStorage.setItem(FIRED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function reminderKey(nodeId: string, triggerAt: number): string {
  return `${nodeId}@${triggerAt}`;
}

export function markReminderFired(nodeId: string, triggerAt: number): void {
  const map = loadFiredMap();
  map[reminderKey(nodeId, triggerAt)] = Date.now();
  saveFiredMap(map);
}

export function isTauriDesktop(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window &&
    !window.InwardAndroid
  );
}

export async function requestReminderPermission(): Promise<void> {
  if (typeof window === 'undefined') return;
  if (window.InwardAndroid?.requestNotificationPermission) {
    window.InwardAndroid.requestNotificationPermission();
    return;
  }
  if (isTauriDesktop()) {
    try {
      const { isPermissionGranted, requestPermission } = await import(
        '@tauri-apps/plugin-notification'
      );
      const granted = await isPermissionGranted();
      if (!granted) {
        await requestPermission();
      }
    } catch {
      // ignore desktop notification permission errors
    }
    return;
  }
  if ('Notification' in window && Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch {
      // ignore
    }
  }
}

export function collectDueReminders(
  db: InwardDB,
  nowMs = Date.now(),
): DueReminderItem[] {
  const fired = loadFiredMap();
  const minTrigger = nowMs - DUE_LOOKBACK_MS;
  const due: DueReminderItem[] = [];

  for (const node of Object.values(db.nodes)) {
    if (node.deletedAt || node.parentId === null || !node.scheduled) continue;
    const { status, rest } = parseTodoPrefix(node.content);
    if (!status || status === 'DONE' || status === 'CANCELED') continue;
    if (typeof node.reminderOffset !== 'number') continue;

    const triggerAt = computeReminderTimestamp(node.scheduled, node.reminderOffset);
    if (triggerAt === null) continue;
    if (triggerAt > nowMs || triggerAt < minTrigger) continue;

    if (fired[reminderKey(node.id, triggerAt)]) continue;

    due.push({
      nodeId: node.id,
      rootId: node.rootId,
      title: rest.trim() || '未命名任务',
      scheduled: node.scheduled,
      triggerAt,
      reminderOffset: node.reminderOffset,
    });
  }

  due.sort((a, b) => a.triggerAt - b.triggerAt);
  return due;
}

export function collectUpcomingReminders(
  db: InwardDB,
  nowMs = Date.now(),
): NativeScheduledReminder[] {
  const maxTrigger = nowMs + UPCOMING_HORIZON_MS;
  const upcoming: NativeScheduledReminder[] = [];

  for (const node of Object.values(db.nodes)) {
    if (node.deletedAt || node.parentId === null || !node.scheduled) continue;
    const { status, rest } = parseTodoPrefix(node.content);
    if (!status || status === 'DONE' || status === 'CANCELED') continue;
    if (typeof node.reminderOffset !== 'number') continue;

    const triggerAt = computeReminderTimestamp(node.scheduled, node.reminderOffset);
    if (triggerAt === null) continue;
    if (triggerAt <= nowMs || triggerAt > maxTrigger) continue;

    const timeDisplay = node.scheduled.length > 10 ? node.scheduled.slice(5) : `${node.scheduled.slice(5)} 09:00`;
    upcoming.push({
      id: node.id,
      title: rest.trim() || '任务提醒',
      body: `计划时间：${timeDisplay}`,
      triggerAt,
    });
  }

  upcoming.sort((a, b) => a.triggerAt - b.triggerAt);
  return upcoming.slice(0, 64);
}

export function playReminderChime(): void {
  if (typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const playTone = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.08, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration);
    };
    playTone(880, now, 0.18);
    playTone(1174.66, now + 0.14, 0.24);
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 600);
  } catch {
    // ignore autoplay restriction
  }
}

export async function showSystemNotification(
  item: DueReminderItem,
  onClick?: () => void,
): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  if (window.InwardAndroid?.showTaskNotification) {
    try {
      window.InwardAndroid.showTaskNotification(
        item.nodeId,
        item.title,
        `计划时间：${item.scheduled}`,
      );
      return true;
    } catch {
      return false;
    }
  }

  if (isTauriDesktop()) {
    try {
      const { isPermissionGranted, requestPermission, sendNotification } =
        await import('@tauri-apps/plugin-notification');
      let granted = await isPermissionGranted();
      if (!granted) {
        const res = await requestPermission();
        granted = res === 'granted';
      }
      if (!granted) return false;
      sendNotification({
        title: `任务提醒 · ${item.title}`,
        body: `计划时间：${item.scheduled}`,
      });
      return true;
    } catch {
      return false;
    }
  }

  if (!('Notification' in window) || Notification.permission !== 'granted') {
    return false;
  }
  try {
    const n = new Notification(`任务提醒 · ${item.title}`, {
      body: `计划时间：${item.scheduled}`,
      tag: reminderKey(item.nodeId, item.triggerAt),
    });
    if (onClick) {
      n.onclick = () => {
        window.focus();
        onClick();
        n.close();
      };
    }
    return true;
  } catch {
    return false;
  }
}

export const showDesktopNotification = showSystemNotification;
