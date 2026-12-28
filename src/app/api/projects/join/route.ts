import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedPmUser } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { normalizePlanJson } from '@/lib/types';

export const dynamic = 'force-dynamic';

/**
 * Allows any Google-authenticated user with a valid project Share Code
 * to permanently join that project as a collaborator (no timed invite links needed).
 */
export async function POST(request: NextRequest) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const user = await getAuthenticatedPmUser();
  if (!user) {
    return NextResponse.json(
      {
        error: '請先使用 Google 帳號登入後再輸入分享碼加入專案。',
        code: 'login_required',
      },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: { shareCode?: unknown; displayName?: unknown };
  try {
    body = (await request.json()) as { shareCode?: unknown; displayName?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const shareCode =
    typeof body.shareCode === 'string'
      ? body.shareCode.trim().toUpperCase()
      : '';

  if (!shareCode || shareCode.length < 4 || shareCode.length > 32) {
    return NextResponse.json(
      { error: '請輸入正確的專案分享碼（例如 PM-7K3M-9W）。' },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: matchedProjects, error: findErr } = await admin
    .from('projects')
    .select('id, name, owner_user_id, plan_json')
    .contains('plan_json', { shareCode })
    .limit(1);

  if (findErr) {
    return NextResponse.json(
      { error: findErr.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const project = matchedProjects?.[0];
  if (!project) {
    return NextResponse.json(
      { error: '找不到對應的專案分享碼，請確認大小寫或向 PM 確認最新分享碼。' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // If the user is already the PM owner of this project
  if (project.owner_user_id === user.userId) {
    return NextResponse.json(
      {
        ok: true,
        projectId: project.id,
        projectName: project.name,
        role: 'pm',
        alreadyMember: true,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const planJson = normalizePlanJson(project.plan_json);
  const existingEntry = planJson.googleMembers?.[user.userId];
  if (existingEntry?.memberId) {
    const { data: memCheck } = await admin
      .from('members')
      .select('id')
      .eq('id', existingEntry.memberId)
      .eq('project_id', project.id)
      .maybeSingle();

    if (memCheck) {
      return NextResponse.json(
        {
          ok: true,
          projectId: project.id,
          projectName: project.name,
          role: 'member',
          alreadyMember: true,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }

  const cleanDisplayName =
    (typeof body.displayName === 'string' && body.displayName.trim()) ||
    user.displayName ||
    user.email ||
    '協作成員';

  const { data: createdMember, error: memErr } = await admin
    .from('members')
    .insert({
      project_id: project.id,
      display_name: cleanDisplayName.slice(0, 80),
      role: 'member',
      specialty: 'Google 協作者',
      user_id: null,
    })
    .select('id, display_name')
    .single();

  if (memErr || !createdMember) {
    return NextResponse.json(
      { error: memErr?.message ?? '無法建立專案成員資料' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const nextPlan = {
    ...planJson,
    googleMembers: {
      ...(planJson.googleMembers ?? {}),
      [user.userId]: {
        memberId: createdMember.id,
        email: user.email,
        displayName: createdMember.display_name,
        joinedAt: new Date().toISOString(),
      },
    },
  };

  const { error: updErr } = await admin
    .from('projects')
    .update({ plan_json: nextPlan })
    .eq('id', project.id);

  if (updErr) {
    return NextResponse.json(
      { error: updErr.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      projectId: project.id,
      projectName: project.name,
      role: 'member',
      memberId: createdMember.id,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
