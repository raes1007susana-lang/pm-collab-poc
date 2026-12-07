'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

type ProgressStatus = 'todo' | 'in_progress' | 'blocked' | 'done';

const PROGRESS_LABELS: Record<ProgressStatus, { label: string; badgeClass: string }> = {
  todo: { label: '待開始', badgeClass: 'neutral' },
  in_progress: { label: '進行中', badgeClass: 'info' },
  blocked: { label: '卡關中', badgeClass: 'warn' },
  done: { label: '已完成', badgeClass: 'ok' },
};

interface ActorInfo {
  role: 'pm' | 'member';
  displayName: string;
  email?: string;
  memberId?: string;
  projectId: string;
  expiresAt?: string;
}

interface ProjectInfo {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface AssigneeOption {
  id: string;
  display_name: string;
  role: 'pm' | 'member';
}

interface TaskRow {
  id: string;
  project_id: string;
  title: string;
  title_version: number;
  due_date: string | null;
  due_date_version: number;
  assignee_member_id: string | null;
  assignee_version: number;
  progress_status: ProgressStatus;
  progress_status_version: number;
  progress_note: string;
  progress_note_version: number;
  created_at?: string;
  updated_at: string;
}

interface SubtaskRow {
  id: string;
  task_id: string;
  project_id: string;
  title: string;
  completed: boolean;
  completed_version: number;
  updated_at: string;
}

interface MemberRow {
  id: string;
  project_id: string;
  display_name: string;
  role: 'pm' | 'member';
  created_at: string;
}

interface InvitationRow {
  id: string;
  project_id: string;
  member_id: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

interface PlanDraftRow {
  id: string;
  project_id: string;
  task_id: string;
  draft_due_date: string | null;
  draft_note: string;
  draft_version: number;
  base_due_date_version: number;
  status: 'draft' | 'published';
  published_at: string | null;
  updated_at: string;
}

interface ProjectSnapshot {
  ok: boolean;
  serverTime: string;
  actor: ActorInfo;
  project: ProjectInfo;
  assignees: AssigneeOption[];
  tasks: TaskRow[];
  subtasks: SubtaskRow[];
  members?: MemberRow[];
  invitations?: InvitationRow[];
  activeDrafts?: PlanDraftRow[];
}

type PatchableField =
  | 'title'
  | 'due_date'
  | 'assignee_member_id'
  | 'progress_status'
  | 'progress_note';

const FIELD_LABELS: Record<PatchableField, string> = {
  title: '任務名稱',
  due_date: '期限',
  assignee_member_id: '負責人',
  progress_status: '進度狀態',
  progress_note: '進度回報說明',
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

export default function ProjectWorkspacePage() {
  const params = useParams<{ projectId: string }>();
  const projectId = params.projectId;

  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [accessDenied, setAccessDenied] = useState<{
    status: number;
    message: string;
  } | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [feedback, setFeedback] = useState<string>('');
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');
  const [taskFilter, setTaskFilter] = useState<'all' | 'mine'>('all');

  // PM: Create new task with assignee + due date
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskAssigneeId, setNewTaskAssigneeId] = useState('');
  const [newTaskDueDate, setNewTaskDueDate] = useState('');
  const [newTaskSubtask, setNewTaskSubtask] = useState('');

  // Field-level draft values & baselines (each field tracks dirty independently!)
  const [titleDrafts, setTitleDrafts] = useState<Record<string, string>>({});
  const [dueDateDrafts, setDueDateDrafts] = useState<Record<string, string>>({});
  const [progressNoteDrafts, setProgressNoteDrafts] = useState<Record<string, string>>({});

  const [titleBaselines, setTitleBaselines] = useState<Record<string, number>>({});
  const [dueDateBaselines, setDueDateBaselines] = useState<Record<string, number>>({});
  const [progressNoteBaselines, setProgressNoteBaselines] = useState<Record<string, number>>({});

  const dirtyTitleRef = useRef<Record<string, boolean>>({});
  const dirtyDueDateRef = useRef<Record<string, boolean>>({});
  const dirtyProgressNoteRef = useRef<Record<string, boolean>>({});

  // Same-field conflict panel state
  const [conflict, setConflict] = useState<FieldConflict | null>(null);

  // Idempotent new-subtask state
  const [pendingSubtasks, setPendingSubtasks] = useState<
    Record<string, PendingSubtaskDraft>
  >({});

  // PM planning draft state
  const [planDraftDateInputs, setPlanDraftDateInputs] = useState<Record<string, string>>({});
  const [planDraftNoteInputs, setPlanDraftNoteInputs] = useState<Record<string, string>>({});
  const dirtyPlanDraftRef = useRef<Record<string, boolean>>({});

  // PM member & invite management state
  const [newMemberName, setNewMemberName] = useState('');
  const [generatedLinks, setGeneratedLinks] = useState<
    Array<{ invitationId: string; memberName: string; inviteUrl: string; expiresAt: string }>
  >([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const accessDeniedRef = useRef(false);

  const applySnapshot = useCallback((data: ProjectSnapshot) => {
    setSnapshot(data);
    setLastSyncedAt(new Date().toLocaleTimeString('zh-TW', { hour12: false }));

    setTitleDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyTitleRef.current[t.id]) next[t.id] = t.title;
      }
      return next;
    });
    setTitleBaselines((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyTitleRef.current[t.id]) next[t.id] = t.title_version;
      }
      return next;
    });

    setDueDateDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyDueDateRef.current[t.id]) next[t.id] = t.due_date ?? '';
      }
      return next;
    });
    setDueDateBaselines((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyDueDateRef.current[t.id]) next[t.id] = t.due_date_version;
      }
      return next;
    });

    setProgressNoteDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyProgressNoteRef.current[t.id]) next[t.id] = t.progress_note ?? '';
      }
      return next;
    });
    setProgressNoteBaselines((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyProgressNoteRef.current[t.id]) next[t.id] = t.progress_note_version;
      }
      return next;
    });

    if (data.actor.role === 'pm') {
      const draftByTask = new Map(
        (data.activeDrafts ?? []).map((d) => [d.task_id, d])
      );
      setPlanDraftDateInputs((prev) => {
        const next = { ...prev };
        for (const t of data.tasks) {
          if (!dirtyPlanDraftRef.current[t.id]) {
            const d = draftByTask.get(t.id);
            next[t.id] = d?.draft_due_date ?? t.due_date ?? '';
          }
        }
        return next;
      });
      setPlanDraftNoteInputs((prev) => {
        const next = { ...prev };
        for (const t of data.tasks) {
          if (!dirtyPlanDraftRef.current[t.id]) {
            const d = draftByTask.get(t.id);
            next[t.id] = d?.draft_note ?? '';
          }
        }
        return next;
      });
    }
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
        setFeedback(`同步讀取失敗（${res.status}）：${err.error ?? res.statusText}`);
        return;
      }

      const data = (await res.json()) as ProjectSnapshot;
      applySnapshot(data);
    } catch {
      setFeedback('網路暫時異常，將於下一次輪詢重試。');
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

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !accessDeniedRef.current) {
        void fetchSnapshot();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [fetchSnapshot]);

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    const title = newTaskTitle.trim();
    if (!title) return;
    setSaveState('saving');
    setFeedback('');

    try {
      const res = await fetch(`/api/projects/${projectId}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          assigneeMemberId: newTaskAssigneeId || null,
          dueDate: newTaskDueDate || null,
          initialSubtaskTitle: newTaskSubtask.trim() || undefined,
        }),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setFeedback(`建立任務失敗（${res.status}）：${err.error ?? res.statusText}`);
        return;
      }

      setNewTaskTitle('');
      setNewTaskAssigneeId('');
      setNewTaskDueDate('');
      setNewTaskSubtask('');
      setSaveState('saved');
      setFeedback(`已建立並指派任務「${title}」。`);
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路錯誤，未能確認建立任務。');
    }
  }

  async function submitTaskFieldPatch(
    task: TaskRow,
    field: PatchableField,
    valueToSend: string,
    expectedVersion: number
  ) {
    setSaveState('saving');
    setFeedback('');

    try {
      let payloadValue: string | null = valueToSend;
      if (field === 'due_date' || field === 'assignee_member_id') {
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
          setFeedback(err.error || '僅 PM 可修改負責人或期限。');
          return;
        }
        accessDeniedRef.current = true;
        setAccessDenied({
          status: res.status,
          message: err.error || '權限已失效或邀請已被撤銷，寫入遭後端拒絕。',
        });
        return;
      }

      if (res.status === 409) {
        const data = (await res.json().catch(() => ({}))) as {
          current_task?: TaskRow;
        };
        setSaveState('error');
        if (data.current_task) {
          const ct = data.current_task;
          let latestValue = '';
          let latestVersion = 1;
          if (field === 'title') {
            latestValue = ct.title;
            latestVersion = ct.title_version;
          } else if (field === 'due_date') {
            latestValue = ct.due_date ?? '';
            latestVersion = ct.due_date_version;
          } else if (field === 'assignee_member_id') {
            latestValue = ct.assignee_member_id ?? '';
            latestVersion = ct.assignee_version;
          } else if (field === 'progress_status') {
            latestValue = ct.progress_status;
            latestVersion = ct.progress_status_version;
          } else {
            latestValue = ct.progress_note ?? '';
            latestVersion = ct.progress_note_version;
          }

          setConflict({
            taskId: task.id,
            field,
            latestValue,
            latestVersion,
            pendingValue: valueToSend,
          });
          setFeedback(
            `偵測到「${FIELD_LABELS[field]}」欄位衝突（409）：資料庫已更新為 v${latestVersion}，您的輸入已保留，請選擇保留現況或基於最新版重新確認。`
          );
        } else {
          setFeedback('偵測到版本衝突（409），您的輸入已保留。');
        }
        return;
      }

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setFeedback(`儲存失敗（${res.status}）：${err.error ?? res.statusText}`);
        return;
      }

      if (field === 'title') dirtyTitleRef.current[task.id] = false;
      if (field === 'due_date') dirtyDueDateRef.current[task.id] = false;
      if (field === 'progress_note') dirtyProgressNoteRef.current[task.id] = false;

      setConflict((prev) =>
        prev && prev.taskId === task.id && prev.field === field ? null : prev
      );
      setSaveState('saved');
      setFeedback(`「${FIELD_LABELS[field]}」已儲存。`);
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路錯誤，未能確認儲存；您的輸入已保留，可重新送出。');
    }
  }

  function handleConflictKeepCurrent() {
    if (!conflict) return;
    if (conflict.field === 'title') {
      dirtyTitleRef.current[conflict.taskId] = false;
      setTitleDrafts((prev) => ({ ...prev, [conflict.taskId]: conflict.latestValue }));
      setTitleBaselines((prev) => ({ ...prev, [conflict.taskId]: conflict.latestVersion }));
    } else if (conflict.field === 'due_date') {
      dirtyDueDateRef.current[conflict.taskId] = false;
      setDueDateDrafts((prev) => ({ ...prev, [conflict.taskId]: conflict.latestValue }));
      setDueDateBaselines((prev) => ({ ...prev, [conflict.taskId]: conflict.latestVersion }));
    } else if (conflict.field === 'progress_note') {
      dirtyProgressNoteRef.current[conflict.taskId] = false;
      setProgressNoteDrafts((prev) => ({ ...prev, [conflict.taskId]: conflict.latestValue }));
      setProgressNoteBaselines((prev) => ({
        ...prev,
        [conflict.taskId]: conflict.latestVersion,
      }));
    }
    setConflict(null);
    setSaveState('idle');
    setFeedback('已保留資料庫最新版本。');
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

  async function handleToggleSubtask(subtask: SubtaskRow) {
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
          message: err.error || '權限已失效或邀請已被撤銷，寫入遭後端拒絕。',
        });
        setSaveState('error');
        return;
      }

      if (res.status === 409) {
        setSaveState('error');
        setFeedback('子任務勾選狀態衝突（409），已重新同步最新狀態。');
        await fetchSnapshot();
        return;
      }

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setFeedback(`儲存失敗（${res.status}）：${err.error ?? res.statusText}`);
        return;
      }

      setSaveState('saved');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路錯誤，未能確認勾選儲存，請重試。');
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
          message: err.error || '權限已失效或邀請已被撤銷，無法新增子任務。',
        });
        setSaveState('error');
        return;
      }

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setPendingSubtasks((prev) => ({
          ...prev,
          [taskId]: { title, clientRequestId, failed: true },
        }));
        setFeedback(
          `新增子任務失敗（${res.status}）：${err.error ?? res.statusText}。輸入已保留，可重試。`
        );
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        idempotentReplay?: boolean;
      };

      setPendingSubtasks((prev) => ({
        ...prev,
        [taskId]: { title: '', clientRequestId: makeUuid(), failed: false },
      }));
      setSaveState('saved');
      setFeedback(
        data.idempotentReplay
          ? '重試已確認（未重複建立子任務）。'
          : '已新增子任務。'
      );
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setPendingSubtasks((prev) => ({
        ...prev,
        [taskId]: { title, clientRequestId, failed: true },
      }));
      setFeedback('網路中斷或回應遺失，輸入已保留，請點「重試新增」。');
    }
  }

  async function handleSavePlanDraft(task: TaskRow, activeDraft: PlanDraftRow | undefined) {
    setSaveState('saving');
    setFeedback('');

    const draftDueDate = (planDraftDateInputs[task.id] ?? '').trim() || null;
    const draftNote = planDraftNoteInputs[task.id] ?? '';

    try {
      const res = await fetch(`/api/projects/${projectId}/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskId: task.id,
          draftDueDate,
          draftNote,
          baseDueDateVersion: activeDraft
            ? activeDraft.base_due_date_version
            : task.due_date_version,
          draftId: activeDraft?.id ?? null,
          expectedDraftVersion: activeDraft?.draft_version ?? null,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
        error?: string;
      };

      if (!res.ok) {
        setSaveState('error');
        setFeedback(
          `儲存草稿失敗（${res.status}）：${data.error ?? data.status ?? res.statusText}`
        );
        await fetchSnapshot();
        return;
      }

      dirtyPlanDraftRef.current[task.id] = false;
      setSaveState('saved');
      setFeedback('規劃草稿已儲存（尚未影響正式期限）。');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路錯誤，草稿未確認儲存。');
    }
  }

  async function handlePublishPlanDraft(task: TaskRow, activeDraft: PlanDraftRow) {
    setSaveState('saving');
    setFeedback('');

    try {
      const res = await fetch(`/api/projects/${projectId}/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draftId: activeDraft.id,
          expectedDraftVersion: activeDraft.draft_version,
          expectedDueDateVersion: activeDraft.base_due_date_version,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
        error?: string;
        current_task?: TaskRow;
      };

      if (res.status === 409) {
        setSaveState('error');
        setFeedback(
          `草稿發布衝突（409）：正式期限已更新為 ${
            data.current_task?.due_date ?? '未設定'
          } (v${data.current_task?.due_date_version ?? '?'})，未覆蓋正式資料。`
        );
        await fetchSnapshot();
        return;
      }

      if (!res.ok) {
        setSaveState('error');
        setFeedback(
          `發布草稿失敗（${res.status}）：${data.error ?? data.status ?? res.statusText}`
        );
        return;
      }

      dirtyPlanDraftRef.current[task.id] = false;
      setSaveState('saved');
      setFeedback('已確認發布草稿期限（組員的進度與子任務更新均完整保留）。');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路錯誤，未能確認發布草稿。');
    }
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    const name = newMemberName.trim();
    if (!name) return;
    setSaveState('saving');
    setFeedback('');

    const res = await fetch(`/api/projects/${projectId}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: name }),
    });

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setSaveState('error');
      setFeedback(`新增組員失敗（${res.status}）：${err.error ?? res.statusText}`);
      return;
    }

    setNewMemberName('');
    setSaveState('saved');
    setFeedback(`已新增組員「${name}」，現在可指派任務並產生專屬連結。`);
    await fetchSnapshot();
  }

  async function handleGenerateInvite(member: MemberRow) {
    setSaveState('saving');
    setFeedback('');

    const res = await fetch(`/api/projects/${projectId}/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: member.id }),
    });

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setSaveState('error');
      setFeedback(`產生連結失敗（${res.status}）：${err.error ?? res.statusText}`);
      return;
    }

    const data = (await res.json()) as {
      invitation: InvitationRow;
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
    setFeedback(`已為「${member.display_name}」產生專屬連結（7 天有效，請私下分享）。`);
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
      setFeedback(`撤銷失敗（${res.status}）：${err.error ?? res.statusText}`);
      return;
    }

    const data = (await res.json()) as { revoked_sessions?: number };
    setSaveState('saved');
    setFeedback(
      `已撤銷該專屬連結，並同步失效 ${data.revoked_sessions ?? 0} 個既有瀏覽器工作階段。`
    );
    await fetchSnapshot();
  }

  async function copyLink(id: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setFeedback('無法自動複製，請手動選取連結複製。');
    }
  }

  if (accessDenied) {
    return (
      <main>
        <div className="card" data-testid="access-denied-panel">
          <h1>無法存取此專案（HTTP {accessDenied.status}）</h1>
          <p>
            <span className="badge err">存取已拒絕／已停止自動同步</span>
          </p>
          <p>{accessDenied.message}</p>
          <p className="muted">
            若您是組員，表示您的專屬連結已過期或已被 PM 撤銷；若您是 PM，請確認已登入擁有此專案的帳號。
          </p>
          <Link href="/">返回首頁</Link>
        </div>
      </main>
    );
  }

  if (!snapshot) {
    return (
      <main>
        <div className="card">
          <h1>載入專案任務板...</h1>
          <p className="muted">正在驗證身分並從資料庫讀取最新分工與進度。</p>
        </div>
      </main>
    );
  }

  const isPm = snapshot.actor.role === 'pm';
  const myMemberId = snapshot.actor.memberId ?? null;
  const assigneeMap = new Map(
    snapshot.assignees.map((a) => [a.id, a.display_name])
  );
  const nonPmMembers = (snapshot.members ?? []).filter((m) => m.role === 'member');
  const draftByTask = new Map(
    (snapshot.activeDrafts ?? []).map((d) => [d.task_id, d])
  );

  const totalTasks = snapshot.tasks.length;
  const inProgressTasks = snapshot.tasks.filter(
    (t) => t.progress_status === 'in_progress'
  ).length;
  const blockedTasks = snapshot.tasks.filter(
    (t) => t.progress_status === 'blocked'
  ).length;
  const doneTasks = snapshot.tasks.filter(
    (t) => t.progress_status === 'done'
  ).length;
  const myTasksCount = myMemberId
    ? snapshot.tasks.filter((t) => t.assignee_member_id === myMemberId).length
    : 0;

  const visibleTasks =
    !isPm && taskFilter === 'mine' && myMemberId
      ? snapshot.tasks.filter((t) => t.assignee_member_id === myMemberId)
      : snapshot.tasks;

  return (
    <main>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h1 data-testid="project-name">{snapshot.project.name}</h1>
            <div className="row">
              <span className="badge ok" data-testid="actor-badge">
                身分：{isPm ? 'PM（專案負責）' : '組員'}｜{snapshot.actor.displayName}
              </span>
              {snapshot.actor.email && (
                <span className="muted">{snapshot.actor.email}</span>
              )}
              <span className="muted" data-testid="sync-timestamp">
                每 3 秒自動同步｜上次更新：{lastSyncedAt}
              </span>
              {saveState === 'saving' && (
                <span className="badge warn" data-testid="save-state">
                  儲存中...
                </span>
              )}
              {saveState === 'saved' && (
                <span className="badge ok" data-testid="save-state">
                  已儲存
                </span>
              )}
              {saveState === 'error' && (
                <span className="badge err" data-testid="save-state">
                  儲存失敗
                </span>
              )}
            </div>
          </div>
          {isPm && <Link href="/">← 返回專案列表</Link>}
        </div>

        <div className="stats-grid">
          <div className="stat-box">
            <div className="stat-value">{totalTasks}</div>
            <div className="stat-label">總任務數</div>
          </div>
          <div className="stat-box">
            <div className="stat-value">{inProgressTasks}</div>
            <div className="stat-label">進行中</div>
          </div>
          <div className="stat-box">
            <div className="stat-value">{blockedTasks}</div>
            <div className="stat-label">卡關中</div>
          </div>
          <div className="stat-box">
            <div className="stat-value">{doneTasks}</div>
            <div className="stat-label">已完成</div>
          </div>
          {!isPm && (
            <div className="stat-box">
              <div className="stat-value">{myTasksCount}</div>
              <div className="stat-label">指派給我的任務</div>
            </div>
          )}
        </div>

        {feedback && (
          <p
            className="muted"
            data-testid="feedback-message"
            style={{ marginTop: 12, marginBottom: 0 }}
          >
            {feedback}
          </p>
        )}
      </div>

      {conflict && (
        <div
          className="card"
          data-testid="conflict-panel"
          style={{ borderColor: '#dc2626', background: '#fef2f2' }}
        >
          <h2>同欄位衝突提醒：{FIELD_LABELS[conflict.field]}</h2>
          <p style={{ margin: '6px 0' }}>
            <strong>資料庫最新值（v{conflict.latestVersion}）：</strong>
            <code data-testid="conflict-latest-value">
              {conflict.latestValue || '（空白）'}
            </code>
          </p>
          <p style={{ margin: '6px 0 12px' }}>
            <strong>您的待提交值：</strong>
            <code data-testid="conflict-pending-value">
              {conflict.pendingValue || '（空白）'}
            </code>
          </p>
          <div className="row">
            <button
              type="button"
              className="secondary"
              data-testid="conflict-keep-current"
              onClick={handleConflictKeepCurrent}
            >
              保留現況（採用最新版）
            </button>
            <button
              type="button"
              data-testid="conflict-reconfirm"
              onClick={() => void handleConflictReconfirm()}
              disabled={saveState === 'saving'}
            >
              基於最新版重新確認修改
            </button>
          </div>
        </div>
      )}

      {isPm && (
        <div className="card" data-testid="pm-create-task-card">
          <h2>派工建立新任務</h2>
          <form onSubmit={handleCreateTask}>
            <div className="row" style={{ marginBottom: 8 }}>
              <input
                data-testid="new-task-title"
                style={{ flex: '2 1 240px' }}
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="輸入任務名稱（例如：整理臨床訪談重點）"
                required
              />
              <select
                data-testid="new-task-assignee"
                value={newTaskAssigneeId}
                onChange={(e) => setNewTaskAssigneeId(e.target.value)}
                aria-label="指定負責人"
              >
                <option value="">負責人：未指派</option>
                {snapshot.assignees.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.display_name}（{a.role === 'pm' ? 'PM' : '組員'}）
                  </option>
                ))}
              </select>
              <input
                type="date"
                data-testid="new-task-duedate"
                value={newTaskDueDate}
                onChange={(e) => setNewTaskDueDate(e.target.value)}
                aria-label="任務期限"
              />
            </div>
            <div className="row">
              <input
                data-testid="new-task-subtask"
                style={{ flex: '1 1 260px' }}
                value={newTaskSubtask}
                onChange={(e) => setNewTaskSubtask(e.target.value)}
                placeholder="初始子任務（選填，例如：完成初稿）"
              />
              <button
                type="submit"
                data-testid="create-task-btn"
                disabled={saveState === 'saving'}
              >
                指派並建立任務
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="card">
        <div
          className="row"
          style={{ justifyContent: 'space-between', marginBottom: 12 }}
        >
          <h2 style={{ margin: 0 }}>
            任務分工與進度清單（顯示 {visibleTasks.length} / {totalTasks} 筆）
          </h2>
          {!isPm && (
            <div className="pill-tabs">
              <button
                type="button"
                className={`secondary ${taskFilter === 'all' ? 'active' : ''}`}
                data-testid="filter-all-tasks"
                onClick={() => setTaskFilter('all')}
              >
                全部任務（{totalTasks}）
              </button>
              <button
                type="button"
                className={`secondary ${taskFilter === 'mine' ? 'active' : ''}`}
                data-testid="filter-my-tasks"
                onClick={() => setTaskFilter('mine')}
              >
                指派給我（{myTasksCount}）
              </button>
            </div>
          )}
        </div>

        {visibleTasks.length === 0 && (
          <p className="muted">目前沒有符合條件的任務。</p>
        )}

        {visibleTasks.map((task) => {
          const taskSubtasks = snapshot.subtasks.filter(
            (st) => st.task_id === task.id
          );
          const pendingSub = pendingSubtasks[task.id];
          const activeDraft = draftByTask.get(task.id);
          const assigneeName = task.assignee_member_id
            ? assigneeMap.get(task.assignee_member_id) ?? '未知成員'
            : '未指派';
          const isAssignedToMe =
            Boolean(myMemberId) && task.assignee_member_id === myMemberId;
          const progressMeta =
            PROGRESS_LABELS[task.progress_status] ?? PROGRESS_LABELS.todo;

          return (
            <div
              key={task.id}
              className={`task-card ${isAssignedToMe ? 'mine' : ''}`}
              data-testid={`task-card-${task.id}`}
            >
              {/* Header row: Task title + Assignee badge + Due Date + Progress badge */}
              <div
                className="row"
                style={{ justifyContent: 'space-between', marginBottom: 10 }}
              >
                <div className="row">
                  <strong
                    style={{ fontSize: '1.05rem' }}
                    data-testid="task-title-committed"
                  >
                    {task.title}
                  </strong>
                  {isAssignedToMe && (
                    <span className="badge info" data-testid="assigned-to-me-badge">
                      指派給我
                    </span>
                  )}
                  <span
                    className={`badge ${progressMeta.badgeClass}`}
                    data-testid="task-progress-badge"
                  >
                    {progressMeta.label}
                  </span>
                </div>
                <div className="row">
                  <span className="muted" data-testid="task-assignee-display">
                    負責人：<strong>{assigneeName}</strong>
                  </span>
                  <span className="muted" data-testid="task-duedate-committed">
                    期限：<strong>{task.due_date ?? '未設定'}</strong> (v{task.due_date_version})
                  </span>
                </div>
              </div>

              {/* PM-only planning row: Reassign owner + Update due date + Rename */}
              {isPm && (
                <div
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: 6,
                    padding: '10px 12px',
                    marginBottom: 10,
                  }}
                >
                  <div className="row" style={{ marginBottom: 8 }}>
                    <label className="muted">負責人：</label>
                    <select
                      data-testid="task-assignee-select"
                      value={task.assignee_member_id ?? ''}
                      onChange={(e) =>
                        void submitTaskFieldPatch(
                          task,
                          'assignee_member_id',
                          e.target.value,
                          task.assignee_version
                        )
                      }
                      disabled={saveState === 'saving'}
                    >
                      <option value="">未指派</option>
                      {snapshot.assignees.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.display_name}（{a.role === 'pm' ? 'PM' : '組員'}）
                        </option>
                      ))}
                    </select>

                    <label className="muted" style={{ marginLeft: 8 }}>
                      期限：
                    </label>
                    <input
                      type="date"
                      data-testid="task-duedate-input"
                      value={dueDateDrafts[task.id] ?? task.due_date ?? ''}
                      onChange={(e) => {
                        dirtyDueDateRef.current[task.id] = true;
                        setDueDateDrafts((prev) => ({
                          ...prev,
                          [task.id]: e.target.value,
                        }));
                      }}
                    />
                    <button
                      type="button"
                      data-testid="task-duedate-save"
                      onClick={() =>
                        void submitTaskFieldPatch(
                          task,
                          'due_date',
                          dueDateDrafts[task.id] ?? '',
                          dueDateBaselines[task.id] ?? task.due_date_version
                        )
                      }
                      disabled={saveState === 'saving'}
                    >
                      儲存期限 (v{dueDateBaselines[task.id] ?? task.due_date_version})
                    </button>
                  </div>

                  <div className="row">
                    <label className="muted">任務名稱：</label>
                    <input
                      data-testid="task-title-input"
                      style={{ flex: '1 1 240px' }}
                      value={titleDrafts[task.id] ?? task.title}
                      onChange={(e) => {
                        dirtyTitleRef.current[task.id] = true;
                        setTitleDrafts((prev) => ({
                          ...prev,
                          [task.id]: e.target.value,
                        }));
                      }}
                    />
                    <button
                      type="button"
                      className="secondary"
                      data-testid="task-title-save"
                      onClick={() =>
                        void submitTaskFieldPatch(
                          task,
                          'title',
                          titleDrafts[task.id] ?? '',
                          titleBaselines[task.id] ?? task.title_version
                        )
                      }
                      disabled={saveState === 'saving'}
                    >
                      更新名稱
                    </button>
                  </div>
                </div>
              )}

              {/* Shared Progress Reporting Section (Member & PM) */}
              <div
                style={{
                  borderTop: '1px solid #eef2f6',
                  paddingTop: 10,
                  marginBottom: 10,
                }}
              >
                <div className="row" style={{ marginBottom: 8 }}>
                  <label className="muted">進度狀態：</label>
                  <select
                    data-testid="task-progress-select"
                    value={task.progress_status}
                    onChange={(e) =>
                      void submitTaskFieldPatch(
                        task,
                        'progress_status',
                        e.target.value,
                        task.progress_status_version
                      )
                    }
                    disabled={saveState === 'saving'}
                  >
                    <option value="todo">待開始</option>
                    <option value="in_progress">進行中</option>
                    <option value="blocked">卡關中</option>
                    <option value="done">已完成</option>
                  </select>
                  <span className="muted" data-testid="task-progress-note-committed">
                    目前進度說明：{task.progress_note || '（尚無回報）'}
                  </span>
                </div>

                <div className="row">
                  <input
                    data-testid="task-progress-note-input"
                    style={{ flex: '1 1 280px' }}
                    value={progressNoteDrafts[task.id] ?? task.progress_note ?? ''}
                    onChange={(e) => {
                      dirtyProgressNoteRef.current[task.id] = true;
                      setProgressNoteDrafts((prev) => ({
                        ...prev,
                        [task.id]: e.target.value,
                      }));
                    }}
                    placeholder="輸入最新進度回報或卡關說明..."
                  />
                  <button
                    type="button"
                    data-testid="task-progress-note-save"
                    onClick={() =>
                      void submitTaskFieldPatch(
                        task,
                        'progress_note',
                        progressNoteDrafts[task.id] ?? '',
                        progressNoteBaselines[task.id] ?? task.progress_note_version
                      )
                    }
                    disabled={saveState === 'saving'}
                  >
                    更新進度說明
                  </button>
                </div>
              </div>

              {/* Subtasks Checklist */}
              <div style={{ borderTop: '1px solid #eef2f6', paddingTop: 10 }}>
                <div className="muted" style={{ marginBottom: 6 }}>
                  子任務清單（共 {taskSubtasks.length} 項，勾選立即自動儲存）：
                </div>
                {taskSubtasks.map((st) => (
                  <label
                    key={st.id}
                    className="row"
                    data-testid={`subtask-row-${st.id}`}
                    style={{ marginBottom: 6, cursor: 'pointer' }}
                  >
                    <input
                      type="checkbox"
                      data-testid={`subtask-checkbox-${st.id}`}
                      checked={st.completed}
                      onChange={() => void handleToggleSubtask(st)}
                    />
                    <span
                      data-testid="subtask-title"
                      style={{
                        textDecoration: st.completed ? 'line-through' : 'none',
                        color: st.completed ? '#64748b' : '#0f172a',
                      }}
                    >
                      {st.title}
                    </span>
                  </label>
                ))}

                <form
                  onSubmit={(e) => void handleAddSubtask(e, task.id)}
                  className="row"
                  style={{ marginTop: 8 }}
                >
                  <input
                    data-testid="new-subtask-input"
                    style={{ flex: '1 1 220px' }}
                    value={pendingSub?.title ?? ''}
                    onChange={(e) =>
                      handlePendingSubtaskInput(task.id, e.target.value)
                    }
                    placeholder="新增子任務..."
                  />
                  <button
                    type="submit"
                    className="secondary"
                    data-testid="add-subtask-btn"
                    disabled={saveState === 'saving'}
                  >
                    {pendingSub?.failed ? '重試新增子任務' : '新增子任務'}
                  </button>
                </form>
              </div>

              {/* Optional PM Planning Draft (collapsible) */}
              {isPm && (
                <details style={{ marginTop: 10 }}>
                  <summary>
                    PM 期限規劃草稿（確認發布前不影響正式期限）
                  </summary>
                  <div
                    data-testid="pm-draft-panel"
                    style={{
                      marginTop: 8,
                      padding: 10,
                      borderRadius: 6,
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                    }}
                  >
                    <div className="muted" style={{ marginBottom: 6 }}>
                      {activeDraft
                        ? `進行中草稿（v${activeDraft.draft_version}，基線期限 v${activeDraft.base_due_date_version}，草稿期限 ${activeDraft.draft_due_date ?? '未設定'}）`
                        : `尚未建立草稿（基線期限 v${task.due_date_version}）`}
                    </div>
                    <div className="row" style={{ marginBottom: 6 }}>
                      <input
                        type="date"
                        data-testid="draft-duedate-input"
                        value={planDraftDateInputs[task.id] ?? ''}
                        onChange={(e) => {
                          dirtyPlanDraftRef.current[task.id] = true;
                          setPlanDraftDateInputs((prev) => ({
                            ...prev,
                            [task.id]: e.target.value,
                          }));
                        }}
                      />
                      <input
                        data-testid="draft-note-input"
                        style={{ flex: '1 1 200px' }}
                        value={planDraftNoteInputs[task.id] ?? ''}
                        onChange={(e) => {
                          dirtyPlanDraftRef.current[task.id] = true;
                          setPlanDraftNoteInputs((prev) => ({
                            ...prev,
                            [task.id]: e.target.value,
                          }));
                        }}
                        placeholder="草稿備註（選填）"
                      />
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        className="secondary"
                        data-testid="save-draft-btn"
                        onClick={() => void handleSavePlanDraft(task, activeDraft)}
                        disabled={saveState === 'saving'}
                      >
                        儲存草稿
                      </button>
                      {activeDraft && (
                        <button
                          type="button"
                          data-testid="publish-draft-btn"
                          onClick={() => void handlePublishPlanDraft(task, activeDraft)}
                          disabled={saveState === 'saving'}
                        >
                          確認發布草稿期限
                        </button>
                      )}
                    </div>
                  </div>
                </details>
              )}
            </div>
          );
        })}
      </div>

      {isPm && (
        <div className="card" data-testid="pm-members-card">
          <h2>組員管理與專屬邀請連結</h2>
          <p className="muted">
            新增組員後即可在上方派工指定負責人，並產生該組員的專屬連結（點連結免登入直入任務板，7 天有效，可隨時撤銷）。
          </p>

          <form onSubmit={handleAddMember} className="row" style={{ marginBottom: 14 }}>
            <input
              data-testid="new-member-input"
              value={newMemberName}
              onChange={(e) => setNewMemberName(e.target.value)}
              placeholder="輸入組員姓名／角色（例如：組員 A - 設計）"
            />
            <button
              type="submit"
              data-testid="add-member-btn"
              disabled={saveState === 'saving'}
            >
              新增組員
            </button>
          </form>

          {nonPmMembers.length === 0 ? (
            <p className="muted">尚未新增組員，請先新增組員以便派工與發送專屬連結。</p>
          ) : (
            <div style={{ marginBottom: 16 }}>
              {nonPmMembers.map((member) => (
                <div
                  key={member.id}
                  className="row"
                  style={{
                    justifyContent: 'space-between',
                    borderTop: '1px solid #e2e8f0',
                    padding: '8px 0',
                  }}
                >
                  <strong>{member.display_name}</strong>
                  <button
                    type="button"
                    data-testid={`generate-invite-${member.display_name}`}
                    onClick={() => void handleGenerateInvite(member)}
                    disabled={saveState === 'saving'}
                  >
                    產生專屬連結
                  </button>
                </div>
              ))}
            </div>
          )}

          {generatedLinks.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <h3>本次產生的組員專屬連結（請複製後私下傳給對應組員）</h3>
              {generatedLinks.map((item) => (
                <div
                  key={item.invitationId}
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: 6,
                    padding: 10,
                    marginBottom: 8,
                  }}
                >
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>{item.memberName}</strong>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => void copyLink(item.invitationId, item.inviteUrl)}
                    >
                      {copiedId === item.invitationId ? '已複製' : '複製連結'}
                    </button>
                  </div>
                  <code
                    data-testid={`invite-url-${item.memberName}`}
                    style={{
                      display: 'block',
                      wordBreak: 'break-all',
                      fontSize: '0.8rem',
                      marginTop: 6,
                    }}
                  >
                    {item.inviteUrl}
                  </code>
                </div>
              ))}
            </div>
          )}

          {(snapshot.invitations ?? []).length > 0 && (
            <>
              <h3>已發放的專屬連結（共 {(snapshot.invitations ?? []).length} 筆）</h3>
              {(snapshot.invitations ?? []).map((inv) => {
                const isRevoked = Boolean(inv.revoked_at);
                const mName = assigneeMap.get(inv.member_id) ?? inv.member_id;
                return (
                  <div
                    key={inv.id}
                    className="row"
                    style={{
                      justifyContent: 'space-between',
                      borderTop: '1px solid #e2e8f0',
                      padding: '8px 0',
                    }}
                  >
                    <div>
                      <strong>{mName}</strong>{' '}
                      <span className={`badge ${isRevoked ? 'err' : 'ok'}`}>
                        {isRevoked ? '已撤銷' : '有效中'}
                      </span>
                      <div className="muted">
                        到期：{new Date(inv.expires_at).toLocaleString('zh-TW')}
                      </div>
                    </div>
                    {!isRevoked && (
                      <button
                        type="button"
                        className="danger"
                        data-testid={`revoke-invite-${inv.id}`}
                        onClick={() => void handleRevokeInvitation(inv.id)}
                        disabled={saveState === 'saving'}
                      >
                        撤銷連結
                      </button>
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </main>
  );
}
