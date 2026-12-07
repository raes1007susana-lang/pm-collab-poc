import { NextRequest, NextResponse } from 'next/server';
import { verifySameOrigin } from '@/lib/csrf';
import {
  STAGE_B_COOKIE_NAME,
  computeStageBCookieValue,
  getExpectedStageBSecret,
  isStageBAuthorized,
  verifyStageBSecret,
} from '@/lib/stage-b-auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return NextResponse.json(
    {
      authorized: isStageBAuthorized(request),
      configured: Boolean(getExpectedStageBSecret()),
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}

export async function POST(request: NextRequest) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const expected = getExpectedStageBSecret();
  if (!expected) {
    return NextResponse.json(
      { error: 'Stage B test entry is disabled (secret not configured)' },
      { status: 503 }
    );
  }

  let body: { secret?: unknown };
  try {
    body = (await request.json()) as { secret?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const candidate = typeof body.secret === 'string' ? body.secret.trim() : '';
  if (!verifyStageBSecret(candidate)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const response = NextResponse.json(
    { ok: true, authorized: true },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );

  response.cookies.set({
    name: STAGE_B_COOKIE_NAME,
    value: computeStageBCookieValue(expected),
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 8,
  });

  return response;
}

export async function DELETE(request: NextRequest) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const response = NextResponse.json(
    { ok: true, authorized: false },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );

  response.cookies.set({
    name: STAGE_B_COOKIE_NAME,
    value: '',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  });

  return response;
}
