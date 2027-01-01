'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CuteLoadingScreen } from '@/components/CuteLoadingScreen';
import { EmptyStateCard } from '@/components/EmptyStateCard';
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
  closed?: boolean;
  created_at: string;
  updated_at: string;
  overdueCount?: number;
  activeTaskCount?: number;
  doneCount?: number;
  pendingReviewCount?: number;
  blockedCount?: number;
  unassignedCount?: number;
}

interface UrgentHomeTask {
  projectId: string;
  projectName: string;
  taskId: string;
  title: string;
  dueDate: string | null;
  effectiveStatus: string;
  kind: 'blocked' | 'review' | 'overdue' | 'unassigned' | 'revise' | 'due_today' | 'todo';
  criteria?: string;
  versionCount: number;
}

const URGENT_KIND_LABELS: Record<UrgentHomeTask['kind'], string> = {
  blocked: '等我回覆',
  review: '待驗收',
  overdue: '已逾期',
  unassigned: '未分配',
  revise: '需要補充',
  due_today: '今天要交',
  todo: '待完成',
};

type HomeFilterKey = 'all' | 'attention' | 'active' | 'draft' | 'closed';

export default function MyProjectsPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [pmUser, setPmUser] = useState<PmUserInfo | null>(null);
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [joinedProjects, setJoinedProjects] = useState<ProjectListItem[]>([]);
  const [urgentPmItems, setUrgentPmItems] = useState<UrgentHomeTask[]>([]);
  const [myAssigneeTasks, setMyAssigneeTasks] = useState<UrgentHomeTask[]>([]);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [showEmailLogin, setShowEmailLogin] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Share Code quick join (both logged-out and logged-in)
  const [shareCodeInput, setShareCodeInput] = useState('');
  const [joinError, setJoinError] = useState('');
  const [joining, setJoining] = useState(false);

  // Results Search, Filter, Sort, Cards/List & Onboarding Guide
  const [homeSearch, setHomeSearch] = useState('');
  const [homeFilter, setHomeFilter] = useState<HomeFilterKey>('all');
  const [homeSort, setHomeSort] = useState<'updated' | 'deadline'>('updated');
  const [homeViewMode, setHomeViewMode] = useState<'cards' | 'list'>('cards');
  const [guideOpen, setGuideOpen] = useState(false);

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
            urgentPmItems?: UrgentHomeTask[];
            myAssigneeTasks?: UrgentHomeTask[];
          };
          setProjects(projData.projects ?? []);
          setJoinedProjects(projData.joinedProjects ?? []);
          setUrgentPmItems(projData.urgentPmItems ?? []);
          setMyAssigneeTasks(projData.myAssigneeTasks ?? []);
        }
      } else {
        setProjects([]);
        setJoinedProjects([]);
        setUrgentPmItems([]);
        setMyAssigneeTasks([]);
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

  const filterAndSortList = useCallback(
    (list: ProjectListItem[]) => {
      const q = homeSearch.trim().toLowerCase();
      const filtered = list.filter((p) => {
        if (q) {
          const hay = `${p.name || ''} ${p.purpose || ''} ${p.deadline_label || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        const needsAttention =
          !p.closed &&
          ((p.blockedCount ?? 0) > 0 ||
            (p.pendingReviewCount ?? 0) > 0 ||
            (p.overdueCount ?? 0) > 0);
        if (homeFilter === 'attention' && !needsAttention) return false;
        if (homeFilter === 'active' && (p.closed || !p.planned)) return false;
        if (homeFilter === 'draft' && p.planned) return false;
        if (homeFilter === 'closed' && !p.closed) return false;
        return true;
      });
      return [...filtered].sort((a, b) => {
        if (homeSort === 'deadline') {
          const ad = a.deadline || '9999-12-31';
          const bd = b.deadline || '9999-12-31';
          if (ad !== bd) return ad < bd ? -1 : 1;
        }
        return (b.updated_at || '').localeCompare(a.updated_at || '');
      });
    },
    [homeFilter, homeSearch, homeSort]
  );

  const filteredProjects = useMemo(
    () => filterAndSortList(projects),
    [filterAndSortList, projects]
  );
  const filteredJoined = useMemo(
    () => filterAndSortList(joinedProjects),
    [filterAndSortList, joinedProjects]
  );
  const hasActiveFilter = Boolean(homeSearch.trim()) || homeFilter !== 'all';

  if (loading) {
    return (
      <CuteLoadingScreen
        title="正在開啟你的專案工作台..."
        subtitle="幫你把今日待辦、卡關與進度卡片排好"
      />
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

  const showSetupGuide =
    guideOpen || (projects.length === 0 && joinedProjects.length === 0);

  return (
    <div className="lst" data-testid="my-projects-page">
      <div className="lsth">
        <div>
          <h1>我的專案</h1>
          <p className="lsth-sub">
            {pmUser.displayName} · 管理我的專案、待驗收工作與參與的協作
          </p>
        </div>
        {(projects.length > 0 || joinedProjects.length > 0) && (
          <div className="lsth-actions">
            <button
              type="button"
              className="btn"
              aria-expanded={showSetupGuide}
              onClick={() => setGuideOpen((o) => !o)}
            >
              {showSetupGuide ? '收起新手引導' : '新手 3 步指南'}
            </button>
            <Link
              href="/plan/new"
              className="btn dark"
              data-testid="create-new-project-btn"
              style={{ textDecoration: 'none' }}
            >
              ＋ 建立新專案
            </Link>
          </div>
        )}
      </div>

      {/* Master UI Setup Guide Block */}
      {showSetupGuide && (() => {
        const hasProject = projects.length > 0;
        const hasActiveOrDone = projects.some((p) => (p.activeTaskCount ?? 0) + (p.doneCount ?? 0) > 0);
        const guideDoneCount = (hasProject ? 1 : 0) + (hasActiveOrDone ? 1 : 0);
        return (
          <section className="setup-guide-card mu-setup-guide" data-testid="home-onboarding-guide" aria-labelledby="setup-guide-title">
            <header className="mu-setup-head">
              <div>
                <span className="setup-kicker">專案就緒清單</span>
                <h2 id="setup-guide-title">第一次帶專案？照這 3 步就能順順交辦出去</h2>
                <p className="mu-setup-sub">
                  可依任何順序完成，系統會自動幫你打勾。
                </p>
              </div>
              {(projects.length > 0 || joinedProjects.length > 0) && (
                <button
                  type="button"
                  className="ib"
                  aria-label="收起新手引導"
                  onClick={() => setGuideOpen(false)}
                >
                  ✕
                </button>
              )}
            </header>

            <div className="mu-setup-prog-wrap">
              <span className="mu-setup-prog-count" id="setup-guide-count">
                已完成 {guideDoneCount} / 3 項
              </span>
              <div className="mu-prog-segmented" role="progressbar" aria-valuenow={guideDoneCount} aria-valuemin={0} aria-valuemax={3} aria-labelledby="setup-guide-count">
                <span className={guideDoneCount >= 1 ? 'filled' : ''} />
                <span className={guideDoneCount >= 2 ? 'filled' : ''} />
                <span className={guideDoneCount >= 3 ? 'filled' : ''} />
              </div>
            </div>

            <ol className="mu-setup-list" aria-labelledby="setup-guide-title">
              <li className={`mu-setup-row${hasProject ? ' done' : ''}`}>
                <span className={`mu-icon-frame${hasProject ? ' success' : ''}`} aria-hidden="true">
                  {hasProject ? '✓' : '01'}
                </span>
                <div className="mu-setup-body">
                  <p className="mu-setup-title">定出想完成的成果與時間</p>
                  <p className="mu-setup-desc">
                    {hasProject
                      ? `已建立 ${projects.length} 個專案，階段與檢查點隨時都能微調。`
                      : '用一句話寫下你想做出什麼，或貼上會議筆記，系統會幫你拆出步驟與工作清單。'}
                  </p>
                </div>
                <span className="mu-setup-end">
                  {hasProject ? (
                    <span className="mu-setup-done-lbl">已完成</span>
                  ) : (
                    <Link href="/plan/new" data-testid="create-new-project-btn" className="btn dark" style={{ minHeight: 36, padding: '5px 14px', fontSize: 13.5, textDecoration: 'none' }}>
                      ＋ 建立第一個專案
                    </Link>
                  )}
                </span>
              </li>

              <li className={`mu-setup-row${hasActiveOrDone ? ' done' : ''}`}>
                <span className={`mu-icon-frame${hasActiveOrDone ? ' success' : ''}`} aria-hidden="true">
                  {hasActiveOrDone ? '✓' : '02'}
                </span>
                <div className="mu-setup-body">
                  <p className="mu-setup-title">說清楚「要交什麼」與「怎樣算做好」</p>
                  <p className="mu-setup-desc">
                    先選好對方要交連結、文字或檔案與檢查條件，派出去前就能預覽夥伴看到的畫面。
                  </p>
                </div>
                <span className="mu-setup-end">
                  {hasActiveOrDone ? (
                    <span className="mu-setup-done-lbl">已完成</span>
                  ) : hasProject ? (
                    <Link
                      href={projects[0].planned ? `/project/${projects[0].id}` : `/project/${projects[0].id}/plan`}
                      className="btn dark"
                      style={{ minHeight: 34, padding: '4px 12px', fontSize: 13, textDecoration: 'none' }}
                    >
                      去派發工作
                    </Link>
                  ) : (
                    <span className="mu-setup-pending-lbl">待第一步後</span>
                  )}
                </span>
              </li>

              <li className="mu-setup-row">
                <span className="mu-icon-frame" aria-hidden="true">03</span>
                <div className="mu-setup-body">
                  <p className="mu-setup-title">用分享碼或專屬連結邀請協作</p>
                  <p className="mu-setup-desc">
                    夥伴用 Google 帳號輸入分享碼即可永久加入；卡關求助、交付第 1 版與驗收全流程留痕。
                  </p>
                </div>
                <span className="mu-setup-end">
                  {hasProject ? (
                    <Link
                      href={`/project/${projects[0].id}`}
                      className="btn"
                      style={{ minHeight: 34, padding: '4px 12px', fontSize: 13, textDecoration: 'none' }}
                    >
                      管理成員
                    </Link>
                  ) : (
                    <span className="mu-setup-pending-lbl">待建立專案</span>
                  )}
                </span>
              </li>
            </ol>
          </section>
        );
      })()}

      {/* Logged-in quick share code join bar */}
      <form onSubmit={handleQuickJoinByCode} className="home-join-bar">
        <span className="home-join-lbl">收到別人的分享碼？</span>
        <input
          className="fi sm"
          data-testid="home-join-code-input"
          value={shareCodeInput}
          onChange={(e) => setShareCodeInput(e.target.value.toUpperCase())}
          placeholder="輸入分享碼（如 PM-7K3M-9W）"
          style={{ maxWidth: 320 }}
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

      {/* PM 跨專案待我決定 / 驗收 / 逾期 / 未分配優先隊列 */}
      {urgentPmItems.length > 0 && (
        <section className="home-urgent-sec" data-testid="home-pm-urgent-queue">
          <div className="home-urgent-head">
            <h2>等我決定與驗收（{urgentPmItems.length}）</h2>
            <span className="home-urgent-sub">點擊直接進入回覆、驗收或補上分工</span>
          </div>
          <div className="home-urgent-list">
            {urgentPmItems.map((item) => (
              <Link
                key={`${item.projectId}-${item.taskId}`}
                href={`/project/${item.projectId}?task=${encodeURIComponent(item.taskId)}`}
                className={`home-urgent-item kind-${item.kind}`}
                data-testid={`home-urgent-${item.taskId}`}
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <span className={`home-urgent-tag kind-${item.kind}`}>
                  {URGENT_KIND_LABELS[item.kind]}
                </span>
                <span className="home-urgent-main">
                  <strong>{item.title}</strong>
                  <small>
                    {item.projectName}
                    {item.dueDate ? ` · 期限 ${formatMD(item.dueDate)}` : ''}
                    {item.versionCount > 0 ? ` · 第 ${item.versionCount} 版` : ''}
                  </small>
                </span>
                <span className="go">
                  <IconRight />
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* 協作者：我的任務直達入口 */}
      {myAssigneeTasks.length > 0 && (
        <section className="home-urgent-sec assignee" data-testid="home-assignee-inbox">
          <div className="home-urgent-head">
            <h2>我的待交任務（{myAssigneeTasks.length}）</h2>
            <span className="home-urgent-sub">需要補充與今日到期項目置頂，點開即可直接交件</span>
          </div>
          <div className="home-urgent-list">
            {myAssigneeTasks.map((item) => (
              <Link
                key={`${item.projectId}-${item.taskId}`}
                href={`/project/${item.projectId}?task=${encodeURIComponent(item.taskId)}`}
                className={`home-urgent-item kind-${item.kind}`}
                data-testid={`home-assignee-task-${item.taskId}`}
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <span className={`home-urgent-tag kind-${item.kind}`}>
                  {URGENT_KIND_LABELS[item.kind]}
                </span>
                <span className="home-urgent-main">
                  <strong>{item.title}</strong>
                  <small>
                    {item.projectName}
                    {item.dueDate ? ` · ${formatMD(item.dueDate)} 交` : ''}
                    {item.kind === 'review' && item.versionCount > 0
                      ? ` · 已交第 ${item.versionCount} 版，等確認`
                      : ''}
                  </small>
                </span>
                <span className="go">
                  <IconRight />
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Master UI Results Toolbar: Search + Filter Chips + Sort + Cards/List */}
      {(projects.length > 0 || joinedProjects.length > 0) && (
        <section className="rs-toolbar-wrap" aria-label="搜尋與檢視切換">
          <div className="rs-search-row">
            <label className="rs-search-box">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <input
                type="search"
                data-testid="home-project-search"
                value={homeSearch}
                onChange={(e) => setHomeSearch(e.target.value)}
                placeholder="搜尋專案名稱、目標或截止標籤..."
                autoComplete="off"
              />
            </label>
            <div className="rs-filter-chips" role="group" aria-label="專案狀態篩選">
              {(
                [
                  ['all', '全部'],
                  ['attention', '待處理／警示'],
                  ['active', '進行中'],
                  ['draft', '規劃草稿'],
                  ['closed', '已結案'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`rs-chip${homeFilter === key ? ' active' : ''}`}
                  onClick={() => setHomeFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="rs-meta-row">
            <p className="rs-status" role="status">
              顯示 {filteredProjects.length + filteredJoined.length} 個專案
              {hasActiveFilter && (
                <button
                  type="button"
                  className="rs-clear-btn"
                  onClick={() => {
                    setHomeSearch('');
                    setHomeFilter('all');
                  }}
                >
                  清除篩選
                </button>
              )}
            </p>
            <div className="rs-controls">
              <select
                className="rs-sort-sel"
                aria-label="排序方式"
                value={homeSort}
                onChange={(e) => setHomeSort(e.target.value as 'updated' | 'deadline')}
              >
                <option value="updated">最近更新優先</option>
                <option value="deadline">交付日由近到遠</option>
              </select>
              <div className="rs-segmented" role="tablist" aria-label="顯示模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={homeViewMode === 'cards'}
                  data-testid="home-view-cards-btn"
                  className={homeViewMode === 'cards' ? 'on' : ''}
                  onClick={() => setHomeViewMode('cards')}
                >
                  卡片
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={homeViewMode === 'list'}
                  data-testid="home-view-list-btn"
                  className={homeViewMode === 'list' ? 'on' : ''}
                  onClick={() => setHomeViewMode('list')}
                >
                  清單
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {projects.length === 0 && joinedProjects.length === 0 ? null : projects.length === 0 ? (
        <EmptyStateCard
          icon="folder"
          title="尚未建立自己主持的專案"
          description="想自己發起小專案？寫下一句話目標，我們就會幫你把步驟與任務排出來。"
          actions={
            <Link
              href="/plan/new"
              className="btn dark"
              style={{ textDecoration: 'none' }}
            >
              ＋ 建立第一個專案
            </Link>
          }
        />
      ) : filteredProjects.length === 0 ? (
        <EmptyStateCard
          icon="search"
          title="找不到符合條件的專案"
          description="試著換個關鍵字，或點下方按鈕清除目前搜尋與篩選條件。"
          actions={
            <button
              type="button"
              className="btn"
              onClick={() => {
                setHomeSearch('');
                setHomeFilter('all');
              }}
            >
              顯示全部專案
            </button>
          }
        />
      ) : homeViewMode === 'cards' ? (
        <div className="rs-auto-grid" data-testid="home-projects-cards-grid">
          {filteredProjects.map((p) => {
            const href = p.planned ? `/project/${p.id}` : `/project/${p.id}/plan`;
            const overdue = p.overdueCount ?? 0;
            const pendingRev = p.pendingReviewCount ?? 0;
            const blockedCnt = p.blockedCount ?? 0;
            const unassignedCnt = p.unassignedCount ?? 0;
            const activeCnt = p.activeTaskCount ?? 0;
            const doneCnt = p.doneCount ?? 0;
            const totalValid = doneCnt + activeCnt;
            const pct = totalValid > 0 ? Math.round((doneCnt / totalValid) * 100) : 0;
            return (
              <Link
                key={p.id}
                href={href}
                className={`rs-card${p.closed ? ' closed' : ''}`}
                data-testid={`project-item-${p.id}`}
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <div className="rs-card-head">
                  <strong className="rs-card-title">{p.name || '未命名專案'}</strong>
                  <span className="go">
                    <IconRight />
                  </span>
                </div>
                <p className="rs-card-desc">{p.purpose || '尚未填寫專案目標描述'}</p>
                <div className="rs-card-badges">
                  {!p.planned && <span className="pi-warn-tag" style={{ marginLeft: 0 }}>規劃草稿</span>}
                  {p.closed && <span className="pi-closed-tag" style={{ marginLeft: 0 }}>已結案</span>}
                  {!p.closed && p.planned && blockedCnt > 0 && (
                    <span className="pi-overdue-tag" style={{ marginLeft: 0 }}>{blockedCnt} 項等回覆</span>
                  )}
                  {!p.closed && p.planned && pendingRev > 0 && (
                    <span className="pi-review-tag" style={{ marginLeft: 0 }}>{pendingRev} 項待驗收</span>
                  )}
                  {!p.closed && p.planned && overdue > 0 && (
                    <span className="pi-overdue-tag" style={{ marginLeft: 0 }}>{overdue} 項已逾期</span>
                  )}
                  {!p.closed && p.planned && unassignedCnt > 0 && (
                    <span className="pi-warn-tag" style={{ marginLeft: 0 }}>{unassignedCnt} 項未分配</span>
                  )}
                </div>
                <div className="rs-card-foot">
                  <span>
                    {!p.planned
                      ? '點擊繼續四步規劃'
                      : p.deadline
                        ? `${p.deadline_label || '截止'} ${formatMD(p.deadline)}`
                        : '無固定期限'}
                  </span>
                  {totalValid > 0 && (
                    <span className="rs-card-prog">
                      {doneCnt}/{totalValid}（{pct}%）
                    </span>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      ) : (
        <div className="pl">
          {filteredProjects.map((p) => {
            const href = p.planned ? `/project/${p.id}` : `/project/${p.id}/plan`;
            const overdue = p.overdueCount ?? 0;
            const pendingRev = p.pendingReviewCount ?? 0;
            const blockedCnt = p.blockedCount ?? 0;
            const unassignedCnt = p.unassignedCount ?? 0;
            const activeCnt = p.activeTaskCount ?? 0;
            const doneCnt = p.doneCount ?? 0;
            const totalValid = doneCnt + activeCnt;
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
                  {p.closed && <span className="pi-closed-tag">已結案</span>}
                  {!p.closed && p.planned && blockedCnt > 0 && (
                    <span className="pi-overdue-tag">{blockedCnt} 項等回覆</span>
                  )}
                  {!p.closed && p.planned && pendingRev > 0 && (
                    <span className="pi-review-tag">{pendingRev} 項待驗收</span>
                  )}
                  {!p.closed && p.planned && overdue > 0 && (
                    <span className="pi-overdue-tag">{overdue} 項已逾期</span>
                  )}
                  {!p.closed && p.planned && unassignedCnt > 0 && (
                    <span className="pi-warn-tag">{unassignedCnt} 項未分配</span>
                  )}
                </span>
                {!p.planned ? (
                  <span className="s draft">繼續規劃</span>
                ) : p.closed ? (
                  <span className="s">
                    已完成 {doneCnt}/{totalValid} · 查看結案紀錄
                  </span>
                ) : p.deadline ? (
                  <span className="s">
                    {p.deadline_label || '截止'} {formatMD(p.deadline)}
                    {totalValid > 0 ? ` · 完成 ${doneCnt}/${totalValid}` : ''}
                  </span>
                ) : (
                  <span className="s">
                    {totalValid > 0 ? `完成 ${doneCnt}/${totalValid}` : '無固定期限'}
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
      )}

      {filteredJoined.length > 0 && (
        <div className="joined-sec" data-testid="joined-projects-section">
          <h2 className="joined-sec-title">我參與的協作專案（Google 帳號永久加入）</h2>
          {homeViewMode === 'cards' ? (
            <div className="rs-auto-grid">
              {filteredJoined.map((p) => {
                const overdue = p.overdueCount ?? 0;
                const activeCnt = p.activeTaskCount ?? 0;
                return (
                  <Link
                    key={p.id}
                    href={`/project/${p.id}`}
                    className="rs-card"
                    data-testid={`joined-project-item-${p.id}`}
                    style={{ textDecoration: 'none', color: 'inherit' }}
                  >
                    <div className="rs-card-head">
                      <strong className="rs-card-title">{p.name || '未命名專案'}</strong>
                      <span className="joined-role-badge">協作者</span>
                    </div>
                    <p className="rs-card-desc">{p.purpose || '尚未填寫專案目標描述'}</p>
                    <div className="rs-card-badges">
                      {p.closed && <span className="pi-closed-tag" style={{ marginLeft: 0 }}>已結案</span>}
                      {!p.closed && overdue > 0 && (
                        <span className="pi-overdue-tag" style={{ marginLeft: 0 }}>{overdue} 項已逾期</span>
                      )}
                    </div>
                    <div className="rs-card-foot">
                      <span>
                        {p.deadline
                          ? `${p.deadline_label || '截止'} ${formatMD(p.deadline)}`
                          : '無固定期限'}
                      </span>
                      {activeCnt > 0 && <span className="rs-card-prog">{activeCnt} 項進行中</span>}
                    </div>
                  </Link>
                );
              })}
            </div>
          ) : (
            <div className="pl">
              {filteredJoined.map((p) => {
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
                      {p.closed && <span className="pi-closed-tag">已結案</span>}
                      {!p.closed && overdue > 0 && (
                        <span className="pi-overdue-tag">{overdue} 項已逾期</span>
                      )}
                    </span>
                    {p.deadline ? (
                      <span className="s">
                        {p.deadline_label || '截止'} {formatMD(p.deadline)}
                        {activeCnt > 0 ? ` · ${activeCnt} 項進行中` : ''}
                      </span>
                    ) : (
                      <span className="s">
                        {activeCnt > 0 ? `${activeCnt} 項進行中` : '無固定期限'}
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
          )}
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
