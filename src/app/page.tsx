'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { IconRight } from '@/components/Icons';
import { formatMD } from '@/lib/dates';
import { createSupabaseBrowserClient } from '@/lib/supabase/browser';

interface PmUserInfo {
  id: string;
  email: string;
  displayName: string;
}

interface ProjectListItem {
  id: string;
  name: string;
  purpose: string;
  deadline: string | null;
  deadline_label: string;
  planned: boolean;
  created_at: string;
  updated_at: string;
}

export default function MyProjectsPage() {
  const [loading, setLoading] = useState(true);
  const [pmUser, setPmUser] = useState<PmUserInfo | null>(null);
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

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
            projects: ProjectListItem[];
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
    if (err) setAuthError(err);
    void loadState();
  }, [loadState]);

  async function handleEmailLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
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
      await loadState();
    } catch {
      setAuthError('網路錯誤，無法連線登入服務。');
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
        options: { redirectTo: `${window.location.origin}/auth/callback` },
      });
      if (error) setAuthError(error.message);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '無法啟動 Google 登入');
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setPmUser(null);
    setProjects([]);
  }

  if (loading) {
    return (
      <div className="lst">
        <p style={{ color: 'var(--ink3)' }}>載入中...</p>
      </div>
    );
  }

  if (!pmUser) {
    return (
      <div className="loginbox">
        <div className="sheet">
          <h1 style={{ fontSize: 24, fontWeight: 700, marginBottom: 6 }}>
            專案協作工具
          </h1>
          <p style={{ fontSize: 14, color: 'var(--ink3)', marginBottom: 20 }}>
            PM 登入後進入「我的專案」；組員無需登入，直接點擊 PM 提供的專屬連結即可進入專案主頁。
          </p>

          {authError && (
            <p className="flash fx" style={{ marginTop: 0, marginBottom: 14 }}>
              {authError}
            </p>
          )}

          <form onSubmit={handleEmailLogin}>
            <label className="lbl" htmlFor="login-email" style={{ marginTop: 0 }}>
              Email
            </label>
            <input
              id="login-email"
              className="fi"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="PM 帳號 Email"
              autoComplete="username"
              required
            />

            <label className="lbl" htmlFor="login-password">
              密碼
            </label>
            <input
              id="login-password"
              className="fi"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="密碼"
              autoComplete="current-password"
              required
            />

            <div style={{ display: 'flex', gap: 10, marginTop: 22, flexWrap: 'wrap' }}>
              <button
                className="btn dark"
                type="submit"
                disabled={signingIn}
                style={{ flex: 1 }}
              >
                {signingIn ? '登入中...' : '登入我的專案'}
              </button>
              <button
                className="btn"
                type="button"
                onClick={() => void handleGoogleLogin()}
                title="若尚未啟用 Google OAuth，請使用 Email 登入"
              >
                Google 登入
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="lst" data-testid="my-projects-page">
      <div className="lsth">
        <h1>我的專案</h1>
        <Link
          href="/plan/new"
          className="btn dark"
          data-testid="create-new-project-btn"
          style={{ textDecoration: 'none' }}
        >
          ＋ 建立新專案
        </Link>
      </div>

      <div className="pl">
        {projects.length === 0 ? (
          <div className="empty">
            <p>目前還沒有專案，點右上角「＋ 建立新專案」開始規劃第一個專案。</p>
          </div>
        ) : (
          projects.map((p) => {
            const href = p.planned ? `/project/${p.id}` : `/project/${p.id}/plan`;
            return (
              <Link
                key={p.id}
                href={href}
                className="pi"
                data-testid={`project-item-${p.id}`}
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <span className="n">{p.name || '未命名專案'}</span>
                {!p.planned ? (
                  <span className="s draft">規劃草稿</span>
                ) : p.deadline ? (
                  <span className="s">
                    {p.deadline_label || 'Deadline'} {formatMD(p.deadline)}
                  </span>
                ) : (
                  <span className="s">無固定期限</span>
                )}
                <span className="go">
                  <IconRight />
                </span>
                <span className="d">{p.purpose || '—'}</span>
              </Link>
            );
          })
        )}
      </div>

      <div className="lstfoot">
        <span>
          已登入：{pmUser.displayName}（{pmUser.email}）
        </span>
        <button className="link" type="button" onClick={() => void handleLogout()}>
          登出
        </button>
      </div>
    </div>
  );
}
