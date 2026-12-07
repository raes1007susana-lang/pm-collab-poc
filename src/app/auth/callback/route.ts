import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseAuthServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function getSafeRedirectPath(nextParam: string | null): string {
  if (!nextParam || !nextParam.startsWith('/') || nextParam.startsWith('//')) {
    return '/';
  }
  return nextParam;
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  const nextPath = getSafeRedirectPath(searchParams.get('next'));
  const oauthError = searchParams.get('error_description') || searchParams.get('error');

  if (oauthError) {
    const url = new URL('/', origin);
    url.searchParams.set('auth_error', oauthError.slice(0, 160));
    return NextResponse.redirect(url);
  }

  if (code) {
    const supabase = await createSupabaseAuthServerClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(new URL(nextPath, origin));
    }
    const url = new URL('/', origin);
    url.searchParams.set('auth_error', error.message.slice(0, 160));
    return NextResponse.redirect(url);
  }

  return NextResponse.redirect(new URL('/', origin));
}
