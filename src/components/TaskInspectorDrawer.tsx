'use client';

import { useEffect, useState } from 'react';
import { IconChev, IconRight, IconTick, IconX } from '@/components/Icons';
import { MultiAssigneePicker } from '@/components/MultiAssigneePicker';
import { avatarColorFor, diffDays, formatMDW } from '@/lib/dates';
import {
  getPredecessorReadiness,
  getPredecessors,
  getSuccessors,
} from '@/lib/dependencies';
import {
  formatShortMemberName,
  getMemberInitial,
  getTaskAssigneeIds,
  type AssigneeOption,
  type MemberRoleType,
  type PlanMilestone,
  type PlanPhase,
  type ProgressStatus,
  type SubtaskRecord,
  type TaskRecord,
} from '@/lib/types';

const STATUS_ITEMS: Array<{ value: ProgressStatus; label: string }> = [
  { value: 'todo', label: '待開始' },
  { value: 'in_progress', label: '進行中' },
  { value: 'blocked', label: '卡關中' },
  { value: 'done', label: '已完成' },
];

const ROLE_TAG_LABELS: Record<MemberRoleType, string> = {
  doer: '執行',
  partner: '配合',
  approver: '驗收',
};

export interface TaskInspectorDrawerProps {
  task: TaskRecord;
  subtasks: SubtaskRecord[];
  assignees: AssigneeOption[];
  assigneeById: Map<string, AssigneeOption & { index: number }>;
  taskAssignees: Record<string, string[]>;
  dependencies: Record<string, string[]>;
  allTasks: TaskRecord[];
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  memberRoles?: Record<string, MemberRoleType>;
  isPm: boolean;
  today: string;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  titleDraft: string;
  startDateDraft: string;
  dueDateDraft: string;
  progressNoteDraft: string;
  blockerDraft: string;
  isBlockerEditing: boolean;
  isAddingSubtask: boolean;
  pendingSubtask?: { title: string; failed: boolean };
  isToggling: boolean;
  onClose: () => void;
  onSelectTask: (taskId: string) => void;
  onOpenDelayRescue: (task: TaskRecord) => void;
  onTriggerDeliver: (task: TaskRecord) => void;
  onChangeTitleDraft: (val: string) => void;
  onSaveTitle: () => void;
  onChangeStartDateDraft: (val: string) => void;
  onSaveStartDate: () => void;
  onChangeDueDateDraft: (val: string) => void;
  onSaveDueDate: () => void;
  onUpdateAssignees: (ids: string[]) => void;
  onChangeMilestone: (msId: string) => void;
  onPatchField: (
    field: 'progress_status' | 'progress_note' | 'blocker',
    value: string
  ) => void;
  onStartBlockerEdit: () => void;
  onCancelBlockerEdit: () => void;
  onChangeBlockerDraft: (val: string) => void;
  onChangeProgressNoteDraft: (val: string) => void;
  onToggleSubtask: (subtask: SubtaskRecord) => void;
  onStartAddSubtask: () => void;
  onCancelAddSubtask: () => void;
  onChangeSubtaskDraft: (val: string) => void;
  onSubmitAddSubtask: (e: React.FormEvent) => void;
}

export function TaskInspectorDrawer({
  task,
  subtasks,
  assignees,
  assigneeById,
  taskAssignees,
  dependencies,
  allTasks,
  phases,
  milestones,
  memberRoles,
  isPm,
  today,
  saveState,
  titleDraft,
  startDateDraft,
  dueDateDraft,
  progressNoteDraft,
  blockerDraft,
  isBlockerEditing,
  isAddingSubtask,
  pendingSubtask,
  isToggling,
  onClose,
  onSelectTask,
  onOpenDelayRescue,
  onTriggerDeliver,
  onChangeTitleDraft,
  onSaveTitle,
  onChangeStartDateDraft,
  onSaveStartDate,
  onChangeDueDateDraft,
  onSaveDueDate,
  onUpdateAssignees,
  onChangeMilestone,
  onPatchField,
  onStartBlockerEdit,
  onCancelBlockerEdit,
  onChangeBlockerDraft,
  onChangeProgressNoteDraft,
  onToggleSubtask,
  onStartAddSubtask,
  onCancelAddSubtask,
  onChangeSubtaskDraft,
  onSubmitAddSubtask,
}: TaskInspectorDrawerProps) {
  // Progressive disclosure: PM structural settings stay collapsed unless opened
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Reset secondary settings fold when switching tasks
  useEffect(() => {
    setSettingsOpen(false);
  }, [task.id]);

  const isDone = task.progress_status === 'done';
  const isBlocked =
    (Boolean(task.blocker) || task.progress_status === 'blocked') && !isDone;
  const daysToDue =
    !isDone && task.due_date ? diffDays(today, task.due_date) : null;
  const isOverdue = daysToDue !== null && daysToDue < 0;
  const isDueToday = daysToDue === 0;

  const subDone = subtasks.filter((s) => s.completed).length;
  const subTotal = subtasks.length;

  const linkedMs = task.milestone_id
    ? milestones.find((m) => m.id === task.milestone_id) ?? null
    : null;
  const linkedPh = linkedMs?.ph
    ? phases.find((p) => p.id === linkedMs.ph) ?? null
    : null;

  const assigneeObjs = getTaskAssigneeIds(task, taskAssignees)
    .map((id) => assigneeById.get(id))
    .filter((x): x is AssigneeOption & { index: number } => Boolean(x));

  const taskMap = new Map(allTasks.map((t) => [t.id, t]));
  const predTasks = getPredecessors(task.id, dependencies)
    .map((id) => taskMap.get(id))
    .filter((x): x is TaskRecord => Boolean(x));
  const succTasks = getSuccessors(task.id, dependencies)
    .map((id) => taskMap.get(id))
    .filter((x): x is TaskRecord => Boolean(x));
  const readiness = getPredecessorReadiness(task.id, allTasks, dependencies);

  return (
    <div
      className="ov insp-ov"
      data-testid="task-inspector-drawer"
    >
      <button
        type="button"
        className="bg"
        aria-label="關閉任務詳情"
        onClick={onClose}
      />
      <aside
        id={`task-detail-panel-${task.id}`}
        className="dr insp-dr"
        role="dialog"
        aria-modal="true"
        aria-label={`任務詳情：${task.title}`}
        data-testid={`task-detail-${task.id}`}
        data-state="open"
      >
        {/* Top Layer Breadcrumb & Close */}
        <div className="insp-head">
          <div className="insp-crumb-wrap">
            <span className="insp-layer-badge">任務詳情</span>
            <span className="insp-crumb">
              {linkedPh ? `${linkedPh.name} › ` : ''}
              {linkedMs ? linkedMs.name : '未歸屬里程碑'}
            </span>
          </div>
          <button
            type="button"
            className="ib"
            data-testid="task-inspector-close"
            aria-label="關閉任務詳情"
            onClick={onClose}
          >
            <IconX />
          </button>
        </div>

        {/* Title & Single-Line Context */}
        <div className="insp-title-block">
          <h2 className={`insp-title ${isDone ? 'is-done' : ''}`}>{task.title}</h2>
          <div className="insp-meta-line">
            <span className="insp-meta-item">
              <span className="insp-meta-lbl">排程</span>
              <strong>
                {task.start_date && task.due_date
                  ? `${formatMDW(task.start_date)} – ${formatMDW(task.due_date)}`
                  : task.due_date
                    ? `期限 ${formatMDW(task.due_date)}`
                    : '未排程'}
              </strong>
            </span>
            <span className="insp-meta-sep" aria-hidden="true">·</span>
            <span className="insp-meta-item">
              <span className="insp-meta-lbl">負責人</span>
              {assigneeObjs.length === 0 ? (
                <span style={{ color: 'var(--mute)' }}>未分配</span>
              ) : (
                <span className="insp-owner-chips">
                  {assigneeObjs.map((m) => {
                    const mRole = memberRoles?.[m.id];
                    return (
                      <span
                        key={m.id}
                        className="blocked-owner-chip"
                        title={m.display_name}
                      >
                        <span
                          className="t-av xs"
                          style={{ background: avatarColorFor(m.id, m.index) }}
                          aria-hidden="true"
                        >
                          {getMemberInitial(m.display_name)}
                        </span>
                        <span>{formatShortMemberName(m.display_name)}</span>
                        {mRole && (
                          <em className="insp-role-tag">{ROLE_TAG_LABELS[mRole]}</em>
                        )}
                      </span>
                    );
                  })}
                </span>
              )}
            </span>
          </div>
        </div>

        {/* Urgent Risk Banner (Overdue / Today / Blocked) */}
        {isOverdue && (
          <div className="insp-alert overdue" data-testid="inspector-overdue-banner">
            <div className="insp-alert-copy">
              <strong>已逾期 {Math.abs(daysToDue!)} 天</strong>
              <span>原訂 {formatMDW(task.due_date!)} 完成，建議更新期限或檢視後續影響。</span>
            </div>
            {isPm && (
              <button
                type="button"
                className="btn rescue-trigger-btn"
                data-testid={`delay-rescue-btn-${task.id}`}
                onClick={() => onOpenDelayRescue(task)}
              >
                Delay 急救助手 ›
              </button>
            )}
          </div>
        )}

        {!isOverdue && isDueToday && (
          <div className="insp-alert today">
            <div className="insp-alert-copy">
              <strong>今天到期（{formatMDW(task.due_date!)}）</strong>
              <span>若今天來不及交付，可提前與後續負責人對齊或調整排程。</span>
            </div>
            {isPm && (
              <button
                type="button"
                className="btn rescue-trigger-btn"
                data-testid={`delay-rescue-btn-${task.id}`}
                onClick={() => onOpenDelayRescue(task)}
              >
                調整排程 ›
              </button>
            )}
          </div>
        )}

        {isBlocked && (
          <div className="insp-alert blocked">
            <div className="insp-alert-copy">
              <strong>卡關中</strong>
              <span>{task.blocker?.trim() || '已標記為卡關中（尚未填寫卡關原因）'}</span>
            </div>
            <button
              type="button"
              className="btn"
              style={{ minHeight: 32, padding: '2px 12px', fontSize: 13 }}
              onClick={() => onPatchField('blocker', '')}
            >
              標記已解除
            </button>
          </div>
        )}

        {/* Scrollable Body */}
        <div className="insp-body">
          {/* 0. 這次要交什麼與目前還缺什麼（把里程碑驗收標準帶回工作現場） */}
          <section className="insp-sec insp-brief-card" data-testid="inspector-acceptance-brief">
            <div className="insp-brief-row">
              <span className="insp-brief-lbl">這次要交什麼</span>
              <div className="insp-brief-val">
                {linkedMs?.cr ? (
                  <p style={{ margin: 0 }}>{linkedMs.cr}</p>
                ) : linkedMs ? (
                  <p style={{ margin: 0 }}>完成「{task.title}」，以推進里程碑「{linkedMs.name}」</p>
                ) : (
                  <p style={{ margin: 0 }}>完成「{task.title}」並整理結果回報給負責確認的人。</p>
                )}
              </div>
            </div>
            <div className="insp-brief-row">
              <span className="insp-brief-lbl">目前還缺什麼</span>
              <div className="insp-brief-val">
                {isDone ? (
                  <span style={{ color: 'var(--ok)', fontWeight: 600 }}>已正式送出交付</span>
                ) : subTotal > 0 && subDone < subTotal ? (
                  <span>
                    還有 <strong>{subTotal - subDone}</strong> 項檢核待確認（
                    {subtasks
                      .filter((s) => !s.completed)
                      .slice(0, 2)
                      .map((s) => s.title)
                      .join('、')}
                    {subTotal - subDone > 2 ? '…' : ''}）
                  </span>
                ) : subTotal > 0 ? (
                  <span style={{ color: 'var(--ok)' }}>
                    {subTotal} 項子任務已全部完成，可點擊下方「確認交付」。
                  </span>
                ) : isBlocked ? (
                  <span style={{ color: 'var(--warn)' }}>
                    目前卡關：{task.blocker || '等待窗口確認'}
                  </span>
                ) : (
                  <span>完成工作後更新下方狀態或補上進度連結，最後再送出正式交付。</span>
                )}
              </div>
            </div>
          </section>

          {/* 1. 進度狀態（清晰區分「回報狀態」與「送出交付」） */}
          <section className="insp-sec">
            <div className="insp-sec-head">
              <h3>更新工作進度（團隊即時同步可見）</h3>
              {saveState === 'saving' && <span className="insp-save-hint">儲存中...</span>}
              {saveState === 'saved' && (
                <span className="insp-save-hint ok">已儲存</span>
              )}
            </div>
            <div
              className="insp-status-pills"
              role="group"
              aria-label="進度狀態"
              data-testid="detail-status-pills"
            >
              {STATUS_ITEMS.map((st) => {
                const active = task.progress_status === st.value;
                return (
                  <button
                    key={st.value}
                    type="button"
                    className={`insp-st-btn ${st.value} ${active ? 'on' : ''}`}
                    aria-pressed={active}
                    data-testid={`detail-status-opt-${st.value}`}
                    onClick={() => {
                      if (st.value === 'done' && !isDone) {
                        onTriggerDeliver(task);
                        return;
                      }
                      if (!active) {
                        onPatchField('progress_status', st.value);
                      }
                    }}
                  >
                    <i className={`st-dot ${st.value}`} aria-hidden="true" />
                    <span>{st.value === 'done' ? '送出交付' : st.label}</span>
                  </button>
                );
              })}
            </div>
            {/* Hidden select mirror kept purely if automation queries detail-status-select */}
            <select
              className="sr-only-select"
              aria-hidden="true"
              tabIndex={-1}
              data-testid="detail-status-select"
              value={task.progress_status}
              onChange={(e) => {
                const nextVal = e.target.value;
                if (nextVal === 'done' && !isDone) {
                  onTriggerDeliver(task);
                  return;
                }
                onPatchField('progress_status', nextVal);
              }}
            >
              <option value="todo">待開始</option>
              <option value="in_progress">進行中</option>
              <option value="blocked">卡關中</option>
              <option value="done">已完成</option>
            </select>
          </section>

          {/* 2. 前置與後續任務（可點擊直接跳轉檢視） */}
          {(predTasks.length > 0 || succTasks.length > 0) && (
            <section className="insp-sec">
              <div className="insp-sec-head">
                <h3>前後關聯</h3>
                {predTasks.length > 0 && (
                  <span
                    className={`insp-ready-tag ${readiness.allDone ? 'ok' : 'wait'}`}
                    data-testid={`detail-predecessors-${task.id}`}
                  >
                    {readiness.allDone
                      ? `前置已全數完成（${readiness.doneCount}/${readiness.total}）・可開始`
                      : `需等前置完成（${readiness.doneCount}/${readiness.total}）`}
                  </span>
                )}
              </div>
              <div className="insp-dep-groups">
                {predTasks.length > 0 && (
                  <div className="insp-dep-row">
                    <span className="insp-dep-lbl">需先完成</span>
                    <div className="insp-dep-pills">
                      {predTasks.map((pt) => (
                        <button
                          key={pt.id}
                          type="button"
                          className={`insp-dep-chip ${
                            pt.progress_status === 'done' ? 'done' : ''
                          }`}
                          onClick={() => onSelectTask(pt.id)}
                          title="點擊切換檢視這項前置任務"
                        >
                          <span>{pt.progress_status === 'done' ? '✓ ' : ''}</span>
                          <span>{pt.title}</span>
                          <IconRight />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {succTasks.length > 0 && (
                  <div className="insp-dep-row">
                    <span className="insp-dep-lbl">會影響後續</span>
                    <div className="insp-dep-pills">
                      {succTasks.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          className="insp-dep-chip"
                          onClick={() => onSelectTask(st.id)}
                          title="點擊切換檢視這項後續任務"
                        >
                          <span>{st.title}</span>
                          <IconRight />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 3. 進度回報與卡關 */}
          <section className="insp-sec">
            <div className="insp-sec-head">
              <h3>進度回報與卡關</h3>
              {!task.blocker && !isBlockerEditing && (
                <button
                  type="button"
                  className="link"
                  style={{ padding: 0, fontSize: 13 }}
                  onClick={onStartBlockerEdit}
                >
                  ＋ 回報卡關
                </button>
              )}
            </div>
            <div className="inl" style={{ padding: 0 }}>
              <input
                className="fi sm"
                data-testid="detail-progress-note-input"
                value={progressNoteDraft}
                onChange={(e) => onChangeProgressNoteDraft(e.target.value)}
                placeholder="寫下目前進度、剛完成的部分或交付連結"
              />
              <button
                type="button"
                className="btn"
                data-testid="detail-progress-note-save"
                style={{ minHeight: 38, padding: '4px 14px', fontSize: 13.5 }}
                onClick={() => onPatchField('progress_note', progressNoteDraft)}
              >
                儲存回報
              </button>
            </div>
            {task.progress_note && (
              <div
                className="insp-committed-note"
                data-testid="detail-progress-note-committed"
              >
                目前紀錄：{task.progress_note}
              </div>
            )}

            {isBlockerEditing && (
              <div className="insp-blocker-form">
                <input
                  className="fi sm"
                  value={blockerDraft}
                  onChange={(e) => onChangeBlockerDraft(e.target.value)}
                  placeholder="卡在哪裡？需要哪位窗口或 PM 協助？"
                />
                <button
                  type="button"
                  className="btn dark"
                  style={{ minHeight: 36, padding: '4px 14px', fontSize: 13.5 }}
                  onClick={() => onPatchField('blocker', blockerDraft)}
                >
                  送出卡關
                </button>
                <button
                  type="button"
                  className="link"
                  style={{ color: 'var(--ink3)' }}
                  onClick={onCancelBlockerEdit}
                >
                  取消
                </button>
              </div>
            )}
          </section>

          {/* 4. 子任務清單 */}
          <section className="insp-sec">
            <div className="insp-sec-head">
              <h3>子任務檢核</h3>
              {subTotal > 0 && (
                <div className="insp-sub-progress">
                  <span>
                    {subDone}/{subTotal}
                  </span>
                  <span className="bar">
                    <i
                      style={{
                        width: `${Math.round((subDone / subTotal) * 100)}%`,
                      }}
                    />
                  </span>
                </div>
              )}
            </div>

            {subtasks.length === 0 && !isAddingSubtask && (
              <p className="insp-sub-empty">尚無子任務，可拆成 2–4 個小步驟方便追蹤。</p>
            )}

            {subtasks.map((st) => (
              <div key={st.id} className="sb">
                <label>
                  <input
                    type="checkbox"
                    data-testid={`subtask-checkbox-${st.id}`}
                    checked={st.completed}
                    onChange={() => onToggleSubtask(st)}
                  />
                  <span className={st.completed ? 'sd' : ''}>{st.title}</span>
                </label>
              </div>
            ))}

            {isAddingSubtask ? (
              <form
                onSubmit={onSubmitAddSubtask}
                className="inl subtask-add-form"
                data-testid={`subtask-add-form-${task.id}`}
              >
                <input
                  className="fi sm"
                  data-testid="detail-new-subtask-input"
                  value={pendingSubtask?.title ?? ''}
                  onChange={(e) => onChangeSubtaskDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      if (e.nativeEvent.isComposing) {
                        e.preventDefault();
                        return;
                      }
                      e.stopPropagation();
                    }
                  }}
                  placeholder="子任務名稱（按 Enter 僅新增子任務）"
                  autoComplete="off"
                />
                <button
                  className="btn dark"
                  type="submit"
                  data-testid="detail-new-subtask-save"
                  style={{ minHeight: 36, padding: '4px 14px', fontSize: 13.5 }}
                >
                  {pendingSubtask?.failed ? '重試新增' : '新增'}
                </button>
                <button
                  className="link"
                  type="button"
                  style={{ color: 'var(--ink3)' }}
                  onClick={onCancelAddSubtask}
                >
                  取消
                </button>
              </form>
            ) : (
              <button
                className="link"
                type="button"
                data-testid="detail-add-subtask-trigger"
                onClick={onStartAddSubtask}
              >
                ＋ 新增子任務
              </button>
            )}
          </section>

          {/* 5. Progressive Disclosure: PM 專用設定（預設收合） */}
          {isPm && (
            <section className="insp-sec insp-pm-fold">
              <button
                type="button"
                className="insp-fold-btn"
                data-testid="inspector-pm-settings-toggle"
                aria-expanded={settingsOpen}
                onClick={() => setSettingsOpen((prev) => !prev)}
              >
                <span>調整排程、負責人與任務設定</span>
                <IconChev />
              </button>

              {settingsOpen && (
                <div className="insp-fold-body" data-testid="inspector-pm-settings-body">
                  <div className="insp-field-row">
                    <label>負責人（可複選）</label>
                    <MultiAssigneePicker
                      taskId={task.id}
                      assignees={assignees}
                      selectedIds={getTaskAssigneeIds(task, taskAssignees)}
                      disabled={saveState === 'saving'}
                      testIdPrefix="detail-assignee"
                      onChange={onUpdateAssignees}
                    />
                  </div>

                  <div className="insp-field-grid">
                    <div className="insp-field-row">
                      <label>開始日期</label>
                      <div className="insp-inline-input">
                        <input
                          className="fi sm"
                          type="date"
                          data-testid="detail-start-date-input"
                          value={startDateDraft}
                          onChange={(e) => onChangeStartDateDraft(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn"
                          data-testid="detail-start-date-save"
                          style={{ minHeight: 36, padding: '4px 12px', fontSize: 13 }}
                          onClick={onSaveStartDate}
                        >
                          儲存
                        </button>
                      </div>
                    </div>

                    <div className="insp-field-row">
                      <label>期限日期</label>
                      <div className="insp-inline-input">
                        <input
                          className="fi sm"
                          type="date"
                          data-testid="detail-due-date-input"
                          value={dueDateDraft}
                          onChange={(e) => onChangeDueDateDraft(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn dark"
                          data-testid="detail-due-date-save"
                          style={{ minHeight: 36, padding: '4px 12px', fontSize: 13 }}
                          onClick={onSaveDueDate}
                        >
                          儲存
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="insp-field-row">
                    <label>任務名稱</label>
                    <div className="insp-inline-input">
                      <input
                        className="fi sm"
                        data-testid="detail-title-input"
                        value={titleDraft}
                        onChange={(e) => onChangeTitleDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn"
                        data-testid="detail-title-save"
                        style={{ minHeight: 36, padding: '4px 12px', fontSize: 13 }}
                        onClick={onSaveTitle}
                      >
                        更新
                      </button>
                    </div>
                  </div>

                  {milestones.length > 0 && (
                    <div className="insp-field-row">
                      <label>歸屬里程碑</label>
                      <select
                        className="fi sm"
                        value={task.milestone_id ?? ''}
                        onChange={(e) => onChangeMilestone(e.target.value)}
                      >
                        <option value="">未歸屬里程碑</option>
                        {milestones.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name || '未命名里程碑'}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Sticky Independent Formal Delivery Footer */}
        <div
          className="td-deliver-zone insp-deliver-footer"
          data-testid={`task-deliver-zone-${task.id}`}
        >
          {isDone ? (
            <div className="dn">
              <span className="insp-done-ic" aria-hidden="true">
                <IconTick />
              </span>
              <b>已確認正式交付</b>
              <span>等待驗收確認</span>
              <button
                className="ul"
                type="button"
                data-testid={`detail-revoke-deliver-btn-${task.id}`}
                onClick={() => onPatchField('progress_status', 'in_progress')}
              >
                撤回交付
              </button>
            </div>
          ) : (
            <div className="td-deliver-row">
              <div className="td-deliver-info">
                <div className="td-deliver-title">任務正式交付</div>
                {subTotal > 0 && subDone < subTotal ? (
                  <p
                    className="td-deliver-warn"
                    data-testid={`task-deliver-subtask-warn-${task.id}`}
                  >
                    尚有 {subTotal - subDone}／{subTotal} 項子任務未完成，仍可確認後交付。
                  </p>
                ) : subTotal > 0 ? (
                  <p className="td-deliver-hint">
                    子任務已全部完成（{subDone}/{subTotal}），可正式交付。
                  </p>
                ) : (
                  <p className="td-deliver-hint">
                    確認成果備齊後點擊正式交付（會有二次確認）。
                  </p>
                )}
              </div>
              <button
                className="btn dark td-deliver-btn"
                type="button"
                data-testid={`detail-deliver-btn-${task.id}`}
                disabled={isToggling}
                onClick={() => onTriggerDeliver(task)}
              >
                確認交付
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
