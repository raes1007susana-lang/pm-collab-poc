'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconX } from '@/components/Icons';
import { MemberAvatar, MemberAvatarStack } from '@/components/MemberIdentity';
import { diffDays, formatMDW } from '@/lib/dates';
import { getPredecessors, getSuccessors } from '@/lib/dependencies';
import {
  getTaskAssigneeIds,
  resolveMemberDisplayName,
  type AssigneeOption,
  type MemberRoleType,
  type PlanMilestone,
  type PlanPhase,
  type ProgressStatus,
  type SubtaskRecord,
  type TaskLifecycleState,
  type TaskRecord,
} from '@/lib/types';

export type DrawerPart = '' | 'members' | 'dates' | 'more';
export type DrawerDecision = '' | 'leave' | 'cancel' | 'delete';

export interface UnifiedTaskSavePayload {
  title: string;
  progressStatus: ProgressStatus;
  assigneeIds: string[];
  startDate: string | null;
  dueDate: string | null;
  milestoneId: string | null;
  description: string;
  memberNicknames?: Record<string, string>;
  initialSubtasks?: string[];
}

export interface TaskSaveResult {
  ok: boolean;
  error?: string;
}

export interface TaskInspectorDrawerProps {
  mode: 'create' | 'edit';
  task: TaskRecord | null; // required in 'edit', optional/null in 'create'
  taskIndex?: number;
  subtasks: SubtaskRecord[];
  assignees: AssigneeOption[];
  taskAssignees: Record<string, string[]>;
  dependencies: Record<string, string[]>;
  allTasks: TaskRecord[];
  phases: PlanPhase[];
  milestones: PlanMilestone[];
  taskStates?: Record<string, TaskLifecycleState>;
  memberRoles?: Record<string, MemberRoleType>;
  memberNicknames?: Record<string, string>;
  actorMemberId?: string;
  isPm: boolean;
  today: string;
  initialPart?: DrawerPart;
  initialContext?: {
    title?: string;
    milestoneId?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
    assigneeIds?: string[];
    subtaskTitles?: string[];
  };
  onClose: () => void;
  onSaveTaskDraft: (payload: UnifiedTaskSavePayload) => Promise<TaskSaveResult>;
  onCancelTask?: (
    task: TaskRecord,
    reason: string,
    linkedTaskIds: string[]
  ) => Promise<TaskSaveResult>;
  onTrashTask?: (task: TaskRecord) => Promise<TaskSaveResult>;
  onRestoreTask?: (task: TaskRecord) => Promise<TaskSaveResult>;
  onToggleSubtask?: (subtask: SubtaskRecord) => Promise<void> | void;
  onAddSubtask?: (taskId: string, title: string) => Promise<boolean>;
  onOpenDelayRescue?: (task: TaskRecord) => void;
  onSelectTask?: (taskId: string, part?: DrawerPart) => void;
}

interface DraftSnapshot {
  title: string;
  status: ProgressStatus;
  assigneeIds: string[];
  startDate: string;
  dueDate: string;
  milestoneId: string;
  description: string;
  nicknames: Record<string, string>;
  stagedSubtasks: string[];
}

export function TaskInspectorDrawer({
  mode,
  task,
  taskIndex = 0,
  subtasks,
  assignees,
  taskAssignees,
  dependencies,
  allTasks,
  phases,
  milestones,
  taskStates,
  memberNicknames,
  actorMemberId,
  isPm,
  initialPart = '',
  initialContext,
  onClose,
  onSaveTaskDraft,
  onCancelTask,
  onTrashTask,
  onRestoreTask,
  onToggleSubtask,
  onAddSubtask,
  onOpenDelayRescue,
}: TaskInspectorDrawerProps) {
  const titleInputRef = useRef<HTMLTextAreaElement | null>(null);
  const memberSearchRef = useRef<HTMLInputElement | null>(null);

  const taskState = task ? taskStates?.[task.id] : undefined;
  const isCancelled = Boolean(taskState?.cancelled);
  const isTrashed = Boolean(taskState?.trashed);
  const isArchived = isCancelled || isTrashed;

  const initialDraft = useMemo<DraftSnapshot>(() => {
    if (mode === 'create') {
      return {
        title: initialContext?.title ?? '',
        status: 'todo',
        assigneeIds: initialContext?.assigneeIds ?? [],
        startDate: initialContext?.startDate ?? '',
        dueDate: initialContext?.dueDate ?? '',
        milestoneId: initialContext?.milestoneId ?? '',
        description: '',
        nicknames: { ...(memberNicknames ?? {}) },
        stagedSubtasks: initialContext?.subtaskTitles ?? [],
      };
    }
    const t = task!;
    const rawDesc =
      taskState?.description !== undefined
        ? taskState.description
        : t.progress_note || '';
    return {
      title: t.title,
      status: t.progress_status,
      assigneeIds: getTaskAssigneeIds(t, taskAssignees),
      startDate: t.start_date ?? '',
      dueDate: t.due_date ?? '',
      milestoneId: t.milestone_id ?? '',
      description: rawDesc,
      nicknames: { ...(memberNicknames ?? {}) },
      stagedSubtasks: [],
    };
  }, [mode, task, taskState, taskAssignees, memberNicknames, initialContext]);

  const [draft, setDraft] = useState<DraftSnapshot>(initialDraft);
  const [baselineKey, setBaselineKey] = useState<string>(
    mode === 'create' ? 'create' : task?.id || 'edit'
  );
  const [part, setPart] = useState<DrawerPart>(initialPart);
  const [decision, setDecision] = useState<DrawerDecision>('');
  const [profileMemberId, setProfileMemberId] = useState<string>(
    initialDraft.assigneeIds[0] || assignees[0]?.id || ''
  );
  const [memberSearch, setMemberSearch] = useState<string>('');
  const [issueMsg, setIssueMsg] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);

  // Cancel & Linked Tasks Confirmation State
  const [cancelReason, setCancelReason] = useState<string>('');
  const [checkedLinkedIds, setCheckedLinkedIds] = useState<Record<string, boolean>>({});

  // Subtask inline addition
  const [newSubText, setNewSubText] = useState<string>('');
  const [addingSub, setAddingSub] = useState<boolean>(false);

  // Sync draft when switching to a different task or opening create modal cleanly
  const targetKey = mode === 'create' ? 'create' : task?.id || 'edit';
  useEffect(() => {
    setBaselineKey(targetKey);
    setDraft(initialDraft);
    setPart(initialPart);
    setDecision('');
    setIssueMsg('');
    setCancelReason('');
    setCheckedLinkedIds({});
    setProfileMemberId(initialDraft.assigneeIds[0] || assignees[0]?.id || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, initialPart]);

  // If initialPart changes while same task stays open (e.g., user clicked Avatar vs Date)
  useEffect(() => {
    setPart(initialPart);
  }, [initialPart]);

  const isDirty = useMemo(() => {
    if (mode === 'create') {
      return Boolean(draft.title.trim() || draft.description.trim() || draft.assigneeIds.length > 0);
    }
    return JSON.stringify(draft) !== JSON.stringify(initialDraft);
  }, [draft, initialDraft, mode]);

  const requestCloseGuard = useCallback(() => {
    if (isDirty && !saving) {
      setDecision('leave');
    } else {
      onClose();
    }
  }, [isDirty, onClose, saving]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (decision || part) {
          setDecision('');
          setPart('');
        } else {
          requestCloseGuard();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [decision, part, requestCloseGuard]);

  const isDone = draft.status === 'done';
  const linkedMs = useMemo(
    () => milestones.find((m) => m.id === draft.milestoneId) ?? null,
    [draft.milestoneId, milestones]
  );
  const linkedPh = useMemo(
    () => (linkedMs?.ph ? phases.find((p) => p.id === linkedMs.ph) ?? null : null),
    [linkedMs, phases]
  );

  // Selected Member objects in stable order
  const selectedMembers = useMemo(() => {
    const idSet = new Set(draft.assigneeIds);
    return assignees.filter((a) => idSet.has(a.id));
  }, [assignees, draft.assigneeIds]);

  const filteredCrew = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return assignees;
    return assignees.filter((m) => {
      const resolved = resolveMemberDisplayName(m, {
        actorMemberId,
        isPmActor: isPm,
        memberNicknames: draft.nicknames,
      }).toLowerCase();
      return (
        resolved.includes(q) ||
        m.display_name.toLowerCase().includes(q) ||
        (m.email || '').toLowerCase().includes(q) ||
        (m.specialty || '').toLowerCase().includes(q)
      );
    });
  }, [actorMemberId, assignees, draft.nicknames, isPm, memberSearch]);

  const activeProfileMember = useMemo(
    () =>
      assignees.find((a) => a.id === profileMemberId) ??
      selectedMembers[0] ??
      assignees[0] ??
      null,
    [assignees, profileMemberId, selectedMembers]
  );

  // Linked candidate tasks for explicit opt-in cascade cancellation (NEVER auto-checked!)
  const cancelCandidateTasks = useMemo(() => {
    if (!task) return [];
    const succIds = new Set(getSuccessors(task.id, dependencies));
    return allTasks.filter((other) => {
      if (other.id === task.id) return false;
      const st = taskStates?.[other.id];
      if (st?.cancelled || st?.trashed || other.progress_status === 'done') return false;
      if (succIds.has(other.id)) return true;
      return Boolean(task.milestone_id && other.milestone_id === task.milestone_id);
    });
  }, [allTasks, dependencies, task, taskStates]);

  const validateAndSave = async () => {
    setIssueMsg('');
    if (!draft.title.trim()) {
      setIssueMsg('請填寫任務名稱。');
      titleInputRef.current?.focus();
      return;
    }
    if (draft.startDate && draft.dueDate && draft.dueDate < draft.startDate) {
      setDecision('');
      setPart('dates');
      setIssueMsg('截止日不可早於開始日，請重新確認排程。');
      return;
    }
    for (const [, nick] of Object.entries(draft.nicknames)) {
      if (nick.includes('@')) {
        setDecision('');
        setPart('members');
        setIssueMsg('暱稱請使用簡短稱呼，不要填入電子信箱。');
        return;
      }
    }

    setSaving(true);
    try {
      const res = await onSaveTaskDraft({
        title: draft.title.trim(),
        progressStatus: draft.status,
        assigneeIds: draft.assigneeIds,
        startDate: draft.startDate || null,
        dueDate: draft.dueDate || null,
        milestoneId: draft.milestoneId || null,
        description: draft.description,
        memberNicknames: draft.nicknames,
        initialSubtasks: mode === 'create' ? draft.stagedSubtasks : undefined,
      });
      if (!res.ok) {
        // Preservation guarantee: keep all unsaved inputs in drawer on failure!
        setIssueMsg(res.error || '儲存失敗，系統已保留你輸入的內容，請重試。');
        setDecision('');
        return;
      }
      onClose();
    } catch {
      setIssueMsg('網路連線不穩，已保留你的輸入內容，請稍後再試一次。');
      setDecision('');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDecision = async () => {
    if (!task) return;
    setSaving(true);
    setIssueMsg('');
    try {
      let res: TaskSaveResult = { ok: false, error: '不支援此操作' };
      if (decision === 'delete' && onTrashTask) {
        res = await onTrashTask(task);
      } else if (decision === 'cancel' && onCancelTask) {
        const linkedIds = Object.entries(checkedLinkedIds)
          .filter(([, checked]) => checked)
          .map(([tid]) => tid);
        res = await onCancelTask(task, cancelReason.trim(), linkedIds);
      }
      if (!res.ok) {
        setIssueMsg(res.error || '操作失敗，請重試。');
        return;
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreClick = async () => {
    if (!task || !onRestoreTask) return;
    setSaving(true);
    setIssueMsg('');
    try {
      const res = await onRestoreTask(task);
      if (!res.ok) {
        setIssueMsg(res.error || '恢復失敗，請重試。');
        return;
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const dateWarningText = useMemo(() => {
    if (draft.startDate && draft.dueDate && draft.dueDate < draft.startDate) {
      return '截止日不可早於開始日。';
    }
    if (linkedMs?.date && draft.dueDate && draft.dueDate > linkedMs.date) {
      const diff = diffDays(linkedMs.date, draft.dueDate);
      return `比里程碑「${linkedMs.name}」（${formatMDW(linkedMs.date)}）晚 ${diff} 天。`;
    }
    return '';
  }, [draft.dueDate, draft.startDate, linkedMs]);

  const scheduleSummary = useMemo(() => {
    if (draft.startDate && draft.dueDate) {
      return (
        <>
          <span>{formatMDW(draft.startDate)}</span>
          <span className="pa-arrow">→</span>
          <span>{formatMDW(draft.dueDate)}</span>
        </>
      );
    }
    if (draft.dueDate) {
      return <span>截止 {formatMDW(draft.dueDate)}</span>;
    }
    if (draft.startDate) {
      return <span>自 {formatMDW(draft.startDate)} 開始</span>;
    }
    return <span className="pa-muted">尚未排程（點此展開日期）</span>;
  }, [draft.dueDate, draft.startDate]);

  const predecessors = useMemo(() => {
    if (!task) return [];
    const map = new Map(allTasks.map((t) => [t.id, t]));
    return getPredecessors(task.id, dependencies)
      .map((id) => map.get(id))
      .filter((t): t is TaskRecord => Boolean(t));
  }, [allTasks, dependencies, task]);

  const canEditMeta = mode === 'create' || (isPm && !isArchived);
  const canEditStatus = mode === 'create' || !isArchived;

  return (
    <div
      className="ov insp-ov"
      data-testid="task-inspector-drawer"
      key={baselineKey}
    >
      <button
        type="button"
        className="bg"
        aria-label="關閉任務抽屜"
        onClick={requestCloseGuard}
      />

      <aside
        id={task ? `task-detail-panel-${task.id}` : 'task-create-panel'}
        className="dr pa-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'create' ? '建立新任務' : `任務詳情：${draft.title}`}
        data-testid={task ? `task-detail-${task.id}` : 'task-create-drawer'}
        data-state="open"
      >
        {/* Top Breadcrumb + Overflow Actions + Close */}
        <div className="pa-top-line">
          <span className="pa-crumb">
            {mode === 'create'
              ? linkedMs
                ? `建立任務　/　${linkedPh ? `${linkedPh.name} › ` : ''}${linkedMs.name}`
                : '建立新任務'
              : `任務詳情　/　${String(taskIndex + 1).padStart(2, '0')}`}
          </span>
          <div className="pa-top-acts">
            {mode === 'edit' && task && isPm && !decision && !isTrashed && (
              <button
                type="button"
                className="pa-ico-btn"
                aria-label="更多動作"
                title="更多動作"
                data-testid="drawer-more-btn"
                aria-expanded={part === 'more'}
                onClick={() => setPart((p) => (p === 'more' ? '' : 'more'))}
              >
                ⋯
              </button>
            )}
            <button
              type="button"
              className="pa-ico-btn"
              data-testid="task-inspector-close"
              aria-label="關閉並回到任務清單"
              onClick={requestCloseGuard}
            >
              <IconX />
            </button>
          </div>
        </div>

        {/* Floating Overflow Menu (⋯) */}
        {mode === 'edit' && task && part === 'more' && !decision && !isTrashed && (
          <div className="pa-more-menu" data-testid="drawer-more-menu">
            {!isCancelled && !isDone && onCancelTask && (
              <button
                type="button"
                data-testid="drawer-menu-cancel-task"
                onClick={() => {
                  setPart('');
                  setDecision('cancel');
                }}
              >
                取消任務（移出排程）
              </button>
            )}
            {onTrashTask && (
              <button
                type="button"
                className="danger"
                data-testid="drawer-menu-trash-task"
                onClick={() => {
                  setPart('');
                  setDecision('delete');
                }}
              >
                刪除任務（移至垃圾桶）
              </button>
            )}
          </div>
        )}

        {/* Title (Direct inline editable textarea, zero separate save button!) */}
        <div className="pa-title-wrap">
          {decision ? (
            <strong className="pa-decision-title">{draft.title}</strong>
          ) : (
            <>
              <textarea
                ref={titleInputRef}
                id="av-name"
                data-testid="drawer-title-input"
                aria-label="任務名稱"
                rows={1}
                maxLength={140}
                readOnly={isArchived}
                placeholder="輸入這項工作的名稱（例如：確認試玩玩家名單）"
                value={draft.title}
                onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
              />
              {!isArchived && (
                <button
                  type="button"
                  className="pa-ico-btn"
                  aria-label="編輯名稱"
                  onClick={() => {
                    titleInputRef.current?.focus();
                    titleInputRef.current?.select();
                  }}
                >
                  ✎
                </button>
              )}
            </>
          )}
        </div>

        {/* Decision Views: Unsaved Leave Guard / Cancel Task / Move to Trash */}
        {decision ? (
          <div className="pa-decision-box" data-testid={`drawer-decision-${decision}`}>
            {decision === 'leave' && (
              <>
                <strong>要保留剛才的修改嗎？</strong>
                <p className="pa-sub">這個任務還有尚未儲存的變更。</p>
                <div className="pa-decision-actions">
                  <button
                    type="button"
                    className="pa-btn-muted"
                    onClick={() => setDecision('')}
                  >
                    繼續編輯
                  </button>
                  <button
                    type="button"
                    className="pa-btn-outline"
                    data-testid="drawer-discard-btn"
                    onClick={onClose}
                  >
                    放棄變更
                  </button>
                  <button
                    type="button"
                    className="pa-btn-solid"
                    disabled={saving}
                    onClick={() => void validateAndSave()}
                  >
                    {saving ? '儲存中...' : '儲存變更'}
                  </button>
                </div>
              </>
            )}

            {decision === 'cancel' && task && (
              <>
                <strong>這項工作確定不用做了嗎？</strong>
                <p className="pa-sub">
                  取消後會保留任務與原因，移出待辦和甘特圖。這項工作不會算成已完成，也不會列入完成率的分母。
                </p>
                <label className="pa-mini-title" htmlFor="av-reason">
                  取消原因 <span className="pa-sub">選填</span>
                </label>
                <textarea
                  id="av-reason"
                  data-testid="drawer-cancel-reason"
                  className="pa-field"
                  rows={2}
                  maxLength={200}
                  value={cancelReason}
                  placeholder="例如：主辦單位改為自由交流，不需要簡報。"
                  onChange={(e) => setCancelReason(e.target.value)}
                />
                {cancelCandidateTasks.length > 0 && (
                  <div className="pa-linked-box">
                    <div className="pa-sub" style={{ marginBottom: 4 }}>
                      相關任務預設保留；若確定也不需執行，請手動勾選：
                    </div>
                    {cancelCandidateTasks.map((cand) => (
                      <label key={cand.id} className="pa-linked-item">
                        <input
                          type="checkbox"
                          data-testid={`cancel-linked-${cand.id}`}
                          checked={Boolean(checkedLinkedIds[cand.id])}
                          onChange={(e) =>
                            setCheckedLinkedIds((prev) => ({
                              ...prev,
                              [cand.id]: e.target.checked,
                            }))
                          }
                        />
                        <span>一併取消「{cand.title}」</span>
                      </label>
                    ))}
                  </div>
                )}
                <div className="pa-decision-actions">
                  <button
                    type="button"
                    className="pa-btn-muted"
                    onClick={() => setDecision('')}
                  >
                    返回
                  </button>
                  <button
                    type="button"
                    className="pa-btn-solid"
                    data-testid="drawer-confirm-cancel"
                    disabled={saving}
                    onClick={() => void handleConfirmDecision()}
                  >
                    {saving ? '處理中...' : '確認取消任務'}
                  </button>
                </div>
              </>
            )}

            {decision === 'delete' && task && (
              <>
                <strong>將任務移到垃圾桶？</strong>
                <p className="pa-sub">
                  適合誤建或重複的任務。這筆資料會移出專案清單與完成率計算，之後可以從垃圾桶還原。
                </p>
                <div className="pa-decision-actions">
                  <button
                    type="button"
                    className="pa-btn-muted"
                    onClick={() => setDecision('')}
                  >
                    返回
                  </button>
                  <button
                    type="button"
                    className="pa-btn-danger"
                    data-testid="drawer-confirm-trash"
                    disabled={saving}
                    onClick={() => void handleConfirmDecision()}
                  >
                    {saving ? '處理中...' : '移到垃圾桶'}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="pa-props-body">
            {isArchived && (
              <div className="pa-state-note">
                <strong>{isTrashed ? '已移到垃圾桶' : '已取消（不計入完成率）'}</strong>
                <p className="pa-sub">
                  {isTrashed
                    ? '還原後會回到原本的狀態與進度。'
                    : taskState?.cancelReason || '沒有填寫取消原因'}
                </p>
              </div>
            )}

            {/* 1. 狀態 */}
            {!isArchived && (
              <div className="pa-prop">
                <div className="pa-caption">狀態</div>
                <div className="pa-formline">
                  <select
                    id="av-state"
                    data-testid="drawer-status-select"
                    disabled={!canEditStatus}
                    value={draft.status}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === 'cancelled') {
                        setDecision('cancel');
                        return;
                      }
                      setDraft((d) => ({
                        ...d,
                        status: val as ProgressStatus,
                      }));
                    }}
                  >
                    <option value="todo">待開始</option>
                    <option value="in_progress">進行中</option>
                    <option value="blocked">卡關中</option>
                    <option value="done">已完成</option>
                    {mode === 'edit' && isPm && !isDone && onCancelTask && (
                      <option value="cancelled">取消任務…</option>
                    )}
                  </select>
                </div>
              </div>
            )}

            {/* 2. 負責人 (點頭像/欄位直接展開多人選單＋成員暱稱) */}
            <div className="pa-prop">
              <div className="pa-caption">負責人</div>
              <button
                type="button"
                className="pa-val-btn"
                data-testid="drawer-members-toggle"
                aria-expanded={part === 'members'}
                disabled={!canEditMeta}
                onClick={() =>
                  setPart((p) => (p === 'members' ? '' : 'members'))
                }
              >
                <MemberAvatarStack
                  members={selectedMembers}
                  actorMemberId={actorMemberId}
                  isPmActor={isPm}
                  memberNicknames={draft.nicknames}
                  size="sm"
                  showNames
                  fallbackText="指派負責人"
                />
                {canEditMeta && (
                  <span className="pa-chev" aria-hidden="true">
                    {part === 'members' ? '▴' : '▾'}
                  </span>
                )}
              </button>
            </div>

            {part === 'members' && canEditMeta && (
              <div className="pa-expand" data-testid="drawer-members-panel">
                <div className="pa-expand-head">
                  <span className="pa-sub">勾選負責人（可複選）</span>
                  {draft.assigneeIds.length > 0 && (
                    <button
                      type="button"
                      className="pa-link"
                      onClick={() =>
                        setDraft((d) => ({ ...d, assigneeIds: [] }))
                      }
                    >
                      設為未分配
                    </button>
                  )}
                </div>

                {assignees.length > 3 && (
                  <input
                    ref={memberSearchRef}
                    type="text"
                    className="pa-field sm"
                    style={{ marginBottom: 8 }}
                    value={memberSearch}
                    placeholder="搜尋成員姓名、暱稱或信箱..."
                    onChange={(e) => setMemberSearch(e.target.value)}
                  />
                )}

                <div className="pa-crew">
                  {filteredCrew.map((m) => {
                    const checked = draft.assigneeIds.includes(m.id);
                    const label = resolveMemberDisplayName(m, {
                      actorMemberId,
                      isPmActor: isPm,
                      memberNicknames: draft.nicknames,
                    });
                    return (
                      <label
                        key={m.id}
                        className={`pa-crew-opt${checked ? ' on' : ''}`}
                      >
                        <input
                          type="checkbox"
                          data-testid={`drawer-member-pick-${m.id}`}
                          checked={checked}
                          onChange={(e) => {
                            const on = e.target.checked;
                            setDraft((d) => ({
                              ...d,
                              assigneeIds: on
                                ? [...d.assigneeIds, m.id]
                                : d.assigneeIds.filter((x) => x !== m.id),
                            }));
                            if (on) setProfileMemberId(m.id);
                          }}
                        />
                        <MemberAvatar
                          member={m}
                          actorMemberId={actorMemberId}
                          isPmActor={isPm}
                          memberNicknames={draft.nicknames}
                          size="sm"
                        />
                        <span className="pa-crew-name">{label}</span>
                      </label>
                    );
                  })}
                </div>

                {activeProfileMember && (
                  <div className="pa-profile">
                    <div className="pa-expand-head">
                      <strong>
                        {resolveMemberDisplayName(activeProfileMember, {
                          actorMemberId,
                          isPmActor: isPm,
                          memberNicknames: draft.nicknames,
                        })}
                      </strong>
                      <span className="pa-sub">
                        {(actorMemberId &&
                          activeProfileMember.id === actorMemberId) ||
                        (isPm && activeProfileMember.role === 'pm')
                          ? '目前登入的帳號'
                          : draft.nicknames[activeProfileMember.id]?.trim()
                            ? '專案暱稱'
                            : activeProfileMember.display_name &&
                                !activeProfileMember.display_name.includes('@')
                              ? '顯示名稱'
                              : '以短帳號顯示'}
                      </span>
                    </div>
                    {activeProfileMember.email && (
                      <div className="pa-profile-email">
                        {activeProfileMember.email}
                      </div>
                    )}
                    {!(
                      (actorMemberId &&
                        activeProfileMember.id === actorMemberId) ||
                      (isPm && activeProfileMember.role === 'pm')
                    ) && (
                      <div className="pa-nick-row">
                        <label htmlFor="av-alias">暱稱</label>
                        <input
                          id="av-alias"
                          data-testid={`drawer-nickname-${activeProfileMember.id}`}
                          className="pa-field sm"
                          maxLength={20}
                          value={draft.nicknames[activeProfileMember.id] ?? ''}
                          placeholder="例如：小庭（留空使用短帳號）"
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraft((d) => ({
                              ...d,
                              nicknames: {
                                ...d.nicknames,
                                [activeProfileMember.id]: val,
                              },
                            }));
                          }}
                        />
                      </div>
                    )}
                    <div className="pa-expand-head" style={{ marginTop: 8 }}>
                      {assignees.length > 1 ? (
                        <button
                          type="button"
                          className="pa-link"
                          onClick={() => {
                            const idx = assignees.findIndex(
                              (a) => a.id === activeProfileMember.id
                            );
                            setProfileMemberId(
                              assignees[(idx + 1) % assignees.length].id
                            );
                          }}
                        >
                          查看其他帳號 ›
                        </button>
                      ) : (
                        <span />
                      )}
                      <button
                        type="button"
                        className="pa-link"
                        onClick={() => setPart('')}
                      >
                        收起
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 3. 排程 (平時單行，點開才顯示開始與截止日) */}
            <div className="pa-prop">
              <div className="pa-caption">{isArchived ? '原排程' : '排程'}</div>
              <button
                type="button"
                className="pa-val-btn"
                data-testid="drawer-dates-toggle"
                aria-expanded={part === 'dates'}
                disabled={!canEditMeta}
                onClick={() => setPart((p) => (p === 'dates' ? '' : 'dates'))}
              >
                <span className="pa-range">{scheduleSummary}</span>
                {canEditMeta && (
                  <span className="pa-chev" aria-hidden="true">
                    {part === 'dates' ? '▴' : '▾'}
                  </span>
                )}
              </button>
            </div>

            {part === 'dates' && canEditMeta && (
              <div className="pa-expand" data-testid="drawer-dates-panel">
                <div className="pa-dates-grid">
                  <label className="pa-sub">
                    開始日
                    <input
                      id="av-start"
                      type="date"
                      className="pa-field"
                      data-testid="drawer-start-date"
                      value={draft.startDate}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, startDate: e.target.value }))
                      }
                    />
                  </label>
                  <label className="pa-sub">
                    截止日
                    <input
                      id="av-end"
                      type="date"
                      className="pa-field"
                      data-testid="drawer-due-date"
                      value={draft.dueDate}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, dueDate: e.target.value }))
                      }
                    />
                  </label>
                </div>
                {dateWarningText && (
                  <p className="pa-warn-txt" role="alert">
                    {dateWarningText}
                  </p>
                )}
                <div className="pa-expand-head" style={{ marginTop: 8 }}>
                  <span className="pa-sub">
                    {draft.startDate && draft.dueDate && draft.dueDate >= draft.startDate
                      ? `共 ${diffDays(draft.startDate, draft.dueDate) + 1} 個日曆天`
                      : '留白代表待定'}
                  </span>
                  <div style={{ display: 'flex', gap: 10 }}>
                    {mode === 'edit' && task && onOpenDelayRescue && (
                      <button
                        type="button"
                        className="pa-link"
                        onClick={() => onOpenDelayRescue(task)}
                      >
                        Delay 試算 ›
                      </button>
                    )}
                    <button
                      type="button"
                      className="pa-link"
                      onClick={() => setPart('')}
                    >
                      收起
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 4. 里程碑 */}
            <div className="pa-prop">
              <div className="pa-caption">里程碑</div>
              <div className="pa-formline">
                <select
                  id="av-goal"
                  data-testid="drawer-milestone-select"
                  disabled={!canEditMeta}
                  value={draft.milestoneId}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, milestoneId: e.target.value }))
                  }
                >
                  <option value="">未歸屬里程碑</option>
                  {milestones.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || '未命名里程碑'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {predecessors.length > 0 && (
              <div className="pa-prop">
                <div className="pa-caption">前置依賴</div>
                <div className="pa-sub">
                  {predecessors.map((p) => p.title).join('、')}
                </div>
              </div>
            )}

            <div className="pa-rule" />

            {/* 5. 任務說明 */}
            <label className="pa-mini-title" htmlFor="av-note">
              任務說明
            </label>
            <textarea
              id="av-note"
              data-testid="drawer-description-input"
              className="pa-description"
              rows={3}
              readOnly={isArchived}
              value={draft.description}
              placeholder="補充要交付的內容、驗收重點或協作注意事項…"
              onChange={(e) =>
                setDraft((d) => ({ ...d, description: e.target.value }))
              }
            />

            {/* 6. 子任務檢核（支援建立時預先新增 + 編輯時即時勾選/新增） */}
            <div className="pa-subtasks-sec">
              <div className="pa-expand-head">
                <span className="pa-mini-title">
                  子任務
                  {mode === 'edit' && subtasks.length > 0
                    ? `（${subtasks.filter((s) => s.completed).length}/${subtasks.length}）`
                    : mode === 'create' && draft.stagedSubtasks.length > 0
                      ? `（${draft.stagedSubtasks.length}）`
                      : ''}
                </span>
              </div>

              {mode === 'edit' ? (
                <div className="pa-sub-list">
                  {subtasks.map((st) => (
                    <label key={st.id} className="pa-sub-item">
                      <input
                        type="checkbox"
                        checked={st.completed}
                        disabled={isArchived}
                        onChange={() => onToggleSubtask?.(st)}
                      />
                      <span className={st.completed ? 'done' : ''}>{st.title}</span>
                    </label>
                  ))}
                  {!isArchived && onAddSubtask && task && (
                    <div className="pa-sub-add-row">
                      <input
                        type="text"
                        className="pa-field sm"
                        value={newSubText}
                        placeholder="新增一項具體子任務..."
                        onChange={(e) => setNewSubText(e.target.value)}
                        onKeyDown={async (e) => {
                          if (e.key === 'Enter' && newSubText.trim() && !addingSub) {
                            e.preventDefault();
                            setAddingSub(true);
                            const ok = await onAddSubtask(task.id, newSubText.trim());
                            if (ok) setNewSubText('');
                            setAddingSub(false);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="pa-btn-muted"
                        disabled={!newSubText.trim() || addingSub}
                        onClick={async () => {
                          if (!newSubText.trim()) return;
                          setAddingSub(true);
                          const ok = await onAddSubtask(task.id, newSubText.trim());
                          if (ok) setNewSubText('');
                          setAddingSub(false);
                        }}
                      >
                        ＋ 新增
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="pa-sub-list">
                  {draft.stagedSubtasks.map((title, idx) => (
                    <div key={idx} className="pa-sub-item staged">
                      <span>· {title}</span>
                      <button
                        type="button"
                        className="pa-link"
                        onClick={() =>
                          setDraft((d) => ({
                            ...d,
                            stagedSubtasks: d.stagedSubtasks.filter(
                              (_, i) => i !== idx
                            ),
                          }))
                        }
                      >
                        移除
                      </button>
                    </div>
                  ))}
                  <div className="pa-sub-add-row">
                    <input
                      type="text"
                      className="pa-field sm"
                      value={newSubText}
                      placeholder="預先拆分一項子任務（選填，按 Enter）..."
                      onChange={(e) => setNewSubText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && newSubText.trim()) {
                          e.preventDefault();
                          const nextTitle = newSubText.trim();
                          setDraft((d) => ({
                            ...d,
                            stagedSubtasks: [...d.stagedSubtasks, nextTitle],
                          }));
                          setNewSubText('');
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="pa-btn-muted"
                      disabled={!newSubText.trim()}
                      onClick={() => {
                        if (!newSubText.trim()) return;
                        const nextTitle = newSubText.trim();
                        setDraft((d) => ({
                          ...d,
                          stagedSubtasks: [...d.stagedSubtasks, nextTitle],
                        }));
                        setNewSubText('');
                      }}
                    >
                      ＋ 加入
                    </button>
                  </div>
                </div>
              )}
            </div>

            {issueMsg && (
              <div id="av-issue" className="pa-issue-alert" role="alert" data-testid="drawer-error-banner">
                {issueMsg}
              </div>
            )}

            {/* Unified Action Footer — Single Primary Button */}
            <div className="pa-d-foot">
              <div className="pa-foot-left">
                {mode === 'edit' && task && (
                  isArchived && isPm && onRestoreTask ? (
                    <button
                      type="button"
                      className="pa-btn-solid"
                      data-testid="drawer-restore-btn"
                      disabled={saving}
                      onClick={() => void handleRestoreClick()}
                    >
                      {isTrashed ? '還原任務' : '恢復任務'}
                    </button>
                  ) : !isArchived && isPm && !isDone && onCancelTask ? (
                    <button
                      type="button"
                      className="pa-cancel-task"
                      data-testid="drawer-cancel-task-btn"
                      onClick={() => setDecision('cancel')}
                    >
                      取消任務
                    </button>
                  ) : isDone ? (
                    <span className="pa-positive">✓ 已完成</span>
                  ) : null
                )}
              </div>

              <div className="pa-foot-actions">
                {mode === 'create' ? (
                  <>
                    <button
                      type="button"
                      className="pa-btn-muted"
                      onClick={requestCloseGuard}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="pa-btn-solid"
                      data-testid="drawer-create-submit-btn"
                      disabled={saving || !draft.title.trim()}
                      onClick={() => void validateAndSave()}
                    >
                      {saving ? '建立中...' : '建立任務'}
                    </button>
                  </>
                ) : isArchived ? (
                  <button
                    type="button"
                    className="pa-btn-muted"
                    onClick={onClose}
                  >
                    關閉
                  </button>
                ) : (
                  <>
                    {isDirty && (
                      <button
                        type="button"
                        className="pa-btn-muted"
                        data-testid="drawer-reset-btn"
                        disabled={saving}
                        onClick={() => {
                          setDraft(initialDraft);
                          setIssueMsg('');
                        }}
                      >
                        還原修改
                      </button>
                    )}
                    <button
                      type="button"
                      className="pa-btn-solid"
                      data-testid="drawer-save-submit-btn"
                      disabled={saving || !isDirty}
                      onClick={() => void validateAndSave()}
                    >
                      {saving ? '儲存中...' : '儲存變更'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
