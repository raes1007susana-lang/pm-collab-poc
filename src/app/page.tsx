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

  // Email + Password test login (Supabase Auth, NT$0 without GCP billing)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Create project form
  const [projectName, setProjectName] = useState('主測試專案（虛構）');
  const [initialTaskTitle, setInitialTaskTitle] = useState('虛構任務：跨專業協作驗證');
  const [initialDueDate, setInitialDueDate] = useState('2026-12-31');
  const [initialSubtaskTitle, setInitialSubtaskTitle] = useState('虛構子任務：同步勾選確認');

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
      setStatusMessage('已透過 Supabase Auth 登入。');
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
          initialTaskTitle: initialTaskTitle.trim(),
          initialDueDate,
          initialSubtaskTitle: initialSubtaskTitle.trim(),
        }),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusMessage(`建立失敗（${res.status}）：${err.error ?? res.statusText}`);
        return;
      }

      setStatusMessage('已建立測試專案（並自動建立初始任務與子任務）。');
      await loadState();
    } finally {
      setCreating(false);
    }
  }

  return (
    <main>
      <div className="card">
        <h1>輕量化跨專業專案協作工具｜Technical POC（階段 C）</h1>
        <p className="muted">
          僅存放虛構測試資料。PM 使用 Supabase Auth 登入管理自己的專案；成員無需登入，直接點擊 PM 分享的專屬邀請連結進入。
        </p>

        {authError && (
          <p>
            <span className="badge err">登入錯誤：{authError}</span>
          </p>
        )}

        {loading ? (
          <p className="muted">正在檢查登入狀態...</p>
        ) : !pmUser ? (
          <div>
            <h2 style={{ marginTop: 12 }}>PM 測試帳號登入（Supabase Auth Email＋密碼）</h2>
            <form onSubmit={handleEmailLogin} className="row" style={{ marginBottom: 12 }}>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="測試帳號 Email"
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
                {signingIn ? '登入中...' : '登入 PM 入口'}
              </button>
            </form>
            <div className="row">
              <button
                type="button"
                className="secondary"
                onClick={() => void handleGoogleLogin()}
                title="Google OAuth 本輪列為待測（尚未設定 GCP 以維持 NT$0 不綁卡）"
              >
                Google OAuth 登入（本輪待測）
              </button>
              <span className="muted">
                不開放公開註冊；測試帳號由管理者於 Supabase Auth 建立。
              </span>
            </div>
          </div>
        ) : (
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <span className="badge ok">已登入 Supabase Auth</span>{' '}
              <strong>{pmUser.displayName}</strong>{' '}
              <span className="muted">({pmUser.email})</span>
              <div className="muted">
                Auth UID: <code>{pmUser.id}</code>
              </div>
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
        {statusMessage && <p className="muted">{statusMessage}</p>}
      </div>

      {pmUser && (
        <>
          <div className="card">
            <h2>建立測試專案（僅此登入帳號取得 Owner 權限）</h2>
            <form onSubmit={handleCreateProject}>
              <div className="row" style={{ marginBottom: 8 }}>
                <input
                  style={{ minWidth: 220 }}
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="專案名稱"
                />
                <input
                  style={{ minWidth: 240 }}
                  value={initialTaskTitle}
                  onChange={(e) => setInitialTaskTitle(e.target.value)}
                  placeholder="初始任務名稱"
                />
              </div>
              <div className="row">
                <input
                  type="date"
                  value={initialDueDate}
                  onChange={(e) => setInitialDueDate(e.target.value)}
                />
                <input
                  style={{ minWidth: 240 }}
                  value={initialSubtaskTitle}
                  onChange={(e) => setInitialSubtaskTitle(e.target.value)}
                  placeholder="初始子任務名稱"
                />
                <button type="submit" disabled={creating}>
                  {creating ? '建立中...' : '建立測試專案'}
                </button>
              </div>
            </form>
          </div>

          <div className="card">
            <h2>我擁有的測試專案（共 {projects.length} 個）</h2>
            {projects.length === 0 ? (
              <p className="muted">
                目前此帳號尚無擁有的專案（若您是以非 Owner 測試帳號登入，這裡應為空白，且直接訪問他人專案會被後端拒絕）。
              </p>
            ) : (
              projects.map((p) => (
                <div
                  key={p.id}
                  className="row"
                  style={{
                    justifyContent: 'space-between',
                    borderTop: '1px solid #e5e7eb',
                    padding: '10px 0',
                  }}
                >
                  <div>
                    <strong>{p.name}</strong>
                    <div className="muted">
                      Project ID: <code>{p.id}</code>
                    </div>
                  </div>
                  <Link href={`/project/${p.id}`}>進入專案管理 →</Link>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </main>
  );
}
