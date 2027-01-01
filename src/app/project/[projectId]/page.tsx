'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AssigneeWorkView } from '@/components/AssigneeWorkView';
import { CascadeRescheduleModal } from '@/components/CascadeRescheduleModal';
import { CuteLoadingScreen } from '@/components/CuteLoadingScreen';
import {
  IconChev,
  IconLeft,
  IconRight,
  IconTick,
  IconX,
} from '@/components/Icons';
import { ProjectClosurePanel } from '@/components/ProjectClosurePanel';
import {
  SplitProjectWorkspace,
  type SplitReceiptUndo,
  type SwitcherProjectItem,
} from '@/components/SplitProjectWorkspace';
import {
  TaskInspectorDrawer,
  type DrawerPart,
  type TaskSaveResult,
  type UnifiedTaskSavePayload,
} from '@/components/TaskInspectorDrawer';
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
  computeValidCompletionStats,
  formatShortMemberName,
  formatTaskAssignees,
  getMemberInitial,
  getTaskAssigneeIds,
  resolveMemberDisplayName,
  type DeliverableFormat,
  type MemberRecord,
  type MemberRoleType,
  type PlanMilestone,
  type ProgressStatus,
  type ProjectSnapshot,
  type SubtaskRecord,
  type TaskLifecycleState,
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
  const [deepLinkTaskId, setDeepLinkTaskId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('task');
  });
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('task');
    if (t) setDeepLinkTaskId(t);
  }, []);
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
  const [openDrawerMode, setOpenDrawerMode] = useState<'create' | 'edit' | null>(null);
  const [openDrawerPart, setOpenDrawerPart] = useState<DrawerPart>('');
  const [createDrawerContext, setCreateDrawerContext] = useState<{
    title?: string;
    milestoneId?: string;
    startDate?: string;
    dueDate?: string;
    assigneeIds?: string[];
    subtaskTitles?: string[];
  }>();
  const [memberDrawerOpen, setMemberDrawerOpen] = useState(false);
  const [milestoneOverviewOpen, setMilestoneOverviewOpen] = useState(false);
  const [milestoneDrawerId, setMilestoneDrawerId] = useState<string | null>(null);
  const [returnMilestoneDrawerId, setReturnMilestoneDrawerId] = useState<string | null>(null);
  const [closureOpen, setClosureOpen] = useState(false);
  const [closureError, setClosureError] = useState('');
  const [assigneeBoardOpen, setAssigneeBoardOpen] = useState(false);
  const [msChoice, setMsChoice] = useState<'pass' | 'fix' | null>(null);
  const [msNote, setMsNote] = useState('');
  const [switcherProjects, setSwitcherProjects] = useState<SwitcherProjectItem[]>([]);
  const [receiptUndo, setReceiptUndo] = useState<SplitReceiptUndo | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const memberDefaultAppliedRef = useRef(false);
  const deepLinkAppliedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!deepLinkTaskId || !snapshot || deepLinkAppliedRef.current === deepLinkTaskId) return;
    const target = snapshot.tasks.find((t) => t.id === deepLinkTaskId);
    if (!target) return;
    deepLinkAppliedRef.current = deepLinkTaskId;
    if (snapshot.actor.role === 'pm') {
      setOpenTaskId(target.id);
      setOpenDrawerPart('');
      setOpenDrawerMode('edit');
    }
  }, [deepLinkTaskId, snapshot]);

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
          setMilestoneOverviewOpen(false);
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

  useEffect(() => {
    if (!snapshot) return;
    let cancelled = false;
    if (snapshot.actor.role !== 'pm') {
      setSwitcherProjects([
        {
          id: snapshot.project.id,
          name: snapshot.project.name,
          deadline: snapshot.project.deadline,
          planned: snapshot.project.planned,
        },
      ]);
      return;
    }
    void fetch('/api/projects', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          projects?: SwitcherProjectItem[];
          joinedProjects?: SwitcherProjectItem[];
        };
        const merged = [...(data.projects ?? []), ...(data.joinedProjects ?? [])];
        if (!cancelled && merged.length > 0) {
          setSwitcherProjects(merged);
        }
      })
      .catch(() => {
        // fallback handled cleanly below
      });
    return () => {
      cancelled = true;
    };
  }, [snapshot?.actor.role, snapshot?.project.id, snapshot?.project.name, snapshot?.project.deadline, snapshot?.project.planned]);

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
          return false;
        }
        accessDeniedRef.current = true;
        setAccessDenied({
          status: res.status,
          message: err.error || '存取已失效或邀請已被撤銷。',
        });
        return false;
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
        return false;
      }

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setFeedback(err.error || '儲存失敗，請重試。');
        return false;
      }

      const okJson = (await res.json().catch(() => ({}))) as {
        task?: TaskRecord;
      };

      if (field === 'title') dirtyRef.current.title[task.id] = false;
      if (field === 'start_date') dirtyRef.current.start_date[task.id] = false;
      if (field === 'due_date') dirtyRef.current.due_date[task.id] = false;
      if (field === 'progress_note') dirtyRef.current.progress_note[task.id] = false;
      if (field === 'blocker') {
        dirtyRef.current.blocker[task.id] = false;
        setBlockerEditingId(null);
      }

      if (okJson.task) {
        const updated = okJson.task;
        baselinesRef.current[updated.id] = {
          title: updated.title_version,
          start_date: updated.start_date_version,
          due_date: updated.due_date_version,
          assignee_member_id: updated.assignee_version,
          progress_status: updated.progress_status_version,
          progress_note: updated.progress_note_version,
          blocker: updated.blocker_version,
        };
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                tasks: prev.tasks.map((t) => (t.id === updated.id ? updated : t)),
              }
            : prev
        );
      }

      setConflict((prev) =>
        prev && prev.taskId === task.id && prev.field === field ? null : prev
      );
      setSaveState('saved');
      setFeedback(`已儲存${FIELD_LABELS[field]}。`);
      await fetchSnapshot();
      return true;
    } catch {
      setSaveState('error');
      setFeedback('網路中斷，輸入已保留，可重新送出。');
      return false;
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
      const freshTask = snapshot.tasks.find((t) => t.id === task.id) ?? task;
      const ok = await submitTaskFieldPatch(
        freshTask,
        field,
        value,
        field === 'start_date' ? freshTask.start_date_version : freshTask.due_date_version
      );
      if (!ok) return;
      setPendingCascade(null);
      for (const item of selectedItems) {
        const target = snapshot.tasks.find((t) => t.id === item.taskId);
        if (!target) continue;
        await submitTaskFieldPatch(target, 'start_date', item.newStartDate, target.start_date_version);
        await submitTaskFieldPatch(target, 'due_date', item.newDueDate, target.due_date_version);
      }
      if (selectedItems.length > 0) {
        setFeedback(`已更新日期並同步順延 ${selectedItems.length} 項後續任務。`);
      }
      await fetchSnapshot();
      return;
    }

    if (rescueTask && overrideNewDueDate) {
      const targetTask =
        snapshot.tasks.find((t) => t.id === rescueTask.id) ?? rescueTask;
      dirtyRef.current.due_date[targetTask.id] = false;
      const okDue = await submitTaskFieldPatch(
        targetTask,
        'due_date',
        overrideNewDueDate,
        targetTask.due_date_version
      );
      if (!okDue) return;
      if (targetTask.start_date && targetTask.start_date > overrideNewDueDate) {
        await submitTaskFieldPatch(
          targetTask,
          'start_date',
          overrideNewDueDate,
          targetTask.start_date_version
        );
      }
      setRescueTask(null);
      for (const item of selectedItems) {
        const target = snapshot.tasks.find((t) => t.id === item.taskId);
        if (!target) continue;
        await submitTaskFieldPatch(target, 'start_date', item.newStartDate, target.start_date_version);
        await submitTaskFieldPatch(target, 'due_date', item.newDueDate, target.due_date_version);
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
    if (!snapshot) return;
    if (pendingCascade) {
      const { task, field, value } = pendingCascade;
      const freshTask = snapshot.tasks.find((t) => t.id === task.id) ?? task;
      const ok = await submitTaskFieldPatch(
        freshTask,
        field,
        value,
        field === 'start_date' ? freshTask.start_date_version : freshTask.due_date_version
      );
      if (ok) setPendingCascade(null);
      return;
    }
    if (rescueTask && overrideNewDueDate) {
      const targetTask =
        snapshot.tasks.find((t) => t.id === rescueTask.id) ?? rescueTask;
      dirtyRef.current.due_date[targetTask.id] = false;
      const okDue = await submitTaskFieldPatch(
        targetTask,
        'due_date',
        overrideNewDueDate,
        targetTask.due_date_version
      );
      if (!okDue) return;
      if (targetTask.start_date && targetTask.start_date > overrideNewDueDate) {
        await submitTaskFieldPatch(
          targetTask,
          'start_date',
          overrideNewDueDate,
          targetTask.start_date_version
        );
      }
      setRescueTask(null);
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
      setReceiptUndo({
        message: `已完成「${task.title}」並送出交付。`,
        taskId: task.id,
        prevStartDate: task.start_date,
        prevDueDate: task.due_date,
      });
    } finally {
      setTogglingTaskIds((prev) => ({ ...prev, [task.id]: false }));
    }
  }

  async function handleQuickSaveDates(
    task: TaskRecord,
    newStartDate: string | null,
    newDueDate: string
  ) {
    if (!snapshot) return;
    const prevDue = task.due_date;
    const nextStart =
      newStartDate && newStartDate <= newDueDate
        ? newStartDate
        : newStartDate
          ? newDueDate
          : task.start_date;

    const validMs = getValidMilestones(snapshot.project.plan_json?.milestones ?? []);
    const dependenciesMap = snapshot.project.plan_json?.dependencies ?? {};
    const taskAssigneesMap = snapshot.project.plan_json?.taskAssignees ?? {};
    const aMap = new Map(snapshot.assignees.map((a) => [a.id, a.display_name]));

    const impact = computeCascadeImpact({
      changedTaskId: task.id,
      newStartDate: nextStart ?? newDueDate,
      newDueDate,
      tasks: snapshot.tasks,
      dependencies: dependenciesMap,
      milestones: validMs,
      projectDeadline: snapshot.project.deadline,
      projectDeadlineLabel: snapshot.project.deadline_label || 'Deadline',
      assigneeMap: aMap,
      taskAssignees: taskAssigneesMap,
    });

    if (impact && impact.impactedTasks.length > 0) {
      setPendingCascade({
        task,
        field: 'due_date',
        value: newDueDate,
        impact,
      });
      return;
    }

    await submitTaskFieldPatch(task, 'due_date', newDueDate);
    setReceiptUndo({
      message: `${task.title} 已改到 ${formatMD(newDueDate)}。`,
      taskId: task.id,
      prevStartDate: task.start_date,
      prevDueDate: prevDue,
    });
  }

  async function handleUndoReceipt(undo: SplitReceiptUndo) {
    if (!snapshot) return;
    const target = snapshot.tasks.find((t) => t.id === undo.taskId);
    setReceiptUndo(null);
    if (!target) return;

    if (target.progress_status === 'done' && undo.prevDueDate === target.due_date) {
      await submitTaskFieldPatch(target, 'progress_status', 'in_progress');
      return;
    }
    if (undo.prevDueDate !== null) {
      await submitTaskFieldPatch(target, 'due_date', undo.prevDueDate);
    }
  }

  async function handleCreateInlineTask(payload: {
    title: string;
    dueDate: string | null;
    assigneeMemberId: string | null;
    milestoneId: string | null;
  }): Promise<boolean> {
    if (!snapshot) return false;
    setSaveState('saving');
    setFeedback('');
    try {
      const startDate =
        payload.dueDate && payload.dueDate >= todayIso() ? todayIso() : payload.dueDate;
      const res = await fetch(`/api/projects/${projectId}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: payload.title,
          dueDate: payload.dueDate,
          startDate,
          assigneeMemberId: payload.assigneeMemberId,
          milestoneId: payload.milestoneId,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setFeedback(err.error || '新增工作失敗');
        return false;
      }
      const data = (await res.json().catch(() => ({}))) as { task?: TaskRecord };
      if (data.task && payload.assigneeMemberId) {
        const nextTaskAssignees = {
          ...(snapshot.project.plan_json.taskAssignees ?? {}),
          [data.task.id]: [payload.assigneeMemberId],
        };
        await fetch(`/api/projects/${projectId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            planJson: {
              ...snapshot.project.plan_json,
              taskAssignees: nextTaskAssignees,
            },
          }),
        });
      }
      setSaveState('saved');
      setFeedback(`已新增工作「${payload.title}」。`);
      await fetchSnapshot();
      return true;
    } catch {
      setSaveState('error');
      setFeedback('新增工作失敗，請稍後再試。');
      return false;
    }
  }

  function openTaskDrawer(task: TaskRecord, part: DrawerPart = '', returnToMsId?: string) {
    setCreateDrawerContext(undefined);
    setReturnMilestoneDrawerId(returnToMsId ?? null);
    setOpenTaskId(task.id);
    setOpenDrawerPart(part);
    setOpenDrawerMode('edit');
  }

  function openCreateTaskDrawer(ctx?: {
    title?: string;
    milestoneId?: string;
    startDate?: string;
    dueDate?: string;
    assigneeIds?: string[];
    subtaskTitles?: string[];
  }) {
    setReturnMilestoneDrawerId(null);
    setOpenTaskId(null);
    setOpenDrawerPart('');
    setCreateDrawerContext(ctx);
    setOpenDrawerMode('create');
  }

  function closeTaskDrawer() {
    setOpenDrawerMode(null);
    setOpenTaskId(null);
    setCreateDrawerContext(undefined);
    if (deepLinkTaskId) {
      setDeepLinkTaskId(null);
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        if (url.searchParams.has('task')) {
          url.searchParams.delete('task');
          window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
        }
      }
    }
    if (returnMilestoneDrawerId) {
      const targetMs = returnMilestoneDrawerId;
      setReturnMilestoneDrawerId(null);
      setMilestoneDrawerId(targetMs);
    }
  }

  async function patchTaskFieldStrict(
    taskId: string,
    field: PatchableField,
    expectedVersion: number,
    value: string | null
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await fetch(`/api/projects/${projectId}/tasks/${taskId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field, expectedVersion, value }),
    });
    if (res.status === 401 || res.status === 403) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (err.code === 'forbidden_pm_only_field') {
        return { ok: false, error: err.error || '僅 PM 可修改此欄位。' };
      }
      accessDeniedRef.current = true;
      setAccessDenied({
        status: res.status,
        message: err.error || '存取已失效或邀請已被撤銷。',
      });
      return { ok: false, error: err.error || '權限不足' };
    }
    if (res.status === 409) {
      return { ok: false, error: '此任務剛被其他人更新，已保留你的輸入內容，請重新確認後再儲存。' };
    }
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: err.error || '儲存失敗，系統已保留你輸入的內容，請重試。' };
    }
    return { ok: true };
  }

  async function handleSaveUnifiedTaskDraft(
    payload: UnifiedTaskSavePayload
  ): Promise<TaskSaveResult> {
    if (!snapshot) return { ok: false, error: '專案資料尚未載入。' };
    setSaveState('saving');
    setFeedback('');

    try {
      if (openDrawerMode === 'create') {
        const res = await fetch(`/api/projects/${projectId}/tasks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: payload.title.trim(),
            startDate: payload.startDate,
            dueDate: payload.dueDate,
            assigneeMemberId: payload.assigneeIds[0] || null,
            milestoneId: payload.milestoneId,
          }),
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          setSaveState('error');
          return { ok: false, error: err.error || '建立任務失敗，已保留輸入內容。' };
        }
        const data = (await res.json().catch(() => ({}))) as { task?: TaskRecord };
        const created = data.task;
        if (!created) {
          setSaveState('error');
          return { ok: false, error: '建立任務回傳格式異常，請重試。' };
        }

        if (payload.progressStatus !== 'todo') {
          const stRes = await patchTaskFieldStrict(
            created.id,
            'progress_status',
            created.progress_status_version ?? 1,
            payload.progressStatus
          );
          if (!stRes.ok) {
            setSaveState('error');
            return stRes;
          }
        }

        if (payload.description.trim()) {
          await patchTaskFieldStrict(
            created.id,
            'progress_note',
            created.progress_note_version ?? 1,
            payload.description.trim()
          );
        }

        for (const subTitle of payload.initialSubtasks ?? []) {
          const clean = subTitle.trim();
          if (!clean) continue;
          await fetch(`/api/projects/${projectId}/tasks/${created.id}/subtasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: clean, clientRequestId: makeUuid() }),
          });
        }

        const curPlan = snapshot.project.plan_json;
        const nextTaskAssignees = {
          ...(curPlan.taskAssignees ?? {}),
          ...(payload.assigneeIds.length > 0 ? { [created.id]: payload.assigneeIds } : {}),
        };
        const createdState: TaskLifecycleState = {
          ...(payload.description.trim() ? { description: payload.description.trim() } : {}),
          format: payload.format,
          ...(payload.criteria.trim() ? { criteria: payload.criteria.trim() } : {}),
          history: [
            payload.saveAsDraftOnly || payload.assigneeIds.length === 0
              ? `建立草稿 · ${payload.title.trim()}`
              : `建立並指派 · ${payload.title.trim()}`,
          ],
        };
        const nextTaskStates: Record<string, TaskLifecycleState> = {
          ...(curPlan.taskStates ?? {}),
          [created.id]: createdState,
        };
        const nextNicknames = payload.memberNicknames ?? curPlan.memberNicknames ?? {};

        if (isPm) {
          const planRes = await fetch(`/api/projects/${projectId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              planJson: {
                ...curPlan,
                taskAssignees: nextTaskAssignees,
                taskStates: nextTaskStates,
                memberNicknames: nextNicknames,
              },
            }),
          });
          if (!planRes.ok) {
            setSaveState('error');
            return { ok: false, error: '儲存任務詳細資訊失敗，請重試。' };
          }
        }

        setSaveState('saved');
        setFeedback(
          payload.saveAsDraftOnly
            ? `已暫存草稿「${payload.title.trim()}」（尚未指派負責人）。`
            : `已建立任務「${payload.title.trim()}」。`
        );
        await fetchSnapshot();
        return { ok: true };
      }

      // Edit mode
      const target = snapshot.tasks.find((t) => t.id === openTaskId);
      if (!target) {
        setSaveState('error');
        return { ok: false, error: '找不到要編輯的任務。' };
      }

      if (isPm && payload.title.trim() !== target.title) {
        const r = await patchTaskFieldStrict(
          target.id,
          'title',
          baselinesRef.current[target.id]?.title ?? target.title_version,
          payload.title.trim()
        );
        if (!r.ok) {
          setSaveState('error');
          return r;
        }
      }

      if (payload.progressStatus !== target.progress_status) {
        const r = await patchTaskFieldStrict(
          target.id,
          'progress_status',
          baselinesRef.current[target.id]?.progress_status ?? target.progress_status_version,
          payload.progressStatus
        );
        if (!r.ok) {
          setSaveState('error');
          return r;
        }
      }

      if (isPm && (payload.startDate ?? null) !== (target.start_date ?? null)) {
        const r = await patchTaskFieldStrict(
          target.id,
          'start_date',
          baselinesRef.current[target.id]?.start_date ?? target.start_date_version,
          payload.startDate
        );
        if (!r.ok) {
          setSaveState('error');
          return r;
        }
      }

      const dueChanged = (payload.dueDate ?? null) !== (target.due_date ?? null);
      if (isPm && dueChanged) {
        const r = await patchTaskFieldStrict(
          target.id,
          'due_date',
          baselinesRef.current[target.id]?.due_date ?? target.due_date_version,
          payload.dueDate
        );
        if (!r.ok) {
          setSaveState('error');
          return r;
        }
      }

      const primaryId = payload.assigneeIds[0] ?? null;
      if (isPm && primaryId !== (target.assignee_member_id ?? null)) {
        const r = await patchTaskFieldStrict(
          target.id,
          'assignee_member_id',
          baselinesRef.current[target.id]?.assignee_member_id ?? target.assignee_version,
          primaryId
        );
        if (!r.ok) {
          setSaveState('error');
          return r;
        }
      }

      if (isPm && (payload.milestoneId ?? null) !== (target.milestone_id ?? null)) {
        const r = await patchTaskFieldStrict(
          target.id,
          'milestone_id',
          1,
          payload.milestoneId
        );
        if (!r.ok) {
          setSaveState('error');
          return r;
        }
      }

      const curPlan = snapshot.project.plan_json;
      const curState = curPlan.taskStates?.[target.id] ?? {};
      const prevDesc = curState.description ?? target.progress_note ?? '';
      if (!isPm && payload.description !== prevDesc) {
        const r = await patchTaskFieldStrict(
          target.id,
          'progress_note',
          baselinesRef.current[target.id]?.progress_note ?? target.progress_note_version,
          payload.description
        );
        if (!r.ok) {
          setSaveState('error');
          return r;
        }
      }

      const prevIds = getTaskAssigneeIds(target, curPlan.taskAssignees);
      const assigneesChanged = JSON.stringify(prevIds) !== JSON.stringify(payload.assigneeIds);
      const nicknamesChanged = Boolean(
        payload.memberNicknames &&
          JSON.stringify(payload.memberNicknames) !== JSON.stringify(curPlan.memberNicknames ?? {})
      );
      const descChanged = payload.description !== (curState.description ?? '');
      const formatChanged = payload.format !== (curState.format ?? '連結');
      const criteriaChanged = payload.criteria !== (curState.criteria ?? '');

      if (
        isPm &&
        (assigneesChanged || nicknamesChanged || descChanged || formatChanged || criteriaChanged)
      ) {
        const nextTaskAssignees = {
          ...(curPlan.taskAssignees ?? {}),
          [target.id]: payload.assigneeIds,
        };
        const nextTaskStates: Record<string, TaskLifecycleState> = {
          ...(curPlan.taskStates ?? {}),
          [target.id]: {
            ...curState,
            description: payload.description,
            format: payload.format,
            criteria: payload.criteria,
          },
        };
        const planRes = await fetch(`/api/projects/${projectId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            planJson: {
              ...curPlan,
              taskAssignees: nextTaskAssignees,
              taskStates: nextTaskStates,
              memberNicknames: payload.memberNicknames ?? curPlan.memberNicknames ?? {},
            },
          }),
        });
        if (!planRes.ok) {
          setSaveState('error');
          return { ok: false, error: '儲存失敗，已保留輸入內容，請重試。' };
        }
      }

      if (dueChanged && payload.dueDate) {
        setReceiptUndo({
          message: `已更新「${payload.title.trim()}」至 ${formatMD(payload.dueDate)}。`,
          taskId: target.id,
          prevStartDate: target.start_date,
          prevDueDate: target.due_date,
        });
      }

      setSaveState('saved');
      setFeedback(`已儲存「${payload.title.trim()}」的變更。`);
      await fetchSnapshot();
      return { ok: true };
    } catch {
      setSaveState('error');
      return { ok: false, error: '網路連線中斷，系統已保留你的輸入內容，請重試。' };
    }
  }

  async function handleCancelTask(
    task: TaskRecord,
    reason: string,
    linkedTaskIds: string[]
  ): Promise<TaskSaveResult> {
    if (!snapshot || !isPm) return { ok: false, error: '僅 PM 可取消任務。' };
    setSaveState('saving');
    try {
      const curPlan = snapshot.project.plan_json;
      const prevCur = curPlan.taskStates?.[task.id] ?? {};
      const nextStates: Record<string, TaskLifecycleState> = {
        ...(curPlan.taskStates ?? {}),
        [task.id]: {
          ...prevCur,
          cancelled: true,
          cancelReason: reason,
          trashed: false,
          history: [
            ...(prevCur.history ?? []),
            `已取消 · ${reason || '不再需要這項工作'}`,
          ].slice(-40),
        },
      };
      for (const linkedId of linkedTaskIds) {
        const lCur = curPlan.taskStates?.[linkedId] ?? {};
        nextStates[linkedId] = {
          ...lCur,
          cancelled: true,
          cancelReason: reason ? `連帶取消：${reason}` : '連帶取消',
          trashed: false,
          history: [
            ...(lCur.history ?? []),
            `連帶取消 · ${reason || '關聯任務取消'}`,
          ].slice(-40),
        };
      }
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...curPlan,
            taskStates: nextStates,
          },
        }),
      });
      if (!res.ok) {
        setSaveState('error');
        return { ok: false, error: '取消任務失敗，請重試。' };
      }
      const stats = computeValidCompletionStats(snapshot.tasks, nextStates);
      setSaveState('saved');
      setFeedback(
        `已取消「${task.title}」${linkedTaskIds.length > 0 ? `（含 ${linkedTaskIds.length} 項關聯任務）` : ''}；目前完成率計算為 ${stats.done} / ${stats.total}。`
      );
      await fetchSnapshot();
      return { ok: true };
    } catch {
      setSaveState('error');
      return { ok: false, error: '網路中斷，取消任務失敗。' };
    }
  }

  async function handleTrashTask(task: TaskRecord): Promise<TaskSaveResult> {
    if (!snapshot || !isPm) return { ok: false, error: '僅 PM 可將任務移至垃圾桶。' };
    setSaveState('saving');
    try {
      const curPlan = snapshot.project.plan_json;
      const cur = curPlan.taskStates?.[task.id] ?? {};
      const nextStates: Record<string, TaskLifecycleState> = {
        ...(curPlan.taskStates ?? {}),
        [task.id]: {
          ...cur,
          trashPreviousCancelled: Boolean(cur.cancelled),
          trashPreviousCancelReason: cur.cancelReason,
          trashPreviousStatus: task.progress_status,
          trashed: true,
          trashedAt: new Date().toISOString(),
          history: [...(cur.history ?? []), '移至垃圾桶'].slice(-40),
        },
      };
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...curPlan,
            taskStates: nextStates,
          },
        }),
      });
      if (!res.ok) {
        setSaveState('error');
        return { ok: false, error: '移至垃圾桶失敗，請重試。' };
      }
      setSaveState('saved');
      setFeedback(`已將「${task.title}」移至垃圾桶，可隨時於垃圾桶檢視還原。`);
      await fetchSnapshot();
      return { ok: true };
    } catch {
      setSaveState('error');
      return { ok: false, error: '網路中斷，移至垃圾桶失敗。' };
    }
  }

  async function handleRestoreTask(task: TaskRecord): Promise<void> {
    if (!snapshot || !isPm) return;
    setSaveState('saving');
    try {
      const curPlan = snapshot.project.plan_json;
      const cur = curPlan.taskStates?.[task.id] ?? {};
      const restoringFromTrash = Boolean(cur.trashed);
      // Restore to exact pre-trash state: if it was cancelled before trashing, keep it cancelled!
      const keepCancelled = restoringFromTrash ? Boolean(cur.trashPreviousCancelled) : false;
      const nextStates: Record<string, TaskLifecycleState> = {
        ...(curPlan.taskStates ?? {}),
        [task.id]: {
          ...cur,
          cancelled: keepCancelled,
          cancelReason: keepCancelled
            ? cur.trashPreviousCancelReason ?? cur.cancelReason
            : undefined,
          trashed: false,
          trashedAt: undefined,
          trashPreviousCancelled: undefined,
          trashPreviousCancelReason: undefined,
          history: [
            ...(cur.history ?? []),
            keepCancelled ? '從垃圾桶還原為已取消' : '恢復任務',
          ].slice(-40),
        },
      };
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...curPlan,
            taskStates: nextStates,
          },
        }),
      });
      if (!res.ok) {
        setSaveState('error');
        setFeedback('還原任務失敗，請重試。');
        return;
      }
      const stats = computeValidCompletionStats(snapshot.tasks, nextStates);
      setSaveState('saved');
      setFeedback(
        keepCancelled
          ? `已將「${task.title}」還原為原本的「已取消」狀態；目前完成率計算為 ${stats.done} / ${stats.total}。`
          : `已恢復「${task.title}」；目前完成率計算為 ${stats.done} / ${stats.total}。`
      );
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路中斷，還原任務失敗。');
    }
  }

  async function handleHandoffAction(
    task: TaskRecord,
    action: 'reply_blocker' | 'request_supplement' | 'accept_deliverable' | 'apply_trial_due' | 'reopen_task',
    payload?: { text?: string; dueDate?: string }
  ): Promise<TaskSaveResult> {
    if (!snapshot) return { ok: false, error: '專案資料尚未載入。' };
    setSaveState('saving');
    try {
      if (action === 'apply_trial_due' && payload?.dueDate) {
        const res = await patchTaskFieldStrict(
          task.id,
          'due_date',
          baselinesRef.current[task.id]?.due_date ?? task.due_date_version,
          payload.dueDate
        );
        if (!res.ok) {
          setSaveState('error');
          return res;
        }
        setSaveState('saved');
        setFeedback(`已單獨改期「${task.title}」至 ${formatMD(payload.dueDate)}（其他任務未更動）。`);
        await fetchSnapshot();
        return { ok: true };
      }

      if (action === 'reopen_task') {
        const res = await patchTaskFieldStrict(
          task.id,
          'progress_status',
          baselinesRef.current[task.id]?.progress_status ?? task.progress_status_version,
          'in_progress'
        );
        if (!res.ok) {
          setSaveState('error');
          return res;
        }
        setSaveState('saved');
        setFeedback(`已重新開啟「${task.title}」。`);
        await fetchSnapshot();
        return { ok: true };
      }

      const res = await fetch(`/api/projects/${projectId}/tasks/${task.id}/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          ...(action === 'reply_blocker' ? { reply: payload?.text } : {}),
          ...(action === 'request_supplement' ? { feedback: payload?.text } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setSaveState('error');
        return { ok: false, error: data.error || '操作失敗，請重試。' };
      }
      setSaveState('saved');
      setFeedback(
        action === 'accept_deliverable'
          ? `已確認「${task.title}」完成並計入專案進度。`
          : action === 'request_supplement'
            ? `已通知負責人補充「${task.title}」。`
            : `已回覆「${task.title}」的求助。`
      );
      await fetchSnapshot();
      return { ok: true };
    } catch {
      setSaveState('error');
      return { ok: false, error: '網路連線失敗，內容已保留，請重試。' };
    }
  }

  async function handleAssigneeWorkAction(
    task: TaskRecord,
    action: 'start_working' | 'deliver' | 'report_blocker' | 'unblock',
    payload?: {
      kind?: DeliverableFormat;
      value?: string;
      fileName?: string;
      fileSize?: number;
      note?: string;
      issue?: string;
      clientRequestId?: string;
    }
  ): Promise<{ ok: boolean; error?: string }> {
    setSaveState('saving');
    try {
      const res = await fetch(`/api/projects/${projectId}/tasks/${task.id}/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...(payload ?? {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setSaveState('error');
        return { ok: false, error: data.error || '送出失敗，已保留輸入內容，請重試。' };
      }
      setSaveState('saved');
      await fetchSnapshot();
      return { ok: true };
    } catch {
      setSaveState('error');
      return { ok: false, error: '網路連線失敗，已保留輸入內容，請重試。' };
    }
  }

  async function handleVerifyMilestoneForClosure(milestoneId: string) {
    if (!snapshot || !isPm) return;
    setClosureError('');
    setSaveState('saving');
    try {
      const curPlan = snapshot.project.plan_json;
      const nextMiles = curPlan.milestones.map((m) =>
        m.id === milestoneId ? { ...m, st: 'ok' as const } : m
      );
      const nextVerified = { ...(curPlan.verifiedMilestones ?? {}), [milestoneId]: true };
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...curPlan,
            milestones: nextMiles,
            verifiedMilestones: nextVerified,
          },
        }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setClosureError(d.error || '核對里程碑失敗，請重試。');
        setSaveState('error');
        return;
      }
      setSaveState('saved');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setClosureError('網路錯誤，無法核對里程碑。');
    }
  }

  async function handleConfirmCloseProject() {
    if (!snapshot || !isPm) return;
    setClosureError('');
    setSaveState('saving');
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...snapshot.project.plan_json,
            closed: true,
            closedAt: new Date().toISOString(),
          },
        }),
      });
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setSaveState('error');
        setClosureError(d.error || '尚有未完成或待驗收項目，無法結案。');
        return;
      }
      setSaveState('saved');
      setFeedback('專案已正式結案，完整成果與歷程已保留。');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setClosureError('網路錯誤，請稍後重試。');
    }
  }

  async function handleReopenProject() {
    if (!snapshot || !isPm) return;
    setClosureError('');
    setSaveState('saving');
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planJson: {
            ...snapshot.project.plan_json,
            closed: false,
          },
        }),
      });
      if (!res.ok) {
        setSaveState('error');
        setClosureError('重新開啟失敗，請重試。');
        return;
      }
      setSaveState('saved');
      setFeedback('已重新開啟專案。');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setClosureError('網路錯誤，請重試。');
    }
  }

  async function handleAddSubtaskDirect(taskId: string, title: string): Promise<boolean> {
    const clean = title.trim();
    if (!clean) return false;
    setSaveState('saving');
    try {
      const res = await fetch(`/api/projects/${projectId}/tasks/${taskId}/subtasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: clean, clientRequestId: makeUuid() }),
      });
      if (!res.ok) {
        setSaveState('error');
        return false;
      }
      setSaveState('saved');
      await fetchSnapshot();
      return true;
    } catch {
      setSaveState('error');
      return false;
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
      <CuteLoadingScreen
        title="正在開啟專案主頁..."
        subtitle="整理待辦優先序、里程碑與甘特圖中"
      />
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

  const switcherList: SwitcherProjectItem[] =
    switcherProjects.length > 0
      ? switcherProjects
      : [
          {
            id: project.id,
            name: project.name,
            deadline: project.deadline,
            planned: project.planned,
          },
        ];

  return (
    <div className="hm-split-shell" data-testid="project-home-page">
      {conflict && (
        <div className="split-top-alert">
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
        </div>
      )}

      {feedback && !conflict && (
        <div className="split-toast" data-testid="feedback-message">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} aria-label="關閉訊息">
            ×
          </button>
        </div>
      )}

      {!isPm && (
        <AssigneeWorkView
          snapshot={snapshot}
          today={today}
          initialTaskId={deepLinkTaskId}
          onAction={handleAssigneeWorkAction}
          boardBelowOpen={assigneeBoardOpen}
          onToggleBoardBelow={() => setAssigneeBoardOpen((o) => !o)}
        />
      )}

      {(isPm || assigneeBoardOpen) && (
        <SplitProjectWorkspace
          snapshot={snapshot}
          isPm={isPm}
          saveState={saveState}
          switcherProjects={switcherList}
          receiptUndo={receiptUndo}
          onDismissReceipt={() => setReceiptUndo(null)}
          onUndoReceipt={(undo) => void handleUndoReceipt(undo)}
          onInspectTask={(task, part) => openTaskDrawer(task, part ?? '')}
          onOpenCreateTaskDrawer={(ctx) => openCreateTaskDrawer(ctx)}
          onRestoreTask={(task) => void handleRestoreTask(task)}
          onOpenDelayRescue={(task) => setRescueTask(task)}
          onTriggerDeliver={(task) => setPendingDeliveryTaskId(task.id)}
          onReopenTask={(task) => void submitTaskFieldPatch(task, 'progress_status', 'todo')}
          onToggleSubtask={(st) => void handleToggleSubtask(st)}
          onToggleWbsNode={async (taskId, nodeId) => {
            if (!isPm || !snapshot) return;
            const toggleInTree = (nodes: import('@/lib/types').WbsNode[]): import('@/lib/types').WbsNode[] =>
              nodes.map((n) => {
                if (n.id === nodeId) return { ...n, done: !n.done };
                if (n.children && n.children.length > 0) return { ...n, children: toggleInTree(n.children) };
                return n;
              });
            const curMap = snapshot.project.plan_json?.wbsNodes ?? {};
            const nextMap = { ...curMap, [taskId]: toggleInTree(curMap[taskId] ?? []) };
            setSaveState('saving');
            const res = await fetch(`/api/projects/${projectId}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                planJson: {
                  ...snapshot.project.plan_json,
                  wbsNodes: nextMap,
                },
              }),
            });
            if (res.ok) {
              setSaveState('saved');
              await fetchSnapshot();
            } else {
              setSaveState('error');
            }
          }}
          onQuickSaveDates={(task, sDate, dDate) =>
            void handleQuickSaveDates(task, sDate, dDate)
          }
          onCreateInlineTask={handleCreateInlineTask}
          onQuickStatusMove={(task, nextStatus) =>
            void submitTaskFieldPatch(task, 'progress_status', nextStatus)
          }
          onOpenMemberDrawer={() => setMemberDrawerOpen(true)}
          onOpenMilestoneOverview={() => setMilestoneOverviewOpen(true)}
          onOpenClosurePanel={isPm ? () => setClosureOpen(true) : undefined}
        />
      )}

      {/* ===== 結案檢查與成果回看抽屜 ===== */}
      {closureOpen && (
        <ProjectClosurePanel
          snapshot={snapshot}
          isPm={isPm}
          saving={saveState === 'saving'}
          errorMsg={closureError}
          onClosePanel={() => setClosureOpen(false)}
          onInspectTask={(task) => openTaskDrawer(task, '')}
          onVerifyMilestone={handleVerifyMilestoneForClosure}
          onConfirmCloseProject={handleConfirmCloseProject}
          onReopenProject={handleReopenProject}
        />
      )}

      {/* ===== L3: 統一右側任務詳情抽屜（建立 / 編輯 / 負責人 / 排程 / 驗收 / 取消與刪除） ===== */}
      {(openDrawerMode === 'create' || Boolean(inspectedTask)) && (
        <TaskInspectorDrawer
          mode={openDrawerMode === 'create' ? 'create' : 'edit'}
          task={openDrawerMode === 'create' ? null : inspectedTask}
          taskIndex={
            openDrawerMode === 'create' || !inspectedTask
              ? snapshot.tasks.length
              : Math.max(0, snapshot.tasks.findIndex((t) => t.id === inspectedTask.id))
          }
          subtasks={
            openDrawerMode === 'create' || !inspectedTask
              ? []
              : snapshot.subtasks.filter((s) => s.task_id === inspectedTask.id)
          }
          assignees={snapshot.assignees}
          taskAssignees={taskAssignees}
          dependencies={dependencies}
          allTasks={snapshot.tasks}
          phases={phases}
          milestones={validMilestones}
          taskStates={snapshot.project.plan_json?.taskStates ?? {}}
          memberRoles={memberRoles}
          memberNicknames={snapshot.project.plan_json?.memberNicknames ?? {}}
          actorMemberId={snapshot.actor.memberId}
          isPm={isPm}
          projectClosed={Boolean(snapshot.project.plan_json?.closed)}
          projectDeadline={project.deadline}
          projectDeadlineLabel={project.deadline_label || '正式交付日'}
          today={today}
          initialPart={openDrawerPart}
          initialContext={createDrawerContext}
          onClose={closeTaskDrawer}
          onSaveTaskDraft={handleSaveUnifiedTaskDraft}
          onHandoffAction={isPm ? handleHandoffAction : undefined}
          onCancelTask={isPm ? handleCancelTask : undefined}
          onTrashTask={isPm ? handleTrashTask : undefined}
          onRestoreTask={
            isPm
              ? async (t) => {
                  await handleRestoreTask(t);
                  return { ok: true };
                }
              : undefined
          }
          onToggleSubtask={(st) => void handleToggleSubtask(st)}
          onAddSubtask={handleAddSubtaskDirect}
          onOpenDelayRescue={(task) => setRescueTask(task)}
          onSelectTask={(tid, part = '') => {
            const found = snapshot.tasks.find((t) => t.id === tid);
            if (found) openTaskDrawer(found, part);
          }}
        />
      )}

      {/* ===== PM 成員管理與協作分享抽屜（可摺疊資訊卡） ===== */}
      {isPm && memberDrawerOpen && (() => {
        const shareCode = snapshot.project.plan_json?.shareCode || '';
        const googleMembersEntries = Object.entries(
          snapshot.project.plan_json?.googleMembers ?? {}
        );
        const activeInviteCount = (snapshot.invitations ?? []).filter(
          (inv) => !inv.revoked_at && new Date(inv.expires_at).getTime() > Date.now()
        ).length;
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
              <p style={{ fontSize: 13.5, color: 'var(--ink3)', marginBottom: 14 }}>
                點選下方任一張資訊卡可展開或收合細節；Google 夥伴可用分享碼永久加入，外部窗口也可發限時免登入連結。
              </p>

              {/* 資訊卡 1：Google 帳號＋分享碼永久加入 */}
              <details className="member-fold-card" open>
                <summary className="member-fold-summary">
                  <div className="member-fold-title">
                    <strong>方式 1：Google 帳號加入</strong>
                    <span className="member-fold-sub">推薦 · 全隊共用同一組分享碼</span>
                  </div>
                  <span className="member-fold-meta">
                    {shareCode ? `代碼 ${shareCode}` : '未產生'} · 已綁定 {googleMembersEntries.length} 位
                  </span>
                </summary>
                <div className="member-fold-body">
                  <div className="share-code-box" data-testid="share-code-box">
                    <p className="share-code-desc">
                      把分享碼或加入連結傳給夥伴，對方用 Google 登入後即永久綁定專案、不會過期。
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
              </details>

              {/* 資訊卡 2：團隊成員與角色分類 */}
              <details className="member-fold-card" open>
                <summary className="member-fold-summary">
                  <div className="member-fold-title">
                    <strong>團隊成員與角色分類</strong>
                    <span className="member-fold-sub">區分執行與驗收</span>
                  </div>
                  <span className="member-fold-meta">共 {nonPmMembers.length} 位夥伴</span>
                </summary>
                <div className="member-fold-body">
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
                      ＋ 加入
                    </button>
                  </form>

                  {nonPmMembers.length > 0 && (
                    <div className="member-card-list">
                      {nonPmMembers.map((m) => {
                        const curRole = memberRoles[m.id] ?? 'doer';
                        return (
                          <div key={m.id} className="drawer-member-row">
                            <div className="drawer-member-info">
                              <strong>{m.display_name}</strong>
                              {m.specialty && (
                                <span className="drawer-member-spec">{m.specialty}</span>
                              )}
                            </div>
                            <div className="drawer-member-actions">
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
                              <button
                                type="button"
                                className="btn"
                                data-testid={`generate-invite-${m.display_name}`}
                                aria-label={`為 ${m.display_name} 產生免登入連結`}
                                title="僅給不用 Google 登入的外部窗口使用"
                                style={{ minHeight: 32, padding: '3px 11px', fontSize: 12.5 }}
                                onClick={() => void handleGenerateInvite(m)}
                                disabled={saveState === 'saving'}
                              >
                                免登入連結
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </details>

              {/* 資訊卡 3：方式二：免登入限時專屬連結（預設收合，減少視覺負擔） */}
              <details
                className="member-fold-card"
                open={generatedLinks.length > 0}
              >
                <summary className="member-fold-summary">
                  <div className="member-fold-title">
                    <strong>方式 2：免登入限時連結管理</strong>
                    <span className="member-fold-sub">不用 Google 的窗口專用</span>
                  </div>
                  <span className="member-fold-meta">
                    效期 {inviteTtlOption === 'deadline' ? '交付日' : `${inviteTtlOption} 天`} · {activeInviteCount} 筆有效
                  </span>
                </summary>
                <div className="member-fold-body">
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
                    <p style={{ fontSize: 13.5, color: 'var(--mute)', marginTop: 8 }}>
                      請先在上方「團隊成員與角色分類」加入組員，即可點擊「產生連結」。
                    </p>
                  )}

                  {generatedLinks.length > 0 && (
                    <div style={{ marginTop: 14 }}>
                      <h3 style={{ fontSize: 13.5, marginBottom: 8 }}>剛產生的專屬連結（請複製私下傳給組員）</h3>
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
                    <div style={{ marginTop: 14 }}>
                      <h3 style={{ fontSize: 13.5, marginBottom: 6 }}>已發放的限時連結紀錄</h3>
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
                </div>
              </details>
            </section>
          </div>
        );
      })()}

      {/* ===== 里程碑總覽與專案進度抽屜 ===== */}
      {milestoneOverviewOpen && !activeMilestoneDrawer && (
        <div className="ov" data-testid="milestone-overview-drawer">
          <button
            className="bg"
            type="button"
            aria-label="關閉里程碑總覽"
            onClick={() => setMilestoneOverviewOpen(false)}
          />
          <section className="dr" role="dialog" aria-modal="true" aria-label="里程碑與專案進度">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 8,
              }}
            >
              <h2>專案進度與里程碑驗收</h2>
              <button
                className="ib"
                type="button"
                aria-label="關閉"
                onClick={() => setMilestoneOverviewOpen(false)}
              >
                <IconX />
              </button>
            </div>

            {project.deadline && daysUntilDeadline !== null && (
              <div className="drs">
                <h3>{project.deadline_label || '正式交付日'}</h3>
                <p style={{ fontSize: 15, fontWeight: 600, margin: '4px 0' }}>
                  {formatYMDW(project.deadline)}（
                  {daysUntilDeadline < 0 && !projectCompleted
                    ? `專案已逾期 ${Math.abs(daysUntilDeadline)} 天`
                    : daysUntilDeadline === 0 && !projectCompleted
                      ? '今天到期'
                      : daysUntilDeadline >= 0
                        ? `距離截止還有 ${daysUntilDeadline} 天`
                        : `已於 ${Math.abs(daysUntilDeadline)} 天前完成`}
                  ）
                </p>
              </div>
            )}

            <div className="drs">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0 }}>本週主要目標</h3>
                {isPm && !weekEditing && (
                  <button
                    type="button"
                    className="link"
                    style={{ fontSize: 13 }}
                    onClick={() => {
                      setWeekGoalInput(project.weekly_goal || '');
                      setWeekNoteInput(project.weekly_note || '');
                      setWeekEditing(true);
                    }}
                  >
                    {project.weekly_goal ? '編輯' : '＋ 設定'}
                  </button>
                )}
              </div>
              {weekEditing ? (
                <form onSubmit={handleSaveWeeklyGoal} style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                  <input
                    className="fi sm"
                    value={weekGoalInput}
                    onChange={(e) => setWeekGoalInput(e.target.value)}
                    placeholder="輸入本週主要目標"
                  />
                  <input
                    className="fi sm"
                    value={weekNoteInput}
                    onChange={(e) => setWeekNoteInput(e.target.value)}
                    placeholder="補充說明（選填）"
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn dark" type="submit" disabled={saveState === 'saving'}>
                      儲存
                    </button>
                    <button className="btn" type="button" onClick={() => setWeekEditing(false)}>
                      取消
                    </button>
                  </div>
                </form>
              ) : (
                <p style={{ fontSize: 14, color: 'var(--ink2)', marginTop: 6 }}>
                  {project.weekly_goal || '尚未設定本週目標'}
                  {project.weekly_note ? `（${project.weekly_note}）` : ''}
                </p>
              )}
            </div>

            <div className="drs">
              <div className="msh">
                <b>里程碑驗收（{totalMiles ? `${acceptedMiles}／${totalMiles} 已驗收` : '尚無'}）</b>
                <span>{totalMiles ? `${pct}%` : '—'}</span>
              </div>
              <div className="pct" style={{ marginTop: 6, marginBottom: 12 }}>
                <span>
                  <i style={{ width: `${pct}%` }} />
                </span>
              </div>
              {phases.length === 0 && directMiles.length === 0 ? (
                <p style={{ fontSize: 14, color: 'var(--ink3)' }}>尚未設定階段與里程碑</p>
              ) : (
                <div className="lad">
                  {[
                    ...phases.map((ph) => ({
                      title: ph.name || '未命名階段',
                      list: sortedMilesOf(ph.id),
                    })),
                    ...(directMiles.length > 0
                      ? [{ title: phases.length > 0 ? '專案里程碑' : '', list: directMiles }]
                      : []),
                  ].map((grp, gIdx) => (
                    <div key={gIdx} style={{ marginBottom: 12 }}>
                      {grp.title && <div className="lph">{grp.title}</div>}
                      {grp.list.map((m) => {
                        const isNext = nextMilestone && nextMilestone.id === m.id;
                        const delta = m.date ? diffDays(today, m.date) : null;
                        const dateBadge = !m.date
                          ? '未排程'
                          : delta !== null && delta < 0
                            ? `${formatMD(m.date)}・已逾期 ${Math.abs(delta)} 天`
                            : delta === 0
                              ? `${formatMD(m.date)}・今天到期`
                              : `${formatMD(m.date)}・還有 ${delta} 天`;
                        const cls =
                          m.st === 'ok' ? 'ok' : m.st === 'fix' ? 'fx' : isNext ? 'nx' : '';
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className={`lms ${cls}`}
                            onClick={() => {
                              setMilestoneOverviewOpen(false);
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
                              <small>{dateBadge}</small>
                            ) : m.st !== 'ok' && m.date ? (
                              <small className="mu">{formatMD(m.date)}</small>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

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
                          const msId = activeMilestoneDrawer.id;
                          setMilestoneDrawerId(null);
                          openTaskDrawer(t, '', msId);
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
