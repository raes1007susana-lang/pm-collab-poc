import { NextResponse } from 'next/server';
import { getAuthenticatedPmUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  const pm = await getAuthenticatedPmUser();
  if (!pm) {
    return NextResponse.json(
      { authenticated: false, user: null },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      authenticated: true,
      user: {
        id: pm.userId,
        email: pm.email,
        displayName: pm.displayName,
      },
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
