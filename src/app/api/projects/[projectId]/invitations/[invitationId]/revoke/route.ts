import { NextRequest, NextResponse } from 'next/server';
import { requirePmOwner, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: {
    params: Promise<{ projectId: string; invitationId: string }>;
  }
) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const { projectId, invitationId } = await context.params;
  if (!UUID_REGEX.test(projectId) || !UUID_REGEX.test(invitationId)) {
    return NextResponse.json({ error: 'Invalid UUID' }, { status: 400 });
  }

  const auth = await requirePmOwner(request, projectId);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.message, code: auth.code },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc('poc_revoke_invitation', {
    p_project_id: projectId,
    p_invitation_id: invitationId,
    p_pm_user_id: auth.pm.userId,
  });

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (data?.status === 'forbidden') {
    return NextResponse.json(
      { error: 'Forbidden' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (data?.status === 'not_found') {
    return NextResponse.json(
      { error: 'Invitation not found' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    { ok: true, ...data },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
