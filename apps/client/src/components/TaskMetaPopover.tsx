import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Bell, Calendar, Clock, Flag, X } from 'lucide-react';
import {
  type TaskPriority,
  type TodoStatus,
  combineDateAndTime,
  extractDatePart,
  extractTimePart,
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
  const ref = useRef<HTMLDivElement | null>(null);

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
        const estHeight = 258;
        const spaceBelow = vp.height - rect.bottom;
        const top =
          spaceBelow < estHeight && rect.top > estHeight
            ? Math.max(8, rect.top - estHeight)
            : rect.bottom + 4;
        const left = Math.min(Math.max(8, rect.left), vp.width - 260);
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
      } w-[252px] rounded-lg border border-stone-200 bg-white p-2 text-[11px] shadow-lg`}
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
          <input
            type="date"
            value={schedDate}
            onChange={(e) => {
              const nextDate = e.target.value;
              updateTaskMeta(blockId, {
                scheduled: nextDate ? combineDateAndTime(nextDate, schedTime) : null,
              });
            }}
            className="min-w-0 flex-1 rounded border border-stone-200 px-1.5 py-0.5 text-[11px] text-stone-700 outline-none focus:border-amber-500"
          />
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
            className="w-[74px] shrink-0 rounded border border-stone-200 px-1 py-0.5 text-[11px] text-stone-700 outline-none focus:border-amber-500"
          />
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
          <div className="flex items-center gap-1 pt-0.5">
            <Bell size={11} className="shrink-0 text-stone-400" />
            <span className="shrink-0 text-stone-400">提醒</span>
            <div className="ml-auto flex gap-0.5">
              {REMINDER_OPTIONS.map((opt) => {
                const active = (block.reminderOffset ?? null) === opt.value;
                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    onClick={() => {
                      updateTaskMeta(blockId, { reminderOffset: opt.value });
                      if (opt.value !== null) {
                        void requestReminderPermission();
                      }
                    }}
                    className={`rounded px-1.5 py-0.5 transition-colors ${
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
      <div className="flex items-center gap-1.5 border-t border-stone-100 pt-1.5">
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
    </div>
  );

  return anchorRect ? createPortal(content, document.body) : content;
};
