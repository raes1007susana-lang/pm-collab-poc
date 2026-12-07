import { NextRequest, NextResponse } from 'next/server';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  getOrCreateStageBTestPmUserId,
  isStageBAuthorized,
} from '@/lib/stage-b-auth';

export const dynamic = 'force-dynamic';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; taskId: string }> }
) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  if (!isStageBAuthorized(request)) {
    return NextResponse.json(
      { error: 'Unauthorized: Stage B restricted test access required' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { projectId, taskId } = await context.params;
  if (!UUID_REGEX.test(projectId) || !UUID_REGEX.test(taskId)) {
    return NextResponse.json({ error: 'Invalid UUID' }, { status: 400 });
  }

  let body: {
    field?: unknown;
    expectedVersion?: unknown;
    value?: unknown;
  };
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

  try {
    const pm = await getOrCreateStageBTestPmUserId();
    const admin = createSupabaseAdminClient();

    const { data: project, error: projErr } = await admin
      .from('projects')
      .select('id, owner_user_id')
      .eq('id', projectId)
      .maybeSingle();

    if (projErr) {
      throw new Error(projErr.message);
    }

    if (!project || project.owner_user_id !== pm.userId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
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
          { error: 'title cannot be empty' },
          { status: 400 }
        );
      }
      rpcParams.p_new_title = body.value.trim();
    } else {
      if (
        body.value !== null &&
        (typeof body.value !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(body.value))
      ) {
        return NextResponse.json(
          { error: 'due_date must be YYYY-MM-DD or null' },
          { status: 400 }
        );
      }
      rpcParams.p_new_due_date = body.value;
    }

    const { data: result, error: rpcErr } = await admin.rpc(
      'poc_patch_task_field',
      rpcParams
    );

    if (rpcErr) {
      throw new Error(rpcErr.message);
    }

    if (result?.status === 'not_found') {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }

    if (result?.status === 'conflict') {
      return NextResponse.json(result, {
        status: 409,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    return NextResponse.json(result, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Database patch failed';
    return NextResponse.json(
      { error: message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
