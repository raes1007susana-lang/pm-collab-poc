import { NextRequest, NextResponse } from 'next/server';
import { authorizeProjectAccess, requirePmOwner, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { generateShareCode, normalizePlanJson } from '@/lib/types';

export const dynamic = 'force-dynamic';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
      .select(
        'id, name, purpose, scope_in, scope_out, deliverable, deadline, deadline_label, weekly_goal, weekly_note, planned, plan_json, created_at, updated_at'
      )
      .eq('id', projectId)
      .maybeSingle(),
    admin
      .from('tasks')
      .select(
        'id, project_id, milestone_id, title, title_version, start_date, start_date_version, due_date, due_date_version, assignee_member_id, assignee_version, progress_status, progress_status_version, progress_note, progress_note_version, blocker, blocker_version, created_at, updated_at'
      )
      .eq('project_id', projectId)
      .is('archived_at', null)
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
      .select('id, display_name, role, specialty')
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

  const planJson = normalizePlanJson(projRes.data.plan_json);

  if (auth.actor.role === 'pm') {
    // Ensure legacy/existing projects get a permanent share code automatically
    if (!planJson.shareCode) {
      planJson.shareCode = generateShareCode();
      await admin
        .from('projects')
        .update({ plan_json: planJson })
        .eq('id', projectId)
        .eq('owner_user_id', auth.actor.userId);
    }

    const [memRes, invRes] = await Promise.all([
      admin
        .from('members')
        .select('id, project_id, display_name, role, specialty, created_at')
        .eq('project_id', projectId)
        .order('created_at', { ascending: true }),
      admin
        .from('invitations')
        .select('id, project_id, member_id, expires_at, revoked_at, created_at')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false }),
    ]);

    if (memRes.error || invRes.error) {
      return NextResponse.json(
        {
          error:
            memRes.error?.message ||
            invRes.error?.message ||
            'Failed to load PM management data',
        },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    members = memRes.data ?? [];
    invitations = invRes.data ?? [];
  }

  // Strip shareCode & googleMembers emails from non-PM actors, while keeping member-safe nicknames, task lifecycle states & closure status
  const visiblePlanJson =
    auth.actor.role === 'pm'
      ? planJson
      : {
          phases: planJson.phases,
          milestones: planJson.milestones,
          dependencies: planJson.dependencies,
          taskAssignees: planJson.taskAssignees,
          memberRoles: planJson.memberRoles,
          memberNicknames: planJson.memberNicknames,
          taskStates: planJson.taskStates,
          wbsNodes: planJson.wbsNodes,
          projectType: planJson.projectType,
          ...(planJson.closed ? { closed: true } : {}),
          ...(planJson.closedAt ? { closedAt: planJson.closedAt } : {}),
          ...(planJson.verifiedMilestones
            ? { verifiedMilestones: planJson.verifiedMilestones }
            : {}),
        };

  const emailByMemberId = new Map<string, string>();
  if (planJson.googleMembers) {
    for (const gm of Object.values(planJson.googleMembers)) {
      if (gm.memberId && gm.email) {
        emailByMemberId.set(gm.memberId, gm.email);
      }
    }
  }

  const enrichedAssignees = (assigneesRes.data ?? []).map((a) => {
    const gmEmail = emailByMemberId.get(a.id);
    const fallbackEmail =
      a.role === 'pm' && auth.actor.role === 'pm'
        ? auth.actor.email
        : a.display_name.includes('@')
          ? a.display_name
          : undefined;
    const resolvedEmail = gmEmail || fallbackEmail;
    return {
      ...a,
      ...(resolvedEmail ? { email: resolvedEmail } : {}),
    };
  });

  const normalizedProject = {
    ...projRes.data,
    plan_json: visiblePlanJson,
  };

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
      project: normalizedProject,
      assignees: enrichedAssignees,
      tasks: tasksRes.data ?? [],
      subtasks: subtasksRes.data ?? [],
      ...(auth.actor.role === 'pm' ? { members, invitations } : {}),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}

/**
 * PM-only: Update project definition, independent Project Deadline (or set null for 無固定期限),
 * weekly goal, planned state, phases/milestones structure, share code rotation, or Google member removal.
 * NEVER modifies individual task dates.
 */
export async function PATCH(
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

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const updates: Record<string, unknown> = {};

  if ('name' in body) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 120) {
      return NextResponse.json({ error: '專案名稱須為 1–120 字' }, { status: 400 });
    }
    updates.name = name;
  }
  if ('purpose' in body && typeof body.purpose === 'string') {
    updates.purpose = body.purpose.trim().slice(0, 1000);
  }
  if ('scopeIn' in body && typeof body.scopeIn === 'string') {
    updates.scope_in = body.scopeIn.trim().slice(0, 1000);
  }
  if ('scopeOut' in body && typeof body.scopeOut === 'string') {
    updates.scope_out = body.scopeOut.trim().slice(0, 1000);
  }
  if ('deliverable' in body && typeof body.deliverable === 'string') {
    updates.deliverable = body.deliverable.trim().slice(0, 500);
  }
  if ('deadline' in body) {
    if (body.deadline === null || body.deadline === '') {
      updates.deadline = null;
    } else if (typeof body.deadline === 'string' && DATE_RE.test(body.deadline.trim())) {
      updates.deadline = body.deadline.trim();
    } else {
      return NextResponse.json(
        { error: 'deadline must be YYYY-MM-DD or null' },
        { status: 400 }
      );
    }
  }
  if ('deadlineLabel' in body && typeof body.deadlineLabel === 'string') {
    updates.deadline_label = body.deadlineLabel.trim().slice(0, 40) || 'Deadline';
  }
  if ('weeklyGoal' in body && typeof body.weeklyGoal === 'string') {
    updates.weekly_goal = body.weeklyGoal.trim().slice(0, 300);
  }
  if ('weeklyNote' in body && typeof body.weeklyNote === 'string') {
    updates.weekly_note = body.weeklyNote.trim().slice(0, 500);
  }
  if ('planned' in body && typeof body.planned === 'boolean') {
    updates.planned = body.planned;
  }

  const needExistingPlan =
    'planJson' in body ||
    body.regenerateShareCode === true ||
    typeof body.removeGoogleUserId === 'string';

  if (needExistingPlan) {
    const { data: existingProj } = await admin
      .from('projects')
      .select('plan_json')
      .eq('id', projectId)
      .eq('owner_user_id', auth.pm.userId)
      .maybeSingle();

    const existingPlan = normalizePlanJson(existingProj?.plan_json);
    const nextPlan =
      'planJson' in body
        ? {
            ...normalizePlanJson(body.planJson),
            // Always preserve server-managed shareCode & googleMembers unless explicitly changed
            shareCode: existingPlan.shareCode || generateShareCode(),
            ...(existingPlan.googleMembers
              ? { googleMembers: existingPlan.googleMembers }
              : {}),
          }
        : { ...existingPlan };

    if (body.regenerateShareCode === true) {
      nextPlan.shareCode = generateShareCode();
    }

    if (
      typeof body.removeGoogleUserId === 'string' &&
      body.removeGoogleUserId.trim()
    ) {
      const uidToRemove = body.removeGoogleUserId.trim();
      if (nextPlan.googleMembers && nextPlan.googleMembers[uidToRemove]) {
        const updatedMembers = { ...nextPlan.googleMembers };
        delete updatedMembers[uidToRemove];
        nextPlan.googleMembers = updatedMembers;
      }
    }

    if (nextPlan.closed === true && !existingPlan.closed) {
      const { data: activeRows } = await admin
        .from('tasks')
        .select('id, progress_status')
        .eq('project_id', projectId)
        .is('archived_at', null);

      const states = nextPlan.taskStates ?? {};
      const eligible = (activeRows ?? []).filter(
        (t) => !states[t.id]?.cancelled && !states[t.id]?.trashed
      );
      const pending = eligible.filter(
        (t) => t.progress_status !== 'done' || Boolean(states[t.id]?.handoffStage)
      );

      if (eligible.length === 0) {
        return NextResponse.json(
          { error: '至少需要一項已完成的任務才能結案。' },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      if (pending.length > 0) {
        return NextResponse.json(
          { error: `尚有 ${pending.length} 項有效任務未驗收完成，結案前請先處理或取消。` },
          { status: 409, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      nextPlan.closedAt = nextPlan.closedAt || new Date().toISOString();
    }

    updates.plan_json = nextPlan;
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 });
  }

  const { data: project, error } = await admin
    .from('projects')
    .update(updates)
    .eq('id', projectId)
    .eq('owner_user_id', auth.pm.userId)
    .select(
      'id, name, purpose, scope_in, scope_out, deliverable, deadline, deadline_label, weekly_goal, weekly_note, planned, plan_json, created_at, updated_at'
    )
    .single();

  if (error || !project) {
    return NextResponse.json(
      { error: error?.message ?? 'Failed to update project' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      project: {
        ...project,
        plan_json: normalizePlanJson(project.plan_json),
      },
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
