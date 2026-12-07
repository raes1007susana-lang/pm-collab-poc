import { NextRequest, NextResponse } from 'next/server';
import { MEMBER_SESSION_COOKIE_NAME } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { generateHighEntropyToken, sha256Hex } from '@/lib/tokens';

export const dynamic = 'force-dynamic';

/**
 * Exchanges a high-entropy Fragment #token for a server-side member session
 * stored in an HttpOnly, Secure, SameSite=Lax cookie.
 * Never logs the raw token or session token.
 */
export async function POST(request: NextRequest) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  let body: { token?: unknown };
  try {
    body = (await request.json()) as { token?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
  if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
    return NextResponse.json(
      { error: '邀請連結無效、已過期或已被撤銷' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const rawSessionToken = generateHighEntropyToken();
  const admin = createSupabaseAdminClient();

  const { data, error } = await admin.rpc('poc_exchange_invitation', {
    p_token_hash: sha256Hex(rawToken),
    p_session_token_hash: sha256Hex(rawSessionToken),
  });

  if (error) {
    return NextResponse.json(
      { error: '驗證邀請連結時發生錯誤' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (!data || data.status !== 'ok') {
    return NextResponse.json(
      { error: '邀請連結無效、已過期或已被撤銷' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const response = NextResponse.json(
    {
      ok: true,
      projectId: data.project_id,
      memberId: data.member_id,
      displayName: data.display_name,
      role: data.role,
      expiresAt: data.expires_at,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );

  const isHttps =
    process.env.VERCEL === '1' ||
    request.headers.get('x-forwarded-proto') === 'https' ||
    request.nextUrl.protocol === 'https:';

  response.cookies.set({
    name: MEMBER_SESSION_COOKIE_NAME,
    value: rawSessionToken,
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
    path: '/',
    expires: new Date(data.expires_at),
  });

  return response;
}
