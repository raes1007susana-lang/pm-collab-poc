import { NextRequest, NextResponse } from 'next/server';
import { authorizeProjectAccess, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const ALLOWED_FIELDS = new Set([
  'title',
  'start_date',
  'due_date',
  'assignee_member_id',
  'progress_status',
  'progress_note',
  'blocker',
  'milestone_id',
]);

const PM_ONLY_FIELDS = new Set([
  'start_date',
  'due_date',
  'assignee_member_id',
  'milestone_id',
]);

const VALID_PROGRESS_STATUSES = new Set([
  'todo',
  'in_progress',
  'blocked',
  'done',
]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

  let body: {
    field?: unknown;
    expectedVersion?: unknown;
    value?: unknown;
    archive?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  // PM-only soft archive (preserves zero-DELETE privilege on service_role)
  if (body.archive === true) {
    if (auth.actor.role !== 'pm') {
      return NextResponse.json(
        { error: '僅 PM 可移除任務', code: 'forbidden_pm_only_field' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin
      .from('tasks')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', taskId)
      .eq('project_id', projectId)
      .is('archived_at', null)
      .select('id')
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!data) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 });
    }
    return NextResponse.json(
      { ok: true, status: 'archived', taskId },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const field = typeof body.field === 'string' ? body.field : '';
  const expectedVersion =
    typeof body.expectedVersion === 'number'
      ? Math.trunc(body.expectedVersion)
      : field === 'milestone_id'
        ? 1
        : NaN;

  if (
    !ALLOWED_FIELDS.has(field) ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return NextResponse.json(
      { error: 'Invalid field or expectedVersion' },
      { status: 400 }
    );
  }

  if (PM_ONLY_FIELDS.has(field) && auth.actor.role !== 'pm') {
    return NextResponse.json(
      {
        error: '僅 PM 可調整任務負責人、排程日期或所屬里程碑',
        code: 'forbidden_pm_only_field',
      },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const rpcParams: Record<string, unknown> = {
    p_project_id: projectId,
    p_task_id: taskId,
    p_field: field,
    p_expected_version: expectedVersion,
    p_new_title: null,
    p_new_start_date: null,
    p_new_due_date: null,
    p_new_assignee_member_id: null,
    p_new_progress_status: null,
    p_new_progress_note: null,
    p_new_blocker: null,
    p_new_milestone_id: null,
  };

  if (field === 'title') {
    if (typeof body.value !== 'string' || !body.value.trim()) {
      return NextResponse.json({ error: '任務名稱不可為空' }, { status: 400 });
    }
    rpcParams.p_new_title = body.value.trim();
  } else if (field === 'start_date') {
    if (
      body.value !== null &&
      body.value !== '' &&
      (typeof body.value !== 'string' || !DATE_RE.test(body.value))
    ) {
      return NextResponse.json(
        { error: 'start_date must be YYYY-MM-DD or null' },
        { status: 400 }
      );
    }
    rpcParams.p_new_start_date = body.value ? body.value : null;
  } else if (field === 'due_date') {
    if (
      body.value !== null &&
      body.value !== '' &&
      (typeof body.value !== 'string' || !DATE_RE.test(body.value))
    ) {
      return NextResponse.json(
        { error: 'due_date must be YYYY-MM-DD or null' },
        { status: 400 }
      );
    }
    rpcParams.p_new_due_date = body.value ? body.value : null;
  } else if (field === 'assignee_member_id') {
    if (body.value !== null && body.value !== '') {
      if (typeof body.value !== 'string' || !UUID_REGEX.test(body.value)) {
        return NextResponse.json(
          { error: 'Invalid assignee_member_id' },
          { status: 400 }
        );
      }
      rpcParams.p_new_assignee_member_id = body.value;
    } else {
      rpcParams.p_new_assignee_member_id = null;
    }
  } else if (field === 'progress_status') {
    if (
      typeof body.value !== 'string' ||
      !VALID_PROGRESS_STATUSES.has(body.value)
    ) {
      return NextResponse.json(
        { error: 'Invalid progress_status' },
        { status: 400 }
      );
    }
    rpcParams.p_new_progress_status = body.value;
  } else if (field === 'progress_note') {
    if (typeof body.value !== 'string' || body.value.length > 500) {
      return NextResponse.json(
        { error: '進度說明須為 500 字以內' },
        { status: 400 }
      );
    }
    rpcParams.p_new_progress_note = body.value;
  } else if (field === 'blocker') {
    if (typeof body.value !== 'string' || body.value.length > 500) {
      return NextResponse.json(
        { error: '卡關說明須為 500 字以內' },
        { status: 400 }
      );
    }
    rpcParams.p_new_blocker = body.value;
  } else if (field === 'milestone_id') {
    rpcParams.p_new_milestone_id =
      typeof body.value === 'string' && body.value.trim()
        ? body.value.trim().slice(0, 80)
        : null;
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

  if (data?.status === 'invalid_assignee') {
    return NextResponse.json(
      { error: '指定的負責人不存在於此專案中' },
      { status: 400 }
    );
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
