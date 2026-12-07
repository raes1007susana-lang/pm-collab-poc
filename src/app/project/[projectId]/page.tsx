'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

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

interface TaskRow {
  id: string;
  project_id: string;
  title: string;
  title_version: number;
  due_date: string | null;
  due_date_version: number;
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
  tasks: TaskRow[];
  subtasks: SubtaskRow[];
  members?: MemberRow[];
  invitations?: InvitationRow[];
  activeDrafts?: PlanDraftRow[];
}

interface FieldConflict {
  taskId: string;
  field: 'title' | 'due_date';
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

  // Field-level edit state & dirty tracking so 3s polling never clobbers unsent edits
  const [titleDrafts, setTitleDrafts] = useState<Record<string, string>>({});
  const [dueDateDrafts, setDueDateDrafts] = useState<Record<string, string>>({});
  const [titleBaselines, setTitleBaselines] = useState<Record<string, number>>({});
  const [dueDateBaselines, setDueDateBaselines] = useState<Record<string, number>>({});
  const dirtyTitleRef = useRef<Record<string, boolean>>({});
  const dirtyDueDateRef = useRef<Record<string, boolean>>({});

  // Same-field conflict state (P08)
  const [conflict, setConflict] = useState<FieldConflict | null>(null);

  // Idempotent new-subtask state (P09)
  const [pendingSubtasks, setPendingSubtasks] = useState<
    Record<string, PendingSubtaskDraft>
  >({});

  // PM planning draft editor state (P12)
  const [planDraftDateInputs, setPlanDraftDateInputs] = useState<Record<string, string>>({});
  const [planDraftNoteInputs, setPlanDraftNoteInputs] = useState<Record<string, string>>({});
  const dirtyPlanDraftRef = useRef<Record<string, boolean>>({});

  // PM member & invitation state (P04, P11)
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
        if (!dirtyTitleRef.current[t.id]) {
          next[t.id] = t.title;
        }
      }
      return next;
    });

    setTitleBaselines((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyTitleRef.current[t.id]) {
          next[t.id] = t.title_version;
        }
      }
      return next;
    });

    setDueDateDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyDueDateRef.current[t.id]) {
          next[t.id] = t.due_date ?? '';
        }
      }
      return next;
    });

    setDueDateBaselines((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!dirtyDueDateRef.current[t.id]) {
          next[t.id] = t.due_date_version;
        }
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

  async function submitTaskFieldPatch(
    task: TaskRow,
    field: 'title' | 'due_date',
    valueToSend: string,
    expectedVersion: number
  ) {
    setSaveState('saving');
    setFeedback('');

    try {
      const payloadValue =
        field === 'due_date'
          ? valueToSend.trim() === ''
            ? null
            : valueToSend.trim()
          : valueToSend.trim();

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
        const data = (await res.json().catch(() => ({}))) as {
          current_task?: TaskRow;
        };
        setSaveState('error');
        if (data.current_task) {
          const latestValue =
            field === 'title'
              ? data.current_task.title
              : data.current_task.due_date ?? '';
          const latestVersion =
            field === 'title'
              ? data.current_task.title_version
              : data.current_task.due_date_version;

          setConflict({
            taskId: task.id,
            field,
            latestValue,
            latestVersion,
            pendingValue: valueToSend,
          });
          setFeedback(
            `偵測到「${field === 'title' ? '任務名稱' : '期限'}」欄位衝突（409）：資料庫已更新為 v${latestVersion}，您的輸入已保留，請選擇保留現況或基於最新版重新確認。`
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

      if (field === 'title') {
        dirtyTitleRef.current[task.id] = false;
      } else {
        dirtyDueDateRef.current[task.id] = false;
      }
      setConflict((prev) =>
        prev && prev.taskId === task.id && prev.field === field ? null : prev
      );
      setSaveState('saved');
      setFeedback(
        `${field === 'title' ? '任務名稱' : '期限'}已儲存（原子欄位更新）。`
      );
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路錯誤，未能確認儲存；您的輸入已保留，可重新送出。');
    }
  }

  async function handleSaveTaskTitle(task: TaskRow) {
    const nextTitle = (titleDrafts[task.id] ?? '').trim();
    if (!nextTitle) return;
    const expectedVersion = titleBaselines[task.id] ?? task.title_version;
    await submitTaskFieldPatch(task, 'title', nextTitle, expectedVersion);
  }

  async function handleSaveTaskDueDate(task: TaskRow) {
    const nextDate = (dueDateDrafts[task.id] ?? '').trim();
    const expectedVersion = dueDateBaselines[task.id] ?? task.due_date_version;
    await submitTaskFieldPatch(task, 'due_date', nextDate, expectedVersion);
  }

  function handleConflictKeepCurrent() {
    if (!conflict) return;
    if (conflict.field === 'title') {
      dirtyTitleRef.current[conflict.taskId] = false;
      setTitleDrafts((prev) => ({
        ...prev,
        [conflict.taskId]: conflict.latestValue,
      }));
      setTitleBaselines((prev) => ({
        ...prev,
        [conflict.taskId]: conflict.latestVersion,
      }));
    } else {
      dirtyDueDateRef.current[conflict.taskId] = false;
      setDueDateDrafts((prev) => ({
        ...prev,
        [conflict.taskId]: conflict.latestValue,
      }));
      setDueDateBaselines((prev) => ({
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
        setFeedback('子任務狀態版本衝突（409），已重新同步最新狀態。');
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
          `新增子任務失敗（${res.status}）：${err.error ?? res.statusText}。輸入已保留，可安全重試。`
        );
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        idempotentReplay?: boolean;
      };

      // Only clear input and rotate clientRequestId AFTER server confirmation
      setPendingSubtasks((prev) => ({
        ...prev,
        [taskId]: { title: '', clientRequestId: makeUuid(), failed: false },
      }));
      setSaveState('saved');
      setFeedback(
        data.idempotentReplay
          ? '重試已確認（伺服端冪等回傳既有子任務，未重複建立）。'
          : '已新增子任務並保存於 Supabase。'
      );
      await fetchSnapshot();
    } catch {
      // Network failure or lost response: preserve input AND exact same clientRequestId!
      setSaveState('error');
      setPendingSubtasks((prev) => ({
        ...prev,
        [taskId]: { title, clientRequestId, failed: true },
      }));
      setFeedback(
        '網路中斷或回應遺失，未能確認儲存；輸入內容與請求 ID 已保留，請點「重試新增」。'
      );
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
      setFeedback('規劃草稿已儲存（尚未發布，正式任務期限不受影響）。');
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
          `草稿發布衝突（409：${data.status}）：正式期限已變更為 ${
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
      setFeedback(
        'PM 已確認發布草稿期限（僅原子更新期限，成員期間修改的任務名稱與子任務皆已保留）。'
      );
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
      setFeedback(`新增成員失敗（${res.status}）：${err.error ?? res.statusText}`);
      return;
    }

    setNewMemberName('');
    setSaveState('saved');
    setFeedback(`已新增成員「${name}」。`);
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
      setFeedback(`產生邀請連結失敗（${res.status}）：${err.error ?? res.statusText}`);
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
    setFeedback(`已為「${member.display_name}」產生專屬邀請連結（7 天有效，請私下分享）。`);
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
      `已撤銷該邀請連結，並同步失效 ${data.revoked_sessions ?? 0} 個既有成員工作階段。`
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
            若您是專案成員，表示您的邀請連結已過期或已被 PM 撤銷；若您是 PM，請確認已登入擁有此專案的帳號。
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
          <h1>載入專案中...</h1>
          <p className="muted">正在向伺服端驗證身分與讀取專案資料。</p>
        </div>
      </main>
    );
  }

  const memberMap = new Map(
    (snapshot.members ?? []).map((m) => [m.id, m.display_name])
  );
  const nonPmMembers = (snapshot.members ?? []).filter((m) => m.role === 'member');
  const draftByTask = new Map(
    (snapshot.activeDrafts ?? []).map((d) => [d.task_id, d])
  );

  return (
    <main>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h1 data-testid="project-name">{snapshot.project.name}</h1>
            <p className="muted" style={{ margin: 0 }}>
              Project ID: <code>{snapshot.project.id}</code>
            </p>
          </div>
          {snapshot.actor.role === 'pm' && (
            <Link href="/">← 返回 PM 專案列表</Link>
          )}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <span className="badge ok" data-testid="actor-badge">
            身分：{snapshot.actor.role === 'pm' ? 'PM（Owner）' : '專案成員'}｜
            {snapshot.actor.displayName}
          </span>
          {snapshot.actor.email && (
            <span className="muted">{snapshot.actor.email}</span>
          )}
          <span className="muted" data-testid="sync-timestamp">
            自動同步（每 3 秒）最後更新：{lastSyncedAt}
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
        {feedback && (
          <p className="muted" data-testid="feedback-message" style={{ marginBottom: 0 }}>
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
          <h2>
            同欄位衝突提醒：{conflict.field === 'title' ? '任務名稱' : '期限'}
          </h2>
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

      <div className="card">
        <h2>測試任務與子任務（欄位級獨立保存）</h2>
        {snapshot.tasks.map((task) => {
          const taskSubtasks = snapshot.subtasks.filter(
            (st) => st.task_id === task.id
          );
          const pendingSub = pendingSubtasks[task.id];
          const activeDraft = draftByTask.get(task.id);

          return (
            <div
              key={task.id}
              data-testid={`task-card-${task.id}`}
              style={{
                borderTop: '1px solid #e5e7eb',
                paddingTop: 12,
                marginTop: 12,
              }}
            >
              <div className="row" style={{ marginBottom: 8 }}>
                <label className="muted">名稱：</label>
                <input
                  data-testid="task-title-input"
                  style={{ minWidth: 260 }}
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
                  data-testid="task-title-save"
                  onClick={() => void handleSaveTaskTitle(task)}
                  disabled={saveState === 'saving'}
                >
                  更新名稱 (v{titleBaselines[task.id] ?? task.title_version})
                </button>
                <span className="muted" data-testid="task-title-committed">
                  目前正式值：{task.title} (v{task.title_version})
                </span>
              </div>

              <div className="row" style={{ marginBottom: 12 }}>
                <label className="muted">期限：</label>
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
                  onClick={() => void handleSaveTaskDueDate(task)}
                  disabled={saveState === 'saving'}
                >
                  更新期限 (v{dueDateBaselines[task.id] ?? task.due_date_version})
                </button>
                <span className="muted" data-testid="task-duedate-committed">
                  目前正式期限：{task.due_date ?? '未設定'} (v{task.due_date_version})
                </span>
              </div>

              <div style={{ marginTop: 10 }}>
                <div className="muted" style={{ marginBottom: 6 }}>
                  子任務（共 {taskSubtasks.length} 項，勾選立即自動儲存）：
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
                    <span data-testid="subtask-title">
                      {st.title}{' '}
                      <span className="muted">(v{st.completed_version})</span>
                    </span>
                  </label>
                ))}

                <form
                  onSubmit={(e) => void handleAddSubtask(e, task.id)}
                  className="row"
                  style={{ marginTop: 10 }}
                >
                  <input
                    data-testid="new-subtask-input"
                    style={{ minWidth: 240 }}
                    value={pendingSub?.title ?? ''}
                    onChange={(e) =>
                      handlePendingSubtaskInput(task.id, e.target.value)
                    }
                    placeholder="新增子任務名稱"
                  />
                  <button
                    type="submit"
                    data-testid="add-subtask-btn"
                    disabled={saveState === 'saving'}
                  >
                    {pendingSub?.failed ? '重試新增子任務' : '新增子任務'}
                  </button>
                </form>
              </div>

              {snapshot.actor.role === 'pm' && (
                <div
                  data-testid="pm-draft-panel"
                  style={{
                    marginTop: 14,
                    padding: 12,
                    borderRadius: 6,
                    background: '#f8fafc',
                    border: '1px solid #cbd5e1',
                  }}
                >
                  <strong style={{ display: 'block', marginBottom: 6 }}>
                    PM 專用：規劃草稿（確認發布前不影響正式任務期限）
                  </strong>
                  <div className="muted" style={{ marginBottom: 8 }}>
                    {activeDraft
                      ? `草稿狀態：草稿中（draft_version=v${activeDraft.draft_version}，基線 due_date_version=v${activeDraft.base_due_date_version}，草稿期限=${activeDraft.draft_due_date ?? '未設定'}）`
                      : `尚未建立進行中草稿（將以目前正式期限 v${task.due_date_version} 為基線）`}
                  </div>
                  <div className="row" style={{ marginBottom: 8 }}>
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
                      style={{ minWidth: 220 }}
                      value={planDraftNoteInputs[task.id] ?? ''}
                      onChange={(e) => {
                        dirtyPlanDraftRef.current[task.id] = true;
                        setPlanDraftNoteInputs((prev) => ({
                          ...prev,
                          [task.id]: e.target.value,
                        }));
                      }}
                      placeholder="規劃備註（選填）"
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
                      儲存草稿（不改正式任務）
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
              )}
            </div>
          );
        })}
      </div>

      {snapshot.actor.role === 'pm' && (
        <div className="card">
          <h2>PM 專用：成員設定與專屬邀請連結（Fragment #token）</h2>
          <p className="muted">
            每個連結預設 7 天有效、有效期間可重複開啟；撤銷後立即失效所有對應成員工作階段。請私下分享，切勿貼入公開紀錄。
          </p>

          <form onSubmit={handleAddMember} className="row" style={{ marginBottom: 14 }}>
            <input
              data-testid="new-member-input"
              value={newMemberName}
              onChange={(e) => setNewMemberName(e.target.value)}
              placeholder="輸入成員名稱（例如：成員 A）"
            />
            <button
              type="submit"
              data-testid="add-member-btn"
              disabled={saveState === 'saving'}
            >
              新增成員
            </button>
          </form>

          {nonPmMembers.length === 0 ? (
            <p className="muted">尚未新增一般成員，請先新增成員 A 與成員 B。</p>
          ) : (
            <div style={{ marginBottom: 16 }}>
              {nonPmMembers.map((member) => (
                <div
                  key={member.id}
                  className="row"
                  style={{
                    justifyContent: 'space-between',
                    borderTop: '1px solid #e5e7eb',
                    padding: '8px 0',
                  }}
                >
                  <div>
                    <strong>{member.display_name}</strong>{' '}
                    <span className="muted">({member.id})</span>
                  </div>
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
              <h3 style={{ fontSize: '0.95rem', marginBottom: 8 }}>
                本次產生的專屬連結（僅顯示於本次畫面，請立即複製私下分享）
              </h3>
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

          <h3 style={{ fontSize: '0.95rem', marginBottom: 8 }}>
            已簽發的邀請紀錄（共 {(snapshot.invitations ?? []).length} 筆）
          </h3>
          {(snapshot.invitations ?? []).map((inv) => {
            const isRevoked = Boolean(inv.revoked_at);
            const mName = memberMap.get(inv.member_id) ?? inv.member_id;
            return (
              <div
                key={inv.id}
                className="row"
                style={{
                  justifyContent: 'space-between',
                  borderTop: '1px solid #e5e7eb',
                  padding: '8px 0',
                }}
              >
                <div>
                  <strong>{mName}</strong>{' '}
                  <span className={`badge ${isRevoked ? 'err' : 'ok'}`}>
                    {isRevoked ? '已撤銷' : '有效中'}
                  </span>
                  <div className="muted">
                    邀請 ID：{inv.id}｜到期：
                    {new Date(inv.expires_at).toLocaleString('zh-TW')}
                  </div>
                </div>
                {!isRevoked && (
                  <button
                    type="button"
                    className="secondary"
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
        </div>
      )}
    </main>
  );
}
