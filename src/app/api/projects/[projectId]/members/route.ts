import { NextRequest, NextResponse } from 'next/server';
import { requirePmOwner, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const { projectId } = await context.params;
  if (!UUID_REGEX.test(projectId)) {
    return NextResponse.json({ error: 'Invalid projectId' }, { status: 400 });
  }

  const auth = await requirePmOwner(request, projectId);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.message, code: auth.code },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: { displayName?: unknown; specialty?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const displayName =
    typeof body.displayName === 'string' ? body.displayName.trim() : '';
  if (!displayName || displayName.length > 80) {
    return NextResponse.json(
      { error: '成員名稱須為 1–80 字' },
      { status: 400 }
    );
  }

  const specialty =
    typeof body.specialty === 'string' ? body.specialty.trim().slice(0, 60) : '';

  const admin = createSupabaseAdminClient();
  const { data: member, error } = await admin
    .from('members')
    .insert({
      project_id: projectId,
      display_name: displayName,
      role: 'member',
      specialty,
      user_id: null,
    })
    .select('id, project_id, display_name, role, specialty, created_at')
    .single();

  if (error || !member) {
    return NextResponse.json(
      { error: error?.message ?? 'Failed to add member' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    { ok: true, member },
    { status: 201, headers: { 'Cache-Control': 'no-store' } }
  );
}
