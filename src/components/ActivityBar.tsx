import { memo } from 'react';
import { Loader2, X } from 'lucide-react';
import type { ActivityTask } from '../types/osu';

interface ActivityBarProps {
  tasks: ActivityTask[];
  onCancelAll?: () => void;
}

export const ActivityBar = memo(function ActivityBar({ tasks, onCancelAll }: ActivityBarProps) {
  if (tasks.length === 0) return null;

  const cancellableCount = tasks.filter((t) => t.cancellable && t.onCancel).length;

  return (
    <div
      role="status"
      aria-live="polite"
      className="shrink-0 bg-[#0A080A] border-b border-[#241B21] px-4 py-2 space-y-2"
    >
      {tasks.length > 1 && cancellableCount > 1 && onCancelAll && (
        <div className="flex items-center justify-between text-[11px] text-[#B6A3AD]">
          <span>Выполняется задач: {tasks.length}</span>
          <button
            type="button"
            onClick={onCancelAll}
            className="text-[#F4A9C4] hover:text-[#F9C1D5] font-medium whitespace-nowrap cursor-pointer"
          >
            Отменить всё
          </button>
        </div>
      )}

      {tasks.map((task) => {
        const isDeterminate = task.progress !== null && Number.isFinite(task.progress);
        const pct = isDeterminate ? Math.max(0, Math.min(100, Math.round((task.progress ?? 0) * 100))) : null;

        return (
          <div key={task.id} className="space-y-1">
            <div className="flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 text-[#F4A9C4] animate-spin shrink-0" />
                <span className="font-medium text-[#FAF4F7] truncate">{task.label}</span>
                {task.detail && (
                  <span className="text-[11px] font-mono tabular-nums text-[#B6A3AD] truncate hidden sm:inline">
                    {task.detail}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 shrink-0">
                {pct !== null && (
                  <span className="font-mono text-[11px] tabular-nums text-[#F4A9C4] font-medium">
                    {pct}%
                  </span>
                )}
                {task.cancellable && task.onCancel && (
                  <button
                    type="button"
                    onClick={task.onCancel}
                    className="h-6 px-2.5 flex items-center gap-1 rounded bg-[#1A1217] hover:bg-[#2A1A23] border border-[#362731] text-[11px] font-medium text-[#FAF4F7] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <X className="w-3 h-3 text-[#F28B9E]" />
                    <span>Отмена</span>
                  </button>
                )}
              </div>
            </div>

            <div className="h-1.5 w-full rounded-sm bg-[#1A1217] overflow-hidden">
              {isDeterminate ? (
                <div
                  className="h-full bg-[#F4A9C4] transition-transform duration-150 origin-left"
                  style={{ transform: `scaleX(${Math.max(0.01, Math.min(1, task.progress ?? 0))})` }}
                />
              ) : (
                <div className="h-full w-1/3 bg-[#F4A9C4] animate-indeterminate" />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
});
