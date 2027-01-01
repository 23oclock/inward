import React, { useState } from 'react';
import { Bell, Calendar, Clock } from 'lucide-react';
import {
  type InwardNode,
  extractTimePart,
  isScheduleOverdue,
  parseTodoPrefix,
} from '@inward/core';
import { clientKernel } from '../../kernel/clientKernel';
import { TaskMetaPopover } from '../../components/TaskMetaPopover';
import { TaskTimerBadge } from '../../components/TaskTimerBadge';

interface GtdTaskTrailingProps {
  node: InwardNode;
  isMobile: boolean;
}

export const GtdTaskTrailing: React.FC<GtdTaskTrailingProps> = ({
  node,
  isMobile,
}) => {
  const [taskMetaOpen, setTaskMetaOpen] = useState(false);
  const [taskMetaAnchor, setTaskMetaAnchor] = useState<{
    top: number;
    bottom: number;
    left: number;
    right: number;
  } | null>(null);

  const todoStatus = parseTodoPrefix(node.content)?.status;
  if (!todoStatus) return null;

  const isTimerRunning =
    typeof node.timerStartedAt === 'number' && node.timerStartedAt > 0;
  const hasVisibleTimer = isTimerRunning || (node.trackedMs ?? 0) >= 1000;
  const canStartTimer = todoStatus !== 'DONE' && todoStatus !== 'CANCELED';

  const openPopoverAt = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setTaskMetaAnchor({
      top: r.top,
      bottom: r.bottom,
      left: r.left,
      right: r.right,
    });
    setTaskMetaOpen((v) => !v);
  };

  const toggleTimer = () => {
    clientKernel.nodes.toggleTimer(node.id, {
      source: 'plugin',
      pluginId: 'inward.gtd-tasks',
    });
  };

  return (
    <span className="inward-task-meta relative ml-1.5 inline-flex items-center gap-0.5">
      {node.scheduled && (
        <span
          role="button"
          data-task-meta-trigger={node.id}
          title="点击修改计划日期、状态与优先级"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            openPopoverAt(e.currentTarget as HTMLElement);
          }}
          className={`inline-flex h-[18px] cursor-pointer items-center gap-0.5 whitespace-nowrap rounded px-1 hover:bg-stone-200/60 ${
            todoStatus !== 'DONE' &&
            todoStatus !== 'CANCELED' &&
            todoStatus !== 'SOMEDAY' &&
            isScheduleOverdue(node.scheduled)
              ? 'text-rose-600'
              : 'text-stone-400'
          }`}
        >
          <Calendar size={11} />
          <span>{node.scheduled.slice(5)}</span>
          {typeof node.reminderOffset === 'number' &&
            Boolean(extractTimePart(node.scheduled)) && (
              <Bell size={10} className="ml-0.5 text-amber-600" />
            )}
        </span>
      )}
      {node.deadline && (
        <span
          role="button"
          data-task-meta-trigger={node.id}
          title="点击修改截止日期、状态与优先级"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            openPopoverAt(e.currentTarget as HTMLElement);
          }}
          className={`inline-flex h-[18px] cursor-pointer items-center gap-0.5 whitespace-nowrap rounded px-1 hover:bg-stone-200/60 ${
            todoStatus !== 'DONE' &&
            todoStatus !== 'CANCELED' &&
            todoStatus !== 'SOMEDAY' &&
            isScheduleOverdue(node.deadline)
              ? 'text-rose-600'
              : 'text-amber-700/80'
          }`}
        >
          <Clock size={11} />
          <span>{node.deadline.slice(5)}</span>
        </span>
      )}
      {hasVisibleTimer && (
        <TaskTimerBadge
          trackedMs={node.trackedMs}
          timerStartedAt={node.timerStartedAt}
          canStart={canStartTimer}
          onToggle={toggleTimer}
        />
      )}
      {!isMobile && !node.scheduled && !node.deadline && (
        <button
          type="button"
          data-task-meta-trigger={node.id}
          title="设置任务状态、日期与优先级"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            openPopoverAt(e.currentTarget as HTMLElement);
          }}
          className={`inline-flex h-[18px] w-[18px] items-center justify-center rounded text-stone-400 transition-opacity hover:bg-stone-200/60 hover:text-stone-700 ${
            taskMetaOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          <Calendar size={12} />
        </button>
      )}
      {!isMobile && !hasVisibleTimer && canStartTimer && (
        <TaskTimerBadge
          trackedMs={0}
          timerStartedAt={null}
          canStart={true}
          showIdlePlay={true}
          onToggle={toggleTimer}
        />
      )}

      {taskMetaOpen && (
        <TaskMetaPopover
          blockId={node.id}
          align="left"
          anchorRect={taskMetaAnchor}
          onClose={() => setTaskMetaOpen(false)}
        />
      )}
    </span>
  );
};
