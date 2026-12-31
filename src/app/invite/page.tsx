'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

function extractFragmentToken(hash: string): string {
  const cleaned = hash.replace(/^#/, '').trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('token=')) {
    return decodeURIComponent(cleaned.slice('token='.length)).trim();
  }
  return decodeURIComponent(cleaned).trim();
}

export default function InviteExchangePage() {
  const router = useRouter();
  const [status, setStatus] = useState<'loading' | 'error'>('loading');
  const [message, setMessage] = useState('正在驗證專屬連結並進入專案主頁...');

  useEffect(() => {
    let active = true;

    async function runExchange() {
      const token = extractFragmentToken(window.location.hash);
      const searchParams = new URLSearchParams(window.location.search);
      const targetTaskId = searchParams.get('task');

      if (window.location.hash) {
        window.history.replaceState(
          null,
          '',
          targetTaskId ? `/invite?task=${encodeURIComponent(targetTaskId)}` : '/invite'
        );
      }

      if (!token) {
        if (!active) return;
        setStatus('error');
        setMessage('網址中未包含有效的邀請代碼。請向 PM 索取最新邀請連結或分享碼。');
        return;
      }

      try {
        const res = await fetch('/api/invite/exchange', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
          cache: 'no-store',
        });

        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          projectId?: string;
          error?: string;
        };

        if (!active) return;

        if (!res.ok || !data.ok || !data.projectId) {
          setStatus('error');
          setMessage(
            data.error || '此邀請連結已過期、無效或已被 PM 撤銷，請向 PM 索取新的邀請。'
          );
          return;
        }

        const dest = targetTaskId
          ? `/project/${data.projectId}?task=${encodeURIComponent(targetTaskId)}`
          : `/project/${data.projectId}`;
        router.replace(dest);
      } catch {
        if (!active) return;
        setStatus('error');
        setMessage('網路連線失敗，無法驗證邀請連結，請稍後重新點擊原連結。');
      }
    }

    void runExchange();

    return () => {
      active = false;
    };
  }, [router]);

  return (
    <div className="loginbox" data-testid="invite-exchange-page">
      <div className="sheet">
        <h1 style={{ fontSize: 22, marginBottom: 8 }}>成員專屬連結驗證</h1>
        {status === 'loading' ? (
          <p style={{ color: 'var(--ink3)' }}>{message}</p>
        ) : (
          <>
            <p className="flash fx" style={{ marginTop: 8 }}>
              {message}
            </p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
              <Link href="/join" className="btn dark" style={{ textDecoration: 'none' }}>
                改用專案分享碼加入 ›
              </Link>
              <Link href="/" className="btn" style={{ textDecoration: 'none' }}>
                回到首頁登入
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
