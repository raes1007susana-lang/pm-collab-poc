import { NextRequest, NextResponse } from 'next/server';
import { requirePmOwner, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { generateHighEntropyToken, sha256Hex } from '@/lib/tokens';

export const dynamic = 'force-dynamic';

function resolveBaseUrl(request: NextRequest): string {
  const configured = process.env.APP_BASE_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  const url = new URL(request.url);
  return url.origin;
}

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

  let body: { memberId?: unknown; ttlDays?: unknown; expiresAtDate?: unknown };
  try {
    body = (await request.json()) as {
      memberId?: unknown;
      ttlDays?: unknown;
      expiresAtDate?: unknown;
    };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const memberId = typeof body.memberId === 'string' ? body.memberId.trim() : '';
  if (!UUID_REGEX.test(memberId)) {
    return NextResponse.json({ error: 'Invalid memberId' }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();
  const { data: member, error: memErr } = await admin
    .from('members')
    .select('id, project_id, display_name, role')
    .eq('id', memberId)
    .eq('project_id', projectId)
    .eq('role', 'member')
    .maybeSingle();

  if (memErr) {
    return NextResponse.json(
      { error: memErr.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (!member) {
    return NextResponse.json(
      { error: 'Member not found in this project' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let expiresAtDateObj: Date;
  if (
    typeof body.expiresAtDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(body.expiresAtDate.trim())
  ) {
    const parsed = new Date(`${body.expiresAtDate.trim()}T23:59:59.000Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now() + 60 * 60 * 1000) {
      expiresAtDateObj = parsed;
    } else {
      expiresAtDateObj = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000);
    }
  } else {
    const requestedDays =
      typeof body.ttlDays === 'number' && Number.isFinite(body.ttlDays)
        ? Math.trunc(body.ttlDays)
        : 180;
    const clampedDays = Math.min(1825, Math.max(1, requestedDays));
    expiresAtDateObj = new Date(Date.now() + clampedDays * 24 * 60 * 60 * 1000);
  }

  const rawToken = generateHighEntropyToken();
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = expiresAtDateObj.toISOString();

  const { data: invitation, error: invErr } = await admin
    .from('invitations')
    .insert({
      project_id: projectId,
      member_id: memberId,
      member_role: 'member',
      token_hash: tokenHash,
      expires_at: expiresAt,
      created_by_user_id: auth.pm.userId,
    })
    .select('id, project_id, member_id, expires_at, revoked_at, created_at')
    .single();

  if (invErr || !invitation) {
    return NextResponse.json(
      { error: invErr?.message ?? 'Failed to create invitation' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // Fragment #token ensures the initial HTTP request never sends the token in path/query
  const inviteUrl = `${resolveBaseUrl(request)}/invite#${rawToken}`;

  return NextResponse.json(
    {
      ok: true,
      invitation,
      member: { id: member.id, displayName: member.display_name },
      inviteUrl,
    },
    { status: 201, headers: { 'Cache-Control': 'no-store' } }
  );
}
