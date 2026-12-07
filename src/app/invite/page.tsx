'use client';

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
  const [message, setMessage] = useState('正在驗證專屬邀請連結，請稍候...');

  useEffect(() => {
    let active = true;

    async function runExchange() {
      const token = extractFragmentToken(window.location.hash);

      // Immediately strip the #token from the browser address bar & history
      if (window.location.hash) {
        window.history.replaceState(null, '', '/invite');
      }

      if (!token) {
        if (!active) return;
        setStatus('error');
        setMessage('網址中未包含有效的邀請代碼。請使用 PM 提供的完整專屬連結重新開啟。');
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
            data.error || '此邀請連結無效、已過期或已被 PM 撤銷，無法進入專案。'
          );
          return;
        }

        router.replace(`/project/${data.projectId}`);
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
    <main>
      <div className="card">
        <h1>成員專屬連結驗證</h1>
        {status === 'loading' ? (
          <p className="muted">{message}</p>
        ) : (
          <>
            <p>
              <span className="badge err">無法進入專案</span>
            </p>
            <p>{message}</p>
          </>
        )}
      </div>
    </main>
  );
}
