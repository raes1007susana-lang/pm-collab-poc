'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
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
  overdueCount?: number;
  activeTaskCount?: number;
}

export default function MyProjectsPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [pmUser, setPmUser] = useState<PmUserInfo | null>(null);
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [joinedProjects, setJoinedProjects] = useState<ProjectListItem[]>([]);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [showEmailLogin, setShowEmailLogin] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Share Code quick join (both logged-out and logged-in)
  const [shareCodeInput, setShareCodeInput] = useState('');
  const [joinError, setJoinError] = useState('');
  const [joining, setJoining] = useState(false);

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
            joinedProjects?: ProjectListItem[];
          };
          setProjects(projData.projects ?? []);
          setJoinedProjects(projData.joinedProjects ?? []);
        }
      } else {
        setProjects([]);
        setJoinedProjects([]);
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

  async function handleQuickJoinByCode(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = shareCodeInput.trim().toUpperCase();
    if (!cleaned) {
      setJoinError('請先輸入專案分享碼。');
      return;
    }

    if (!pmUser) {
      router.push(`/join?code=${encodeURIComponent(cleaned)}`);
      return;
    }

    setJoining(true);
    setJoinError('');
    try {
      const res = await fetch('/api/projects/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shareCode: cleaned }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        projectId?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.projectId) {
        setJoinError(data.error || '無法加入此分享碼，請確認是否正確。');
        return;
      }
      router.push(`/project/${data.projectId}`);
    } catch {
      setJoinError('網路錯誤，請稍後重試。');
    } finally {
      setJoining(false);
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setPmUser(null);
    setProjects([]);
    setJoinedProjects([]);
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
        <div className="sheet login-sheet-v2">
          <span className="login-kicker">入門 PM 專案協作工具</span>
          <h1 style={{ fontSize: 25, fontWeight: 700, marginBottom: 8 }}>
            用最簡單的方式帶完一個專案
          </h1>
          <p style={{ fontSize: 14, color: 'var(--ink3)', marginBottom: 20, lineHeight: 1.6 }}>
            使用 Google 帳號登入，即可建立並管理你自己的專案；若你是受邀協作者，登入後輸入分享碼即可永久加入，不必每次重領連結。
          </p>

          {authError && (
            <p className="flash fx" style={{ marginTop: 0, marginBottom: 14 }}>
              {authError}
            </p>
          )}

          {/* Primary Google Sign-In */}
          <button
            className="btn dark google-btn"
            type="button"
            data-testid="google-login-primary-btn"
            onClick={() => void handleGoogleLogin()}
            style={{ width: '100%' }}
          >
            <span className="google-g" aria-hidden="true">G</span>
            <span>使用 Google 帳號登入</span>
          </button>

          {/* Share Code quick entry */}
          <form onSubmit={handleQuickJoinByCode} className="login-join-box">
            <label className="lbl" htmlFor="login-share-code" style={{ marginTop: 0 }}>
              已經有團隊分享碼？直接加入別人開的專案
            </label>
            <div className="login-join-row">
              <input
                id="login-share-code"
                className="fi sm"
                data-testid="login-share-code-input"
                value={shareCodeInput}
                onChange={(e) => setShareCodeInput(e.target.value.toUpperCase())}
                placeholder="輸入分享碼（如 PM-7K3M-9W）"
                autoComplete="off"
              />
              <button
                type="submit"
                className="btn"
                style={{ minHeight: 38, padding: '4px 16px', whiteSpace: 'nowrap' }}
              >
                登入並加入 ›
              </button>
            </div>
            {joinError && (
              <p style={{ fontSize: 12.5, color: 'var(--warn)', marginTop: 6 }}>
                {joinError}
              </p>
            )}
          </form>

          {/* Secondary collapsible Email/Password login */}
          <div className="login-alt-wrap">
            <button
              type="button"
              className="link"
              onClick={() => setShowEmailLogin((prev) => !prev)}
              style={{ fontSize: 13 }}
            >
              {showEmailLogin ? '收合 Email 密碼登入 ▴' : '改用 Email／測試帳號登入 ▾'}
            </button>

            {showEmailLogin && (
              <form onSubmit={handleEmailLogin} style={{ marginTop: 10 }}>
                <label className="lbl" htmlFor="login-email" style={{ marginTop: 0 }}>
                  Email
                </label>
                <input
                  id="login-email"
                  className="fi sm"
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
                  className="fi sm"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="密碼"
                  autoComplete="current-password"
                  required
                />

                <button
                  className="btn"
                  type="submit"
                  disabled={signingIn}
                  style={{ width: '100%', marginTop: 14 }}
                >
                  {signingIn ? '登入中...' : 'Email 登入'}
                </button>
              </form>
            )}
          </div>

          <p className="hint" style={{ marginTop: 14 }}>
            不想使用 Google 帳號的外部合作方，仍可直接開啟 PM 提供的「免登入限時專屬連結」。
          </p>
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

      {/* Logged-in quick share code join bar */}
      <form onSubmit={handleQuickJoinByCode} className="home-join-bar">
        <span className="home-join-lbl">收到別人的分享碼？</span>
        <input
          className="fi sm"
          data-testid="home-join-code-input"
          value={shareCodeInput}
          onChange={(e) => setShareCodeInput(e.target.value.toUpperCase())}
          placeholder="輸入分享碼（如 PM-7K3M-9W）永久加入協作"
          style={{ maxWidth: 280 }}
          autoComplete="off"
        />
        <button
          type="submit"
          className="btn"
          data-testid="home-join-submit-btn"
          disabled={joining}
          style={{ minHeight: 38, padding: '4px 16px', fontSize: 13.5 }}
        >
          {joining ? '加入中...' : '加入專案'}
        </button>
        {joinError && (
          <span style={{ fontSize: 13, color: 'var(--warn)' }}>{joinError}</span>
        )}
      </form>

      <div className="pl">
        {projects.length === 0 ? (
          <div className="empty">
            <p>目前還沒有自己建立的專案，點右上角「＋ 建立新專案」即可用反向拆解或 Markdown 快速開始。</p>
          </div>
        ) : (
          projects.map((p) => {
            const href = p.planned ? `/project/${p.id}` : `/project/${p.id}/plan`;
            const overdue = p.overdueCount ?? 0;
            const activeCnt = p.activeTaskCount ?? 0;
            return (
              <Link
                key={p.id}
                href={href}
                className="pi"
                data-testid={`project-item-${p.id}`}
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <span className="n">
                  {p.name || '未命名專案'}
                  {p.planned && overdue > 0 && (
                    <span className="pi-overdue-tag">{overdue} 項逾期</span>
                  )}
                </span>
                {!p.planned ? (
                  <span className="s draft">繼續規劃</span>
                ) : p.deadline ? (
                  <span className="s">
                    {p.deadline_label || '截止'} {formatMD(p.deadline)}
                    {activeCnt > 0 ? ` · ${activeCnt} 項待辦` : ''}
                  </span>
                ) : (
                  <span className="s">
                    {activeCnt > 0 ? `${activeCnt} 項待辦` : '無固定期限'}
                  </span>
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

      {joinedProjects.length > 0 && (
        <div className="joined-sec" data-testid="joined-projects-section">
          <h2 className="joined-sec-title">我參與的協作專案（Google 帳號永久加入）</h2>
          <div className="pl">
            {joinedProjects.map((p) => {
              const overdue = p.overdueCount ?? 0;
              const activeCnt = p.activeTaskCount ?? 0;
              return (
                <Link
                  key={p.id}
                  href={`/project/${p.id}`}
                  className="pi"
                  data-testid={`joined-project-item-${p.id}`}
                  style={{ textDecoration: 'none', color: 'inherit' }}
                >
                  <span className="n">
                    {p.name || '未命名專案'}
                    <span className="joined-role-badge">協作者</span>
                    {overdue > 0 && (
                      <span className="pi-overdue-tag">{overdue} 項逾期</span>
                    )}
                  </span>
                  {p.deadline ? (
                    <span className="s">
                      {p.deadline_label || '截止'} {formatMD(p.deadline)}
                      {activeCnt > 0 ? ` · ${activeCnt} 項待辦` : ''}
                    </span>
                  ) : (
                    <span className="s">
                      {activeCnt > 0 ? `${activeCnt} 項待辦` : '無固定期限'}
                    </span>
                  )}
                  <span className="go">
                    <IconRight />
                  </span>
                  <span className="d">{p.purpose || '—'}</span>
                </Link>
              );
            })}
          </div>
        </div>
      )}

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
