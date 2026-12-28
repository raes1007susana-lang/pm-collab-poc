'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CascadeRescheduleModal } from '@/components/CascadeRescheduleModal';
import { GanttChart } from '@/components/GanttChart';
import {
  IconChev,
  IconLeft,
  IconRight,
  IconTick,
  IconX,
} from '@/components/Icons';
import { TaskInspectorDrawer } from '@/components/TaskInspectorDrawer';
import {
  addDays,
  avatarColorFor,
  diffDays,
  formatMD,
  formatMDW,
  formatYMDW,
  mondayOf,
  todayIso,
} from '@/lib/dates';
import {
  computeCascadeImpact,
  getPredecessorReadiness,
  getSuccessors,
  getValidMilestones,
  type CascadeImpactResult,
  type ImpactedTaskItem,
} from '@/lib/dependencies';
import {
  formatShortMemberName,
  formatTaskAssignees,
  getMemberInitial,
  getTaskAssigneeIds,
  type MemberRecord,
  type MemberRoleType,
  type PlanMilestone,
  type ProgressStatus,
  type ProjectSnapshot,
  type SubtaskRecord,
  type TaskRecord,
} from '@/lib/types';

const STATUS_LABELS: Record<ProgressStatus, string> = {
  todo: '待開始',
  in_progress: '進行中',
  blocked: '卡關中',
  done: '已完成',
};

const STATUS_PRIORITY: Record<ProgressStatus, number> = {
  in_progress: 0,
  blocked: 1,
  todo: 2,
  done: 3,
};

const ROLE_TYPE_LABELS: Record<MemberRoleType, string> = {
  doer: '做事的人（執行）',
  partner: '配合的人（窗口/廠商）',
  approver: '驗收的人（確認）',
};

const UNASSIGNED_MS_KEY = '__unassigned__';

type PatchableField =
  | 'title'
  | 'start_date'
  | 'due_date'
  | 'assignee_member_id'
  | 'progress_status'
  | 'progress_note'
  | 'blocker'
  | 'milestone_id';

const FIELD_LABELS: Record<PatchableField, string> = {
  title: '任務名稱',
  start_date: '開始日期',
  due_date: '期限',
  assignee_member_id: '負責人',
  progress_status: '進度狀態',
  progress_note: '進度說明',
  blocker: '卡關說明',
  milestone_id: '歸屬里程碑',
};

interface FieldConflict {
  taskId: string;
  field: PatchableField;
  latestValue: string;
  latestVersion: number;
  pendingValue: string;
}

interface PendingSubtaskDraft {
  title: string;
  clientRequestId: string;
  failed: boolean;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export default function ProjectHomePage() {
  const params = useParams<{ projectId: string }>();
  const router = useRouter();
  const projectId = params.projectId;

  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [accessDenied, setAccessDenied] = useState<{
    status: number;
    message: string;
  } | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [feedback, setFeedback] = useState('');

  // L1 / L2 / L3 UI view state
  const [workspaceTab, setWorkspaceTab] = useState<'all' | 'tasks' | 'gantt'>('all');
  const [filterMember, setFilterMember] = useState<string>('all');
  const [quickFilter, setQuickFilter] = useState<
    'all' | 'overdue' | 'due_today' | 'blocked'
  >('all');
  const [viewMode, setViewMode] = useState<'list' | 'milestone'>('list');
  const [taskSort, setTaskSort] = useState<
    'due' | 'in_progress_first' | 'overdue_first'
  >('due');
  const [expandedMilestones, setExpandedMilestones] = useState<Record<string, boolean>>({});
  const [blockedPanelOpen, setBlockedPanelOpen] = useState<boolean>(false);
  const [overduePanelOpen, setOverduePanelOpen] = useState<boolean>(false);
  const [readyPanelOpen, setReadyPanelOpen] = useState<boolean>(false);
  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);
  const [pendingDeliveryTaskId, setPendingDeliveryTaskId] = useState<string | null>(null);
  const [openOwnerPopoverTaskId, setOpenOwnerPopoverTaskId] = useState<string | null>(null);
  const [tasksSectionOpen, setTasksSectionOpen] = useState<boolean>(true);
  const [completedSectionOpen, setCompletedSectionOpen] = useState<boolean>(false);
  const [togglingTaskIds, setTogglingTaskIds] = useState<Record<string, boolean>>({});
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [memberDrawerOpen, setMemberDrawerOpen] = useState(false);
  const [milestoneDrawerId, setMilestoneDrawerId] = useState<string | null>(null);
  const [msChoice, setMsChoice] = useState<'pass' | 'fix' | null>(null);
  const [msNote, setMsNote] = useState('');
  const highlightTimerRef = useRef<number | null>(null);
  const memberDefaultAppliedRef = useRef(false);

  // Weekly goal edit (PM)
  const [weekEditing, setWeekEditing] = useState(false);
  const [weekGoalInput, setWeekGoalInput] = useState('');
  const [weekNoteInput, setWeekNoteInput] = useState('');

  // Field-level edit state & hidden version baselines
  const [titleDrafts, setTitleDrafts] = useState<Record<string, string>>({});
  const [startDateDrafts, setStartDateDrafts] = useState<Record<string, string>>({});
  const [dueDateDrafts, setDueDateDrafts] = useState<Record<string, string>>({});
  const [progressNoteDrafts, setProgressNoteDrafts] = useState<Record<string, string>>({});
  const [blockerDrafts, setBlockerDrafts] = useState<Record<string, string>>({});
  const [blockerEditingId, setBlockerEditingId] = useState<string | null>(null);

  const baselinesRef = useRef<
    Record<
      string,
      {
        title: number;
        start_date: number;
        due_date: number;
        assignee_member_id: number;
        progress_status: number;
        progress_note: number;
        blocker: number;
      }
    >
  >({});

  const dirtyRef = useRef<{
    title: Record<string, boolean>;
    start_date: Record<string, boolean>;
    due_date: Record<string, boolean>;
    progress_note: Record<string, boolean>;
    blocker: Record<string, boolean>;
  }>({
    title: {},
    start_date: {},
    due_date: {},
    progress_note: {},
    blocker: {},
  });

  const [conflict, setConflict] = useState<FieldConflict | null>(null);
  const [pendingCascade, setPendingCascade] = useState<{
    task: TaskRecord;
    field: 'start_date' | 'due_date';
    value: string;
    impact: CascadeImpactResult;
  } | null>(null);
  const [rescueTask, setRescueTask] = useState<TaskRecord | null>(null);

  // Idempotent subtask creation
  const [addingSubtaskFor, setAddingSubtaskFor] = useState<string | null>(null);
  const [pendingSubtasks, setPendingSubtasks] = useState<
    Record<string, PendingSubtaskDraft>
  >({});

  // Member management drawer state (PM only)
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberSpecialty, setNewMemberSpecialty] = useState('');
  const [newMemberRoleType, setNewMemberRoleType] = useState<MemberRoleType>('doer');
  const [inviteTtlOption, setInviteTtlOption] = useState<'180' | '90' | '365' | '30' | 'deadline'>('180');
  const [generatedLinks, setGeneratedLinks] = useState<
    Array<{ invitationId: string; memberName: string; inviteUrl: string; expiresAt: string }>
  >([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const accessDeniedRef = useRef(false);

  const applySnapshot = useCallback((data: ProjectSnapshot) => {
    setSnapshot(data);

    // Graceful degradation for non-PM members: focus on their own tasks first on initial load
    if (!memberDefaultAppliedRef.current) {
      memberDefaultAppliedRef.current = true;
      if (data.actor.role === 'member' && data.actor.memberId) {
        setFilterMember(data.actor.memberId);
        setWorkspaceTab('tasks');
      }
    }

    for (const t of data.tasks) {
      const prevBase = baselinesRef.current[t.id] ?? {
        title: t.title_version,
        start_date: t.start_date_version,
        due_date: t.due_date_version,
        assignee_member_id: t.assignee_version,
        progress_status: t.progress_status_version,
        progress_note: t.progress_note_version,
        blocker: t.blocker_version,
      };
      baselinesRef.current[t.id] = {
        title: dirtyRef.current.title[t.id] ? prevBase.title : t.title_version,
        start_date: dirtyRef.current.start_date[t.id]
          ? prevBase.start_date
          : t.start_date_version,
        due_date: dirtyRef.current.due_date[t.id]
          ? prevBase.due_date
          : t.due_date_version,
        assignee_member_id: t.assignee_version,
        progress_status: t.progress_status_version,
        progress_note: dirtyRef.current.progress_note[t.id]
          ? prevBase.progress_note
          : t.progress_note_version,
        blocker: dirtyRef.current.blocker[t.id]
          ? prevBase.blocker
          : t.blocker_version,
      };
    }

    setTitleDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyRef.current.title[t.id]) next[t.id] = t.title;
      }
      return next;
    });
    setStartDateDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyRef.current.start_date[t.id]) next[t.id] = t.start_date ?? '';
      }
      return next;
    });
    setDueDateDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyRef.current.due_date[t.id]) next[t.id] = t.due_date ?? '';
      }
      return next;
    });
    setProgressNoteDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyRef.current.progress_note[t.id]) next[t.id] = t.progress_note ?? '';
      }
      return next;
    });
    setBlockerDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyRef.current.blocker[t.id]) next[t.id] = t.blocker ?? '';
      }
      return next;
    });
  }, []);

  const fetchSnapshot = useCallback(async () => {
    if (!projectId || accessDeniedRef.current) return;

    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        cache: 'no-store',
      });

      if (res.status === 401 || res.status === 403) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        accessDeniedRef.current = true;
        setAccessDenied({
          status: res.status,
          message:
            err.error ||
            '存取已遭拒或邀請已被 PM 撤銷，無法繼續取得資料（已停止自動同步）。',
        });
        return;
      }

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setFeedback(`同步失敗：${err.error ?? res.statusText}`);
        return;
      }

      const data = (await res.json()) as ProjectSnapshot;
      applySnapshot(data);
    } catch {
      setFeedback('網路暫時不穩定，稍後自動重試同步。');
    }
  }, [projectId, applySnapshot]);

  useEffect(() => {
    accessDeniedRef.current = false;
    setAccessDenied(null);
    void fetchSnapshot();

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !accessDeniedRef.current) {
        void fetchSnapshot();
      }
    }, 3000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !accessDeniedRef.current) {
        void fetchSnapshot();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingDeliveryTaskId) {
          setPendingDeliveryTaskId(null);
        } else if (pendingCascade || rescueTask) {
          // Handled inside CascadeRescheduleModal
        } else if (openTaskId) {
          setOpenTaskId(null);
        } else {
          setMemberDrawerOpen(false);
          setMilestoneDrawerId(null);
          setOpenOwnerPopoverTaskId(null);
        }
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('[data-owner-popover-root]')) {
        setOpenOwnerPopoverTaskId(null);
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      window.clearInterval(timer);
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [fetchSnapshot, openTaskId, pendingDeliveryTaskId, pendingCascade, rescueTask]);

  async function submitTaskFieldPatch(
    task: TaskRecord,
    field: PatchableField,
    valueToSend: string,
    overrideVersion?: number
  ) {
    setSaveState('saving');
    setFeedback('');

    const expectedVersion =
      overrideVersion ??
      (field === 'milestone_id'
        ? 1
        : baselinesRef.current[task.id]?.[field]) ??
      (field === 'title'
        ? task.title_version
        : field === 'start_date'
          ? task.start_date_version
          : field === 'due_date'
            ? task.due_date_version
            : field === 'assignee_member_id'
              ? task.assignee_version
              : field === 'progress_status'
                ? task.progress_status_version
                : field === 'progress_note'
                  ? task.progress_note_version
                  : field === 'blocker'
                    ? task.blocker_version
                    : 1);

    try {
      let payloadValue: string | null = valueToSend;
      if (
        field === 'start_date' ||
        field === 'due_date' ||
        field === 'assignee_member_id' ||
        field === 'milestone_id'
      ) {
        payloadValue = valueToSend.trim() === '' ? null : valueToSend.trim();
      } else if (field === 'title') {
        payloadValue = valueToSend.trim();
      }

      const res = await fetch(`/api/projects/${projectId}/tasks/${task.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          field,
          expectedVersion,
          value: payloadValue,
        }),
      });

      if (res.status === 401 || res.status === 403) {
        const err = (await res.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };
        setSaveState('error');
        if (err.code === 'forbidden_pm_only_field') {
          setFeedback(err.error || '僅 PM 可修改負責人、日期或里程碑。');
          return;
        }
        accessDeniedRef.current = true;
        setAccessDenied({
          status: res.status,
          message: err.error || '存取已失效或邀請已被撤銷。',
        });
        return;
      }

      if (res.status === 409) {
        const data = (await res.json().catch(() => ({}))) as {
          current_task?: TaskRecord;
        };
        setSaveState('error');
        if (data.current_task) {
          const ct = data.current_task;
          const latestMap: Record<
            Exclude<PatchableField, 'milestone_id'>,
            { val: string; ver: number }
          > = {
            title: { val: ct.title, ver: ct.title_version },
            start_date: { val: ct.start_date ?? '', ver: ct.start_date_version },
            due_date: { val: ct.due_date ?? '', ver: ct.due_date_version },
            assignee_member_id: {
              val: ct.assignee_member_id ?? '',
              ver: ct.assignee_version,
            },
            progress_status: {
              val: ct.progress_status,
              ver: ct.progress_status_version,
            },
            progress_note: {
              val: ct.progress_note ?? '',
              ver: ct.progress_note_version,
            },
            blocker: { val: ct.blocker ?? '', ver: ct.blocker_version },
          };
          if (field !== 'milestone_id') {
            setConflict({
              taskId: task.id,
              field,
              latestValue: latestMap[field].val,
              latestVersion: latestMap[field].ver,
              pendingValue: valueToSend,
            });
            setFeedback(
              `「${FIELD_LABELS[field]}」剛被其他人修改，已保留你的輸入，請選擇要保留現況或改用你的內容。`
            );
          }
        }
        return;
      }

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setFeedback(err.error || '儲存失敗，請重試。');
        return;
      }

      if (field === 'title') dirtyRef.current.title[task.id] = false;
      if (field === 'start_date') dirtyRef.current.start_date[task.id] = false;
      if (field === 'due_date') dirtyRef.current.due_date[task.id] = false;
      if (field === 'progress_note') dirtyRef.current.progress_note[task.id] = false;
      if (field === 'blocker') {
        dirtyRef.current.blocker[task.id] = false;
        setBlockerEditingId(null);
      }

      setConflict((prev) =>
        prev && prev.taskId === task.id && prev.field === field ? null : prev
      );
      setSaveState('saved');
      setFeedback(`已儲存${FIELD_LABELS[field]}。`);
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路中斷，輸入已保留，可重新送出。');
    }
  }

  async function handleSaveDateWithCascadeCheck(
    task: TaskRecord,
    field: 'start_date' | 'due_date',
    valueToSend: string
  ) {
    if (snapshot) {
      const nextStart =
        field === 'start_date' ? valueToSend.trim() || null : task.start_date;
      const nextDue =
        field === 'due_date' ? valueToSend.trim() || null : task.due_date;
      const deps = snapshot.project.plan_json?.dependencies ?? {};
      const validMs = getValidMilestones(
        snapshot.project.plan_json?.milestones ?? []
      );
      const aMap = new Map(
        snapshot.assignees.map((a) => [a.id, a.display_name])
      );

      const impact = computeCascadeImpact({
        changedTaskId: task.id,
        newStartDate: nextStart,
        newDueDate: nextDue,
        tasks: snapshot.tasks,
        dependencies: deps,
        milestones: validMs,
        projectDeadline: snapshot.project.deadline,
        projectDeadlineLabel: snapshot.project.deadline_label || 'Deadline',
        assigneeMap: aMap,
        taskAssignees: snapshot.project.plan_json?.taskAssignees ?? {},
      });

      if (impact && impact.impactedTasks.length > 0) {
        setPendingCascade({ task, field, value: valueToSend, impact });
        return;
      }
    }

    await submitTaskFieldPatch(task, field, valueToSend);
  }

  async function handleConfirmHomeCascade(
    selectedItems: ImpactedTaskItem[],
    overrideNewDueDate?: string
  ) {
    if (!snapshot) return;
    if (pendingCascade) {
      const { task, field, value } = pendingCascade;
      setPendingCascade(null);
      await submitTaskFieldPatch(task, field, value);
      for (const item of selectedItems) {
        const target = snapshot.tasks.find((t) => t.id === item.taskId);
        if (!target) continue;
        await submitTaskFieldPatch(target, 'start_date', item.newStartDate);
        await submitTaskFieldPatch(target, 'due_date', item.newDueDate);
      }
      if (selectedItems.length > 0) {
        setFeedback(`已更新日期並同步順延 ${selectedItems.length} 項後續任務。`);
      }
      await fetchSnapshot();
      return;
    }

    if (rescueTask && overrideNewDueDate) {
      const targetTask = rescueTask;
      setRescueTask(null);
      await submitTaskFieldPatch(targetTask, 'due_date', overrideNewDueDate);
      for (const item of selectedItems) {
        const target = snapshot.tasks.find((t) => t.id === item.taskId);
        if (!target) continue;
        await submitTaskFieldPatch(target, 'start_date', item.newStartDate);
        await submitTaskFieldPatch(target, 'due_date', item.newDueDate);
      }
      setFeedback(
        selectedItems.length > 0
          ? `已完成 Delay 急救：更新「${targetTask.title}」並同步順延 ${selectedItems.length} 項後續任務。`
          : `已將「${targetTask.title}」期限更新為 ${formatMD(overrideNewDueDate)}。`
      );
      await fetchSnapshot();
    }
  }

  async function handleHomeCascadeOnlyTrigger(overrideNewDueDate?: string) {
    if (pendingCascade) {
      const { task, field, value } = pendingCascade;
      setPendingCascade(null);
      await submitTaskFieldPatch(task, field, value);
      return;
    }
    if (rescueTask && overrideNewDueDate) {
      const targetTask = rescueTask;
      setRescueTask(null);
      await submitTaskFieldPatch(targetTask, 'due_date', overrideNewDueDate);
      setFeedback(`已更新「${targetTask.title}」期限為 ${formatMD(overrideNewDueDate)}（保留後續平行推進）。`);
    }
  }

  async function handleUpdateTaskAssignees(
    task: TaskRecord,
    nextMemberIds: string[]
  ) {
    if (!snapshot) return;
    setSaveState('saving');
    setFeedback('');

    const primaryId = nextMemberIds[0] ?? '';
    if ((task.assignee_member_id ?? '') !== primaryId) {
      await submitTaskFieldPatch(task, 'assignee_member_id', primaryId);
    }

    const nextTaskAssignees = {
      ...(snapshot.project.plan_json.taskAssignees ?? {}),
      [task.id]: nextMemberIds,
    };

    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...snapshot.project.plan_json,
            taskAssignees: nextTaskAssignees,
          },
        }),
      });
      if (!res.ok) {
        setSaveState('error');
        setFeedback('更新負責人失敗，請重試。');
        return;
      }
      setSaveState('saved');
      setFeedback('已儲存負責人設定。');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路中斷，更新負責人失敗。');
    }
  }

  async function handleUpdateMemberRole(memberId: string, roleType: MemberRoleType) {
    if (!snapshot) return;
    setSaveState('saving');
    const nextMemberRoles = {
      ...(snapshot.project.plan_json.memberRoles ?? {}),
      [memberId]: roleType,
    };
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...snapshot.project.plan_json,
            memberRoles: nextMemberRoles,
          },
        }),
      });
      if (res.ok) {
        setSaveState('saved');
        await fetchSnapshot();
      } else {
        setSaveState('error');
      }
    } catch {
      setSaveState('error');
    }
  }

  async function handleToggleTaskDone(task: TaskRecord) {
    if (togglingTaskIds[task.id]) return;
    if (task.progress_status !== 'done') {
      setPendingDeliveryTaskId(task.id);
      return;
    }
    setTogglingTaskIds((prev) => ({ ...prev, [task.id]: true }));
    try {
      await submitTaskFieldPatch(task, 'progress_status', 'todo');
    } finally {
      setTogglingTaskIds((prev) => ({ ...prev, [task.id]: false }));
    }
  }

  async function handleConfirmDeliverTask(task: TaskRecord) {
    if (togglingTaskIds[task.id]) return;
    setTogglingTaskIds((prev) => ({ ...prev, [task.id]: true }));
    try {
      await submitTaskFieldPatch(task, 'progress_status', 'done');
      setPendingDeliveryTaskId(null);
      if (openTaskId === task.id) {
        setOpenTaskId(null);
      }
    } finally {
      setTogglingTaskIds((prev) => ({ ...prev, [task.id]: false }));
    }
  }

  function handleLocateAndOpenTask(task: TaskRecord) {
    const taskAssigneesMap = snapshot?.project.plan_json?.taskAssignees ?? {};
    const validMsSet = new Set(
      getValidMilestones(snapshot?.project.plan_json?.milestones ?? []).map((m) => m.id)
    );

    if (workspaceTab === 'gantt') {
      setWorkspaceTab('all');
    }
    setTasksSectionOpen(true);
    setQuickFilter('all');
    if (
      filterMember !== 'all' &&
      !getTaskAssigneeIds(task, taskAssigneesMap).includes(filterMember)
    ) {
      setFilterMember('all');
    }
    if (task.progress_status === 'done') {
      setCompletedSectionOpen(true);
    }
    const msKey =
      task.milestone_id && validMsSet.has(task.milestone_id)
        ? task.milestone_id
        : UNASSIGNED_MS_KEY;
    setExpandedMilestones((prev) => ({ ...prev, [msKey]: true }));
    setOpenTaskId(task.id);
    setHighlightedTaskId(task.id);

    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedTaskId((prev) => (prev === task.id ? null : prev));
    }, 2600);

    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const el = document.querySelector(`[data-testid="task-row-${task.id}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 60);
    });
  }

  function handleConflictKeepCurrent() {
    if (!conflict) return;
    if (conflict.field === 'title') {
      dirtyRef.current.title[conflict.taskId] = false;
      setTitleDrafts((p) => ({ ...p, [conflict.taskId]: conflict.latestValue }));
    } else if (conflict.field === 'start_date') {
      dirtyRef.current.start_date[conflict.taskId] = false;
      setStartDateDrafts((p) => ({ ...p, [conflict.taskId]: conflict.latestValue }));
    } else if (conflict.field === 'due_date') {
      dirtyRef.current.due_date[conflict.taskId] = false;
      setDueDateDrafts((p) => ({ ...p, [conflict.taskId]: conflict.latestValue }));
    } else if (conflict.field === 'progress_note') {
      dirtyRef.current.progress_note[conflict.taskId] = false;
      setProgressNoteDrafts((p) => ({ ...p, [conflict.taskId]: conflict.latestValue }));
    } else if (conflict.field === 'blocker') {
      dirtyRef.current.blocker[conflict.taskId] = false;
      setBlockerDrafts((p) => ({ ...p, [conflict.taskId]: conflict.latestValue }));
    }
    setConflict(null);
    setSaveState('idle');
    setFeedback('已採用最新內容。');
    void fetchSnapshot();
  }

  async function handleConflictReconfirm() {
    if (!conflict || !snapshot) return;
    const task = snapshot.tasks.find((t) => t.id === conflict.taskId);
    if (!task) return;
    await submitTaskFieldPatch(
      task,
      conflict.field,
      conflict.pendingValue,
      conflict.latestVersion
    );
  }

  async function handleToggleSubtask(subtask: SubtaskRecord) {
    setSaveState('saving');
    setFeedback('');
    try {
      const res = await fetch(
        `/api/projects/${projectId}/subtasks/${subtask.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            completed: !subtask.completed,
            expectedVersion: subtask.completed_version,
          }),
        }
      );

      if (res.status === 401 || res.status === 403) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        accessDeniedRef.current = true;
        setAccessDenied({
          status: res.status,
          message: err.error || '存取已失效或邀請已被撤銷。',
        });
        setSaveState('error');
        return;
      }

      if (!res.ok) {
        setSaveState('error');
        await fetchSnapshot();
        return;
      }

      setSaveState('saved');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路錯誤，請重試勾選。');
    }
  }

  function handlePendingSubtaskInput(taskId: string, value: string) {
    setPendingSubtasks((prev) => {
      const existing = prev[taskId];
      return {
        ...prev,
        [taskId]: {
          title: value,
          clientRequestId: existing?.clientRequestId || makeUuid(),
          failed: false,
        },
      };
    });
  }

  async function handleAddSubtask(e: React.FormEvent, taskId: string) {
    e.preventDefault();
    const pending = pendingSubtasks[taskId];
    const title = (pending?.title ?? '').trim();
    if (!title) return;

    const clientRequestId = pending?.clientRequestId || makeUuid();
    setPendingSubtasks((prev) => ({
      ...prev,
      [taskId]: { title, clientRequestId, failed: false },
    }));
    setSaveState('saving');
    setFeedback('');

    try {
      const res = await fetch(
        `/api/projects/${projectId}/tasks/${taskId}/subtasks`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, clientRequestId }),
        }
      );

      if (res.status === 401 || res.status === 403) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        accessDeniedRef.current = true;
        setAccessDenied({
          status: res.status,
          message: err.error || '存取已失效或邀請已被撤銷。',
        });
        setSaveState('error');
        return;
      }

      if (!res.ok) {
        setSaveState('error');
        setPendingSubtasks((prev) => ({
          ...prev,
          [taskId]: { title, clientRequestId, failed: true },
        }));
        setFeedback('新增子任務失敗，輸入已保留，請重試。');
        return;
      }

      setPendingSubtasks((prev) => ({
        ...prev,
        [taskId]: { title: '', clientRequestId: makeUuid(), failed: false },
      }));
      setAddingSubtaskFor(null);
      setSaveState('saved');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setPendingSubtasks((prev) => ({
        ...prev,
        [taskId]: { title, clientRequestId, failed: true },
      }));
      setFeedback('網路中斷，輸入已保留，可安全重試。');
    }
  }

  async function handleSaveWeeklyGoal(e: React.FormEvent) {
    e.preventDefault();
    setSaveState('saving');
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          weeklyGoal: weekGoalInput.trim(),
          weeklyNote: weekNoteInput.trim(),
        }),
      });
      if (!res.ok) {
        setSaveState('error');
        setFeedback('儲存本週目標失敗。');
        return;
      }
      setWeekEditing(false);
      setSaveState('saved');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
    }
  }

  async function handleSaveMilestoneAcceptance(milestone: PlanMilestone) {
    if (!snapshot || !msChoice) return;
    const today = todayIso();
    const updatedMiles = snapshot.project.plan_json.milestones.map((m) =>
      m.id === milestone.id
        ? {
            ...m,
            st: (msChoice === 'pass' ? 'ok' : 'fix') as 'ok' | 'fix',
            records: [
              ...m.records,
              {
                when: `${formatMD(today)} 記錄`,
                result: (msChoice === 'pass' ? '通過' : '需修正') as '通過' | '需修正',
                note: msNote.trim(),
              },
            ],
          }
        : m
    );

    setSaveState('saving');
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...snapshot.project.plan_json,
            milestones: updatedMiles,
          },
        }),
      });
      if (!res.ok) {
        setSaveState('error');
        return;
      }
      setMsChoice(null);
      setMsNote('');
      setSaveState('saved');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
    }
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    const name = newMemberName.trim();
    if (!name || !snapshot) return;
    setSaveState('saving');
    setFeedback('');

    const res = await fetch(`/api/projects/${projectId}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: name,
        specialty: newMemberSpecialty.trim(),
      }),
    });

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setSaveState('error');
      setFeedback(err.error || '新增成員失敗');
      return;
    }

    const data = (await res.json()) as { member?: MemberRecord };
    if (data.member) {
      const nextMemberRoles = {
        ...(snapshot.project.plan_json.memberRoles ?? {}),
        [data.member.id]: newMemberRoleType,
      };
      await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...snapshot.project.plan_json,
            memberRoles: nextMemberRoles,
          },
        }),
      });
    }

    setNewMemberName('');
    setNewMemberSpecialty('');
    setNewMemberRoleType('doer');
    setSaveState('saved');
    await fetchSnapshot();
  }

  async function handleGenerateInvite(member: MemberRecord) {
    setSaveState('saving');
    setFeedback('');

    const payload: {
      memberId: string;
      ttlDays?: number;
      expiresAtDate?: string;
    } = { memberId: member.id };

    if (
      inviteTtlOption === 'deadline' &&
      snapshot?.project.deadline &&
      snapshot.project.deadline > todayIso()
    ) {
      payload.expiresAtDate = snapshot.project.deadline;
    } else {
      payload.ttlDays =
        inviteTtlOption === 'deadline' ? 180 : Number(inviteTtlOption);
    }

    const res = await fetch(`/api/projects/${projectId}/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setSaveState('error');
      setFeedback(err.error || '產生連結失敗');
      return;
    }

    const data = (await res.json()) as {
      invitation: { id: string; expires_at: string };
      inviteUrl: string;
    };

    setGeneratedLinks((prev) => [
      {
        invitationId: data.invitation.id,
        memberName: member.display_name,
        inviteUrl: data.inviteUrl,
        expiresAt: data.invitation.expires_at,
      },
      ...prev,
    ]);
    setSaveState('saved');
    await fetchSnapshot();
  }

  async function handleRevokeInvitation(invitationId: string) {
    setSaveState('saving');
    setFeedback('');

    const res = await fetch(
      `/api/projects/${projectId}/invitations/${invitationId}/revoke`,
      { method: 'POST' }
    );

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setSaveState('error');
      setFeedback(err.error || '撤銷失敗');
      return;
    }

    setSaveState('saved');
    await fetchSnapshot();
  }

  async function copyLink(id: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setFeedback('無法自動複製，請手動複製連結。');
    }
  }

  async function handleRegenerateShareCode() {
    setSaveState('saving');
    setFeedback('');
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ regenerateShareCode: true }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setFeedback(err.error || '更換分享碼失敗');
        return;
      }
      setSaveState('saved');
      setFeedback('已產生新的專案分享碼，舊分享碼將無法再加入新成員。');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('更換分享碼失敗，請稍後再試');
    }
  }

  async function handleRemoveGoogleMember(googleUserId: string, label: string) {
    setSaveState('saving');
    setFeedback('');
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ removeGoogleUserId: googleUserId }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setFeedback(err.error || '移除存取失敗');
        return;
      }
      setSaveState('saved');
      setFeedback(`已移除 ${label} 的 Google 永久協作存取權。`);
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('移除存取失敗，請稍後再試');
    }
  }

  if (accessDenied) {
    return (
      <div className="lst">
        <div className="sheet" data-testid="access-denied-panel">
          <h1 style={{ fontSize: 22, marginBottom: 10 }}>
            無法存取此專案（HTTP {accessDenied.status}）
          </h1>
          <p className="flash fx" style={{ marginTop: 0 }}>
            存取已拒絕／已停止自動同步：{accessDenied.message}
          </p>
          <p className="hint">
            若您是組員，表示您的專屬連結已過期或已被 PM 撤銷；若您是 PM，請確認已登入擁有此專案的帳號。
          </p>
          <div style={{ marginTop: 18 }}>
            <Link href="/" className="btn">
              返回我的專案
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="lst">
        <p style={{ color: 'var(--ink3)' }}>載入專案主頁...</p>
      </div>
    );
  }

  const isPm = snapshot.actor.role === 'pm';
  const project = snapshot.project;
  const phases = project.plan_json?.phases ?? [];
  const milestones = project.plan_json?.milestones ?? [];
  const dependencies = project.plan_json?.dependencies ?? {};
  const taskAssignees = project.plan_json?.taskAssignees ?? {};
  const memberRoles = project.plan_json?.memberRoles ?? {};
  const validMilestones = getValidMilestones(milestones);
  const phaseIdSet = new Set(phases.map((p) => p.id));
  const today = todayIso();
  const wkS = mondayOf(today);
  const wkE = addDays(wkS, 6);

  const assigneeMap = new Map(
    snapshot.assignees.map((a) => [a.id, a.display_name])
  );
  const assigneeById = new Map(
    snapshot.assignees.map((a, idx) => [a.id, { ...a, index: idx }])
  );
  const phaseMap = new Map(phases.map((p) => [p.id, p]));
  const milestoneMap = new Map(validMilestones.map((m) => [m.id, m]));
  const nonPmMembers = (snapshot.members ?? []).filter((m) => m.role === 'member');

  const sortMiles = (list: PlanMilestone[]) =>
    list
      .slice()
      .sort((a, b) =>
        (a.date || '9999') < (b.date || '9999')
          ? -1
          : (a.date || '9999') > (b.date || '9999')
            ? 1
            : 0
      );

  const sortedMilesOf = (phId: string) =>
    sortMiles(validMilestones.filter((m) => m.ph === phId));

  const directMiles = sortMiles(
    validMilestones.filter((m) => !m.ph || !phaseIdSet.has(m.ph))
  );

  const orderedMiles = [
    ...phases.flatMap((ph) => sortedMilesOf(ph.id)),
    ...directMiles,
  ];
  const nextMilestone = orderedMiles.find((m) => m.st !== 'ok') || null;
  const totalMiles = validMilestones.length;
  const acceptedMiles = validMilestones.filter((m) => m.st === 'ok').length;
  const pct = totalMiles ? Math.round((acceptedMiles / totalMiles) * 100) : 0;

  const blockedTasks = snapshot.tasks.filter(
    (t) =>
      (Boolean(t.blocker) || t.progress_status === 'blocked') &&
      t.progress_status !== 'done'
  );

  const overdueTasks = snapshot.tasks
    .filter(
      (t) =>
        t.progress_status !== 'done' &&
        Boolean(t.due_date) &&
        diffDays(today, t.due_date!) < 0
    )
    .slice()
    .sort((a, b) => (a.due_date! < b.due_date! ? -1 : 1));

  const dueTodayTasks = snapshot.tasks.filter(
    (t) =>
      t.progress_status !== 'done' &&
      Boolean(t.due_date) &&
      diffDays(today, t.due_date!) === 0
  );

  const readyToStartTasks = snapshot.tasks.filter((t) => {
    if (t.progress_status !== 'todo') return false;
    const preds = dependencies[t.id] ?? [];
    if (preds.length === 0) return false;
    return getPredecessorReadiness(t.id, snapshot.tasks, dependencies).allDone;
  });

  // For member perspective: count how many downstream tasks are waiting on this member's active tasks
  const memberWaitingSuccessorsCount =
    !isPm && snapshot.actor.memberId
      ? snapshot.tasks.filter((t) => {
          if (t.progress_status === 'done') return false;
          if (!getTaskAssigneeIds(t, taskAssignees).includes(snapshot.actor.memberId!)) {
            return false;
          }
          return getSuccessors(t.id, dependencies).some((sid) => {
            const st = snapshot.tasks.find((x) => x.id === sid);
            return st && st.progress_status !== 'done';
          });
        }).length
      : 0;

  const tasksExceedingDeadline = project.deadline
    ? snapshot.tasks.filter(
        (t) =>
          t.progress_status !== 'done' &&
          Boolean(t.due_date) &&
          t.due_date! > project.deadline!
      )
    : [];

  const projectCompleted =
    totalMiles > 0
      ? acceptedMiles === totalMiles
      : snapshot.tasks.length > 0 &&
        snapshot.tasks.every((t) => t.progress_status === 'done');

  const activeTasks = snapshot.tasks.filter(
    (t) => t.progress_status !== 'done'
  );
  const completedTasks = snapshot.tasks.filter(
    (t) => t.progress_status === 'done'
  );

  const compareTasks = (a: TaskRecord, b: TaskRecord): number => {
    const aDone = a.progress_status === 'done' ? 1 : 0;
    const bDone = b.progress_status === 'done' ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;

    const dueA = a.due_date || '9999-12-31';
    const dueB = b.due_date || '9999-12-31';

    if (taskSort === 'overdue_first') {
      const aOver = !aDone && a.due_date && a.due_date < today ? 0 : 1;
      const bOver = !bDone && b.due_date && b.due_date < today ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
    }

    if (taskSort === 'in_progress_first') {
      const rankDiff =
        STATUS_PRIORITY[a.progress_status] - STATUS_PRIORITY[b.progress_status];
      if (rankDiff !== 0) return rankDiff;
      if (dueA !== dueB) return dueA < dueB ? -1 : 1;
      return a.title.localeCompare(b.title, 'zh-Hant');
    }

    if (dueA !== dueB) return dueA < dueB ? -1 : 1;
    const rankDiff =
      STATUS_PRIORITY[a.progress_status] - STATUS_PRIORITY[b.progress_status];
    if (rankDiff !== 0) return rankDiff;
    return a.title.localeCompare(b.title, 'zh-Hant');
  };

  const memberFilteredTasks = snapshot.tasks
    .filter(
      (t) =>
        filterMember === 'all' ||
        getTaskAssigneeIds(t, taskAssignees).includes(filterMember)
    )
    .slice()
    .sort(compareTasks);

  const quickFilteredActiveTasks = memberFilteredTasks.filter((t) => {
    if (t.progress_status === 'done') return false;
    if (quickFilter === 'overdue') {
      return Boolean(t.due_date) && diffDays(today, t.due_date!) < 0;
    }
    if (quickFilter === 'due_today') {
      return Boolean(t.due_date) && diffDays(today, t.due_date!) === 0;
    }
    if (quickFilter === 'blocked') {
      return Boolean(t.blocker) || t.progress_status === 'blocked';
    }
    return true;
  });

  const filteredCompletedTasks = memberFilteredTasks.filter(
    (t) => t.progress_status === 'done'
  );

  const milestoneGroups = (() => {
    const groups: Array<{
      id: string;
      name: string;
      date: string;
      phaseName: string;
      isUnassigned: boolean;
      tasks: TaskRecord[];
    }> = [];

    for (const ms of orderedMiles) {
      const groupTasks = quickFilteredActiveTasks.filter(
        (t) => t.milestone_id === ms.id
      );
      if (groupTasks.length > 0) {
        groups.push({
          id: ms.id,
          name: ms.name || '未命名里程碑',
          date: ms.date,
          phaseName: phaseMap.get(ms.ph)?.name || '',
          isUnassigned: false,
          tasks: groupTasks,
        });
      }
    }

    const unassignedTasks = quickFilteredActiveTasks.filter(
      (t) => !t.milestone_id || !milestoneMap.has(t.milestone_id)
    );
    if (unassignedTasks.length > 0) {
      groups.push({
        id: UNASSIGNED_MS_KEY,
        name: '未歸屬里程碑',
        date: '',
        phaseName: '',
        isUnassigned: true,
        tasks: unassignedTasks,
      });
    }

    return groups;
  })();

  const allMilestoneGroupsExpanded =
    milestoneGroups.length > 0 &&
    milestoneGroups.every((g) => Boolean(expandedMilestones[g.id]));

  const inspectedTask = openTaskId
    ? snapshot.tasks.find((t) => t.id === openTaskId) ?? null
    : null;

  const pendingDeliveryTask = pendingDeliveryTaskId
    ? snapshot.tasks.find((t) => t.id === pendingDeliveryTaskId) ?? null
    : null;

  const activeMilestoneDrawer = milestoneDrawerId
    ? milestones.find((m) => m.id === milestoneDrawerId) ?? null
    : null;

  const daysUntilDeadline = project.deadline
    ? diffDays(today, project.deadline)
    : null;

  return (
    <div className="hm" data-testid="project-home-page">
      {/* ===== 左側欄：專案概況與驗收進度 ===== */}
      <aside className="side" data-testid="project-sidebar">
        <div className="side-info">
          {isPm && (
            <Link href="/" className="crumb" data-testid="back-to-projects">
              <IconLeft />
              我的專案
            </Link>
          )}
          <h1 data-testid="project-name">{project.name}</h1>
          <p className="pur">{project.purpose || '尚未填寫專案目的'}</p>
          {isPm && (
            <div className="side-actions">
              <Link
                href={`/project/${project.id}/plan?step=1`}
                className="editplan"
                data-testid="edit-plan-btn"
              >
                編輯專案規劃 <IconRight />
              </Link>
              <button
                type="button"
                className="editplan"
                data-testid="open-member-mgmt-btn"
                onClick={() => setMemberDrawerOpen(true)}
              >
                成員與連結
              </button>
            </div>
          )}
        </div>

        {/* 正式交付日卡片 */}
        <div
          className={`dl-card ${
            project.deadline &&
            daysUntilDeadline !== null &&
            daysUntilDeadline < 0 &&
            !projectCompleted
              ? 'is-overdue'
              : project.deadline &&
                  daysUntilDeadline === 0 &&
                  !projectCompleted
                ? 'is-today'
                : ''
          }`}
          data-testid="sidebar-deadline"
        >
          {project.deadline && daysUntilDeadline !== null ? (
            daysUntilDeadline < 0 && !projectCompleted ? (
              <div data-testid="project-overdue-alert">
                <div className="dl-card-kicker">
                  {project.deadline_label || '正式交付日'}
                </div>
                <div className="dl-card-main overdue">
                  專案已逾期 {Math.abs(daysUntilDeadline)} 天
                </div>
                <div className="dl-card-date">
                  {formatYMDW(project.deadline)}
                </div>
              </div>
            ) : daysUntilDeadline === 0 && !projectCompleted ? (
              <div>
                <div className="dl-card-kicker">
                  {project.deadline_label || '正式交付日'}
                </div>
                <div className="dl-card-main today">今天到期</div>
                <div className="dl-card-date">
                  {formatYMDW(project.deadline)}
                </div>
              </div>
            ) : (
              <div>
                <div className="dl-card-kicker">
                  {project.deadline_label || '正式交付日'}
                </div>
                <div className="dl-card-main">
                  {daysUntilDeadline >= 0 ? (
                    <>
                      <span>還有</span>
                      <b>{daysUntilDeadline}</b>
                      <span>天</span>
                    </>
                  ) : (
                    <>
                      <span>已於</span>
                      <b>{Math.abs(daysUntilDeadline)}</b>
                      <span>天前完成</span>
                    </>
                  )}
                </div>
                <div className="dl-card-date">
                  {formatYMDW(project.deadline)}
                </div>
              </div>
            )
          ) : (
            <div>
              <div className="dl-card-kicker">正式交付日</div>
              <div className="dl-card-none">無固定期限</div>
            </div>
          )}

          {project.deadline && tasksExceedingDeadline.length > 0 && (
            <div
              className="dl-card-risk"
              data-testid="deadline-exceeded-alert"
            >
              <div className="dl-risk-title">
                <i className="dl-risk-dot" aria-hidden="true" />
                <span>{tasksExceedingDeadline.length} 項任務超出交付日</span>
              </div>
              <ul className="dl-risk-list">
                {tasksExceedingDeadline.map((t) => {
                  const overDays = diffDays(project.deadline!, t.due_date!);
                  return (
                    <li key={t.id} className="dl-risk-item">
                      <button
                        type="button"
                        className="dl-risk-link"
                        onClick={() => handleLocateAndOpenTask(t)}
                      >
                        {t.title} · {formatMD(t.due_date!)}（超出 {overDays} 天）
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        {/* 里程碑驗收進度 */}
        <div className="side-ms">
          <div className="msh">
            <b>里程碑驗收</b>
            <span>
              {totalMiles ? `${acceptedMiles}／${totalMiles} 已驗收` : '尚無里程碑'}
            </span>
          </div>
          {isPm && totalMiles > 0 && (
            <p className="side-ms-tip">點選下方里程碑，由你確認是否達到驗收標準</p>
          )}
          <div className="pct">
            <span>
              <i style={{ width: `${pct}%` }} />
            </span>
            <b>{totalMiles ? `${pct}%` : '—'}</b>
          </div>
          {phases.length === 0 && directMiles.length === 0 ? (
            <p style={{ fontSize: 14, color: 'var(--ink3)' }}>
              尚未設定階段與里程碑
            </p>
          ) : (
            <div className="lad">
              {phases.map((ph) => {
                const phMiles = sortedMilesOf(ph.id);
                return (
                  <div key={ph.id} style={{ marginBottom: 12 }}>
                    <div className="lph">{ph.name || '未命名階段'}</div>
                    {phMiles.length === 0 ? (
                      <p style={{ fontSize: 13, color: 'var(--mute)', margin: '2px 0' }}>
                        尚無里程碑
                      </p>
                    ) : (
                      phMiles.map((m) => {
                        const isNext = nextMilestone && nextMilestone.id === m.id;
                        const cls =
                          m.st === 'ok'
                            ? 'ok'
                            : m.st === 'fix'
                              ? 'fx'
                              : isNext
                                ? 'nx'
                                : '';
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className={`lms ${cls}`}
                            onClick={() => {
                              setMilestoneDrawerId(m.id);
                              setMsChoice(null);
                              setMsNote('');
                            }}
                          >
                            <i className="nd" />
                            {m.name || '未命名里程碑'}
                            {m.st === 'fix' ? (
                              <small>需修正</small>
                            ) : isNext ? (
                              <small>
                                {m.date
                                  ? `${formatMD(m.date)}・還有 ${diffDays(today, m.date)} 天`
                                  : '未排程'}
                              </small>
                            ) : m.st !== 'ok' && !m.date ? (
                              <small className="mu">未排程</small>
                            ) : null}
                          </button>
                        );
                      })
                    )}
                  </div>
                );
              })}

              {directMiles.length > 0 && (
                <div style={{ marginBottom: 12 }}>
                  {phases.length > 0 && <div className="lph">專案里程碑</div>}
                  {directMiles.map((m) => {
                    const isNext = nextMilestone && nextMilestone.id === m.id;
                    const cls =
                      m.st === 'ok'
                        ? 'ok'
                        : m.st === 'fix'
                          ? 'fx'
                          : isNext
                            ? 'nx'
                            : '';
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={`lms ${cls}`}
                        onClick={() => {
                          setMilestoneDrawerId(m.id);
                          setMsChoice(null);
                          setMsNote('');
                        }}
                      >
                        <i className="nd" />
                        {m.name || '未命名里程碑'}
                        {m.st === 'fix' ? (
                          <small>需修正</small>
                        ) : isNext ? (
                          <small>
                            {m.date
                              ? `${formatMD(m.date)}・還有 ${diffDays(today, m.date)} 天`
                              : '未排程'}
                          </small>
                        ) : m.st !== 'ok' && !m.date ? (
                          <small className="mu">未排程</small>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* ===== 右側主區：L1 行動駕駛艙 + L2 工作區 ===== */}
      <main className="main">
        <div className="mainin">
          {/* L1: 今日與本週行動駕駛艙 */}
          <section className="cockpit" aria-label="今日行動駕駛艙">
            <div className="wkr">
              <span className="l">
                <strong className="today-tag">今天 {formatMDW(today)}</strong>
                <span className="wkr-sep" aria-hidden="true">｜</span>
                <span>本週 {formatMD(wkS)}–{formatMD(wkE)}</span>
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                {saveState === 'saving' && (
                  <span
                    className="saved"
                    data-testid="save-state"
                    style={{ color: 'var(--brand)' }}
                  >
                    儲存中...
                  </span>
                )}
                {saveState === 'saved' && (
                  <span
                    className="saved"
                    data-testid="save-state"
                    style={{ color: 'var(--ok)' }}
                  >
                    已儲存
                  </span>
                )}
                {saveState === 'error' && (
                  <span
                    className="saved"
                    data-testid="save-state"
                    style={{ color: 'var(--warn)' }}
                  >
                    儲存失敗
                  </span>
                )}
                <span className="actor-pill" data-testid="actor-badge">
                  {isPm ? 'PM' : '組員'}｜{snapshot.actor.displayName}
                </span>
              </span>
            </div>

            {/* 組員視角貼心引導條（零負擔協作） */}
            {!isPm && snapshot.actor.memberId && (
              <div className="member-focus-bar" data-testid="member-focus-bar">
                <div className="member-focus-copy">
                  <strong>
                    {filterMember === snapshot.actor.memberId
                      ? '目前顯示與你相關的任務'
                      : '目前顯示全專案任務'}
                  </strong>
                  <span>
                    {memberWaitingSuccessorsCount > 0
                      ? `・有 ${memberWaitingSuccessorsCount} 項任務正等著你的前置成果啟動`
                      : '・點擊任務即可更新狀態、回報進度或回報卡關'}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{ minHeight: 32, padding: '2px 12px', fontSize: 13 }}
                  onClick={() =>
                    setFilterMember((prev) =>
                      prev === snapshot.actor.memberId
                        ? 'all'
                        : snapshot.actor.memberId!
                    )
                  }
                >
                  {filterMember === snapshot.actor.memberId
                    ? '查看全專案'
                    : '只看我的任務'}
                </button>
              </div>
            )}

            {/* 本週目標 */}
            {weekEditing ? (
              <form onSubmit={handleSaveWeeklyGoal} className="wf">
                <input
                  className="fi"
                  value={weekGoalInput}
                  onChange={(e) => setWeekGoalInput(e.target.value)}
                  placeholder="輸入本週主要目標"
                  style={{ fontSize: 18, fontWeight: 700, borderRadius: 10 }}
                />
                <input
                  className="fi"
                  value={weekNoteInput}
                  onChange={(e) => setWeekNoteInput(e.target.value)}
                  placeholder="補充說明（選填）"
                  style={{ borderRadius: 10 }}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn dark" type="submit" disabled={saveState === 'saving'}>
                    儲存
                  </button>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => setWeekEditing(false)}
                  >
                    取消
                  </button>
                </div>
              </form>
            ) : project.weekly_goal ? (
              <>
                <div className="wg">
                  <p>{project.weekly_goal}</p>
                  {isPm && (
                    <button
                      className="link"
                      type="button"
                      onClick={() => {
                        setWeekGoalInput(project.weekly_goal);
                        setWeekNoteInput(project.weekly_note);
                        setWeekEditing(true);
                      }}
                    >
                      編輯
                    </button>
                  )}
                </div>
                {project.weekly_note && <p className="wn">{project.weekly_note}</p>}
              </>
            ) : (
              <div className="wg wg-empty">
                <span className="none">尚未設定本週目標</span>
                {isPm && (
                  <button
                    className="wg-set-btn"
                    type="button"
                    onClick={() => {
                      setWeekGoalInput('');
                      setWeekNoteInput('');
                      setWeekEditing(true);
                    }}
                  >
                    ＋ 設定本週目標
                  </button>
                )}
              </div>
            )}

            {/* L1 可點擊行動信號膠囊：逾期 Delay / 卡關 / 今天到期 / 前置已完成可開工 */}
            <div className="signal-strip" data-testid="l1-signal-strip">
              {overdueTasks.length > 0 && (
                <button
                  type="button"
                  className={`sig-pill overdue ${overduePanelOpen ? 'is-open' : ''}`}
                  data-testid="overdue-summary-trigger"
                  aria-expanded={overduePanelOpen}
                  onClick={() => {
                    setOverduePanelOpen((p) => !p);
                    setBlockedPanelOpen(false);
                    setReadyPanelOpen(false);
                  }}
                >
                  <i className="sig-dot" aria-hidden="true" />
                  <span>{overdueTasks.length} 項逾期 Delay</span>
                  <span className="sig-act">
                    {overduePanelOpen ? '收合' : '查看與急救 ›'}
                  </span>
                </button>
              )}

              {blockedTasks.length > 0 && (
                <button
                  type="button"
                  className={`sig-pill blocked ${blockedPanelOpen ? 'is-open' : ''}`}
                  data-testid="blocked-summary-trigger"
                  aria-expanded={blockedPanelOpen}
                  aria-controls="blocked-tasks-panel"
                  onClick={() => {
                    setBlockedPanelOpen((p) => !p);
                    setOverduePanelOpen(false);
                    setReadyPanelOpen(false);
                  }}
                >
                  <i className="sig-dot" aria-hidden="true" />
                  <span>{blockedTasks.length} 項卡關</span>
                  <span className="sig-act">
                    {blockedPanelOpen ? '收合' : '查看與定位 ›'}
                  </span>
                </button>
              )}

              {dueTodayTasks.length > 0 && (
                <button
                  type="button"
                  className={`sig-pill today ${quickFilter === 'due_today' ? 'is-open' : ''}`}
                  data-testid="due-today-summary-trigger"
                  onClick={() => {
                    if (workspaceTab === 'gantt') setWorkspaceTab('tasks');
                    setTasksSectionOpen(true);
                    setQuickFilter((prev) =>
                      prev === 'due_today' ? 'all' : 'due_today'
                    );
                  }}
                >
                  <i className="sig-dot" aria-hidden="true" />
                  <span>{dueTodayTasks.length} 項今天到期</span>
                  <span className="sig-act">
                    {quickFilter === 'due_today' ? '取消篩選' : '篩選清單 ›'}
                  </span>
                </button>
              )}

              {readyToStartTasks.length > 0 && (
                <button
                  type="button"
                  className={`sig-pill ready ${readyPanelOpen ? 'is-open' : ''}`}
                  onClick={() => {
                    setReadyPanelOpen((p) => !p);
                    setOverduePanelOpen(false);
                    setBlockedPanelOpen(false);
                  }}
                >
                  <i className="sig-dot" aria-hidden="true" />
                  <span>{readyToStartTasks.length} 項前置完成・可通知開工</span>
                  <span className="sig-act">
                    {readyPanelOpen ? '收合' : '查看 ›'}
                  </span>
                </button>
              )}

              {overdueTasks.length === 0 &&
                blockedTasks.length === 0 &&
                dueTodayTasks.length === 0 && (
                  <span className="sig-calm">
                    ✓ 目前沒有逾期或卡關項目，進度依計畫推進中
                  </span>
                )}
            </div>

            {/* 逾期 Delay 定位與急救面板 */}
            {overduePanelOpen && overdueTasks.length > 0 && (
              <div
                id="overdue-tasks-panel"
                className="blocked-panel overdue-panel"
                data-testid="overdue-tasks-panel"
              >
                <div className="blocked-panel-head">
                  <div className="blocked-panel-title">
                    <i className="sig-dot overdue-dot" aria-hidden="true" />
                    <span>已逾期任務（{overdueTasks.length} 項）— 可直接開啟詳情或調整排程</span>
                  </div>
                  <button
                    type="button"
                    className="ib"
                    aria-label="關閉逾期面板"
                    onClick={() => setOverduePanelOpen(false)}
                  >
                    <IconX />
                  </button>
                </div>
                <div className="blocked-panel-list">
                  {overdueTasks.map((ot) => {
                    const oDays = Math.abs(diffDays(today, ot.due_date!));
                    const oAssignees = getTaskAssigneeIds(ot, taskAssignees)
                      .map((id) => assigneeById.get(id))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x));
                    const oMs = ot.milestone_id
                      ? milestoneMap.get(ot.milestone_id) ?? null
                      : null;
                    const succCount = getSuccessors(ot.id, dependencies).length;
                    return (
                      <div
                        key={ot.id}
                        className="blocked-item overdue-item"
                        data-testid={`overdue-item-${ot.id}`}
                      >
                        <div className="blocked-item-main">
                          <div className="blocked-item-top">
                            <strong className="blocked-item-title">{ot.title}</strong>
                            <span className="due-badge overdue">逾期 {oDays} 天</span>
                            <span className="blocked-item-ms">
                              {oMs ? oMs.name : '未歸屬里程碑'}
                            </span>
                            <span className="blocked-item-due">
                              原訂期限 {formatMD(ot.due_date!)}
                              {succCount > 0 ? ` · 影響 ${succCount} 項後續` : ''}
                            </span>
                          </div>
                          <div className="blocked-item-owner">
                            <span className="blocked-meta-lbl">負責人</span>
                            {oAssignees.length === 0 ? (
                              <span className="t-owner-empty">未分配</span>
                            ) : (
                              <span className="blocked-owner-chips">
                                {oAssignees.map((m) => (
                                  <span
                                    key={m.id}
                                    className="blocked-owner-chip"
                                    title={m.display_name}
                                  >
                                    <span
                                      className="t-av xs"
                                      style={{
                                        background: avatarColorFor(m.id, m.index),
                                      }}
                                      aria-hidden="true"
                                    >
                                      {getMemberInitial(m.display_name)}
                                    </span>
                                    <span>{formatShortMemberName(m.display_name)}</span>
                                  </span>
                                ))}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="overdue-item-actions">
                          {isPm && (
                            <button
                              type="button"
                              className="btn rescue-trigger-btn"
                              data-testid={`overdue-rescue-${ot.id}`}
                              onClick={() => setRescueTask(ot)}
                            >
                              Delay 急救 ›
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn blocked-jump-btn"
                            data-testid={`overdue-jump-${ot.id}`}
                            onClick={() => handleLocateAndOpenTask(ot)}
                          >
                            開啟詳情 ›
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 卡關定位面板 */}
            {blockedPanelOpen && blockedTasks.length > 0 && (
              <div
                id="blocked-tasks-panel"
                className="blocked-panel"
                data-testid="blocked-tasks-panel"
              >
                <div className="blocked-panel-head">
                  <div className="blocked-panel-title">
                    <i className="bk-dot" aria-hidden="true" />
                    <span>目前卡關任務（{blockedTasks.length} 項）</span>
                  </div>
                  <button
                    type="button"
                    className="ib"
                    aria-label="關閉卡關面板"
                    onClick={() => setBlockedPanelOpen(false)}
                  >
                    <IconX />
                  </button>
                </div>
                <div className="blocked-panel-list">
                  {blockedTasks.map((bt) => {
                    const bAssignees = getTaskAssigneeIds(bt, taskAssignees)
                      .map((id) => assigneeById.get(id))
                      .filter((x): x is NonNullable<typeof x> => Boolean(x));
                    const bMs = bt.milestone_id
                      ? milestoneMap.get(bt.milestone_id) ?? null
                      : null;
                    const bDaysToDue = bt.due_date
                      ? diffDays(today, bt.due_date)
                      : null;
                    return (
                      <div
                        key={bt.id}
                        className="blocked-item"
                        data-testid={`blocked-item-${bt.id}`}
                      >
                        <div className="blocked-item-main">
                          <div className="blocked-item-top">
                            <strong className="blocked-item-title">{bt.title}</strong>
                            <span className="blocked-item-ms">
                              {bMs ? bMs.name : '未歸屬里程碑'}
                            </span>
                            {bt.due_date && (
                              <span className="blocked-item-due">
                                期限 {formatMD(bt.due_date)}
                                {bDaysToDue !== null && bDaysToDue < 0
                                  ? `（逾期 ${Math.abs(bDaysToDue)} 天）`
                                  : bDaysToDue === 0
                                    ? '（今天到期）'
                                    : ''}
                              </span>
                            )}
                          </div>
                          <div
                            className="blocked-item-owner"
                            data-testid={`blocked-item-owner-${bt.id}`}
                          >
                            <span className="blocked-meta-lbl">負責人</span>
                            {bAssignees.length === 0 ? (
                              <span className="t-owner-empty">未分配</span>
                            ) : (
                              <span className="blocked-owner-chips">
                                {bAssignees.map((m) => (
                                  <span
                                    key={m.id}
                                    className="blocked-owner-chip"
                                    title={m.display_name}
                                  >
                                    <span
                                      className="t-av xs"
                                      style={{
                                        background: avatarColorFor(m.id, m.index),
                                      }}
                                      aria-hidden="true"
                                    >
                                      {getMemberInitial(m.display_name)}
                                    </span>
                                    <span>{formatShortMemberName(m.display_name)}</span>
                                  </span>
                                ))}
                              </span>
                            )}
                          </div>
                          <div
                            className="blocked-item-reason"
                            data-testid={`blocked-item-reason-${bt.id}`}
                          >
                            <span className="blocked-meta-lbl">卡關原因</span>
                            <span className="blocked-reason-txt">
                              {bt.blocker?.trim() || '已標記為卡關中（尚未填寫詳細原因）'}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn blocked-jump-btn"
                          data-testid={`blocked-jump-${bt.id}`}
                          onClick={() => handleLocateAndOpenTask(bt)}
                        >
                          展開任務詳情 ›
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 前置已完成・可通知開工面板 */}
            {readyPanelOpen && readyToStartTasks.length > 0 && (
              <div className="blocked-panel ready-panel">
                <div className="blocked-panel-head">
                  <div className="blocked-panel-title">
                    <i className="sig-dot ready-dot" aria-hidden="true" />
                    <span>前置任務剛完成，可以通知以下夥伴開工（{readyToStartTasks.length} 項）</span>
                  </div>
                  <button
                    type="button"
                    className="ib"
                    aria-label="關閉可開工面板"
                    onClick={() => setReadyPanelOpen(false)}
                  >
                    <IconX />
                  </button>
                </div>
                <div className="blocked-panel-list">
                  {readyToStartTasks.map((rt) => (
                    <div key={rt.id} className="blocked-item">
                      <div className="blocked-item-main">
                        <div className="blocked-item-top">
                          <strong className="blocked-item-title">{rt.title}</strong>
                          <span className="blocked-item-due">
                            負責人：{formatTaskAssignees(rt, taskAssignees, assigneeMap)}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn blocked-jump-btn"
                        onClick={() => handleLocateAndOpenTask(rt)}
                      >
                        開啟詳情 ›
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {feedback && (
              <p
                data-testid="feedback-message"
                style={{ fontSize: 13, color: 'var(--ink3)', marginTop: 10 }}
              >
                {feedback}
              </p>
            )}

            {conflict && (
              <div className="conflict-box" data-testid="conflict-panel">
                <p style={{ fontWeight: 700, color: 'var(--warn)', marginBottom: 6 }}>
                  {FIELD_LABELS[conflict.field]}剛被他人更新，請確認要採用哪個版本
                </p>
                <p style={{ fontSize: 14, marginBottom: 4 }}>
                  目前最新內容：
                  <strong data-testid="conflict-latest-value">
                    {conflict.latestValue || '（空白）'}
                  </strong>
                </p>
                <p style={{ fontSize: 14, marginBottom: 12 }}>
                  你的待送出內容：
                  <strong data-testid="conflict-pending-value">
                    {conflict.pendingValue || '（空白）'}
                  </strong>
                </p>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn"
                    data-testid="conflict-keep-current"
                    onClick={handleConflictKeepCurrent}
                  >
                    保留現況
                  </button>
                  <button
                    type="button"
                    className="btn dark"
                    data-testid="conflict-reconfirm"
                    onClick={() => void handleConflictReconfirm()}
                  >
                    以我的內容更新
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* L2 工作區分頁切換：避免同時被大量資訊轟炸，又保留一鍵看甘特圖的自由 */}
          <div className="ws-tabs-bar" role="tablist" aria-label="工作檢視切換">
            <div className="seg-ctrl ws-tabs">
              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === 'all'}
                className={`seg-btn ${workspaceTab === 'all' ? 'on' : ''}`}
                data-testid="workspace-tab-all"
                onClick={() => setWorkspaceTab('all')}
              >
                總覽（清單＋時程）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === 'tasks'}
                className={`seg-btn ${workspaceTab === 'tasks' ? 'on' : ''}`}
                data-testid="workspace-tab-tasks"
                onClick={() => setWorkspaceTab('tasks')}
              >
                執行清單 ({activeTasks.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === 'gantt'}
                className={`seg-btn ${workspaceTab === 'gantt' ? 'on' : ''}`}
                data-testid="workspace-tab-gantt"
                onClick={() => setWorkspaceTab('gantt')}
              >
                甘特圖抓 Delay
                {overdueTasks.length > 0 && (
                  <span className="ws-tab-badge">{overdueTasks.length}</span>
                )}
              </button>
            </div>
            <span className="ws-hint">
              點擊任何任務可從右側開啟詳情，列表位置不跳動
            </span>
          </div>

          {/* ===== L2-A: 待辦執行清單 ===== */}
          {(workspaceTab === 'all' || workspaceTab === 'tasks') && (
            <section className="hsec hsec-tasks" aria-label="待辦任務">
              <div className="hsech">
                <div className="tasks-head-left">
                  <h2>待辦</h2>
                  {isPm && (
                    <Link
                      href={`/project/${project.id}/plan?step=4`}
                      className="sec-action-link"
                    >
                      ＋ 到規劃頁新增任務
                    </Link>
                  )}
                </div>

                {tasksSectionOpen && (
                  <div className="chips" data-testid="member-filter-chips">
                    <button
                      type="button"
                      className={`chip ${filterMember === 'all' ? 'on' : ''}`}
                      onClick={() => setFilterMember('all')}
                    >
                      全部
                    </button>
                    {snapshot.assignees.map((m, idx) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`avb ${
                          filterMember === m.id
                            ? 'on'
                            : filterMember === 'all'
                              ? ''
                              : 'dim'
                        }`}
                        style={{ background: avatarColorFor(m.id, idx) }}
                        title={m.display_name}
                        aria-label={m.display_name}
                        onClick={() =>
                          setFilterMember((prev) => (prev === m.id ? 'all' : m.id))
                        }
                      >
                        {getMemberInitial(m.display_name)}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {(() => {
                const summaryBar = (
                  <button
                    type="button"
                    className={`tasks-summary-bar ${tasksSectionOpen ? 'is-open' : 'is-closed'}`}
                    data-testid="toggle-tasks-section"
                    data-state={tasksSectionOpen ? 'open' : 'closed'}
                    aria-expanded={tasksSectionOpen}
                    aria-controls="tasks-section-panel"
                    onClick={() => setTasksSectionOpen((prev) => !prev)}
                  >
                    <span
                      className="tasks-collapsed-main"
                      data-testid={!tasksSectionOpen ? 'tasks-collapsed-summary' : undefined}
                    >
                      <span
                        className="tasks-sum-active"
                        data-testid="tasks-section-heading"
                      >
                        待辦 {activeTasks.length} 項
                      </span>
                      <span className="tasks-sum-sep" aria-hidden="true">·</span>
                      <span className="tasks-collapsed-done">
                        已完成 {completedTasks.length} 項
                      </span>
                      {overdueTasks.length > 0 && (
                        <>
                          <span className="tasks-sum-sep" aria-hidden="true">·</span>
                          <span
                            className="tasks-collapsed-overdue"
                            data-testid="tasks-overdue-count"
                          >
                            {overdueTasks.length} 項逾期
                          </span>
                        </>
                      )}
                      {dueTodayTasks.length > 0 && (
                        <>
                          <span className="tasks-sum-sep" aria-hidden="true">·</span>
                          <span className="tasks-collapsed-today">
                            {dueTodayTasks.length} 項今天到期
                          </span>
                        </>
                      )}
                      {blockedTasks.length > 0 && (
                        <>
                          <span className="tasks-sum-sep" aria-hidden="true">·</span>
                          <span className="tasks-collapsed-warn">
                            {blockedTasks.length} 項卡關
                          </span>
                        </>
                      )}
                      {filterMember !== 'all' && (
                        <span className="tasks-collapsed-filter">
                          （已篩選：{formatShortMemberName(assigneeMap.get(filterMember) ?? '成員')}，待辦 {quickFilteredActiveTasks.length} 項）
                        </span>
                      )}
                    </span>
                    <span className="tasks-summary-toggle-hint">
                      <span>{tasksSectionOpen ? '收合' : '展開'}</span>
                      <IconChev />
                    </span>
                  </button>
                );

                if (!tasksSectionOpen) {
                  return (
                    <div id="tasks-section-panel" data-state="closed">
                      {summaryBar}
                    </div>
                  );
                }

                const renderTaskRow = (t: TaskRecord) => {
                  const isOpen = openTaskId === t.id;
                  const taskSubs = snapshot.subtasks.filter(
                    (s) => s.task_id === t.id
                  );
                  const subDone = taskSubs.filter((s) => s.completed).length;
                  const subTotal = taskSubs.length;
                  const isDone = t.progress_status === 'done';
                  const isBlocked =
                    (Boolean(t.blocker) || t.progress_status === 'blocked') && !isDone;
                  const daysToDue =
                    !isDone && t.due_date ? diffDays(today, t.due_date) : null;
                  const isOverdue = daysToDue !== null && daysToDue < 0;
                  const isDueToday = daysToDue === 0;
                  const ownerName = formatTaskAssignees(
                    t,
                    taskAssignees,
                    assigneeMap
                  );
                  const assigneeObjs = getTaskAssigneeIds(t, taskAssignees)
                    .map((id) => assigneeById.get(id))
                    .filter((x): x is NonNullable<typeof x> => Boolean(x));
                  const isOwnerPopOpen = openOwnerPopoverTaskId === t.id;
                  const isToggling = Boolean(togglingTaskIds[t.id]);
                  const isHighlighted = highlightedTaskId === t.id;

                  return (
                    <div
                      key={t.id}
                      className={`tw ${isHighlighted ? 'is-highlighted' : ''} ${
                        isOpen ? 'is-inspected' : ''
                      }`}
                      data-testid={`task-row-${t.id}`}
                    >
                      <div className="tr">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={isDone}
                          aria-label={
                            isDone
                              ? `取消勾選已完成：${t.title}`
                              : `確認交付：${t.title}`
                          }
                          data-testid={`task-checkbox-${t.id}`}
                          className="tbox-btn"
                          disabled={isToggling}
                          onClick={() => void handleToggleTaskDone(t)}
                        >
                          <i className={`tbox ${isDone ? 'ok' : ''}`}>
                            {isDone && <IconTick />}
                          </i>
                        </button>
                        <button
                          className="tname"
                          type="button"
                          data-testid={`task-toggle-${t.id}`}
                          data-state={isOpen ? 'open' : 'closed'}
                          aria-expanded={isOpen}
                          onClick={() =>
                            setOpenTaskId((prev) => (prev === t.id ? null : t.id))
                          }
                        >
                          <span className={`n ${isDone ? 'ok' : ''}`}>{t.title}</span>
                          {isBlocked && <span className="flag">卡關</span>}
                        </button>
                        <div
                          className="t-owner-cell"
                          data-testid={`task-owner-${t.id}`}
                          data-owner-popover-root="true"
                        >
                          {assigneeObjs.length === 0 ? (
                            <span className="t-owner-empty">未分配</span>
                          ) : assigneeObjs.length === 1 ? (
                            <span
                              className="t-owner-single"
                              title={assigneeObjs[0].display_name}
                            >
                              <span
                                className="t-av"
                                style={{
                                  background: avatarColorFor(
                                    assigneeObjs[0].id,
                                    assigneeObjs[0].index
                                  ),
                                }}
                                aria-hidden="true"
                              >
                                {getMemberInitial(assigneeObjs[0].display_name)}
                              </span>
                              <span className="t-owner-name">
                                {formatShortMemberName(assigneeObjs[0].display_name)}
                              </span>
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                className={`t-owner-multi-btn ${isOwnerPopOpen ? 'open' : ''}`}
                                data-testid={`task-owner-expand-${t.id}`}
                                aria-expanded={isOwnerPopOpen}
                                aria-label={`查看全部 ${assigneeObjs.length} 位負責人：${ownerName}`}
                                title={ownerName}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setOpenOwnerPopoverTaskId((prev) =>
                                    prev === t.id ? null : t.id
                                  );
                                }}
                              >
                                <span className="t-av-stack" aria-hidden="true">
                                  {assigneeObjs.slice(0, 2).map((m) => (
                                    <span
                                      key={m.id}
                                      className="t-av"
                                      style={{
                                        background: avatarColorFor(m.id, m.index),
                                      }}
                                    >
                                      {getMemberInitial(m.display_name)}
                                    </span>
                                  ))}
                                </span>
                                <span className="t-owner-name">
                                  {formatShortMemberName(assigneeObjs[0].display_name)}
                                </span>
                                <span className="t-owner-more">
                                  +{assigneeObjs.length - 1}
                                </span>
                              </button>
                              {isOwnerPopOpen && (
                                <div
                                  className="t-owner-popover"
                                  role="dialog"
                                  aria-label="完整負責人名單"
                                  data-testid={`task-owner-popover-${t.id}`}
                                >
                                  <div className="t-owner-popover-head">
                                    <span>負責人（{assigneeObjs.length} 位）</span>
                                    <button
                                      type="button"
                                      className="t-owner-popover-close"
                                      aria-label="關閉負責人名單"
                                      onClick={() => setOpenOwnerPopoverTaskId(null)}
                                    >
                                      <IconX />
                                    </button>
                                  </div>
                                  <div className="t-owner-popover-list">
                                    {assigneeObjs.map((m) => {
                                      const shortNm = formatShortMemberName(m.display_name);
                                      return (
                                        <div
                                          key={m.id}
                                          className="t-owner-popover-item"
                                        >
                                          <span
                                            className="t-av"
                                            style={{
                                              background: avatarColorFor(m.id, m.index),
                                            }}
                                            aria-hidden="true"
                                          >
                                            {getMemberInitial(m.display_name)}
                                          </span>
                                          <div className="t-owner-popover-info">
                                            <span className="t-owner-popover-name">
                                              {shortNm}
                                            </span>
                                            {m.display_name !== shortNm && (
                                              <span className="t-owner-popover-sub">
                                                {m.display_name}
                                              </span>
                                            )}
                                          </div>
                                          <span className="t-owner-popover-role">
                                            {m.role === 'pm'
                                              ? 'PM'
                                              : m.specialty || '組員'}
                                          </span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                        <span
                          className="c due-cell"
                          data-testid={`task-due-${t.id}`}
                        >
                          <span className="due-date-txt">
                            {isDone
                              ? '已交付'
                              : t.due_date
                                ? formatMD(t.due_date)
                                : '未排程'}
                          </span>
                          {isOverdue && (
                            <span
                              className="due-badge overdue"
                              data-testid={`task-overdue-${t.id}`}
                            >
                              逾期 {Math.abs(daysToDue!)} 天
                            </span>
                          )}
                          {isDueToday && (
                            <span
                              className="due-badge today"
                              data-testid={`task-due-today-${t.id}`}
                            >
                              今天到期
                            </span>
                          )}
                        </span>
                        <span className="st-cell">
                          <span
                            className={`st-tag ${t.progress_status}`}
                            data-testid={`task-status-${t.id}`}
                          >
                            <i
                              className={`st-dot ${t.progress_status}`}
                              aria-hidden="true"
                            />
                            <span>{STATUS_LABELS[t.progress_status]}</span>
                          </span>
                        </span>
                        <button
                          className={`tcnt ${isOpen ? 'open' : ''}`}
                          type="button"
                          aria-expanded={isOpen}
                          aria-label={`檢視或編輯任務：${t.title}`}
                          onClick={() =>
                            setOpenTaskId((prev) => (prev === t.id ? null : t.id))
                          }
                        >
                          <span className="tcnt-num">
                            {subTotal ? `${subDone}/${subTotal}` : '—'}
                          </span>
                          <IconRight />
                        </button>
                      </div>
                    </div>
                  );
                };

                if (memberFilteredTasks.length === 0) {
                  return (
                    <div id="tasks-section-panel" data-state="open">
                      <div className="tl">
                        {summaryBar}
                        <div className="tempty tempty-in">
                          <span>
                            {snapshot.tasks.length === 0
                              ? '尚無主要任務'
                              : '這位成員目前沒有被指派的任務'}
                          </span>
                          {isPm && snapshot.tasks.length === 0 && (
                            <Link
                              href={`/project/${project.id}/plan?step=4`}
                              className="btn"
                              style={{ textDecoration: 'none' }}
                            >
                              到規劃流程新增
                            </Link>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                }

                return (
                  <div id="tasks-section-panel" data-state="open">
                    <div className="tl" data-testid="tasks-list-body">
                      {summaryBar}
                      <div
                        className="tl-controls"
                        data-testid="tasks-view-sort-bar"
                      >
                        <div className="tl-ctrl-group">
                          <span className="tl-ctrl-lbl">檢視</span>
                          <div className="seg-ctrl" role="group" aria-label="待辦檢視方式">
                            <button
                              type="button"
                              className={`seg-btn ${viewMode === 'list' ? 'on' : ''}`}
                              data-testid="view-mode-list"
                              aria-pressed={viewMode === 'list'}
                              onClick={() => setViewMode('list')}
                            >
                              全部清單
                            </button>
                            <button
                              type="button"
                              className={`seg-btn ${viewMode === 'milestone' ? 'on' : ''}`}
                              data-testid="view-mode-milestone"
                              aria-pressed={viewMode === 'milestone'}
                              onClick={() => setViewMode('milestone')}
                            >
                              依里程碑
                            </button>
                          </div>
                          {viewMode === 'milestone' && milestoneGroups.length > 0 && (
                            <button
                              type="button"
                              className="tl-expand-all-btn"
                              data-testid="milestone-expand-all-btn"
                              onClick={() => {
                                if (allMilestoneGroupsExpanded) {
                                  setExpandedMilestones({});
                                } else {
                                  const next: Record<string, boolean> = {};
                                  for (const g of milestoneGroups) {
                                    next[g.id] = true;
                                  }
                                  setExpandedMilestones(next);
                                }
                              }}
                            >
                              {allMilestoneGroupsExpanded ? '全部收合' : '全部展開'}
                            </button>
                          )}
                        </div>

                        <div className="tl-ctrl-group">
                          <span className="tl-ctrl-lbl">篩選</span>
                          <div className="seg-ctrl" role="group" aria-label="快速狀態篩選">
                            <button
                              type="button"
                              className={`seg-btn ${quickFilter === 'all' ? 'on' : ''}`}
                              onClick={() => setQuickFilter('all')}
                            >
                              全部
                            </button>
                            {overdueTasks.length > 0 && (
                              <button
                                type="button"
                                className={`seg-btn ${quickFilter === 'overdue' ? 'on' : ''}`}
                                data-testid="quick-filter-overdue"
                                onClick={() =>
                                  setQuickFilter((p) =>
                                    p === 'overdue' ? 'all' : 'overdue'
                                  )
                                }
                              >
                                只看逾期 ({overdueTasks.length})
                              </button>
                            )}
                            {dueTodayTasks.length > 0 && (
                              <button
                                type="button"
                                className={`seg-btn ${quickFilter === 'due_today' ? 'on' : ''}`}
                                onClick={() =>
                                  setQuickFilter((p) =>
                                    p === 'due_today' ? 'all' : 'due_today'
                                  )
                                }
                              >
                                今天到期
                              </button>
                            )}
                            {blockedTasks.length > 0 && (
                              <button
                                type="button"
                                className={`seg-btn ${quickFilter === 'blocked' ? 'on' : ''}`}
                                onClick={() =>
                                  setQuickFilter((p) =>
                                    p === 'blocked' ? 'all' : 'blocked'
                                  )
                                }
                              >
                                卡關中
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="tl-ctrl-group">
                          <span className="tl-ctrl-lbl">排序</span>
                          <div className="seg-ctrl" role="group" aria-label="待辦排序方式">
                            <button
                              type="button"
                              className={`seg-btn ${taskSort === 'due' ? 'on' : ''}`}
                              data-testid="sort-mode-due"
                              aria-pressed={taskSort === 'due'}
                              onClick={() => setTaskSort('due')}
                            >
                              依期限
                            </button>
                            <button
                              type="button"
                              className={`seg-btn ${taskSort === 'in_progress_first' ? 'on' : ''}`}
                              data-testid="sort-mode-in-progress"
                              aria-pressed={taskSort === 'in_progress_first'}
                              onClick={() => setTaskSort('in_progress_first')}
                            >
                              進行中優先
                            </button>
                            {overdueTasks.length > 0 && (
                              <button
                                type="button"
                                className={`seg-btn ${taskSort === 'overdue_first' ? 'on' : ''}`}
                                data-testid="sort-mode-overdue"
                                aria-pressed={taskSort === 'overdue_first'}
                                onClick={() => setTaskSort('overdue_first')}
                              >
                                逾期優先
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {quickFilteredActiveTasks.length === 0 ? (
                        <div className="tempty tempty-in">
                          <span>
                            {quickFilter !== 'all'
                              ? '目前篩選條件下沒有符合的待辦任務。'
                              : filterMember === 'all'
                                ? '目前沒有待辦任務，已完成工作收在下方「已完成」區。'
                                : '這位成員目前沒有待辦任務。'}
                          </span>
                          {quickFilter !== 'all' && (
                            <button
                              type="button"
                              className="btn"
                              onClick={() => setQuickFilter('all')}
                            >
                              顯示全部待辦
                            </button>
                          )}
                        </div>
                      ) : viewMode === 'list' ? (
                        <>
                          <div className="tl-head" aria-hidden="true">
                            <span />
                            <span>任務名稱</span>
                            <span>負責人</span>
                            <span>期限</span>
                            <span>狀態</span>
                            <span style={{ textAlign: 'right' }}>詳情</span>
                          </div>
                          {quickFilteredActiveTasks.map(renderTaskRow)}
                        </>
                      ) : (
                        <div
                          className="ms-groups"
                          data-testid="milestone-groups-list"
                        >
                          {milestoneGroups.map((group) => {
                            const isGroupOpen = Boolean(expandedMilestones[group.id]);
                            const groupBlockedCount = group.tasks.filter(
                              (t) =>
                                Boolean(t.blocker) || t.progress_status === 'blocked'
                            ).length;
                            const groupOverdueCount = group.tasks.filter(
                              (t) => Boolean(t.due_date) && t.due_date! < today
                            ).length;
                            const groupInProgCount = group.tasks.filter(
                              (t) => t.progress_status === 'in_progress'
                            ).length;
                            return (
                              <div
                                key={group.id}
                                className={`ms-group ${isGroupOpen ? 'is-open' : ''}`}
                                data-testid={`ms-group-${group.id}`}
                              >
                                <button
                                  type="button"
                                  className="ms-group-head"
                                  data-testid={`ms-group-toggle-${group.id}`}
                                  data-state={isGroupOpen ? 'open' : 'closed'}
                                  aria-expanded={isGroupOpen}
                                  onClick={() =>
                                    setExpandedMilestones((prev) => ({
                                      ...prev,
                                      [group.id]: !prev[group.id],
                                    }))
                                  }
                                >
                                  <span className="ms-group-chev" aria-hidden="true">
                                    <IconChev />
                                  </span>
                                  <i
                                    className={`ms-group-dia ${group.isUnassigned ? 'unassigned' : ''}`}
                                    aria-hidden="true"
                                  />
                                  <span className="ms-group-title-wrap">
                                    {group.phaseName && (
                                      <span className="ms-group-phase">
                                        {group.phaseName}
                                      </span>
                                    )}
                                    <span className="ms-group-name">{group.name}</span>
                                    {group.date && (
                                      <span className="ms-group-date">
                                        目標 {formatMD(group.date)}
                                      </span>
                                    )}
                                  </span>
                                  <span className="ms-group-meta">
                                    {groupOverdueCount > 0 && (
                                      <span className="ms-group-badge overdue">
                                        {groupOverdueCount} 逾期
                                      </span>
                                    )}
                                    {groupBlockedCount > 0 && (
                                      <span className="ms-group-badge warn">
                                        {groupBlockedCount} 卡關
                                      </span>
                                    )}
                                    {groupInProgCount > 0 && (
                                      <span className="ms-group-badge prog">
                                        {groupInProgCount} 進行中
                                      </span>
                                    )}
                                    <span
                                      className="ms-group-count"
                                      data-testid={`ms-group-count-${group.id}`}
                                    >
                                      待辦 {group.tasks.length} 項
                                    </span>
                                  </span>
                                </button>

                                {isGroupOpen && (
                                  <div
                                    className="ms-group-body"
                                    data-testid={`ms-group-body-${group.id}`}
                                  >
                                    <div className="tl-head" aria-hidden="true">
                                      <span />
                                      <span>任務名稱</span>
                                      <span>負責人</span>
                                      <span>期限</span>
                                      <span>狀態</span>
                                      <span style={{ textAlign: 'right' }}>詳情</span>
                                    </div>
                                    {group.tasks.map(renderTaskRow)}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {filteredCompletedTasks.length > 0 && (
                      <div
                        className="completed-sec"
                        data-testid="completed-tasks-section"
                      >
                        <button
                          type="button"
                          className="completed-toggle"
                          data-testid="toggle-completed-tasks"
                          data-state={completedSectionOpen ? 'open' : 'closed'}
                          aria-expanded={completedSectionOpen}
                          aria-controls="completed-tasks-panel"
                          onClick={() => setCompletedSectionOpen((prev) => !prev)}
                        >
                          <IconChev />
                          <span>已完成 {filteredCompletedTasks.length} 項</span>
                        </button>

                        {completedSectionOpen && (
                          <div
                            id="completed-tasks-panel"
                            className="tl completed-tl"
                            data-testid="completed-tasks-list"
                          >
                            {filteredCompletedTasks.map(renderTaskRow)}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
            </section>
          )}

          {/* ===== L2-B: 甘特圖時程（抓 Delay 與依賴主場） ===== */}
          {(workspaceTab === 'all' || workspaceTab === 'gantt') && (
            <section className="hsec" aria-label="時程">
              <div className="hsech">
                <h2>時程與延誤雷達</h2>
                {isPm && (
                  <Link
                    href={`/project/${project.id}/plan?step=5`}
                    className="sec-action-link"
                  >
                    調整排程與期限 ›
                  </Link>
                )}
              </div>
              <GanttChart
                phases={phases}
                milestones={milestones}
                tasks={snapshot.tasks}
                assignees={snapshot.assignees}
                dependencies={dependencies}
                taskAssignees={taskAssignees}
                projectDeadline={project.deadline}
                projectDeadlineLabel={project.deadline_label || 'Deadline'}
                filterMemberId={filterMember}
                isPm={isPm}
                onEditSchedule={() =>
                  router.push(`/project/${project.id}/plan?step=5`)
                }
                onInspectTask={(task) => setOpenTaskId(task.id)}
                onOpenDelayRescue={(task) => setRescueTask(task)}
              />
            </section>
          )}
        </div>
      </main>

      {/* ===== L3: 統一右側任務詳情抽屜（列表／甘特圖／警報皆進同一層） ===== */}
      {inspectedTask && (
        <TaskInspectorDrawer
          task={inspectedTask}
          subtasks={snapshot.subtasks.filter((s) => s.task_id === inspectedTask.id)}
          assignees={snapshot.assignees}
          assigneeById={assigneeById}
          taskAssignees={taskAssignees}
          dependencies={dependencies}
          allTasks={snapshot.tasks}
          phases={phases}
          milestones={validMilestones}
          memberRoles={memberRoles}
          isPm={isPm}
          today={today}
          saveState={saveState}
          titleDraft={titleDrafts[inspectedTask.id] ?? inspectedTask.title}
          startDateDraft={startDateDrafts[inspectedTask.id] ?? inspectedTask.start_date ?? ''}
          dueDateDraft={dueDateDrafts[inspectedTask.id] ?? inspectedTask.due_date ?? ''}
          progressNoteDraft={
            progressNoteDrafts[inspectedTask.id] ?? inspectedTask.progress_note ?? ''
          }
          blockerDraft={blockerDrafts[inspectedTask.id] ?? ''}
          isBlockerEditing={blockerEditingId === inspectedTask.id}
          isAddingSubtask={addingSubtaskFor === inspectedTask.id}
          pendingSubtask={pendingSubtasks[inspectedTask.id]}
          isToggling={Boolean(togglingTaskIds[inspectedTask.id])}
          onClose={() => setOpenTaskId(null)}
          onSelectTask={(tid) => setOpenTaskId(tid)}
          onOpenDelayRescue={(task) => setRescueTask(task)}
          onTriggerDeliver={(task) => setPendingDeliveryTaskId(task.id)}
          onChangeTitleDraft={(val) => {
            dirtyRef.current.title[inspectedTask.id] = true;
            setTitleDrafts((p) => ({ ...p, [inspectedTask.id]: val }));
          }}
          onSaveTitle={() =>
            void submitTaskFieldPatch(
              inspectedTask,
              'title',
              titleDrafts[inspectedTask.id] ?? ''
            )
          }
          onChangeStartDateDraft={(val) => {
            dirtyRef.current.start_date[inspectedTask.id] = true;
            setStartDateDrafts((p) => ({ ...p, [inspectedTask.id]: val }));
          }}
          onSaveStartDate={() =>
            void handleSaveDateWithCascadeCheck(
              inspectedTask,
              'start_date',
              startDateDrafts[inspectedTask.id] ?? ''
            )
          }
          onChangeDueDateDraft={(val) => {
            dirtyRef.current.due_date[inspectedTask.id] = true;
            setDueDateDrafts((p) => ({ ...p, [inspectedTask.id]: val }));
          }}
          onSaveDueDate={() =>
            void handleSaveDateWithCascadeCheck(
              inspectedTask,
              'due_date',
              dueDateDrafts[inspectedTask.id] ?? ''
            )
          }
          onUpdateAssignees={(ids) =>
            void handleUpdateTaskAssignees(inspectedTask, ids)
          }
          onChangeMilestone={(msId) =>
            void submitTaskFieldPatch(inspectedTask, 'milestone_id', msId)
          }
          onPatchField={(field, val) =>
            void submitTaskFieldPatch(inspectedTask, field, val)
          }
          onStartBlockerEdit={() => setBlockerEditingId(inspectedTask.id)}
          onCancelBlockerEdit={() => setBlockerEditingId(null)}
          onChangeBlockerDraft={(val) => {
            dirtyRef.current.blocker[inspectedTask.id] = true;
            setBlockerDrafts((p) => ({ ...p, [inspectedTask.id]: val }));
          }}
          onChangeProgressNoteDraft={(val) => {
            dirtyRef.current.progress_note[inspectedTask.id] = true;
            setProgressNoteDrafts((p) => ({ ...p, [inspectedTask.id]: val }));
          }}
          onToggleSubtask={(st) => void handleToggleSubtask(st)}
          onStartAddSubtask={() => setAddingSubtaskFor(inspectedTask.id)}
          onCancelAddSubtask={() => setAddingSubtaskFor(null)}
          onChangeSubtaskDraft={(val) =>
            handlePendingSubtaskInput(inspectedTask.id, val)
          }
          onSubmitAddSubtask={(e) => void handleAddSubtask(e, inspectedTask.id)}
        />
      )}

      {/* ===== PM 成員管理與協作分享抽屜 ===== */}
      {isPm && memberDrawerOpen && (() => {
        const shareCode = snapshot.project.plan_json?.shareCode || '';
        const googleMembersEntries = Object.entries(
          snapshot.project.plan_json?.googleMembers ?? {}
        );
        return (
          <div className="ov" data-testid="member-mgmt-drawer">
            <button
              className="bg"
              type="button"
              aria-label="關閉成員管理"
              onClick={() => setMemberDrawerOpen(false)}
            />
            <section className="dr" role="dialog" aria-modal="true" aria-label="成員管理">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 8,
                }}
              >
                <h2>成員管理與協作分享</h2>
                <button
                  className="ib"
                  type="button"
                  aria-label="關閉"
                  onClick={() => setMemberDrawerOpen(false)}
                >
                  <IconX />
                </button>
              </div>
              <p style={{ fontSize: 14, color: 'var(--ink3)' }}>
                有 Google 帳號的夥伴只要輸入分享碼即可永久加入專案；沒使用 Google 帳號的外部窗口，也可以改發免登入限時專屬連結。
              </p>

              {/* 方式一：Google 帳號 + 分享碼永久加入 */}
              <div className="drs">
                <div className="share-code-box" data-testid="share-code-box">
                  <div className="share-code-head">
                    <h3>方式 1：Google 帳號＋分享碼永久加入</h3>
                    <span className="share-code-badge">推薦・永久有效</span>
                  </div>
                  <p className="share-code-desc">
                    把分享碼或加入連結傳給團隊成員，對方用自己的 Google 帳號登入後就會永久綁定在專案裡，不會過期、也不用每次重發連結。
                  </p>
                  <div className="share-code-display">
                    <span className="share-code-val" data-testid="project-share-code">
                      {shareCode || '尚未產生'}
                    </span>
                    <div className="share-code-actions">
                      {shareCode && (
                        <>
                          <button
                            type="button"
                            className="btn dark"
                            data-testid="copy-share-code-btn"
                            style={{ minHeight: 34, padding: '4px 12px', fontSize: 13 }}
                            onClick={() => void copyLink('share-code', shareCode)}
                          >
                            {copiedId === 'share-code' ? '已複製分享碼' : '複製分享碼'}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            data-testid="copy-share-join-url-btn"
                            style={{ minHeight: 34, padding: '4px 12px', fontSize: 13 }}
                            onClick={() => {
                              const joinUrl = `${window.location.origin}/join?code=${encodeURIComponent(shareCode)}`;
                              void copyLink('share-join-url', joinUrl);
                            }}
                          >
                            {copiedId === 'share-join-url' ? '已複製連結' : '複製加入連結'}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn"
                        data-testid="regenerate-share-code-btn"
                        style={{ minHeight: 34, padding: '4px 12px', fontSize: 13 }}
                        disabled={saveState === 'saving'}
                        onClick={() => void handleRegenerateShareCode()}
                      >
                        更換分享碼
                      </button>
                    </div>
                  </div>

                  {googleMembersEntries.length > 0 && (
                    <div className="google-members-list" data-testid="google-members-list">
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink2)' }}>
                        已綁定 Google 帳號加入的成員（{googleMembersEntries.length} 位）
                      </div>
                      {googleMembersEntries.map(([uid, entry]) => (
                        <div key={uid} className="google-member-row">
                          <div className="google-member-meta">
                            <strong>{entry.displayName}</strong>
                            <span>
                              {entry.email || 'Google 帳號'} ・ 加入於{' '}
                              {new Date(entry.joinedAt).toLocaleDateString('zh-TW')}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="btn danger"
                            style={{ minHeight: 30, padding: '2px 10px', fontSize: 12.5 }}
                            disabled={saveState === 'saving'}
                            onClick={() =>
                              void handleRemoveGoogleMember(uid, entry.displayName)
                            }
                          >
                            移除存取
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="drs">
                <h3>新增成員與角色分類（指派任務／區分誰做事、誰配合、誰驗收）</h3>
                <form onSubmit={handleAddMember} className="member-add-grid">
                  <input
                    className="fi sm"
                    data-testid="drawer-new-member-input"
                    value={newMemberName}
                    onChange={(e) => setNewMemberName(e.target.value)}
                    placeholder="成員姓名或窗口"
                  />
                  <input
                    className="fi sm"
                    value={newMemberSpecialty}
                    onChange={(e) => setNewMemberSpecialty(e.target.value)}
                    placeholder="專業／部門（如 財務、廠商）"
                  />
                  <select
                    className="fi sm"
                    value={newMemberRoleType}
                    onChange={(e) =>
                      setNewMemberRoleType(e.target.value as MemberRoleType)
                    }
                  >
                    <option value="doer">做事的人（執行）</option>
                    <option value="partner">配合的人（窗口/廠商）</option>
                    <option value="approver">驗收的人（確認）</option>
                  </select>
                  <button
                    className="btn dark"
                    type="submit"
                    data-testid="drawer-add-member-btn"
                    disabled={saveState === 'saving' || !newMemberName.trim()}
                    style={{ minHeight: 38, padding: '4px 16px', fontSize: 14 }}
                  >
                    加入
                  </button>
                </form>

                {nonPmMembers.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    {nonPmMembers.map((m) => {
                      const curRole = memberRoles[m.id] ?? 'doer';
                      return (
                        <div key={m.id} className="drawer-member-row">
                          <div className="drawer-member-info">
                            <strong>{m.display_name}</strong>
                            {m.specialty && (
                              <span className="drawer-member-spec">{m.specialty}</span>
                            )}
                            <select
                              className="fi sm drawer-role-select"
                              aria-label={`${m.display_name} 的協作角色`}
                              value={curRole}
                              onChange={(e) =>
                                void handleUpdateMemberRole(
                                  m.id,
                                  e.target.value as MemberRoleType
                                )
                              }
                            >
                              <option value="doer">{ROLE_TYPE_LABELS.doer}</option>
                              <option value="partner">{ROLE_TYPE_LABELS.partner}</option>
                              <option value="approver">{ROLE_TYPE_LABELS.approver}</option>
                            </select>
                          </div>
                          <button
                            type="button"
                            className="btn"
                            data-testid={`generate-invite-${m.display_name}`}
                            style={{ minHeight: 34, padding: '4px 14px', fontSize: 13 }}
                            onClick={() => void handleGenerateInvite(m)}
                            disabled={saveState === 'saving'}
                          >
                            產生免登入連結
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 方式二：免登入限時專屬連結（折疊收合，保留給不使用 Google 帳號的窗口） */}
              <details
                className="timed-links-fold"
                open={generatedLinks.length > 0 || (snapshot.invitations ?? []).length > 0}
              >
                <summary>方式 2：免登入限時專屬連結（給不用 Google 登入的窗口）</summary>
                <div className="drs">
                  <div className="invite-ttl-head">
                    <h3>連結效期設定</h3>
                    <div className="invite-ttl-pick">
                      <label htmlFor="invite-ttl-select">連結效期</label>
                      <select
                        id="invite-ttl-select"
                        className="fi sm"
                        data-testid="invite-ttl-select"
                        value={inviteTtlOption}
                        onChange={(e) =>
                          setInviteTtlOption(
                            e.target.value as '180' | '90' | '365' | '30' | 'deadline'
                          )
                        }
                        style={{ width: 'auto', minWidth: 150 }}
                      >
                        <option value="180">半年有效（180 天，推薦）</option>
                        <option value="365">1 年長期有效（365 天）</option>
                        <option value="90">90 天有效</option>
                        {project.deadline && project.deadline > today && (
                          <option value="deadline">
                            直到交付日（{formatMD(project.deadline)}）
                          </option>
                        )}
                        <option value="30">30 天有效</option>
                      </select>
                    </div>
                  </div>
                  {nonPmMembers.length === 0 && (
                    <p style={{ fontSize: 14, color: 'var(--mute)' }}>
                      請先在上方「新增成員與角色分類」加入組員，即可點擊「產生免登入連結」。
                    </p>
                  )}
                </div>

                {generatedLinks.length > 0 && (
                  <div className="drs">
                    <h3>剛產生的專屬連結（請複製私下傳給組員）</h3>
                    {generatedLinks.map((item) => (
                      <div
                        key={item.invitationId}
                        style={{
                          background: 'var(--bg)',
                          borderRadius: 10,
                          padding: 12,
                          marginBottom: 10,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            marginBottom: 6,
                          }}
                        >
                          <strong>
                            {item.memberName}
                            <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--ink3)', marginLeft: 8 }}>
                              到期：{new Date(item.expiresAt).toLocaleDateString('zh-TW')}
                            </span>
                          </strong>
                          <button
                            type="button"
                            className="btn"
                            style={{ minHeight: 32, padding: '2px 12px', fontSize: 13 }}
                            onClick={() =>
                              void copyLink(item.invitationId, item.inviteUrl)
                            }
                          >
                            {copiedId === item.invitationId ? '已複製' : '複製連結'}
                          </button>
                        </div>
                        <code
                          data-testid={`invite-url-${item.memberName}`}
                          style={{
                            display: 'block',
                            wordBreak: 'break-all',
                            fontSize: 12,
                            color: 'var(--ink2)',
                          }}
                        >
                          {item.inviteUrl}
                        </code>
                      </div>
                    ))}
                  </div>
                )}

                {(snapshot.invitations ?? []).length > 0 && (
                  <div className="drs">
                    <h3>已發放的限時連結紀錄</h3>
                    {(snapshot.invitations ?? []).map((inv) => {
                      const revoked = Boolean(inv.revoked_at);
                      const expired = new Date(inv.expires_at).getTime() <= Date.now();
                      const mName = assigneeMap.get(inv.member_id) ?? '組員';
                      return (
                        <div
                          key={inv.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '8px 0',
                            borderBottom: '1px solid var(--row)',
                            gap: 8,
                          }}
                        >
                          <div>
                            <strong>{mName}</strong>{' '}
                            <span className={`pill ${revoked || expired ? 'fx' : 'ok'}`}>
                              {revoked ? '已撤銷' : expired ? '已過期' : '有效中'}
                            </span>
                            <div style={{ fontSize: 12, color: 'var(--mute)', marginTop: 2 }}>
                              到期：{new Date(inv.expires_at).toLocaleDateString('zh-TW')}
                            </div>
                          </div>
                          {!revoked && !expired && (
                            <button
                              type="button"
                              className="btn danger"
                              data-testid={`revoke-invite-${inv.id}`}
                              style={{ minHeight: 34, padding: '4px 12px', fontSize: 13 }}
                              onClick={() => void handleRevokeInvitation(inv.id)}
                              disabled={saveState === 'saving'}
                            >
                              撤銷連結
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </details>
            </section>
          </div>
        );
      })()}

      {/* ===== 里程碑驗收抽屜 ===== */}
      {activeMilestoneDrawer && (
        <div className="ov">
          <button
            className="bg"
            type="button"
            aria-label="關閉里程碑面板"
            onClick={() => setMilestoneDrawerId(null)}
          />
          <section className="dr" role="dialog" aria-modal="true" aria-label="里程碑驗收">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span style={{ fontSize: 13, color: 'var(--ink3)', fontWeight: 700 }}>
                {phases.find((x) => x.id === activeMilestoneDrawer.ph)?.name || '里程碑驗收'}
              </span>
              <button
                className="ib"
                type="button"
                aria-label="關閉"
                onClick={() => setMilestoneDrawerId(null)}
              >
                <IconX />
              </button>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 12,
                marginTop: 6,
              }}
            >
              <div style={{ flex: 1 }}>
                <h2>{activeMilestoneDrawer.name || '未命名里程碑'}</h2>
                <div style={{ fontSize: 14, color: 'var(--ink3)', marginTop: 2 }}>
                  {activeMilestoneDrawer.date
                    ? `預計 ${formatMDW(activeMilestoneDrawer.date)} 達成`
                    : '尚未設定目標日期'}
                </div>
              </div>
              <span
                className={`pill ${
                  activeMilestoneDrawer.st === 'ok'
                    ? 'ok'
                    : activeMilestoneDrawer.st === 'fix'
                      ? 'fx'
                      : ''
                }`}
              >
                {activeMilestoneDrawer.st === 'ok'
                  ? '已驗收通過'
                  : activeMilestoneDrawer.st === 'fix'
                    ? '需修正'
                    : '待驗收'}
              </span>
            </div>

            {activeMilestoneDrawer.cr && (
              <div className="drs">
                <h3>驗收標準</h3>
                <p style={{ fontSize: 14, color: 'var(--ink2)' }}>
                  {activeMilestoneDrawer.cr}
                </p>
              </div>
            )}

            <div className="drs">
              <h3>相關主要任務</h3>
              {snapshot.tasks
                .filter((t) => t.milestone_id === activeMilestoneDrawer.id)
                .map((t) => {
                  const done = t.progress_status === 'done';
                  return (
                    <div key={t.id} className="rel">
                      <span className={`ic ${done ? 'ok' : ''}`}>
                        {done && <IconTick />}
                      </span>
                      <span style={{ flex: 1 }}>
                        {t.title}
                        <span
                          style={{
                            fontSize: 13,
                            color: 'var(--ink3)',
                            marginLeft: 8,
                          }}
                        >
                          {formatTaskAssignees(t, taskAssignees, assigneeMap)}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="link"
                        style={{ padding: 0, fontSize: 13 }}
                        onClick={() => {
                          setMilestoneDrawerId(null);
                          setOpenTaskId(t.id);
                        }}
                      >
                        {STATUS_LABELS[t.progress_status]} ›
                      </button>
                    </div>
                  );
                })}
            </div>

            {activeMilestoneDrawer.records.length > 0 && (
              <div className="drs">
                <h3>驗收紀錄</h3>
                {activeMilestoneDrawer.records.map((r, i) => (
                  <div key={i} style={{ padding: '6px 0' }}>
                    <div style={{ display: 'flex', gap: 10, fontSize: 14 }}>
                      <span style={{ color: 'var(--ink3)' }}>{r.when}</span>
                      <strong
                        style={{
                          color: r.result === '通過' ? 'var(--ok)' : 'var(--warn)',
                        }}
                      >
                        {r.result}
                      </strong>
                    </div>
                    <div style={{ fontSize: 14, marginTop: 2 }}>
                      {r.note || '（未填寫說明）'}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {isPm && activeMilestoneDrawer.st !== 'ok' && (
              <div className="drs">
                <h3>PM 驗收確認（由你決定是否達成）</h3>
                <div className="choice">
                  <button
                    type="button"
                    className="ps"
                    aria-pressed={msChoice === 'pass'}
                    onClick={() => setMsChoice('pass')}
                  >
                    驗收通過
                  </button>
                  <button
                    type="button"
                    className="fx"
                    aria-pressed={msChoice === 'fix'}
                    onClick={() => setMsChoice('fix')}
                  >
                    需修正
                  </button>
                </div>
                <label className="lbl" htmlFor="ms-acc-note">
                  決策紀錄（選填）
                </label>
                <textarea
                  id="ms-acc-note"
                  className="fi"
                  value={msNote}
                  onChange={(e) => setMsNote(e.target.value)}
                  placeholder="目前達成程度或需修正事項"
                />
                <button
                  type="button"
                  className="deliver"
                  style={{ marginTop: 14, maxWidth: 'none' }}
                  disabled={!msChoice || saveState === 'saving'}
                  onClick={() =>
                    void handleSaveMilestoneAcceptance(activeMilestoneDrawer)
                  }
                >
                  儲存驗收紀錄
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ===== 確認正式交付彈窗 ===== */}
      {pendingDeliveryTask && (() => {
        const dSubs = snapshot.subtasks.filter(
          (s) => s.task_id === pendingDeliveryTask.id
        );
        const dUnfinished = dSubs.filter((s) => !s.completed);
        const dDoneCount = dSubs.length - dUnfinished.length;
        const dAssignees = getTaskAssigneeIds(pendingDeliveryTask, taskAssignees)
          .map((id) => assigneeById.get(id))
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        const dSaving =
          saveState === 'saving' || Boolean(togglingTaskIds[pendingDeliveryTask.id]);

        return (
          <div className="modal-ov" data-testid="deliver-confirm-modal">
            <button
              type="button"
              className="modal-bg"
              aria-label="關閉交付確認視窗"
              onClick={() => setPendingDeliveryTaskId(null)}
            />
            <section
              className="modal-card deliver-modal-card"
              role="dialog"
              aria-modal="true"
              aria-label="確認正式交付"
            >
              <div className="modal-head">
                <div>
                  <h2>確認正式交付</h2>
                  <p className="modal-sub">
                    將任務標記為「已完成／已交付」，確認後會移入下方「已完成」區塊（必要時仍可撤回）。
                  </p>
                </div>
                <button
                  type="button"
                  className="ib"
                  aria-label="關閉"
                  onClick={() => setPendingDeliveryTaskId(null)}
                >
                  <IconX />
                </button>
              </div>

              <div className="deliver-modal-task">
                <div className="deliver-modal-task-title">
                  {pendingDeliveryTask.title}
                </div>
                <div className="deliver-modal-task-meta">
                  <span>負責人：</span>
                  {dAssignees.length === 0 ? (
                    <span>未分配</span>
                  ) : (
                    <span className="blocked-owner-chips">
                      {dAssignees.map((m) => (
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
                        </span>
                      ))}
                    </span>
                  )}
                </div>
              </div>

              {dUnfinished.length > 0 ? (
                <div
                  className="deliver-warn-box"
                  data-testid="deliver-incomplete-warning"
                >
                  <div className="deliver-warn-title">
                    尚有 {dUnfinished.length} 項子任務未完成（已完成 {dDoneCount}/
                    {dSubs.length}）
                  </div>
                  <ul className="deliver-warn-list">
                    {dUnfinished.slice(0, 5).map((s) => (
                      <li key={s.id}>{s.title}</li>
                    ))}
                    {dUnfinished.length > 5 && (
                      <li>…以及其他 {dUnfinished.length - 5} 項子任務</li>
                    )}
                  </ul>
                  <p className="deliver-warn-note">
                    提醒：子任務尚未全部勾選完成。若負責人已確認交付成果完備，仍可直接點擊「確認正式交付」。
                  </p>
                </div>
              ) : (
                <p className="deliver-ok-note">
                  {dSubs.length > 0
                    ? `此任務的 ${dSubs.length} 項子任務皆已完成，確認後即可正式交付。`
                    : '確認這項任務已完成並正式交付嗎？'}
                </p>
              )}

              <div className="modal-foot">
                <button
                  type="button"
                  className="btn"
                  data-testid="deliver-cancel-btn"
                  onClick={() => setPendingDeliveryTaskId(null)}
                >
                  先不要，返回
                </button>
                <button
                  type="button"
                  className="btn dark"
                  data-testid="deliver-confirm-btn"
                  disabled={dSaving}
                  onClick={() => void handleConfirmDeliverTask(pendingDeliveryTask)}
                >
                  {dSaving ? '處理中...' : '確認正式交付'}
                </button>
              </div>
            </section>
          </div>
        );
      })()}

      {/* ===== Delay 急救助手 / 排程順延確認彈窗 ===== */}
      {(pendingCascade || rescueTask) && (
        <CascadeRescheduleModal
          impact={pendingCascade?.impact ?? null}
          rescueContext={
            !pendingCascade && rescueTask
              ? {
                  task: rescueTask,
                  tasks: snapshot.tasks,
                  dependencies,
                  milestones: validMilestones,
                  projectDeadline: project.deadline,
                  projectDeadlineLabel: project.deadline_label || 'Deadline',
                  assigneeMap,
                  taskAssignees,
                }
              : null
          }
          saving={saveState === 'saving'}
          onConfirm={(selected, overrideDue) =>
            void handleConfirmHomeCascade(selected, overrideDue)
          }
          onOnlyTrigger={(overrideDue) =>
            void handleHomeCascadeOnlyTrigger(overrideDue)
          }
          onCancel={() => {
            setPendingCascade(null);
            setRescueTask(null);
          }}
        />
      )}
    </div>
  );
}
