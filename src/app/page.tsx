'use client';

import { useCallback, useEffect, useState } from 'react';

interface HealthResponse {
  ok: boolean;
  service: string;
  stage: string;
  envConfigured: {
    supabaseUrl: boolean;
    supabaseAnonKey: boolean;
    supabaseServiceRoleKey: boolean;
    appBaseUrl: boolean;
    stageBTestEntry: boolean;
  };
  timestamp: string;
}

interface ProjectRow {
  id: string;
  name: string;
  owner_user_id: string;
  created_at: string;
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
}

export default function StageBHomePage() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [secretInput, setSecretInput] = useState('');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [subtasks, setSubtasks] = useState<SubtaskRow[]>([]);

  const [newProjectName, setNewProjectName] = useState('虛構主測試專案');
  const [newTaskTitle, setNewTaskTitle] = useState('虛構任務：POC 持久化測試');
  const [newDueDate, setNewDueDate] = useState('2026-12-31');
  const [editTitleDrafts, setEditTitleDrafts] = useState<Record<string, string>>({});

  const loadHealthAndSession = useCallback(async () => {
    const [hRes, sRes] = await Promise.all([
      fetch('/api/health', { cache: 'no-store' }),
      fetch('/api/stage-b/session', { cache: 'no-store' }),
    ]);
    if (hRes.ok) {
      setHealth((await hRes.json()) as HealthResponse);
    }
    if (sRes.ok) {
      const sData = (await sRes.json()) as { authorized: boolean };
      setAuthorized(sData.authorized);
    }
  }, []);

  const loadProjects = useCallback(async () => {
    const res = await fetch('/api/stage-b/projects', { cache: 'no-store' });
    if (res.status === 401) {
      setAuthorized(false);
      return;
    }
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setStatusMessage(`讀取失敗：${err.error ?? res.statusText}`);
      return;
    }
    const data = (await res.json()) as {
      projects: ProjectRow[];
      tasks: TaskRow[];
      subtasks: SubtaskRow[];
    };
    setProjects(data.projects);
    setTasks(data.tasks);
    setSubtasks(data.subtasks);
    setEditTitleDrafts((prev) => {
      const next = { ...prev };
      for (const t of data.tasks) {
        if (!(t.id in next)) {
          next[t.id] = t.title;
        }
      }
      return next;
    });
  }, []);

  useEffect(() => {
    void loadHealthAndSession();
  }, [loadHealthAndSession]);

  useEffect(() => {
    if (authorized) {
      void loadProjects();
    }
  }, [authorized, loadProjects]);

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    setStatusMessage('');
    const res = await fetch('/api/stage-b/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: secretInput }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setStatusMessage(`解鎖失敗（${res.status}）：${err.error ?? 'Unauthorized'}`);
      return;
    }
    setSecretInput('');
    setAuthorized(true);
    setStatusMessage('已透過伺服端 HttpOnly Cookie 解鎖階段 B 受限測試入口。');
  }

  async function handleLock() {
    await fetch('/api/stage-b/session', { method: 'DELETE' });
    setAuthorized(false);
    setProjects([]);
    setTasks([]);
    setSubtasks([]);
    setStatusMessage('已登出階段 B 測試入口。');
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    setSaveState('saving');
    setStatusMessage('');
    try {
      const res = await fetch('/api/stage-b/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: newProjectName,
          taskTitle: newTaskTitle,
          dueDate: newDueDate,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setStatusMessage(`建立失敗：${err.error ?? res.statusText}`);
        return;
      }
      setSaveState('saved');
      setStatusMessage('已寫入 Supabase 並建立虛構測試專案／任務／子任務。');
      await loadProjects();
    } catch {
      setSaveState('error');
      setStatusMessage('網路錯誤，未能確認儲存。');
    }
  }

  async function handlePatchTaskTitle(task: TaskRow) {
    const nextTitle = (editTitleDrafts[task.id] ?? '').trim();
    if (!nextTitle) return;
    setSaveState('saving');
    setStatusMessage('');
    try {
      const res = await fetch(
        `/api/stage-b/projects/${task.project_id}/tasks/${task.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            field: 'title',
            expectedVersion: task.title_version,
            value: nextTitle,
          }),
        }
      );
      if (res.status === 409) {
        setSaveState('error');
        setStatusMessage('偵測到版本衝突（409），請先重新讀取最新資料。');
        await loadProjects();
        return;
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSaveState('error');
        setStatusMessage(`更新失敗：${err.error ?? res.statusText}`);
        return;
      }
      setSaveState('saved');
      setStatusMessage('任務名稱已原子更新並保存於 Supabase。');
      await loadProjects();
    } catch {
      setSaveState('error');
      setStatusMessage('網路錯誤，輸入已保留於欄位中。');
    }
  }

  return (
    <main>
      <div className="card">
        <h1>Technical POC｜階段 B 基礎資料與部署驗證</h1>
        <p className="muted">
          僅限虛構測試資料（不含真實臨床／病人／商業資料）。匿名存取資料 API 一律拒絕（401）。
        </p>
        <div className="row">
          <span className={`badge ${health?.ok ? 'ok' : 'warn'}`}>
            P01 Health: {health?.ok ? 'OK' : '檢查中'}
          </span>
          {saveState === 'saving' && <span className="badge warn">儲存中...</span>}
          {saveState === 'saved' && <span className="badge ok">已儲存</span>}
          {saveState === 'error' && <span className="badge err">儲存失敗</span>}
        </div>
        {health && (
          <pre>{JSON.stringify(health, null, 2)}</pre>
        )}
      </div>

      <div className="card">
        <h2>P02 受限測試入口（階段 C 將改為 PM Google OAuth）</h2>
        {!authorized ? (
          <form onSubmit={handleUnlock} className="row">
            <input
              type="password"
              value={secretInput}
              onChange={(e) => setSecretInput(e.target.value)}
              placeholder="輸入階段 B 測試密鑰"
              autoComplete="off"
            />
            <button type="submit">解鎖測試入口</button>
          </form>
        ) : (
          <div className="row">
            <span className="badge ok">已授權（HttpOnly Cookie）</span>
            <button type="button" className="secondary" onClick={() => void loadProjects()}>
              重新向 Supabase 讀取
            </button>
            <button type="button" className="secondary" onClick={() => void handleLock()}>
              鎖定／登出
            </button>
          </div>
        )}
        {statusMessage && <p className="muted">{statusMessage}</p>}
      </div>

      {authorized && (
        <>
          <div className="card">
            <h2>建立虛構測試專案與任務（寫入 Supabase）</h2>
            <form onSubmit={handleCreateProject} className="row">
              <input
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="虛構專案名稱"
              />
              <input
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="虛構任務名稱"
              />
              <input
                type="date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
              />
              <button type="submit" disabled={saveState === 'saving'}>
                建立測試資料
              </button>
            </form>
          </div>

          <div className="card">
            <h2>Supabase 已持久化資料（共 {projects.length} 個測試專案）</h2>
            {projects.length === 0 && (
              <p className="muted">尚無資料，請先建立一筆虛構測試專案。</p>
            )}
            {projects.map((project) => {
              const projectTasks = tasks.filter((t) => t.project_id === project.id);
              return (
                <div key={project.id} style={{ borderTop: '1px solid #e5e7eb', paddingTop: 12, marginTop: 12 }}>
                  <strong>{project.name}</strong>{' '}
                  <span className="muted">({project.id})</span>
                  {projectTasks.map((task) => {
                    const taskSubtasks = subtasks.filter((s) => s.task_id === task.id);
                    return (
                      <div key={task.id} style={{ marginTop: 8, paddingLeft: 12 }}>
                        <div className="row">
                          <input
                            value={editTitleDrafts[task.id] ?? task.title}
                            onChange={(e) =>
                              setEditTitleDrafts((prev) => ({
                                ...prev,
                                [task.id]: e.target.value,
                              }))
                            }
                          />
                          <button
                            type="button"
                            onClick={() => void handlePatchTaskTitle(task)}
                            disabled={saveState === 'saving'}
                          >
                            原子更新名稱 (v{task.title_version})
                          </button>
                          <span className="muted">
                            期限：{task.due_date ?? '未設定'} (v{task.due_date_version})
                          </span>
                        </div>
                        <ul className="muted">
                          {taskSubtasks.map((st) => (
                            <li key={st.id}>
                              [{st.completed ? 'x' : ' '}] {st.title} (v{st.completed_version})
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </>
      )}
    </main>
  );
}
