import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  getOrCreateStageBTestPmUserId,
  isStageBAuthorized,
} from '@/lib/stage-b-auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (!isStageBAuthorized(request)) {
    return NextResponse.json(
      { error: 'Unauthorized: Stage B restricted test access required' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const pm = await getOrCreateStageBTestPmUserId();
    const admin = createSupabaseAdminClient();

    const { data: projects, error: projErr } = await admin
      .from('projects')
      .select('id, name, owner_user_id, created_at, updated_at')
      .eq('owner_user_id', pm.userId)
      .order('created_at', { ascending: false });

    if (projErr) {
      throw new Error(projErr.message);
    }

    const projectIds = (projects ?? []).map((p) => p.id);

    const { data: tasks, error: taskErr } = projectIds.length
      ? await admin
          .from('tasks')
          .select(
            'id, project_id, title, title_version, due_date, due_date_version, updated_at'
          )
          .in('project_id', projectIds)
          .order('created_at', { ascending: true })
      : { data: [], error: null };

    if (taskErr) {
      throw new Error(taskErr.message);
    }

    const { data: subtasks, error: subErr } = projectIds.length
      ? await admin
          .from('subtasks')
          .select(
            'id, task_id, project_id, title, completed, completed_version, updated_at'
          )
          .in('project_id', projectIds)
          .order('created_at', { ascending: true })
      : { data: [], error: null };

    if (subErr) {
      throw new Error(subErr.message);
    }

    return NextResponse.json(
      {
        ok: true,
        testPmUserId: pm.userId,
        projects: projects ?? [],
        tasks: tasks ?? [],
        subtasks: subtasks ?? [],
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Database read failed';
    return NextResponse.json(
      { error: message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export async function POST(request: NextRequest) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  if (!isStageBAuthorized(request)) {
    return NextResponse.json(
      { error: 'Unauthorized: Stage B restricted test access required' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: {
    projectName?: unknown;
    taskTitle?: unknown;
    dueDate?: unknown;
    subtaskTitle?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const projectName =
    typeof body.projectName === 'string' && body.projectName.trim()
      ? body.projectName.trim()
      : 'POC 虛構測試專案';
  const taskTitle =
    typeof body.taskTitle === 'string' && body.taskTitle.trim()
      ? body.taskTitle.trim()
      : '虛構測試任務 #1';
  const dueDate =
    typeof body.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate)
      ? body.dueDate
      : '2026-12-31';
  const subtaskTitle =
    typeof body.subtaskTitle === 'string' && body.subtaskTitle.trim()
      ? body.subtaskTitle.trim()
      : '虛構測試子任務 #1';

  try {
    const pm = await getOrCreateStageBTestPmUserId();
    const admin = createSupabaseAdminClient();

    const { data: createdProject, error: projRpcErr } = await admin.rpc(
      'poc_create_project_with_owner',
      {
        p_name: projectName,
        p_owner_user_id: pm.userId,
        p_owner_display_name: 'POC Test PM',
      }
    );

    if (projRpcErr || !createdProject?.project?.id) {
      throw new Error(projRpcErr?.message ?? 'Failed to create project');
    }

    const projectId: string = createdProject.project.id;

    const { data: task, error: taskErr } = await admin
      .from('tasks')
      .insert({
        project_id: projectId,
        title: taskTitle,
        due_date: dueDate,
      })
      .select(
        'id, project_id, title, title_version, due_date, due_date_version, updated_at'
      )
      .single();

    if (taskErr || !task) {
      throw new Error(taskErr?.message ?? 'Failed to create task');
    }

    const { data: subtaskRpc, error: subtaskErr } = await admin.rpc(
      'poc_create_subtask_idempotent',
      {
        p_project_id: projectId,
        p_task_id: task.id,
        p_title: subtaskTitle,
        p_client_request_id: randomUUID(),
      }
    );

    if (subtaskErr || !subtaskRpc?.subtask) {
      throw new Error(subtaskErr?.message ?? 'Failed to create subtask');
    }

    return NextResponse.json(
      {
        ok: true,
        project: createdProject.project,
        pmMember: createdProject.pm_member,
        task,
        subtask: subtaskRpc.subtask,
      },
      { status: 201, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Database write failed';
    return NextResponse.json(
      { error: message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
