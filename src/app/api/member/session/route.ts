import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedMemberSession } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { session } = await getAuthenticatedMemberSession(request);
  if (!session) {
    return NextResponse.json(
      { authenticated: false, error: 'Unauthorized or revoked session' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      authenticated: true,
      session: {
        projectId: session.projectId,
        memberId: session.memberId,
        displayName: session.displayName,
        role: session.role,
        expiresAt: session.expiresAt,
      },
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
