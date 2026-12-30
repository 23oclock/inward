import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, Calendar, Clock, Flag, Pause, Play, RotateCcw, Timer, X } from 'lucide-react';
import {
  type TaskPriority,
  type TodoStatus,
  combineDateAndTime,
  extractDatePart,
  extractTimePart,
  formatDateTimeShort,
  formatTrackedDuration,
  getNodeTrackedMs,
  getTodayDateString,
  parseTodoPrefix,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { requestReminderPermission } from '../utils/taskReminders';
import { getZoomedViewportSize, toZoomedRect } from '../utils/uiPrefs';

interface TaskMetaPopoverProps {
  blockId: string;
  onClose: () => void;
  align?: 'left' | 'right';
  placement?: 'down' | 'up';
  /** Optional viewport anchor rect for rendering via portal (prevents table overflow clipping) */
  anchorRect?: { top: number; bottom: number; left: number; right: number } | null;
}

function addDays(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + days);
  return getTodayDateString(dt);
}

const STATUS_OPTIONS: Array<{ value: TodoStatus | null; label: string; dot: string }> = [
  { value: 'TODO', label: '收集箱', dot: 'bg-stone-400' },
  { value: 'DOING', label: '下一步', dot: 'bg-amber-500' },
  { value: 'WAITING', label: '等待中', dot: 'bg-sky-500' },
  { value: 'SOMEDAY', label: '将来也许', dot: 'bg-violet-400' },
  { value: 'DONE', label: '已完成', dot: 'bg-emerald-500' },
  { value: 'CANCELED', label: '已取消', dot: 'bg-stone-300' },
  { value: null, label: '普通块', dot: 'bg-stone-200' },
];

const PRIORITY_OPTIONS: Array<{ value: TaskPriority | null; label: string; color: string }> = [
  { value: 'high', label: 'P1', color: 'text-rose-600' },
  { value: 'medium', label: 'P2', color: 'text-amber-700' },
  { value: 'low', label: 'P3', color: 'text-stone-500' },
  { value: null, label: '无', color: 'text-stone-400' },
];

const REMINDER_OPTIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: '关' },
  { value: 0, label: '准时' },
  { value: 5, label: '5分' },
  { value: 15, label: '15分' },
  { value: 30, label: '30分' },
  { value: 60, label: '1时' },
];

export const TaskMetaPopover: React.FC<TaskMetaPopoverProps> = ({
  blockId,
  onClose,
  align = 'left',
  placement = 'down',
  anchorRect = null,
}) => {
  const block = useInwardStore((s) => s.db.nodes[blockId]);
  const setTaskStatus = useInwardStore((s) => s.setTaskStatus);
  const updateTaskMeta = useInwardStore((s) => s.updateTaskMeta);
  const toggleTaskTimer = useInwardStore((s) => s.toggleTaskTimer);
  const resetTaskTimer = useInwardStore((s) => s.resetTaskTimer);
  const deleteTaskTimeLog = useInwardStore((s) => s.deleteTaskTimeLog);
  const ref = useRef<HTMLDivElement | null>(null);
  const isTimerRunning =
    typeof block?.timerStartedAt === 'number' && block.timerStartedAt > 0;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showLogs, setShowLogs] = useState(false);

  useEffect(() => {
    if (!isTimerRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isTimerRunning, block?.timerStartedAt]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-task-meta-trigger="true"]')) return;
      if (ref.current && !ref.current.contains(target)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  if (!block || block.deletedAt) return null;

  const { status } = parseTodoPrefix(block.content);
  const today = addDays(0);
  const tomorrow = addDays(1);
  const nextWeek = addDays(7);
  const schedDate = extractDatePart(block.scheduled);
  const schedTime = extractTimePart(block.scheduled);

  const popoverStyle: React.CSSProperties | undefined = anchorRect
    ? (() => {
        const rect = toZoomedRect(anchorRect);
        const vp = getZoomedViewportSize();
        const estHeight = 292;
        const spaceBelow = vp.height - rect.bottom;
        const top =
          spaceBelow < estHeight && rect.top > estHeight
            ? Math.max(8, rect.top - estHeight)
            : rect.bottom + 4;
        const left = Math.min(Math.max(8, rect.left), vp.width - 292);
        return { top, left };
      })()
    : undefined;

  const content = (
    <div
      ref={ref}
      data-block-interactive="true"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={popoverStyle}
      className={`${
        anchorRect
          ? 'fixed z-[100]'
          : `absolute z-40 ${
              placement === 'up' ? 'bottom-full mb-1.5' : 'top-full mt-1'
            } ${align === 'right' ? 'right-0' : 'left-0'}`
      } w-[284px] rounded-lg border border-stone-200 bg-white p-2 text-[11px] shadow-lg`}
    >
      {/* Compact status pills */}
      <div className="flex flex-wrap gap-1 pb-2">
        {STATUS_OPTIONS.map((opt) => {
          const active = status === opt.value;
          return (
            <button
              key={String(opt.value)}
              type="button"
              onClick={() => setTaskStatus(blockId, opt.value)}
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 leading-4 transition-colors ${
                active
                  ? 'bg-stone-900 text-white'
                  : 'bg-stone-100 text-stone-600 hover:bg-stone-200/80'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${opt.dot}`} />
              {opt.label}
            </button>
          );
        })}
      </div>

      {/* Scheduled date & minute-level time: quick presets + date + time inputs */}
      <div className="space-y-1 border-t border-stone-100 py-1.5">
        <div className="flex items-center gap-1">
          <Calendar size={11} className="shrink-0 text-stone-400" />
          <span className="shrink-0 text-stone-400">计划</span>
          <div className="ml-auto flex gap-1">
            {[
              { label: '今', val: today },
              { label: '明', val: tomorrow },
              { label: '下周', val: nextWeek },
            ].map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() =>
                  updateTaskMeta(blockId, {
                    scheduled: combineDateAndTime(preset.val, schedTime),
                  })
                }
                className={`rounded px-1.5 py-0.5 transition-colors ${
                  schedDate === preset.val
                    ? 'bg-amber-100 font-medium text-amber-900'
                    : 'bg-stone-100 text-stone-600 hover:bg-stone-200/80'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <div className="flex min-w-0 flex-1 items-center rounded border border-stone-200 bg-white transition-colors focus-within:border-amber-500">
            <input
              type="date"
              value={schedDate}
              onChange={(e) => {
                const nextDate = e.target.value;
                updateTaskMeta(blockId, {
                  scheduled: nextDate ? combineDateAndTime(nextDate, schedTime) : null,
                });
              }}
              className="min-w-0 flex-1 bg-transparent px-1.5 py-0.5 text-[11px] text-stone-700 outline-none"
            />
            <span className="h-3.5 w-px shrink-0 bg-stone-200" aria-hidden="true" />
            <input
              type="time"
              value={schedTime}
              title="设置具体时间（精确到分钟）"
              onChange={(e) => {
                const nextTime = e.target.value;
                const baseDate = schedDate || today;
                updateTaskMeta(blockId, {
                  scheduled: combineDateAndTime(baseDate, nextTime || null),
                });
                if (nextTime) {
                  void requestReminderPermission();
                }
              }}
              className={`w-[86px] shrink-0 bg-transparent px-1.5 py-0.5 text-[11px] outline-none ${
                schedTime ? 'text-stone-700' : 'text-stone-400'
              }`}
            />
          </div>
          {block.scheduled && (
            <button
              type="button"
              title="清除计划日期"
              onClick={() =>
                updateTaskMeta(blockId, { scheduled: null, reminderOffset: null })
              }
              className="rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-rose-600"
            >
              <X size={12} />
            </button>
          )}
        </div>
        {schedDate && (
          <div className="flex items-center gap-1.5 pt-0.5" title="未设时间时将默认设为 09:00">
            <Bell size={11} className="shrink-0 text-stone-400" />
            <span className="shrink-0 text-stone-400">提醒</span>
            <div className="flex flex-1 gap-1">
              {REMINDER_OPTIONS.map((opt) => {
                const active = (block.reminderOffset ?? null) === opt.value;
                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    title={opt.value !== null && !schedTime ? '未设时间时将默认设为 09:00' : undefined}
                    onClick={() => {
                      updateTaskMeta(blockId, { reminderOffset: opt.value });
                      if (opt.value !== null) {
                        void requestReminderPermission();
                      }
                    }}
                    className={`flex-1 whitespace-nowrap rounded py-0.5 text-center transition-colors ${
                      active
                        ? 'bg-stone-900 font-medium text-white'
                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200/80'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Deadline: single horizontal row */}
      <div className="flex items-center gap-1.5 border-t border-stone-100 py-1.5">
        <Clock size={11} className="shrink-0 text-stone-400" />
        <span className="shrink-0 text-stone-400">截止</span>
        <input
          type="date"
          value={block.deadline || ''}
          onChange={(e) =>
            updateTaskMeta(blockId, { deadline: e.target.value || null })
          }
          className="min-w-0 flex-1 rounded border border-stone-200 px-1.5 py-0.5 text-[11px] text-stone-700 outline-none focus:border-amber-500"
        />
        {block.deadline && (
          <button
            type="button"
            title="清除截止日期"
            onClick={() => updateTaskMeta(blockId, { deadline: null })}
            className="rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-rose-600"
          >
            <X size={12} />
          </button>
        )}
      </div>

      {/* Priority: single horizontal row */}
      <div className="flex items-center gap-1.5 border-t border-stone-100 py-1.5">
        <Flag size={11} className="shrink-0 text-stone-400" />
        <span className="shrink-0 text-stone-400">优先</span>
        <div className="flex flex-1 gap-1">
          {PRIORITY_OPTIONS.map((p) => {
            const active = (block.priority ?? null) === p.value;
            return (
              <button
                key={String(p.value)}
                type="button"
                onClick={() => updateTaskMeta(blockId, { priority: p.value })}
                className={`flex-1 rounded py-0.5 text-center transition-colors ${
                  active
                    ? 'bg-stone-900 font-medium text-white'
                    : `bg-stone-100 hover:bg-stone-200/80 ${p.color}`
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Task Timer + compact Done button + expandable session logs */}
      {status !== null ? (() => {
        const elapsedMs = getNodeTrackedMs(block, nowMs);
        const canStartTimer = status !== 'DONE' && status !== 'CANCELED';
        const logs = block.timeLogs ?? [];
        const hasLogs = logs.length > 0;
        return (
          <div className="border-t border-stone-100 pt-1.5">
            <div className="flex items-center gap-1.5">
              <Timer size={11} className="shrink-0 text-stone-400" />
              <span className="shrink-0 text-stone-400">计时</span>
              <span className="font-mono text-[11px] tabular-nums text-stone-700">
                {formatTrackedDuration(elapsedMs, { showSeconds: true })}
              </span>
              {hasLogs ? (
                <button
                  type="button"
                  onClick={() => setShowLogs((v) => !v)}
                  className="mr-auto rounded px-1 py-0.5 text-[10px] text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-700"
                >
                  {showLogs ? '收起' : `${logs.length}段`}
                </button>
              ) : (
                <span className="flex-1" />
              )}
              {canStartTimer && (
                <button
                  type="button"
                  onClick={() => toggleTaskTimer(blockId)}
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 font-medium transition-colors ${
                    isTimerRunning
                      ? 'bg-amber-100 text-amber-800 hover:bg-amber-200/80'
                      : 'bg-stone-100 text-stone-700 hover:bg-stone-200/80'
                  }`}
                >
                  {isTimerRunning ? (
                    <>
                      <Pause size={10} className="fill-current" />
                      <span>暂停</span>
                    </>
                  ) : (
                    <>
                      <Play size={10} className="fill-current" />
                      <span>{elapsedMs >= 1000 ? '继续' : '开始'}</span>
                    </>
                  )}
                </button>
              )}
              {(elapsedMs >= 1000 || isTimerRunning) && (
                <button
                  type="button"
                  title="清零计时"
                  onClick={() => resetTaskTimer(blockId)}
                  className="rounded p-1 text-stone-400 transition-colors hover:bg-stone-100 hover:text-rose-600"
                >
                  <RotateCcw size={11} />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="ml-0.5 whitespace-nowrap rounded bg-stone-900 px-2 py-0.5 text-[11px] font-medium text-white transition-colors hover:bg-stone-700"
              >
                完成
              </button>
            </div>
            {showLogs && (hasLogs || isTimerRunning) && (
              <div className="mt-1.5 max-h-[112px] space-y-1 overflow-y-auto border-t border-stone-100 pt-1.5 text-[10.5px]">
                {logs.map((log, idx) => {
                  const startStr = formatDateTimeShort(log.start, undefined, true);
                  const endStr = formatDateTimeShort(log.end, undefined, true);
                  const sameDay = startStr.slice(0, 5) === endStr.slice(0, 5);
                  const rangeLabel = sameDay
                    ? `${startStr}–${endStr.slice(6)}`
                    : `${startStr}–${endStr}`;
                  return (
                    <div
                      key={`${log.start}-${idx}`}
                      className="flex items-center gap-1.5 text-stone-500"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono tabular-nums">
                        {rangeLabel}
                      </span>
                      <span className="shrink-0 font-mono tabular-nums text-stone-700">
                        {formatTrackedDuration(log.end - log.start)}
                      </span>
                      <button
                        type="button"
                        title="删除该段记录"
                        onClick={() => deleteTaskTimeLog(blockId, idx)}
                        className="rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-rose-600"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  );
                })}
                {isTimerRunning && block.timerStartedAt && (
                  <div className="flex items-center gap-1.5 text-amber-700">
                    <span className="min-w-0 flex-1 truncate font-mono tabular-nums">
                      {formatDateTimeShort(block.timerStartedAt, undefined, true)}–进行中
                    </span>
                    <span className="shrink-0 font-mono tabular-nums">
                      {formatTrackedDuration(Math.max(0, nowMs - block.timerStartedAt), {
                        showSeconds: true,
                      })}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })() : (
        <div className="flex items-center justify-end border-t border-stone-100 pt-1.5">
          <button
            type="button"
            onClick={onClose}
            className="whitespace-nowrap rounded bg-stone-900 px-2 py-0.5 text-[11px] font-medium text-white transition-colors hover:bg-stone-700"
          >
            完成
          </button>
        </div>
      )}
    </div>
  );

  return anchorRect ? createPortal(content, document.body) : content;
};
