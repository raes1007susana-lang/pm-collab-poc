import { NextRequest, NextResponse } from 'next/server';
import {
  getAuthenticatedMemberSession,
  getAuthenticatedPmUser,
} from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { todayIso } from '@/lib/dates';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { generateShareCode, normalizePlanJson } from '@/lib/types';

export const dynamic = 'force-dynamic';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
      { error: 'Unauthorized: PM login required' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const admin = createSupabaseAdminClient();
  const [ownedRes, joinedRes] = await Promise.all([
    admin
      .from('projects')
      .select(
        'id, name, purpose, deadline, deadline_label, planned, owner_user_id, plan_json, created_at, updated_at'
      )
      .eq('owner_user_id', pm.userId)
      .order('created_at', { ascending: false }),
    admin
      .from('projects')
      .select(
        'id, name, purpose, deadline, deadline_label, planned, owner_user_id, plan_json, created_at, updated_at'
      )
      .neq('owner_user_id', pm.userId)
      .contains('plan_json', { googleMembers: { [pm.userId]: {} } })
      .order('updated_at', { ascending: false }),
  ]);

  if (ownedRes.error) {
    return NextResponse.json(
      { error: ownedRes.error.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const ownedRows = ownedRes.data ?? [];
  const joinedFiltered = (joinedRes.data ?? []).filter((p) => {
    const pj = normalizePlanJson(p.plan_json);
    return Boolean(pj.googleMembers?.[pm.userId]?.memberId);
  });

  const taskStateByProject = new Map<string, ReturnType<typeof normalizePlanJson>['taskStates']>();
  for (const p of [...ownedRows, ...joinedFiltered]) {
    const pj = normalizePlanJson(p.plan_json);
    taskStateByProject.set(p.id, pj.taskStates);
  }

  const allIds = [...ownedRows.map((p) => p.id), ...joinedFiltered.map((p) => p.id)];
  const summaryMap = new Map<string, { overdueCount: number; activeTaskCount: number }>();
  if (allIds.length > 0) {
    const today = todayIso();
    const { data: taskRows } = await admin
      .from('tasks')
      .select('id, project_id, progress_status, due_date')
      .is('archived_at', null)
      .in('project_id', allIds);
    for (const row of taskRows ?? []) {
      const pStates = taskStateByProject.get(row.project_id);
      if (pStates?.[row.id]?.cancelled || pStates?.[row.id]?.trashed) continue;
      const cur = summaryMap.get(row.project_id) ?? {
        overdueCount: 0,
        activeTaskCount: 0,
      };
      if (row.progress_status !== 'done') {
        cur.activeTaskCount += 1;
        if (row.due_date && row.due_date < today) {
          cur.overdueCount += 1;
        }
      }
      summaryMap.set(row.project_id, cur);
    }
  }

  const projects = ownedRows.map((p) => {
    const stats = summaryMap.get(p.id) ?? { overdueCount: 0, activeTaskCount: 0 };
    return {
      id: p.id,
      name: p.name,
      purpose: p.purpose,
      deadline: p.deadline,
      deadline_label: p.deadline_label,
      planned: p.planned,
      owner_user_id: p.owner_user_id,
      created_at: p.created_at,
      updated_at: p.updated_at,
      overdueCount: stats.overdueCount,
      activeTaskCount: stats.activeTaskCount,
    };
  });

  const joinedProjects = joinedFiltered.map((p) => {
    const stats = summaryMap.get(p.id) ?? { overdueCount: 0, activeTaskCount: 0 };
    return {
      id: p.id,
      name: p.name,
      purpose: p.purpose,
      deadline: p.deadline,
      deadline_label: p.deadline_label,
      planned: p.planned,
      owner_user_id: p.owner_user_id,
      created_at: p.created_at,
      updated_at: p.updated_at,
      overdueCount: stats.overdueCount,
      activeTaskCount: stats.activeTaskCount,
    };
  });

  return NextResponse.json(
    {
      ok: true,
      pm: { id: pm.userId, email: pm.email, displayName: pm.displayName },
      projects,
      joinedProjects,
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
      { error: 'Unauthorized: PM login required' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: {
    name?: unknown;
    purpose?: unknown;
    scopeIn?: unknown;
    scopeOut?: unknown;
    deliverable?: unknown;
    deadline?: unknown;
    deadlineLabel?: unknown;
    planned?: unknown;
    planJson?: unknown;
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

  let deadline: string | null = null;
  if (body.deadline !== undefined && body.deadline !== null && body.deadline !== '') {
    if (typeof body.deadline !== 'string' || !DATE_RE.test(body.deadline.trim())) {
      return NextResponse.json(
        { error: 'deadline must be YYYY-MM-DD or null' },
        { status: 400 }
      );
    }
    deadline = body.deadline.trim();
  }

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
  const normalizedPlan = normalizePlanJson(body.planJson);
  if (!normalizedPlan.shareCode) {
    normalizedPlan.shareCode = generateShareCode();
  }

  const updateFields = {
    purpose: typeof body.purpose === 'string' ? body.purpose.trim().slice(0, 1000) : '',
    scope_in: typeof body.scopeIn === 'string' ? body.scopeIn.trim().slice(0, 1000) : '',
    scope_out: typeof body.scopeOut === 'string' ? body.scopeOut.trim().slice(0, 1000) : '',
    deliverable:
      typeof body.deliverable === 'string' ? body.deliverable.trim().slice(0, 500) : '',
    deadline,
    deadline_label:
      typeof body.deadlineLabel === 'string' && body.deadlineLabel.trim()
        ? body.deadlineLabel.trim().slice(0, 40)
        : 'Deadline',
    planned: typeof body.planned === 'boolean' ? body.planned : false,
    plan_json: normalizedPlan,
  };

  const { data: updatedProject, error: updErr } = await admin
    .from('projects')
    .update(updateFields)
    .eq('id', projectId)
    .eq('owner_user_id', pm.userId)
    .select(
      'id, name, purpose, scope_in, scope_out, deliverable, deadline, deadline_label, weekly_goal, weekly_note, planned, plan_json, created_at, updated_at'
    )
    .single();

  if (updErr || !updatedProject) {
    return NextResponse.json(
      { error: updErr?.message ?? 'Failed to initialize project metadata' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      project: updatedProject,
    },
    { status: 201, headers: { 'Cache-Control': 'no-store' } }
  );
}
