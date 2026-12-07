import { NextRequest, NextResponse } from 'next/server';
import { authorizeProjectAccess, UUID_REGEX } from '@/lib/auth';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await context.params;
  if (!UUID_REGEX.test(projectId)) {
    return NextResponse.json({ error: 'Invalid projectId' }, { status: 400 });
  }

  const auth = await authorizeProjectAccess(request, projectId);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.message, code: auth.code },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const admin = createSupabaseAdminClient();

  const [projRes, tasksRes, subtasksRes, assigneesRes] = await Promise.all([
    admin
      .from('projects')
      .select('id, name, created_at, updated_at')
      .eq('id', projectId)
      .maybeSingle(),
    admin
      .from('tasks')
      .select(
        'id, project_id, title, title_version, due_date, due_date_version, assignee_member_id, assignee_version, progress_status, progress_status_version, progress_note, progress_note_version, created_at, updated_at'
      )
      .eq('project_id', projectId)
      .order('created_at', { ascending: true }),
    admin
      .from('subtasks')
      .select(
        'id, task_id, project_id, title, title_version, completed, completed_version, updated_at'
      )
      .eq('project_id', projectId)
      .order('created_at', { ascending: true }),
    admin
      .from('members')
      .select('id, display_name, role')
      .eq('project_id', projectId)
      .order('created_at', { ascending: true }),
  ]);

  if (
    projRes.error ||
    tasksRes.error ||
    subtasksRes.error ||
    assigneesRes.error
  ) {
    return NextResponse.json(
      {
        error:
          projRes.error?.message ||
          tasksRes.error?.message ||
          subtasksRes.error?.message ||
          assigneesRes.error?.message ||
          'Database error',
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (!projRes.data) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }

  let members: unknown[] | undefined;
  let invitations: unknown[] | undefined;
  let activeDrafts: unknown[] | undefined;

  // PM-only management data (invitations, full member admin, drafts) is NEVER returned to members
  if (auth.actor.role === 'pm') {
    const [memRes, invRes, draftRes] = await Promise.all([
      admin
        .from('members')
        .select('id, project_id, display_name, role, created_at')
        .eq('project_id', projectId)
        .order('created_at', { ascending: true }),
      admin
        .from('invitations')
        .select('id, project_id, member_id, expires_at, revoked_at, created_at')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false }),
      admin
        .from('plan_drafts')
        .select(
          'id, project_id, task_id, draft_due_date, draft_note, draft_version, base_due_date_version, status, published_at, updated_at'
        )
        .eq('project_id', projectId)
        .eq('status', 'draft')
        .order('updated_at', { ascending: false }),
    ]);

    if (memRes.error || invRes.error || draftRes.error) {
      return NextResponse.json(
        {
          error:
            memRes.error?.message ||
            invRes.error?.message ||
            draftRes.error?.message ||
            'Failed to load PM management data',
        },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    members = memRes.data ?? [];
    invitations = invRes.data ?? [];
    activeDrafts = draftRes.data ?? [];
  }

  return NextResponse.json(
    {
      ok: true,
      serverTime: new Date().toISOString(),
      actor:
        auth.actor.role === 'pm'
          ? {
              role: 'pm',
              displayName: auth.actor.displayName,
              email: auth.actor.email,
              projectId: auth.actor.projectId,
            }
          : {
              role: 'member',
              memberId: auth.actor.memberId,
              displayName: auth.actor.displayName,
              projectId: auth.actor.projectId,
              expiresAt: auth.actor.expiresAt,
            },
      project: projRes.data,
      assignees: assigneesRes.data ?? [],
      tasks: tasksRes.data ?? [],
      subtasks: subtasksRes.data ?? [],
      ...(auth.actor.role === 'pm'
        ? { members, invitations, activeDrafts }
        : {}),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
