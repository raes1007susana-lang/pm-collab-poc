import { NextRequest, NextResponse } from 'next/server';
import { requirePmOwner, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

/**
 * PM-only: Save or update a planning draft (does not modify official tasks).
 */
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

  let body: {
    taskId?: unknown;
    draftDueDate?: unknown;
    draftNote?: unknown;
    baseDueDateVersion?: unknown;
    draftId?: unknown;
    expectedDraftVersion?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
  if (!UUID_REGEX.test(taskId)) {
    return NextResponse.json({ error: 'Invalid taskId' }, { status: 400 });
  }

  const draftDueDate =
    body.draftDueDate === null
      ? null
      : typeof body.draftDueDate === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(body.draftDueDate)
        ? body.draftDueDate
        : undefined;

  if (draftDueDate === undefined) {
    return NextResponse.json(
      { error: 'draftDueDate must be YYYY-MM-DD or null' },
      { status: 400 }
    );
  }

  const draftId =
    typeof body.draftId === 'string' && UUID_REGEX.test(body.draftId)
      ? body.draftId
      : null;

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc('poc_save_plan_draft', {
    p_project_id: projectId,
    p_task_id: taskId,
    p_pm_user_id: auth.pm.userId,
    p_draft_due_date: draftDueDate,
    p_draft_note: typeof body.draftNote === 'string' ? body.draftNote : '',
    p_base_due_date_version:
      typeof body.baseDueDateVersion === 'number'
        ? Math.trunc(body.baseDueDateVersion)
        : null,
    p_draft_id: draftId,
    p_expected_draft_version:
      typeof body.expectedDraftVersion === 'number'
        ? Math.trunc(body.expectedDraftVersion)
        : null,
  });

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (data?.status === 'forbidden') {
    return NextResponse.json(data, { status: 403 });
  }
  if (data?.status === 'draft_conflict' || data?.status === 'task_conflict') {
    return NextResponse.json(data, { status: 409 });
  }
  if (
    data?.status === 'task_not_found' ||
    data?.status === 'draft_not_found'
  ) {
    return NextResponse.json(data, { status: 404 });
  }

  return NextResponse.json(data, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}

/**
 * PM-only: Confirm and atomically publish a planning draft to official tasks.
 */
export async function PUT(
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

  let body: {
    draftId?: unknown;
    expectedDraftVersion?: unknown;
    expectedDueDateVersion?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const draftId = typeof body.draftId === 'string' ? body.draftId.trim() : '';
  const expectedDraftVersion =
    typeof body.expectedDraftVersion === 'number'
      ? Math.trunc(body.expectedDraftVersion)
      : NaN;

  if (
    !UUID_REGEX.test(draftId) ||
    !Number.isInteger(expectedDraftVersion) ||
    expectedDraftVersion < 1
  ) {
    return NextResponse.json(
      { error: 'Invalid draftId or expectedDraftVersion' },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc('poc_publish_plan_draft', {
    p_project_id: projectId,
    p_draft_id: draftId,
    p_pm_user_id: auth.pm.userId,
    p_expected_draft_version: expectedDraftVersion,
    p_expected_due_date_version:
      typeof body.expectedDueDateVersion === 'number'
        ? Math.trunc(body.expectedDueDateVersion)
        : null,
  });

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (data?.status === 'forbidden') {
    return NextResponse.json(data, { status: 403 });
  }
  if (data?.status === 'draft_conflict' || data?.status === 'task_conflict') {
    return NextResponse.json(data, { status: 409 });
  }
  if (
    data?.status === 'draft_not_found' ||
    data?.status === 'task_not_found'
  ) {
    return NextResponse.json(data, { status: 404 });
  }

  return NextResponse.json(data, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
