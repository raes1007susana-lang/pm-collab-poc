'use client';

import { useEffect, useState } from 'react';
import { IconX } from '@/components/Icons';
import { formatMD } from '@/lib/dates';
import type { CascadeImpactResult, ImpactedTaskItem } from '@/lib/dependencies';

interface CascadeRescheduleModalProps {
  impact: CascadeImpactResult;
  saving?: boolean;
  onConfirm: (selectedItems: ImpactedTaskItem[]) => void;
  onOnlyTrigger: () => void;
  onCancel: () => void;
}

export function CascadeRescheduleModal({
  impact,
  saving = false,
  onConfirm,
  onOnlyTrigger,
  onCancel,
}: CascadeRescheduleModalProps) {
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const item of impact.impactedTasks) {
      initial[item.taskId] = true;
    }
    return initial;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel, saving]);

  const selectedItems = impact.impactedTasks.filter(
    (item) => selectedIds[item.taskId]
  );

  // Gather conflicts among trigger + currently checked items
  const allActiveConflicts: Array<{ taskTitle: string; text: string }> = [];
  for (const c of impact.triggerConflicts) {
    allActiveConflicts.push({
      taskTitle: impact.triggerTitle,
      text: `超過${c.label}（${formatMD(c.targetDate)}）${c.overDays} 天`,
    });
  }
  for (const item of selectedItems) {
    for (const c of item.conflicts) {
      allActiveConflicts.push({
        taskTitle: item.title,
        text: `超過${c.label}（${formatMD(c.targetDate)}）${c.overDays} 天`,
      });
    }
  }

  const toggleItem = (taskId: string) => {
    setSelectedIds((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
  };

  return (
    <div className="modal-ov" data-testid="cascade-reschedule-modal">
      <button
        type="button"
        className="modal-bg"
        aria-label="關閉視窗"
        disabled={saving}
        onClick={onCancel}
      />
      <section
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="前置任務延期影響確認"
      >
        <div className="modal-head">
          <div>
            <h2>前置任務延期，影響 {impact.impactedTasks.length} 項後續工作</h2>
            <p className="modal-sub">
              「<strong>{impact.triggerTitle}</strong>」調整為{' '}
              <strong>
                {impact.triggerNewStartDate
                  ? `${formatMD(impact.triggerNewStartDate)}–`
                  : ''}
                {impact.triggerNewDueDate
                  ? formatMD(impact.triggerNewDueDate)
                  : '未定'}
              </strong>
              ，以下後續任務的開始時間會被卡到。請勾選要一起順延的項目：
            </p>
          </div>
          <button
            type="button"
            className="ib"
            aria-label="關閉"
            disabled={saving}
            onClick={onCancel}
          >
            <IconX />
          </button>
        </div>

        {allActiveConflicts.length > 0 && (
          <div className="cascade-conflict-alert" data-testid="cascade-conflict-alert">
            <strong>⚠ 排程衝突提醒（請先確認再儲存）</strong>
            <ul>
              {allActiveConflicts.map((c, idx) => (
                <li key={idx}>
                  「{c.taskTitle}」順延後將{c.text}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="cascade-list">
          {impact.impactedTasks.map((item) => {
            const checked = Boolean(selectedIds[item.taskId]);
            const oldRange =
              item.oldStartDate && item.oldDueDate
                ? `${formatMD(item.oldStartDate)}–${formatMD(item.oldDueDate)}`
                : item.oldDueDate
                  ? formatMD(item.oldDueDate)
                  : item.oldStartDate
                    ? formatMD(item.oldStartDate)
                    : '未排程';
            const newRange = `${formatMD(item.newStartDate)}–${formatMD(item.newDueDate)}`;

            return (
              <label
                key={item.taskId}
                className={`cascade-item ${item.conflicts.length > 0 ? 'has-conflict' : ''}`}
                data-testid={`cascade-item-${item.taskId}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={saving}
                  data-testid={`cascade-check-${item.taskId}`}
                  onChange={() => toggleItem(item.taskId)}
                />
                <div className="cascade-item-body">
                  <div className="cascade-item-top">
                    <span className="cascade-item-title">{item.title}</span>
                    <span className="cascade-item-owner">
                      負責人：{item.assigneeName}
                    </span>
                  </div>
                  <div className="cascade-item-dates">
                    <span className="old-dt">原訂 {oldRange}</span>
                    <span aria-hidden="true">→</span>
                    <strong className="new-dt">建議新日期 {newRange}</strong>
                    <span className="shift-tag">+{item.shiftDays} 天</span>
                  </div>
                  {item.conflicts.length > 0 && (
                    <div className="cascade-item-conflicts">
                      {item.conflicts.map((c, idx) => (
                        <span
                          key={idx}
                          className="conflict-pill"
                          data-testid={`cascade-conflict-${c.type}-${item.taskId}`}
                        >
                          衝突：超出{c.label}（{formatMD(c.targetDate)}）{c.overDays} 天
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </label>
            );
          })}
        </div>

        <div className="modal-foot">
          <button
            type="button"
            className="btn"
            disabled={saving}
            data-testid="cascade-cancel-btn"
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            className="btn"
            disabled={saving}
            data-testid="cascade-only-trigger-btn"
            onClick={onOnlyTrigger}
          >
            只更新前置任務
          </button>
          <button
            type="button"
            className="btn dark"
            disabled={saving}
            data-testid="cascade-confirm-btn"
            onClick={() => onConfirm(selectedItems)}
          >
            {saving
              ? '儲存中...'
              : selectedItems.length > 0
                ? `確認並一起儲存（含順延 ${selectedItems.length} 項）`
                : '確認儲存前置任務'}
          </button>
        </div>
      </section>
    </div>
  );
}
