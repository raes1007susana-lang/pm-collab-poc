'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/browser';

interface PmUserInfo {
  id: string;
  email: string;
  displayName: string;
}

interface ProjectSummary {
  id: string;
  name: string;
  owner_user_id: string;
  created_at: string;
}

export default function HomePage() {
  const [loading, setLoading] = useState(true);
  const [pmUser, setPmUser] = useState<PmUserInfo | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [authError, setAuthError] = useState<string>('');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [signingIn, setSigningIn] = useState(false);
  const [creating, setCreating] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [projectName, setProjectName] = useState('');
  const [initialTaskTitle, setInitialTaskTitle] = useState('');
  const [initialDueDate, setInitialDueDate] = useState('');
  const [initialSubtaskTitle, setInitialSubtaskTitle] = useState('');

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const meRes = await fetch('/api/auth/me', { cache: 'no-store' });
      const meData = (await meRes.json()) as {
        authenticated: boolean;
        user: PmUserInfo | null;
      };
      setPmUser(meData.authenticated ? meData.user : null);

      if (meData.authenticated) {
        const projRes = await fetch('/api/projects', { cache: 'no-store' });
        if (projRes.ok) {
          const projData = (await projRes.json()) as {
            projects: ProjectSummary[];
          };
          setProjects(projData.projects);
        }
      } else {
        setProjects([]);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get('auth_error');
    if (err) {
      setAuthError(err);
    }
    void loadState();
  }, [loadState]);

  async function handleEmailLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setStatusMessage('');
    setSigningIn(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };

      if (!res.ok || !data.ok) {
        setAuthError(data.error || `登入失敗（${res.status}）`);
        return;
      }

      setPassword('');
      setStatusMessage('登入成功，請選擇專案或建立新專案開始派工。');
      await loadState();
    } catch {
      setAuthError('網路錯誤，無法連線登入 API。');
    } finally {
      setSigningIn(false);
    }
  }

  async function handleGoogleLogin() {
    setAuthError('');
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
        },
      });
      if (error) {
        setAuthError(error.message);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '無法啟動 Google 登入');
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setPmUser(null);
    setProjects([]);
    setStatusMessage('已登出。');
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    if (!projectName.trim()) return;
    setCreating(true);
    setStatusMessage('');
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: projectName.trim(),
          initialTaskTitle: initialTaskTitle.trim() || '專案啟動確認',
          initialDueDate: initialDueDate || undefined,
          initialSubtaskTitle: initialSubtaskTitle.trim() || '確認分工與成員連結',
        }),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusMessage(`建立失敗（${res.status}）：${err.error ?? res.statusText}`);
        return;
      }

      setProjectName('');
      setInitialTaskTitle('');
      setInitialDueDate('');
      setInitialSubtaskTitle('');
      setStatusMessage('已建立專案，請點選進入進行派工與發放組員連結。');
      await loadState();
    } finally {
      setCreating(false);
    }
  }

  return (
    <main>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h1>輕量化跨專業專案協作工具</h1>
            <p className="muted" style={{ margin: 0 }}>
              內部試用版｜PM 登入建立分工與期限，組員透過專屬連結免登入回報進度（限低敏感度專案，不含個資／臨床資料）
            </p>
          </div>
          <span className="badge info">內部試用版 v1</span>
        </div>

        {authError && (
          <p style={{ marginTop: 12 }}>
            <span className="badge err">登入錯誤：{authError}</span>
          </p>
        )}

        {loading ? (
          <p className="muted" style={{ marginTop: 14 }}>
            正在檢查登入狀態...
          </p>
        ) : !pmUser ? (
          <div style={{ marginTop: 16 }}>
            <h2>PM 登入入口</h2>
            <form onSubmit={handleEmailLogin} className="row" style={{ marginBottom: 12 }}>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="PM 帳號 Email"
                autoComplete="username"
                required
              />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="密碼"
                autoComplete="current-password"
                required
              />
              <button type="submit" disabled={signingIn}>
                {signingIn ? '登入中...' : '登入'}
              </button>
            </form>
            <div className="row">
              <button
                type="button"
                className="secondary"
                onClick={() => void handleGoogleLogin()}
                title="若尚未在 Supabase 啟用 Google OAuth，請使用上方 Email＋密碼登入"
              >
                Google 登入（待啟用）
              </button>
              <span className="muted">
                組員不需登入此頁，直接點擊 PM 提供的專屬邀請連結即可進入任務板。
              </span>
            </div>
          </div>
        ) : (
          <div
            className="row"
            style={{ justifyContent: 'space-between', marginTop: 14 }}
          >
            <div>
              <span className="badge ok">已登入 PM</span>{' '}
              <strong>{pmUser.displayName}</strong>{' '}
              <span className="muted">({pmUser.email})</span>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={() => void handleLogout()}
            >
              登出
            </button>
          </div>
        )}
        {statusMessage && (
          <p className="muted" style={{ marginBottom: 0 }}>
            {statusMessage}
          </p>
        )}
      </div>

      {pmUser && (
        <>
          <div className="card">
            <h2>建立新專案</h2>
            <form onSubmit={handleCreateProject}>
              <div className="row" style={{ marginBottom: 8 }}>
                <input
                  style={{ flex: '1 1 240px' }}
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="輸入專案名稱（例如：創投課程 MVP 試作）"
                  required
                />
                <input
                  style={{ flex: '1 1 240px' }}
                  value={initialTaskTitle}
                  onChange={(e) => setInitialTaskTitle(e.target.value)}
                  placeholder="第一項任務名稱（選填）"
                />
              </div>
              <div className="row">
                <input
                  type="date"
                  value={initialDueDate}
                  onChange={(e) => setInitialDueDate(e.target.value)}
                  aria-label="初始任務期限"
                />
                <input
                  style={{ flex: '1 1 240px' }}
                  value={initialSubtaskTitle}
                  onChange={(e) => setInitialSubtaskTitle(e.target.value)}
                  placeholder="初始子任務（選填）"
                />
                <button type="submit" disabled={creating}>
                  {creating ? '建立中...' : '建立專案'}
                </button>
              </div>
            </form>
          </div>

          <div className="card">
            <h2>我的專案列表（共 {projects.length} 個）</h2>
            {projects.length === 0 ? (
              <p className="muted">尚無專案，請在上方建立第一個專案開始派工。</p>
            ) : (
              projects.map((p) => (
                <div
                  key={p.id}
                  className="row"
                  style={{
                    justifyContent: 'space-between',
                    borderTop: '1px solid #e2e8f0',
                    padding: '12px 0',
                  }}
                >
                  <div>
                    <strong>{p.name}</strong>
                    <div className="muted">
                      建立於 {new Date(p.created_at).toLocaleString('zh-TW')}
                    </div>
                  </div>
                  <Link href={`/project/${p.id}`}>進入派工與任務板 →</Link>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </main>
  );
}
