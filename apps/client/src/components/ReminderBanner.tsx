import React from 'react';
import { Bell, Check, Clock, X } from 'lucide-react';
import { type DueReminderItem } from '../utils/taskReminders';

interface ReminderBannerProps {
  items: DueReminderItem[];
  isMobile: boolean;
  onLocate: (item: DueReminderItem) => void;
  onComplete: (item: DueReminderItem) => void;
  onSnooze10m: (item: DueReminderItem) => void;
  onDismiss: (item: DueReminderItem) => void;
}

export const ReminderBanner: React.FC<ReminderBannerProps> = ({
  items,
  isMobile,
  onLocate,
  onComplete,
  onSnooze10m,
  onDismiss,
}) => {
  if (items.length === 0) return null;

  return (
    <div
      className={`fixed z-[110] flex flex-col gap-2 ${
        isMobile ? 'inset-x-3 top-14' : 'right-4 top-14 w-80'
      }`}
    >
      {items.map((item) => (
        <div
          key={`${item.nodeId}@${item.triggerAt}`}
          className="rounded-xl border border-amber-200/90 bg-[#fbfaf8]/98 p-3 shadow-xl backdrop-blur-md"
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800">
              <Bell size={13} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="line-clamp-2 text-[13.5px] font-medium text-stone-900">
                {item.title}
              </div>
              <div className="mt-0.5 flex items-center gap-1 text-[11.5px] text-stone-500">
                <Clock size={11} className="shrink-0 text-amber-700" />
                <span>{item.scheduled}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(item)}
              aria-label="关闭提醒"
              className="rounded p-1 text-stone-400 transition-colors hover:bg-stone-200/60 hover:text-stone-700"
            >
              <X size={14} />
            </button>
          </div>
          <div className="mt-2.5 flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => onLocate(item)}
              className="rounded-md border border-stone-200 bg-white px-2.5 py-1 text-[12px] text-stone-700 transition-colors hover:bg-stone-100"
            >
              查看
            </button>
            <button
              type="button"
              onClick={() => onSnooze10m(item)}
              className="rounded-md border border-stone-200 bg-white px-2.5 py-1 text-[12px] text-stone-700 transition-colors hover:bg-stone-100"
            >
              10分钟后
            </button>
            <button
              type="button"
              onClick={() => onComplete(item)}
              className="inline-flex items-center gap-1 rounded-md bg-stone-900 px-2.5 py-1 text-[12px] font-medium text-white transition-colors hover:bg-stone-700"
            >
              <Check size={12} />
              <span>完成</span>
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};
