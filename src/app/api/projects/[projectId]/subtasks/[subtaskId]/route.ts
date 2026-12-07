import { NextRequest, NextResponse } from 'next/server';
import { authorizeProjectAccess, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; subtaskId: string }> }
) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const { projectId, subtaskId } = await context.params;
  if (!UUID_REGEX.test(projectId) || !UUID_REGEX.test(subtaskId)) {
    return NextResponse.json({ error: 'Invalid UUID' }, { status: 400 });
  }

  const auth = await authorizeProjectAccess(request, projectId);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.message, code: auth.code },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: { completed?: unknown; expectedVersion?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const expectedVersion =
    typeof body.expectedVersion === 'number'
      ? Math.trunc(body.expectedVersion)
      : NaN;

  if (
    typeof body.completed !== 'boolean' ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return NextResponse.json(
      { error: 'Invalid completed or expectedVersion' },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc('poc_patch_subtask_completed', {
    p_project_id: projectId,
    p_subtask_id: subtaskId,
    p_expected_version: expectedVersion,
    p_completed: body.completed,
  });

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (data?.status === 'not_found') {
    return NextResponse.json({ error: 'Subtask not found' }, { status: 404 });
  }

  if (data?.status === 'conflict') {
    return NextResponse.json(data, {
      status: 409,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  return NextResponse.json(data, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
