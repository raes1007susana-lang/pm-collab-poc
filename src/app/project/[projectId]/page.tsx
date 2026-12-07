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

interface ProjectSnapshot {
  ok: boolean;
  serverTime: string;
  actor: ActorInfo;
  project: ProjectInfo;
  tasks: TaskRow[];
  subtasks: SubtaskRow[];
  members?: MemberRow[];
  invitations?: InvitationRow[];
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

  // Member management state (PM only)
  const [newMemberName, setNewMemberName] = useState('');
  const [generatedLinks, setGeneratedLinks] = useState<
    Array<{ invitationId: string; memberName: string; inviteUrl: string; expiresAt: string }>
  >([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Task inline edit draft state
  const [titleDrafts, setTitleDrafts] = useState<Record<string, string>>({});
  const accessDeniedRef = useRef(false);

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
      setSnapshot(data);
      setLastSyncedAt(new Date().toLocaleTimeString('zh-TW', { hour12: false }));
      setTitleDrafts((prev) => {
        const next = { ...prev };
        for (const t of data.tasks) {
          if (!(t.id in next)) {
            next[t.id] = t.title;
          }
        }
        return next;
      });
    } catch {
      setFeedback('網路暫時異常，將於下一次輪詢重試。');
    }
  }, [projectId]);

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
      setFeedback('網路錯誤，請稍後重試。');
    }
  }

  async function handleSaveTaskTitle(task: TaskRow) {
    const nextTitle = (titleDrafts[task.id] ?? '').trim();
    if (!nextTitle) return;
    setSaveState('saving');
    setFeedback('');
    try {
      const res = await fetch(`/api/projects/${projectId}/tasks/${task.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          field: 'title',
          expectedVersion: task.title_version,
          value: nextTitle,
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
        setSaveState('error');
        setFeedback('任務名稱發生版本衝突（409），輸入已保留，請檢視最新值後重試。');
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
      setFeedback('任務名稱已儲存。');
      await fetchSnapshot();
    } catch {
      setSaveState('error');
      setFeedback('網路錯誤，輸入已保留。');
    }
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
        <div className="card">
          <h1>無法存取此專案（HTTP {accessDenied.status}）</h1>
          <p>
            <span className="badge err">存取已拒絕／已停止自動同步</span>
          </p>
          <p>{accessDenied.message}</p>
          <p className="muted">
            若您是專案成員，表示您的邀請連結已過期或已被 PM 撤銷；若您是 PM，請確認已登入擁有此專案的 Google 帳號。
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

  return (
    <main>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h1>{snapshot.project.name}</h1>
            <p className="muted" style={{ margin: 0 }}>
              Project ID: <code>{snapshot.project.id}</code>
            </p>
          </div>
          {snapshot.actor.role === 'pm' && (
            <Link href="/">← 返回 PM 專案列表</Link>
          )}
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <span className="badge ok">
            身分：{snapshot.actor.role === 'pm' ? 'PM（Owner）' : '專案成員'}｜
            {snapshot.actor.displayName}
          </span>
          {snapshot.actor.email && (
            <span className="muted">{snapshot.actor.email}</span>
          )}
          <span className="muted">自動同步（每 3 秒）最後更新：{lastSyncedAt}</span>
          {saveState === 'saving' && <span className="badge warn">儲存中...</span>}
          {saveState === 'saved' && <span className="badge ok">已儲存</span>}
          {saveState === 'error' && <span className="badge err">儲存失敗</span>}
        </div>
        {feedback && <p className="muted" style={{ marginBottom: 0 }}>{feedback}</p>}
      </div>

      <div className="card">
        <h2>測試任務與子任務</h2>
        {snapshot.tasks.map((task) => {
          const taskSubtasks = snapshot.subtasks.filter(
            (st) => st.task_id === task.id
          );
          return (
            <div
              key={task.id}
              style={{
                borderTop: '1px solid #e5e7eb',
                paddingTop: 12,
                marginTop: 12,
              }}
            >
              <div className="row">
                <input
                  style={{ minWidth: 260 }}
                  value={titleDrafts[task.id] ?? task.title}
                  onChange={(e) =>
                    setTitleDrafts((prev) => ({
                      ...prev,
                      [task.id]: e.target.value,
                    }))
                  }
                />
                <button
                  type="button"
                  onClick={() => void handleSaveTaskTitle(task)}
                  disabled={saveState === 'saving'}
                >
                  更新名稱 (v{task.title_version})
                </button>
                <span className="muted">
                  期限：{task.due_date ?? '未設定'} (v{task.due_date_version})
                </span>
              </div>

              <div style={{ marginTop: 10 }}>
                {taskSubtasks.map((st) => (
                  <label
                    key={st.id}
                    className="row"
                    style={{ marginBottom: 6, cursor: 'pointer' }}
                  >
                    <input
                      type="checkbox"
                      checked={st.completed}
                      onChange={() => void handleToggleSubtask(st)}
                    />
                    <span>
                      {st.title}{' '}
                      <span className="muted">(v{st.completed_version})</span>
                    </span>
                  </label>
                ))}
              </div>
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
              value={newMemberName}
              onChange={(e) => setNewMemberName(e.target.value)}
              placeholder="輸入成員名稱（例如：成員 A）"
            />
            <button type="submit" disabled={saveState === 'saving'}>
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
                  <strong>{memberMap.get(inv.member_id) ?? inv.member_id}</strong>{' '}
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
