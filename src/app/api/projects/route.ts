import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  getAuthenticatedMemberSession,
  getAuthenticatedPmUser,
} from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const pm = await getAuthenticatedPmUser();
  if (!pm) {
    const memberCheck = await getAuthenticatedMemberSession(request);
    if (memberCheck.session) {
      return NextResponse.json(
        { error: 'Forbidden: members cannot list PM projects' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      { error: 'Unauthorized: PM Google login required' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: projects, error } = await admin
    .from('projects')
    .select('id, name, owner_user_id, created_at, updated_at')
    .eq('owner_user_id', pm.userId)
    .order('created_at', { ascending: false });

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      pm: { id: pm.userId, email: pm.email, displayName: pm.displayName },
      projects: projects ?? [],
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(request: NextRequest) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const pm = await getAuthenticatedPmUser();
  if (!pm) {
    const memberCheck = await getAuthenticatedMemberSession(request);
    if (memberCheck.session) {
      return NextResponse.json(
        { error: 'Forbidden: members cannot create projects' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      { error: 'Unauthorized: PM Google login required' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: {
    name?: unknown;
    initialTaskTitle?: unknown;
    initialDueDate?: unknown;
    initialSubtaskTitle?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 120) {
    return NextResponse.json(
      { error: '專案名稱須為 1–120 字' },
      { status: 400 }
    );
  }

  const initialTaskTitle =
    typeof body.initialTaskTitle === 'string' && body.initialTaskTitle.trim()
      ? body.initialTaskTitle.trim()
      : '虛構測試任務 #1';
  const initialDueDate =
    typeof body.initialDueDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(body.initialDueDate)
      ? body.initialDueDate
      : '2026-12-31';
  const initialSubtaskTitle =
    typeof body.initialSubtaskTitle === 'string' && body.initialSubtaskTitle.trim()
      ? body.initialSubtaskTitle.trim()
      : '虛構測試子任務 #1';

  const admin = createSupabaseAdminClient();
  const { data: created, error: createErr } = await admin.rpc(
    'poc_create_project_with_owner',
    {
      p_name: name,
      p_owner_user_id: pm.userId,
      p_owner_display_name: pm.displayName,
    }
  );

  if (createErr || !created?.project?.id) {
    return NextResponse.json(
      { error: createErr?.message ?? 'Failed to create project' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const projectId: string = created.project.id;

  const { data: task, error: taskErr } = await admin
    .from('tasks')
    .insert({
      project_id: projectId,
      title: initialTaskTitle,
      due_date: initialDueDate,
    })
    .select(
      'id, project_id, title, title_version, due_date, due_date_version, updated_at'
    )
    .single();

  if (taskErr || !task) {
    return NextResponse.json(
      { error: taskErr?.message ?? 'Failed to create initial task' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { data: subtaskRpc, error: subErr } = await admin.rpc(
    'poc_create_subtask_idempotent',
    {
      p_project_id: projectId,
      p_task_id: task.id,
      p_title: initialSubtaskTitle,
      p_client_request_id: randomUUID(),
    }
  );

  if (subErr || !subtaskRpc?.subtask) {
    return NextResponse.json(
      { error: subErr?.message ?? 'Failed to create initial subtask' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      project: created.project,
      task,
      subtask: subtaskRpc.subtask,
    },
    { status: 201, headers: { 'Cache-Control': 'no-store' } }
  );
}
