import { NextRequest, NextResponse } from 'next/server';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAuthServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * PM login via Supabase Auth Email + Password.
 * Uses the exact same Supabase Auth session and auth.users(id) UID as Google OAuth.
 */
export async function POST(request: NextRequest) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  let body: { email?: unknown; password?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!email || !password) {
    return NextResponse.json(
      { error: '請輸入 Email 與密碼' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const supabase = await createSupabaseAuthServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error || !data.user) {
    return NextResponse.json(
      { error: '帳號或密碼錯誤，或此測試帳號尚未建立' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      user: {
        id: data.user.id,
        email: data.user.email ?? email,
      },
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
