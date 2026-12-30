import React, { useEffect, useState } from 'react';
import { Pause, Play, Timer } from 'lucide-react';
import { formatTrackedDuration, getNodeTrackedMs } from '@inward/core';

interface TaskTimerBadgeProps {
  trackedMs?: number;
  timerStartedAt?: number | null;
  canStart: boolean;
  onToggle: () => void;
  /** When true, show a subtle hover-only play button even when trackedMs is 0 */
  showIdlePlay?: boolean;
  /** Optional className for idle/empty state */
  className?: string;
}

export const TaskTimerBadge: React.FC<TaskTimerBadgeProps> = ({
  trackedMs = 0,
  timerStartedAt = null,
  canStart,
  onToggle,
  showIdlePlay = false,
  className = '',
}) => {
  const isRunning = typeof timerStartedAt === 'number' && timerStartedAt > 0;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRunning, timerStartedAt]);

  const elapsed = getNodeTrackedMs({ trackedMs, timerStartedAt }, nowMs);

  if (isRunning) {
    return (
      <button
        type="button"
        data-block-interactive="true"
        title="正在计时 · 点击暂停"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        className={`inline-flex h-[18px] cursor-pointer items-center gap-1 whitespace-nowrap rounded bg-amber-100/90 px-1.5 text-[11px] font-medium tabular-nums text-amber-800 transition-colors hover:bg-amber-200/80 ${className}`}
      >
        <Pause size={10} className="shrink-0 fill-current" />
        <span>{formatTrackedDuration(elapsed, { showSeconds: true })}</span>
      </button>
    );
  }

  if (elapsed >= 1000) {
    if (!canStart) {
      return (
        <span
          title={`累计耗时：${formatTrackedDuration(elapsed, { showSeconds: true })}`}
          className={`inline-flex h-[18px] items-center gap-1 whitespace-nowrap rounded px-1 text-[11px] tabular-nums text-stone-400 ${className}`}
        >
          <Timer size={10} className="shrink-0" />
          <span>{formatTrackedDuration(elapsed)}</span>
        </span>
      );
    }
    return (
      <button
        type="button"
        data-block-interactive="true"
        title={`累计耗时 ${formatTrackedDuration(elapsed, { showSeconds: true })} · 点击继续计时`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        className={`inline-flex h-[18px] cursor-pointer items-center gap-1 whitespace-nowrap rounded px-1 text-[11px] tabular-nums text-stone-400 transition-colors hover:bg-stone-200/60 hover:text-stone-700 ${className}`}
      >
        <Play size={9} className="shrink-0 fill-current" />
        <span>{formatTrackedDuration(elapsed)}</span>
      </button>
    );
  }

  if (!showIdlePlay || !canStart) return null;

  return (
    <button
      type="button"
      data-block-interactive="true"
      title="开始计时"
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`inline-flex h-[18px] w-[18px] cursor-pointer items-center justify-center rounded text-stone-400 opacity-0 transition-opacity hover:bg-stone-200/60 hover:text-stone-700 group-hover:opacity-100 ${className}`}
    >
      <Play size={10} className="fill-current" />
    </button>
  );
};
