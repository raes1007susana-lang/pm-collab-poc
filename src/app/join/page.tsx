'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { CuteLoadingScreen } from '@/components/CuteLoadingScreen';
import { IconLeft } from '@/components/Icons';
import { createSupabaseBrowserClient } from '@/lib/supabase/browser';

interface MeUser {
  id: string;
  email: string;
  displayName: string;
}

function JoinProjectContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialCode = (searchParams.get('code') || '').trim().toUpperCase();
  const targetTaskId = (searchParams.get('task') || '').trim();
  const autoJoin = searchParams.get('auto') === '1';

  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<MeUser | null>(null);
  const [shareCode, setShareCode] = useState(initialCode);
  const [displayName, setDisplayName] = useState('');
  const [joining, setJoining] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [alreadyMsg, setAlreadyMsg] = useState('');
  const autoTriggeredRef = useRef(false);

  const submitJoin = useCallback(
    async (codeToUse: string, nameToUse?: string) => {
      const cleaned = codeToUse.trim().toUpperCase();
      if (!cleaned) {
        setErrorMsg('請輸入專案分享碼。');
        return;
      }
      setJoining(true);
      setErrorMsg('');
      setAlreadyMsg('');
      try {
        const res = await fetch('/api/projects/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            shareCode: cleaned,
            displayName: nameToUse?.trim() || undefined,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          projectId?: string;
          projectName?: string;
          alreadyMember?: boolean;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.projectId) {
          setErrorMsg(data.error || '無法加入此專案，請確認分享碼是否正確或是否用對帳號。');
          return;
        }
        if (data.alreadyMember) {
          setAlreadyMsg(`你已加入「${data.projectName || '專案'}」，正在為你前往任務...`);
        }
        const dest = targetTaskId
          ? `/project/${data.projectId}?task=${encodeURIComponent(targetTaskId)}`
          : `/project/${data.projectId}`;
        router.replace(dest);
      } catch {
        setErrorMsg('網路連線失敗，請稍後重試。');
      } finally {
        setJoining(false);
      }
    },
    [router, targetTaskId]
  );

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const res = await fetch('/api/auth/me', { cache: 'no-store' });
        const data = (await res.json()) as {
          authenticated: boolean;
          user: MeUser | null;
        };
        if (!active) return;
        const authedUser = data.authenticated ? data.user : null;
        setUser(authedUser);
        if (authedUser) {
          setDisplayName(authedUser.displayName || '');
          if (autoJoin && initialCode && !autoTriggeredRef.current) {
            autoTriggeredRef.current = true;
            void submitJoin(initialCode, authedUser.displayName);
          }
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [autoJoin, initialCode, submitJoin]);

  async function handleGoogleLoginAndJoin() {
    setErrorMsg('');
    const cleaned = shareCode.trim().toUpperCase();
    const params = new URLSearchParams();
    if (cleaned) params.set('code', cleaned);
    if (targetTaskId) params.set('task', targetTaskId);
    params.set('auto', '1');
    const nextPath = `/join?${params.toString()}`;

    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
        },
      });
      if (error) setErrorMsg(error.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '無法啟動 Google 登入');
    }
  }

  async function handleSwitchAccount() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setErrorMsg('');
    setAlreadyMsg('');
  }

  return (
    <div className="loginbox" data-testid="join-project-page">
      <div className="sheet join-sheet">
        <Link href="/" className="crumb" style={{ marginBottom: 8 }}>
          <IconLeft />
          返回首頁
        </Link>

        <h1 style={{ fontSize: 23, fontWeight: 700, marginBottom: 6 }}>
          輸入分享碼加入協作專案
        </h1>
        <p style={{ fontSize: 14, color: 'var(--ink3)', marginBottom: 20 }}>
          用 Google 帳號加入後，專案會永久出現在你的「我參與的協作專案」清單中，不用再每隔一段時間重領連結。
        </p>

        {errorMsg && (
          <div className="flash fx" style={{ marginTop: 0, marginBottom: 14 }}>
            <p style={{ margin: 0 }}>{errorMsg}</p>
            {user && (
              <div style={{ marginTop: 8, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  style={{ minHeight: 36, fontSize: 13 }}
                  onClick={() => void handleSwitchAccount()}
                >
                  切換受邀帳號登入
                </button>
                <Link href="/" className="link" style={{ fontSize: 13, alignSelf: 'center' }}>
                  先看我已加入的任務 ›
                </Link>
              </div>
            )}
          </div>
        )}

        {alreadyMsg && (
          <p className="flash ok" style={{ marginTop: 0, marginBottom: 14 }}>
            {alreadyMsg}
          </p>
        )}

        <label className="lbl" htmlFor="join-share-code" style={{ marginTop: 0 }}>
          專案分享碼
        </label>
        <input
          id="join-share-code"
          className="fi join-code-input"
          data-testid="join-share-code-input"
          value={shareCode}
          onChange={(e) => setShareCode(e.target.value.toUpperCase())}
          placeholder="例如：PM-7K3M-9W"
          autoComplete="off"
        />

        {loading ? (
          <p style={{ fontSize: 14, color: 'var(--ink3)', marginTop: 16 }}>
            確認登入狀態中...
          </p>
        ) : user ? (
          <div style={{ marginTop: 16 }}>
            <div className="join-user-pill" style={{ justifyContent: 'space-between', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <span>
                已登入帳號：<strong>{user.email || user.displayName}</strong>
              </span>
              <button
                type="button"
                className="link"
                style={{ fontSize: 12.5 }}
                onClick={() => void handleSwitchAccount()}
              >
                換一個帳號
              </button>
            </div>

            <label className="lbl" htmlFor="join-display-name">
              你在這個專案顯示的名稱（選填）
            </label>
            <input
              id="join-display-name"
              className="fi sm"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="例如：Miki、設計窗口"
            />

            <button
              type="button"
              className="btn dark"
              data-testid="join-confirm-btn"
              disabled={joining || !shareCode.trim()}
              onClick={() => void submitJoin(shareCode, displayName)}
              style={{ width: '100%', marginTop: 18 }}
            >
              {joining ? '加入中...' : '確認加入並查看任務'}
            </button>
          </div>
        ) : (
          <div style={{ marginTop: 18 }}>
            <button
              type="button"
              className="btn dark google-btn"
              data-testid="join-google-login-btn"
              onClick={() => void handleGoogleLoginAndJoin()}
              style={{ width: '100%' }}
            >
              <span className="google-g" aria-hidden="true">G</span>
              <span>使用 Google 帳號登入並加入</span>
            </button>
            <p className="hint" style={{ textAlign: 'center' }}>
              不想使用 Google 帳號？請向 PM 索取「免登入限時專屬連結」直接開啟。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export default function JoinProjectPage() {
  return (
    <Suspense
      fallback={
        <CuteLoadingScreen
          title="正在確認專案邀請..."
          subtitle="準備好就帶你直接進入工作畫面"
        />
      }
    >
      <JoinProjectContent />
    </Suspense>
  );
}
