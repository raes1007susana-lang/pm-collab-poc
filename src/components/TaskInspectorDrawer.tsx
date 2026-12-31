'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconX } from '@/components/Icons';
import { MemberAvatar, MemberAvatarStack } from '@/components/MemberIdentity';
import { addDays, diffDays, formatMD, formatMDW } from '@/lib/dates';
import { computeCascadeImpact, getPredecessors, getSuccessors } from '@/lib/dependencies';
import {
  EFFECTIVE_STATUS_LABELS,
  getEffectiveTaskStatus,
  getTaskAssigneeIds,
  getTaskOverdueDays,
  resolveMemberDisplayName,
  type AssigneeOption,
  type DeliverableFormat,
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
  format: DeliverableFormat;
  criteria: string;
  memberNicknames?: Record<string, string>;
  initialSubtasks?: string[];
  saveAsDraftOnly?: boolean;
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
  isPlanMode?: boolean;
  projectClosed?: boolean;
  projectDeadline?: string | null;
  projectDeadlineLabel?: string;
  today: string;
  initialPart?: DrawerPart;
  initialContext?: {
    title?: string;
    milestoneId?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
    assigneeIds?: string[];
    subtaskTitles?: string[];
    format?: DeliverableFormat;
    criteria?: string;
  };
  onClose: () => void;
  onSaveTaskDraft: (payload: UnifiedTaskSavePayload) => Promise<TaskSaveResult>;
  onHandoffAction?: (
    task: TaskRecord,
    action: 'reply_blocker' | 'request_supplement' | 'accept_deliverable' | 'apply_trial_due' | 'reopen_task',
    payload?: { text?: string; dueDate?: string }
  ) => Promise<TaskSaveResult>;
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
  format: DeliverableFormat;
  criteria: string;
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
  isPlanMode = false,
  projectClosed = false,
  projectDeadline = null,
  projectDeadlineLabel = '正式交付日',
  today,
  initialPart = '',
  initialContext,
  onClose,
  onSaveTaskDraft,
  onHandoffAction,
  onCancelTask,
  onTrashTask,
  onRestoreTask,
  onToggleSubtask,
  onAddSubtask,
  onOpenDelayRescue,
}: TaskInspectorDrawerProps) {
  const titleInputRef = useRef<HTMLTextAreaElement | null>(null);
  const memberSearchRef = useRef<HTMLInputElement | null>(null);
  const criteriaInputRef = useRef<HTMLTextAreaElement | null>(null);

  const taskState = task ? taskStates?.[task.id] : undefined;
  const isCancelled = Boolean(taskState?.cancelled);
  const isTrashed = Boolean(taskState?.trashed);
  const isArchived = isCancelled || isTrashed;
  const effectiveStatus = task ? getEffectiveTaskStatus(task, taskStates) : 'todo';
  const overdueDays = task ? getTaskOverdueDays(task, taskStates, today) : 0;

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
        format: initialContext?.format ?? '連結',
        criteria: initialContext?.criteria ?? '',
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
      format: taskState?.format ?? '連結',
      criteria: taskState?.criteria ?? '',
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

  // PM Review / Blocker Reply / Trial Delay sub-states
  const [pmActionText, setPmActionText] = useState<string>('');
  const [supplementMode, setSupplementMode] = useState<boolean>(false);
  const [trialOpen, setTrialOpen] = useState<boolean>(false);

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
    setPmActionText('');
    setSupplementMode(false);
    setTrialOpen(false);
    setProfileMemberId(initialDraft.assigneeIds[0] || assignees[0]?.id || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, initialPart]);

  // If initialPart changes while same task stays open (e.g., user clicked Avatar vs Date)
  useEffect(() => {
    setPart(initialPart);
  }, [initialPart]);

  // Sync dueDate/startDate if task dates are saved externally (e.g., Delay Rescue modal) while drawer stays open
  useEffect(() => {
    if (mode !== 'edit' || !task) return;
    setDraft((prev) => {
      const nextStart = task.start_date ?? '';
      const nextDue = task.due_date ?? '';
      if (prev.startDate === nextStart && prev.dueDate === nextDue) return prev;
      return { ...prev, startDate: nextStart, dueDate: nextDue };
    });
  }, [mode, task?.id, task?.start_date, task?.due_date]);

  const isDirty = useMemo(() => {
    if (mode === 'create') {
      return Boolean(
        draft.title.trim() ||
          draft.description.trim() ||
          draft.criteria.trim() ||
          draft.assigneeIds.length > 0
      );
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

  const assignsOtherMember = useMemo(() => {
    return draft.assigneeIds.some((id) => {
      const m = assignees.find((a) => a.id === id);
      if (!m) return false;
      if (actorMemberId && m.id === actorMemberId) return false;
      if (isPm && m.role === 'pm') return false;
      return true;
    });
  }, [actorMemberId, assignees, draft.assigneeIds, isPm]);

  const validateAndSave = async (saveAsDraftOnly = false) => {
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
    if (!saveAsDraftOnly && !isPlanMode && assignsOtherMember && !draft.criteria.trim()) {
      setDecision('');
      setIssueMsg('指派給夥伴前，請寫下「怎樣算做好？」（可點下方快速帶入範例，或先存為未分配草稿）。');
      criteriaInputRef.current?.focus();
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
      const finalAssigneeIds = saveAsDraftOnly ? [] : draft.assigneeIds;
      const res = await onSaveTaskDraft({
        title: draft.title.trim(),
        progressStatus: draft.status,
        assigneeIds: finalAssigneeIds,
        startDate: draft.startDate || null,
        dueDate: draft.dueDate || null,
        milestoneId: draft.milestoneId || null,
        description: draft.description,
        format: draft.format,
        criteria: draft.criteria.trim(),
        memberNicknames: draft.nicknames,
        initialSubtasks: mode === 'create' ? draft.stagedSubtasks : undefined,
        saveAsDraftOnly,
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

  const handlePmHandoff = async (
    action: 'reply_blocker' | 'request_supplement' | 'accept_deliverable' | 'apply_trial_due' | 'reopen_task',
    payload?: { text?: string; dueDate?: string }
  ) => {
    if (!task || !onHandoffAction) return;
    setIssueMsg('');
    if (action === 'reply_blocker' && !(payload?.text || '').trim()) {
      setIssueMsg('請先寫下你的決定或建議對方採用的下一步。');
      return;
    }
    if (action === 'request_supplement' && !(payload?.text || '').trim()) {
      setIssueMsg('退回請對方補充時，必須填寫具體需要補充的內容。');
      return;
    }
    setSaving(true);
    try {
      const res = await onHandoffAction(task, action, payload);
      if (!res.ok) {
        setIssueMsg(res.error || '操作失敗，輸入內容已保留，請重試。');
        return;
      }
      if (action === 'apply_trial_due') {
        setTrialOpen(false);
        return;
      }
      onClose();
    } catch {
      setIssueMsg('網路連線失敗，已保留輸入內容，請重試。');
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

  // Real 2-day delay trial calculation (only based on real milestone, project deadline & explicit dependencies)
  const trialTwoDayPreview = useMemo(() => {
    if (!task || !task.due_date) return null;
    const baseDue = task.due_date;
    const nextDue = addDays(baseDue, 2);
    const nextStart = task.start_date && task.start_date <= nextDue ? task.start_date : nextDue;
    const assigneeMap = new Map(
      assignees.map((a) => [
        a.id,
        resolveMemberDisplayName(a, { actorMemberId, isPmActor: isPm, memberNicknames: draft.nicknames }),
      ])
    );
    const impact = computeCascadeImpact({
      changedTaskId: task.id,
      newStartDate: nextStart,
      newDueDate: nextDue,
      tasks: allTasks.filter((t) => !taskStates?.[t.id]?.cancelled && !taskStates?.[t.id]?.trashed),
      dependencies,
      milestones,
      projectDeadline,
      projectDeadlineLabel,
      assigneeMap,
      taskAssignees,
    });
    const msDiff =
      linkedMs?.date && nextDue > linkedMs.date ? diffDays(linkedMs.date, nextDue) : 0;
    return {
      fromDue: baseDue,
      toDue: nextDue,
      msDiff,
      impact,
    };
  }, [
    actorMemberId,
    allTasks,
    assignees,
    dependencies,
    draft.nicknames,
    isPm,
    linkedMs,
    milestones,
    projectDeadline,
    projectDeadlineLabel,
    task,
    taskAssignees,
    taskStates,
  ]);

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

  const canEditMeta = !projectClosed && (mode === 'create' || (isPm && !isArchived));
  const canEditStatus = !projectClosed && (mode === 'create' || !isArchived);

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
                <strong>
                  {isTrashed
                    ? taskState?.trashPreviousCancelled
                      ? '已移到垃圾桶（原本為已取消）'
                      : '已移到垃圾桶'
                    : '已取消（不計入完成率）'}
                </strong>
                <p className="pa-sub">
                  {isTrashed
                    ? taskState?.trashPreviousCancelled
                      ? '還原後會維持「已取消」狀態，不會誤計入進行中任務。'
                      : '還原後會回到原本的狀態與進度。'
                    : taskState?.cancelReason || '沒有填寫取消原因'}
                </p>
              </div>
            )}

            {/* 狀態徽章＋逾期提醒（待驗收不標逾期） */}
            {mode === 'edit' && !isArchived && (
              <div className="pa-status-summary" data-testid="drawer-effective-status">
                <span className={`pa-eff-badge eff-${effectiveStatus}`}>
                  {EFFECTIVE_STATUS_LABELS[effectiveStatus]}
                </span>
                {overdueDays > 0 && (
                  <span className="pa-eff-badge eff-late">
                    已逾期 {overdueDays} 天
                  </span>
                )}
                {effectiveStatus === 'revise' && taskState?.supplementReason && (
                  <span className="pa-sub">等對方補充：{taskState.supplementReason}</span>
                )}
              </div>
            )}

            {/* PM 處理「卡關求助」專屬區塊：先看問題、可試算延期、獨立回覆 */}
            {mode === 'edit' &&
              task &&
              !isArchived &&
              !isPlanMode &&
              !projectClosed &&
              isPm &&
              effectiveStatus === 'blocked' &&
              onHandoffAction && (
                <div className="pa-handoff-box warn" data-testid="drawer-pm-blocker-panel">
                  <div className="pa-handoff-head">
                    <strong>
                      {taskState?.blockerAskedBy
                        ? `${taskState.blockerAskedBy} 需要你協助決定`
                        : '對方遇到卡關，等待你回覆'}
                    </strong>
                  </div>
                  <p className="pa-handoff-quote">
                    {task.blocker || '對方回報了卡關狀況，請回覆下一步做法。'}
                  </p>

                  {trialTwoDayPreview && (
                    <div className="pa-trial-box">
                      <button
                        type="button"
                        className="pa-link"
                        data-testid="drawer-trial-delay-btn"
                        onClick={() => setTrialOpen((v) => !v)}
                      >
                        {trialOpen ? '收起延期試算 ▴' : '試算延期 2 天會影響什麼 ▾'}
                      </button>
                      {trialOpen && (
                        <div className="pa-trial-detail" data-testid="drawer-trial-detail">
                          <div>
                            <strong>
                              {formatMD(trialTwoDayPreview.fromDue)} →{' '}
                              {formatMD(trialTwoDayPreview.toDue)}
                            </strong>
                          </div>
                          <p className="pa-sub" style={{ margin: '4px 0' }}>
                            {linkedMs?.date
                              ? trialTwoDayPreview.msDiff > 0
                                ? `與里程碑「${linkedMs.name}」（${formatMD(linkedMs.date)}）相比，會晚 ${trialTwoDayPreview.msDiff} 天。`
                                : `仍在里程碑「${linkedMs.name}」（${formatMD(linkedMs.date)}）期限內。`
                              : '目前未綁定含日期的里程碑。'}
                            {trialTwoDayPreview.impact &&
                            trialTwoDayPreview.impact.impactedTasks.length > 0
                              ? ` 將影響 ${trialTwoDayPreview.impact.impactedTasks.length} 項明確相依後續任務（例如「${trialTwoDayPreview.impact.impactedTasks[0].title}」）。`
                              : ' 目前沒有設定相依任務，僅知這筆日期會延後，不會自動改動其他任務。'}
                          </p>
                          <button
                            type="button"
                            className="pa-btn-outline"
                            data-testid="drawer-apply-trial-btn"
                            disabled={saving}
                            onClick={() =>
                              void handlePmHandoff('apply_trial_due', {
                                dueDate: trialTwoDayPreview.toDue,
                              })
                            }
                          >
                            單獨改期至 {formatMD(trialTwoDayPreview.toDue)}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <label className="pa-mini-title" htmlFor="pm-blocker-reply">
                    你的回覆與決定
                  </label>
                  <textarea
                    id="pm-blocker-reply"
                    data-testid="drawer-blocker-reply-input"
                    className="pa-field"
                    rows={2}
                    value={pmActionText}
                    placeholder="寫下決定或替代做法（單純回覆不會更動目前截止日）"
                    onChange={(e) => setPmActionText(e.target.value)}
                  />
                  <div className="pa-decision-actions">
                    <button
                      type="button"
                      className="pa-btn-solid"
                      data-testid="drawer-blocker-reply-submit"
                      disabled={saving || !pmActionText.trim()}
                      onClick={() =>
                        void handlePmHandoff('reply_blocker', { text: pmActionText })
                      }
                    >
                      {saving ? '送出中...' : '回覆並請對方繼續'}
                    </button>
                  </div>
                </div>
              )}

            {/* PM 處理「待驗收成果」專屬區塊：確認完成 或 要求補件 */}
            {mode === 'edit' &&
              task &&
              !isArchived &&
              !isPlanMode &&
              !projectClosed &&
              isPm &&
              effectiveStatus === 'review' &&
              onHandoffAction && (
                <div className="pa-handoff-box review" data-testid="drawer-pm-review-panel">
                  <div className="pa-handoff-head">
                    <strong>
                      等我驗收 · 第 {taskState?.versions?.length ?? 1} 版成果
                    </strong>
                  </div>
                  {(() => {
                    const latest = taskState?.versions?.[taskState.versions.length - 1];
                    if (!latest) return null;
                    const isUrl = latest.kind === '連結' && /^https?:\/\//i.test(latest.value);
                    return (
                      <div className="pa-latest-ver" data-testid="drawer-latest-version">
                        <div className="pa-sub">
                          {latest.byName} 交付 · {latest.kind}
                        </div>
                        {isUrl ? (
                          <a
                            href={latest.value}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="pa-ver-link"
                          >
                            {latest.value} ↗
                          </a>
                        ) : (
                          <div className="pa-ver-text">{latest.value}</div>
                        )}
                        {latest.note && <p className="pa-sub">說明：{latest.note}</p>}
                      </div>
                    );
                  })()}
                  {draft.criteria && (
                    <p className="pa-sub" style={{ marginTop: 6 }}>
                      完成條件：{draft.criteria}
                    </p>
                  )}

                  {supplementMode ? (
                    <div style={{ marginTop: 8 }}>
                      <label className="pa-mini-title" htmlFor="pm-supplement-reason">
                        還缺什麼？（請寫具體補充項目）
                      </label>
                      <textarea
                        id="pm-supplement-reason"
                        data-testid="drawer-supplement-input"
                        className="pa-field"
                        rows={2}
                        value={pmActionText}
                        placeholder="例如：請補上新帳號登入後看到的投資畫面截圖或步驟。"
                        onChange={(e) => setPmActionText(e.target.value)}
                      />
                      <div className="pa-decision-actions">
                        <button
                          type="button"
                          className="pa-btn-muted"
                          onClick={() => {
                            setSupplementMode(false);
                            setPmActionText('');
                          }}
                        >
                          返回
                        </button>
                        <button
                          type="button"
                          className="pa-btn-solid"
                          data-testid="drawer-supplement-submit"
                          disabled={saving || !pmActionText.trim()}
                          onClick={() =>
                            void handlePmHandoff('request_supplement', {
                              text: pmActionText,
                            })
                          }
                        >
                          {saving ? '送出中...' : '送出補件要求'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="pa-decision-actions" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="pa-btn-outline"
                        data-testid="drawer-request-supplement-btn"
                        disabled={saving}
                        onClick={() => {
                          setPmActionText('');
                          setSupplementMode(true);
                        }}
                      >
                        請對方補充
                      </button>
                      <button
                        type="button"
                        className="pa-btn-solid"
                        data-testid="drawer-accept-deliverable-btn"
                        disabled={saving}
                        onClick={() => void handlePmHandoff('accept_deliverable')}
                      >
                        {saving ? '確認中...' : '確認完成 ✓'}
                      </button>
                    </div>
                  )}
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
                    <option value="blocked">需要協助 / 卡關中</option>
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

            {/* 4.5 交付規格（對方要交什麼？＆ 怎樣算做好？） */}
            <div className="pa-prop">
              <div className="pa-caption">對方要交什麼？</div>
              <div className="pa-formline">
                <select
                  id="av-format"
                  data-testid="drawer-format-select"
                  disabled={!canEditMeta}
                  value={draft.format}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      format: e.target.value as DeliverableFormat,
                    }))
                  }
                >
                  <option value="連結">連結（網址／Prototype／雲端檔）</option>
                  <option value="文字">文字（說明／名單／紀錄摘要）</option>
                  <option value="檔案">檔案（圖片／簡報／PDF 附件）</option>
                </select>
              </div>
            </div>

            <div className="pa-criteria-sec">
              <div className="pa-expand-head">
                <label className="pa-mini-title" htmlFor="av-criteria">
                  怎樣算做好？
                </label>
                {canEditMeta && !draft.criteria.trim() && (
                  <button
                    type="button"
                    className="pa-link"
                    data-testid="drawer-sample-criteria-btn"
                    onClick={() =>
                      setDraft((d) => ({
                        ...d,
                        criteria:
                          d.format === '連結'
                            ? '開啟連結後能順暢走完主流程並留下確認結果。'
                            : d.format === '檔案'
                              ? '上傳最新版本檔案並附上關鍵修改重點。'
                              : '條列完整結果並標記已確認的細節。',
                      }))
                    }
                  >
                    帶入範例條件
                  </button>
                )}
              </div>
              <textarea
                ref={criteriaInputRef}
                id="av-criteria"
                data-testid="drawer-criteria-input"
                className="pa-description"
                rows={2}
                readOnly={!canEditMeta}
                value={draft.criteria}
                placeholder="例如：開一個新帳號，能登入並完成第一筆投資操作。"
                onChange={(e) =>
                  setDraft((d) => ({ ...d, criteria: e.target.value }))
                }
              />
            </div>

            {/* 5. 任務說明 */}
            <label className="pa-mini-title" htmlFor="av-note">
              為什麼需要這份成果？（背景／補充，選填）
            </label>
            <textarea
              id="av-note"
              data-testid="drawer-description-input"
              className="pa-description"
              rows={2}
              readOnly={isArchived}
              value={draft.description}
              placeholder="補充要交付的前因後果或注意事項…"
              onChange={(e) =>
                setDraft((d) => ({ ...d, description: e.target.value }))
              }
            />

            {/* 5.5 即時預覽對方會收到什麼（不會寄出通知） */}
            <div className="accordion">
              <details className="accordion-item" data-testid="drawer-peer-preview">
                <summary className="accordion-trigger">
                  <span className="accordion-title">預覽對方會收到什麼（不會送出通知）</span>
                  <svg className="accordion-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </summary>
                <div className="accordion-content">
                  <div className="pa-peer-preview-card">
                    <div className="pa-sub">接案人會在工作區看見：</div>
                    <strong style={{ display: 'block', fontSize: 15, marginTop: 4 }}>
                      {draft.title.trim() || '尚未命名任務'}
                    </strong>
                    <div className="pa-sub" style={{ marginTop: 4 }}>
                      {selectedMembers.length > 0
                        ? selectedMembers
                            .map((m) =>
                              resolveMemberDisplayName(m, {
                                actorMemberId,
                                isPmActor: isPm,
                                memberNicknames: draft.nicknames,
                              })
                            )
                            .join('、')
                        : '未分配（尚未指派給對象）'}
                      {' · '}
                      {draft.dueDate ? formatMDW(draft.dueDate) : '日期待定'}
                      {' · '}交 {draft.format}
                    </div>
                    <div className="pa-peer-criteria">
                      驗收條件：{draft.criteria.trim() || '請補上可核對的結果'}
                    </div>
                  </div>
                </div>
              </details>
            </div>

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
                        disabled={isArchived || projectClosed}
                        onChange={() => onToggleSubtask?.(st)}
                      />
                      <span className={st.completed ? 'done' : ''}>{st.title}</span>
                    </label>
                  ))}
                  {!isArchived && !projectClosed && onAddSubtask && task && (
                    <div className="pa-sub-add-row">
                      <input
                        type="text"
                        className="pa-field sm"
                        value={newSubText}
                        placeholder="新增一項具體子任務..."
                        onChange={(e) => setNewSubText(e.target.value)}
                        onKeyDown={async (e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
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
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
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

            {/* 7. 交件版本與歷程（編輯模式） */}
            {mode === 'edit' &&
              ((taskState?.versions?.length ?? 0) > 0 ||
                (taskState?.history?.length ?? 0) > 0) && (
                <div className="accordion">
                  {(taskState?.versions?.length ?? 0) > 0 && (
                    <details className="accordion-item" data-testid="drawer-versions-details">
                      <summary className="accordion-trigger">
                        <span className="accordion-title">
                          交件紀錄 · {taskState!.versions!.length} 版
                        </span>
                        <svg className="accordion-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="m6 9 6 6 6-6" />
                        </svg>
                      </summary>
                      <div className="accordion-content">
                        <div className="pa-versions-list">
                          {[...(taskState!.versions ?? [])].reverse().map((ver) => (
                            <div key={ver.version} className="pa-ver-item">
                              <div className="pa-sub">
                                第 {ver.version} 版 · {ver.byName} · {ver.kind}
                              </div>
                              <div className="pa-ver-text">{ver.value}</div>
                              {ver.note && <div className="pa-sub">說明：{ver.note}</div>}
                              {ver.feedback && (
                                <div className="pa-ver-feedback">
                                  請補充：{ver.feedback}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </details>
                  )}

                  {(taskState?.history?.length ?? 0) > 0 && (
                    <details className="accordion-item" data-testid="drawer-history-details">
                      <summary className="accordion-trigger">
                        <span className="accordion-title">
                          交付與變更紀錄 · {taskState!.history!.length}
                        </span>
                        <svg className="accordion-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="m6 9 6 6 6-6" />
                        </svg>
                      </summary>
                      <div className="accordion-content">
                        <div className="pa-versions-list">
                          {[...(taskState!.history ?? [])].reverse().map((line, i) => (
                            <div key={i} className="pa-sub" style={{ padding: '4px 0' }}>
                              · {line}
                            </div>
                          ))}
                        </div>
                      </div>
                    </details>
                  )}
                </div>
              )}

            {issueMsg && (
              <div id="av-issue" className="pa-issue-alert" role="alert" data-testid="drawer-error-banner">
                {issueMsg}
              </div>
            )}

            {/* Unified Action Footer — Single Primary Button + Explicit Draft Option */}
            <div className="pa-d-foot">
              <div className="pa-foot-left">
                {mode === 'edit' && task && (
                  isArchived && isPm && !projectClosed && onRestoreTask ? (
                    <button
                      type="button"
                      className="pa-btn-solid"
                      data-testid="drawer-restore-btn"
                      disabled={saving}
                      onClick={() => void handleRestoreClick()}
                    >
                      {isTrashed && taskState?.trashPreviousCancelled
                        ? '還原為已取消'
                        : isTrashed
                          ? '還原任務'
                          : '恢復任務'}
                    </button>
                  ) : !isArchived && !projectClosed && isPm && !isDone && onCancelTask ? (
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
                    {!isPlanMode && assignsOtherMember && (
                      <button
                        type="button"
                        className="pa-btn-outline"
                        data-testid="drawer-save-draft-btn"
                        disabled={saving || !draft.title.trim()}
                        onClick={() => void validateAndSave(true)}
                      >
                        暫存草稿
                      </button>
                    )}
                    <button
                      type="button"
                      className="pa-btn-solid"
                      data-testid="drawer-create-submit-btn"
                      disabled={saving || !draft.title.trim()}
                      onClick={() => void validateAndSave(false)}
                    >
                      {saving
                        ? '建立中...'
                        : isPlanMode
                          ? '存入規劃'
                          : assignsOtherMember
                            ? '建立並指派'
                            : '建立任務'}
                    </button>
                  </>
                ) : isArchived || projectClosed ? (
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
                      onClick={() => void validateAndSave(false)}
                    >
                      {saving ? '儲存中...' : isPlanMode ? '存入規劃' : '儲存變更'}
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
