import { NextRequest, NextResponse } from 'next/server';
import { authorizeProjectAccess, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; taskId: string }> }
) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const { projectId, taskId } = await context.params;
  if (!UUID_REGEX.test(projectId) || !UUID_REGEX.test(taskId)) {
    return NextResponse.json({ error: 'Invalid UUID' }, { status: 400 });
  }

  const auth = await authorizeProjectAccess(request, projectId);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.message, code: auth.code },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: { field?: unknown; expectedVersion?: unknown; value?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const field = body.field;
  const expectedVersion =
    typeof body.expectedVersion === 'number'
      ? Math.trunc(body.expectedVersion)
      : NaN;

  if (
    (field !== 'title' && field !== 'due_date') ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return NextResponse.json(
      { error: 'Invalid field or expectedVersion' },
      { status: 400 }
    );
  }

  const rpcParams: Record<string, unknown> = {
    p_project_id: projectId,
    p_task_id: taskId,
    p_field: field,
    p_expected_version: expectedVersion,
    p_new_title: null,
    p_new_due_date: null,
  };

  if (field === 'title') {
    if (typeof body.value !== 'string' || !body.value.trim()) {
      return NextResponse.json(
        { error: 'Task title cannot be empty' },
        { status: 400 }
      );
    }
    rpcParams.p_new_title = body.value.trim();
  } else {
    if (
      body.value !== null &&
      (typeof body.value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.value))
    ) {
      return NextResponse.json(
        { error: 'due_date must be YYYY-MM-DD or null' },
        { status: 400 }
      );
    }
    rpcParams.p_new_due_date = body.value;
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc('poc_patch_task_field', rpcParams);

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (data?.status === 'not_found') {
    return NextResponse.json({ error: 'Task not found' }, { status: 404 });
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
