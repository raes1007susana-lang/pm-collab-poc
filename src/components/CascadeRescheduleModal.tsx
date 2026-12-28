'use client';

import { useEffect, useMemo, useState } from 'react';
import { IconX } from '@/components/Icons';
import { addDays, diffDays, formatMD, todayIso } from '@/lib/dates';
import {
  computeCascadeImpact,
  type CascadeImpactResult,
  type ImpactedTaskItem,
} from '@/lib/dependencies';
import {
  formatTaskAssignees,
  type PlanMilestone,
  type TaskRecord,
} from '@/lib/types';

interface CascadeRescheduleModalProps {
  impact?: CascadeImpactResult | null;
  rescueContext?: {
    task: TaskRecord;
    tasks: TaskRecord[];
    dependencies: Record<string, string[]>;
    milestones: PlanMilestone[];
    projectDeadline: string | null;
    projectDeadlineLabel: string;
    assigneeMap: Map<string, string>;
    taskAssignees?: Record<string, string[]>;
  } | null;
  saving?: boolean;
  onConfirm: (selectedItems: ImpactedTaskItem[], overrideNewDueDate?: string) => void;
  onOnlyTrigger: (overrideNewDueDate?: string) => void;
  onCancel: () => void;
}

export function CascadeRescheduleModal({
  impact: initialImpact = null,
  rescueContext = null,
  saving = false,
  onConfirm,
  onOnlyTrigger,
  onCancel,
}: CascadeRescheduleModalProps) {
  const today = todayIso();
  const isRescueMode = Boolean(rescueContext && !initialImpact);

  const [rescueDueDate, setRescueDueDate] = useState<string>(() => {
    if (rescueContext) {
      const base =
        rescueContext.task.due_date && rescueContext.task.due_date >= today
          ? rescueContext.task.due_date
          : today;
      return addDays(base, 3);
    }
    return initialImpact?.triggerNewDueDate || addDays(today, 3);
  });

  const computedImpact = useMemo<CascadeImpactResult | null>(() => {
    if (initialImpact) return initialImpact;
    if (!rescueContext) return null;
    const t = rescueContext.task;
    const nextStart =
      t.start_date && t.start_date <= rescueDueDate
        ? t.start_date
        : rescueDueDate;

    const raw = computeCascadeImpact({
      changedTaskId: t.id,
      newStartDate: nextStart,
      newDueDate: rescueDueDate,
      tasks: rescueContext.tasks,
      dependencies: rescueContext.dependencies,
      milestones: rescueContext.milestones,
      projectDeadline: rescueContext.projectDeadline,
      projectDeadlineLabel: rescueContext.projectDeadlineLabel,
      assigneeMap: rescueContext.assigneeMap,
      taskAssignees: rescueContext.taskAssignees,
    });

    if (raw) return raw;

    // Even if no downstream task collides, return a lightweight impact shell so the PM sees conflicts & options!
    const triggerConflicts = [];
    if (t.milestone_id) {
      const ms = rescueContext.milestones.find((m) => m.id === t.milestone_id);
      if (ms?.date && rescueDueDate > ms.date) {
        triggerConflicts.push({
          type: 'milestone' as const,
          label: `里程碑「${ms.name || '未命名里程碑'}」`,
          targetDate: ms.date,
          overDays: diffDays(ms.date, rescueDueDate),
        });
      }
    }
    if (
      rescueContext.projectDeadline &&
      rescueDueDate > rescueContext.projectDeadline
    ) {
      triggerConflicts.push({
        type: 'deadline' as const,
        label: `專案 ${rescueContext.projectDeadlineLabel || 'Deadline'}`,
        targetDate: rescueContext.projectDeadline,
        overDays: diffDays(rescueContext.projectDeadline, rescueDueDate),
      });
    }

    return {
      triggerTaskId: t.id,
      triggerTitle: t.title,
      triggerNewStartDate: nextStart,
      triggerNewDueDate: rescueDueDate,
      triggerConflicts,
      impactedTasks: [],
    };
  }, [initialImpact, rescueContext, rescueDueDate]);

  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [copiedMsg, setCopiedMsg] = useState(false);

  // Sync checked list whenever impactedTasks changes
  useEffect(() => {
    if (!computedImpact) return;
    setSelectedIds((prev) => {
      const next: Record<string, boolean> = {};
      for (const item of computedImpact.impactedTasks) {
        next[item.taskId] =
          item.taskId in prev ? prev[item.taskId] : true;
      }
      return next;
    });
  }, [computedImpact]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel, saving]);

  if (!computedImpact) return null;

  const selectedItems = computedImpact.impactedTasks.filter(
    (item) => selectedIds[item.taskId]
  );

  // Gather conflicts among trigger + currently checked items
  const allActiveConflicts: Array<{ taskTitle: string; text: string }> = [];
  for (const c of computedImpact.triggerConflicts) {
    allActiveConflicts.push({
      taskTitle: computedImpact.triggerTitle,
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

  const overdueDays =
    rescueContext?.task.due_date && rescueContext.task.due_date < today
      ? Math.abs(diffDays(today, rescueContext.task.due_date))
      : 0;

  const ownerText = rescueContext
    ? formatTaskAssignees(
        rescueContext.task,
        rescueContext.taskAssignees,
        rescueContext.assigneeMap
      )
    : '';

  const syncDraftMessage = (() => {
    const newDueLabel = computedImpact.triggerNewDueDate
      ? formatMD(computedImpact.triggerNewDueDate)
      : '待定';
    const lines = [
      `【進度同步】「${computedImpact.triggerTitle}」預計調整完成日為 ${newDueLabel}${
        overdueDays > 0 ? `（目前較原訂延遲 ${overdueDays} 天）` : ''
      }。`,
    ];
    if (ownerText && ownerText !== '未分配') {
      lines.push(`負責人：${ownerText}`);
    }
    if (selectedItems.length > 0) {
      lines.push(
        `連帶調整後續任務（${selectedItems.length} 項）：${selectedItems
          .map((i) => `${i.title} → ${formatMD(i.newDueDate)}`)
          .join('、')}`
      );
    }
    if (allActiveConflicts.length > 0) {
      lines.push(
        `⚠ 風險提醒：${allActiveConflicts
          .map((c) => `${c.taskTitle}${c.text}`)
          .join('；')}，建議盡快對齊是否平行趕工或縮減單次交付範圍。`
      );
    } else {
      lines.push('✓ 目前評估仍在專案主要期限內，將持續追蹤進度。');
    }
    return lines.join('\n');
  })();

  async function handleCopySync() {
    try {
      await navigator.clipboard.writeText(syncDraftMessage);
      setCopiedMsg(true);
      window.setTimeout(() => setCopiedMsg(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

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
        className="modal-card modal-card-wide"
        role="dialog"
        aria-modal="true"
        aria-label={isRescueMode ? 'Delay 急救與排程調整助手' : '前置任務延期影響確認'}
      >
        <div className="modal-head">
          <div>
            <span className="rescue-kicker">
              {isRescueMode ? 'Delay 急救助手' : '排程連動檢查'}
            </span>
            <h2>
              {isRescueMode
                ? `處理「${computedImpact.triggerTitle}」的延誤調整`
                : `前置任務延期，影響 ${computedImpact.impactedTasks.length} 項後續工作`}
            </h2>
            <p className="modal-sub">
              {isRescueMode ? (
                <>
                  {overdueDays > 0
                    ? `這項任務目前已逾期 ${overdueDays} 天。`
                    : ''}
                  先選一個務實的新完成日，系統會即時試算後續哪些任務被卡到、是否撞到專案目標日。
                </>
              ) : (
                <>
                  「<strong>{computedImpact.triggerTitle}</strong>」調整為{' '}
                  <strong>
                    {computedImpact.triggerNewStartDate
                      ? `${formatMD(computedImpact.triggerNewStartDate)}–`
                      : ''}
                    {computedImpact.triggerNewDueDate
                      ? formatMD(computedImpact.triggerNewDueDate)
                      : '未定'}
                  </strong>
                  ，以下後續任務的開始時間會被卡到。請勾選要一起順延的項目：
                </>
              )}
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

        {/* Rescue date simulator */}
        {isRescueMode && (
          <div className="rescue-sim-box" data-testid="delay-rescue-simulator">
            <div className="rescue-sim-row">
              <span className="rescue-sim-lbl">預計改到哪一天完成？</span>
              <div className="rescue-quick-days">
                {[2, 4, 7].map((d) => {
                  const target = addDays(today, d);
                  return (
                    <button
                      key={d}
                      type="button"
                      className={`rescue-day-chip ${rescueDueDate === target ? 'on' : ''}`}
                      onClick={() => setRescueDueDate(target)}
                    >
                      +{d} 天（{formatMD(target)}）
                    </button>
                  );
                })}
                <input
                  type="date"
                  className="fi sm"
                  data-testid="delay-rescue-date-input"
                  value={rescueDueDate}
                  onChange={(e) => {
                    if (e.target.value) setRescueDueDate(e.target.value);
                  }}
                  style={{ width: 150 }}
                />
              </div>
            </div>
          </div>
        )}

        {allActiveConflicts.length > 0 ? (
          <div className="cascade-conflict-alert" data-testid="cascade-conflict-alert">
            <strong>
              ⚠ 如果改到 {formatMD(rescueDueDate)}，會晚於原定目標日期：
            </strong>
            <ul>
              {allActiveConflicts.map((c, idx) => (
                <li key={idx}>
                  「{c.taskTitle}」順延後將{c.text}
                </li>
              ))}
            </ul>
            {computedImpact.impactedTasks.length === 0 && (
              <p style={{ margin: '8px 0 0', fontSize: 13 }}>
                目前沒有設定會被連帶延誤的後續任務，請先確認對應里程碑或專案交付日能否同步調整。
              </p>
            )}
          </div>
        ) : (
          isRescueMode && (
            <div className="rescue-safe-banner">
              ✓ 調整到 {formatMD(rescueDueDate)} 仍在里程碑與專案期限內
              {computedImpact.impactedTasks.length === 0
                ? '，且沒有會被連帶延誤的後續任務。'
                : '。'}
            </div>
          )
        )}

        {computedImpact.impactedTasks.length > 0 && (
          <>
            <div className="rescue-section-lbl">
              受影響的後續任務（{computedImpact.impactedTasks.length} 項）— 勾選要一起順延的項目：
            </div>
            <div className="cascade-list">
              {computedImpact.impactedTasks.map((item) => {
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
          </>
        )}

        {/* Junior PM 3 rescue options */}
        <div className="rescue-tips-box">
          <div className="rescue-tips-title">不知道怎麼調最合適？3 個常見處理思路：</div>
          <div className="rescue-tips-grid">
            <div className="rescue-tip-card">
              <b>1. 同步順延（最安全）</b>
              <p>勾選上方受影響任務一起往後移，讓團隊拿到真實可達成的日期。</p>
            </div>
            <div className="rescue-tip-card">
              <b>2. 平行趕工（保住 Deadline）</b>
              <p>如果後續任務能先做準備，點「只更新本任務」，請下位負責人先啟動前置工作。</p>
            </div>
            <div className="rescue-tip-card">
              <b>3. 拆小交付範圍</b>
              <p>只把核心必交的部分留在這期，非急迫的子任務拆出延後，先達成里程碑。</p>
            </div>
          </div>
        </div>

        {/* One-click copy status message */}
        <div className="rescue-msg-box">
          <div className="rescue-msg-head">
            <span>一鍵複製同步訊息（貼給主管或配合窗口）</span>
            <button
              type="button"
              className="btn"
              style={{ minHeight: 30, padding: '2px 12px', fontSize: 12.5 }}
              onClick={() => void handleCopySync()}
            >
              {copiedMsg ? '✓ 已複製話術' : '複製訊息'}
            </button>
          </div>
          <pre className="rescue-msg-pre">{syncDraftMessage}</pre>
        </div>

        <div className="modal-foot">
          <button
            type="button"
            className="btn"
            disabled={saving}
            data-testid="cascade-cancel-btn"
            onClick={onCancel}
          >
            {isRescueMode ? '保留原日期' : '取消'}
          </button>
          {computedImpact.impactedTasks.length > 0 && (
            <button
              type="button"
              className="btn"
              disabled={saving}
              data-testid="cascade-only-trigger-btn"
              onClick={() =>
                onOnlyTrigger(isRescueMode ? rescueDueDate : undefined)
              }
            >
              只更新本任務（後續平行做）
            </button>
          )}
          <button
            type="button"
            className="btn dark"
            disabled={saving}
            data-testid="cascade-confirm-btn"
            onClick={() =>
              onConfirm(
                selectedItems,
                isRescueMode ? rescueDueDate : undefined
              )
            }
          >
            {saving
              ? '儲存中...'
              : selectedItems.length > 0
                ? `確認並順延 ${selectedItems.length} 項任務`
                : isRescueMode
                  ? `確認改到 ${formatMD(rescueDueDate)}`
                  : '確認儲存前置任務'}
          </button>
        </div>
      </section>
    </div>
  );
}
