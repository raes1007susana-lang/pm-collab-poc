import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requirePmOwner, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

/**
 * PM-only: Create a new task with optional assignee, due date, and initial subtask.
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
    title?: unknown;
    assigneeMemberId?: unknown;
    dueDate?: unknown;
    initialSubtaskTitle?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 200) {
    return NextResponse.json(
      { error: '任務名稱須為 1–200 字' },
      { status: 400 }
    );
  }

  let assigneeMemberId: string | null = null;
  if (body.assigneeMemberId !== undefined && body.assigneeMemberId !== null && body.assigneeMemberId !== '') {
    if (
      typeof body.assigneeMemberId !== 'string' ||
      !UUID_REGEX.test(body.assigneeMemberId.trim())
    ) {
      return NextResponse.json(
        { error: 'Invalid assigneeMemberId' },
        { status: 400 }
      );
    }
    assigneeMemberId = body.assigneeMemberId.trim();
  }

  let dueDate: string | null = null;
  if (body.dueDate !== undefined && body.dueDate !== null && body.dueDate !== '') {
    if (
      typeof body.dueDate !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate.trim())
    ) {
      return NextResponse.json(
        { error: 'dueDate must be YYYY-MM-DD or null' },
        { status: 400 }
      );
    }
    dueDate = body.dueDate.trim();
  }

  const admin = createSupabaseAdminClient();

  if (assigneeMemberId) {
    const { data: mem, error: memErr } = await admin
      .from('members')
      .select('id')
      .eq('id', assigneeMemberId)
      .eq('project_id', projectId)
      .maybeSingle();

    if (memErr) {
      return NextResponse.json({ error: memErr.message }, { status: 500 });
    }
    if (!mem) {
      return NextResponse.json(
        { error: '指定的負責人不存在於此專案中' },
        { status: 400 }
      );
    }
  }

  const { data: task, error: taskErr } = await admin
    .from('tasks')
    .insert({
      project_id: projectId,
      title,
      due_date: dueDate,
      assignee_member_id: assigneeMemberId,
      progress_status: 'todo',
      progress_note: '',
    })
    .select(
      'id, project_id, title, title_version, due_date, due_date_version, assignee_member_id, assignee_version, progress_status, progress_status_version, progress_note, progress_note_version, created_at, updated_at'
    )
    .single();

  if (taskErr || !task) {
    return NextResponse.json(
      { error: taskErr?.message ?? 'Failed to create task' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let subtask = null;
  const initialSubtaskTitle =
    typeof body.initialSubtaskTitle === 'string'
      ? body.initialSubtaskTitle.trim()
      : '';

  if (initialSubtaskTitle) {
    const { data: subRpc, error: subErr } = await admin.rpc(
      'poc_create_subtask_idempotent',
      {
        p_project_id: projectId,
        p_task_id: task.id,
        p_title: initialSubtaskTitle,
        p_client_request_id: randomUUID(),
      }
    );
    if (subErr) {
      return NextResponse.json(
        { error: subErr.message },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    subtask = subRpc?.subtask ?? null;
  }

  return NextResponse.json(
    { ok: true, task, subtask },
    { status: 201, headers: { 'Cache-Control': 'no-store' } }
  );
}
