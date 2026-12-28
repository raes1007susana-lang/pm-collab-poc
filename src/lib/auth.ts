import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { createSupabaseAuthServerClient } from '@/lib/supabase/server';
import { sha256Hex } from '@/lib/tokens';
import { normalizePlanJson } from '@/lib/types';

export const MEMBER_SESSION_COOKIE_NAME = 'poc_member_session';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PmUser {
  userId: string;
  email: string;
  displayName: string;
}

export interface MemberSessionInfo {
  sessionId: string;
  invitationId: string;
  projectId: string;
  memberId: string;
  displayName: string;
  role: 'member';
  expiresAt: string;
}

export type ProjectActorResult =
  | {
      ok: true;
      actor: {
        role: 'pm';
        userId: string;
        email: string;
        displayName: string;
        projectId: string;
      };
    }
  | {
      ok: true;
      actor: {
        role: 'member';
        sessionId: string;
        invitationId: string;
        memberId: string;
        displayName: string;
        projectId: string;
        expiresAt: string;
      };
    }
  | {
      ok: false;
      status: 401 | 403;
      code:
        | 'unauthorized'
        | 'session_invalid_or_revoked'
        | 'forbidden_cross_project'
        | 'forbidden_not_owner';
      message: string;
    };

export type PmOnlyResult =
  | {
      ok: true;
      pm: PmUser;
    }
  | {
      ok: false;
      status: 401 | 403;
      code: 'unauthorized' | 'forbidden_member_cannot_access_pm_api' | 'forbidden_not_owner';
      message: string;
    };

/**
 * Verifies the PM's Supabase Auth session against Supabase Auth server (getUser).
 */
export async function getAuthenticatedPmUser(): Promise<PmUser | null> {
  try {
    const supabase = await createSupabaseAuthServerClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      return null;
    }
    const email = data.user.email ?? '';
    const fullName =
      (typeof data.user.user_metadata?.full_name === 'string' &&
        data.user.user_metadata.full_name.trim()) ||
      (typeof data.user.user_metadata?.name === 'string' &&
        data.user.user_metadata.name.trim()) ||
      email ||
      'PM';

    return {
      userId: data.user.id,
      email,
      displayName: fullName,
    };
  } catch {
    return null;
  }
}

/**
 * Validates the member HttpOnly cookie against PostgreSQL via poc_validate_member_session.
 * Simultaneously enforces session + parent invitation validity (unrevoked & unexpired).
 */
export async function getAuthenticatedMemberSession(
  request: NextRequest
): Promise<{ hasCookie: boolean; session: MemberSessionInfo | null }> {
  const rawToken = request.cookies.get(MEMBER_SESSION_COOKIE_NAME)?.value?.trim();
  if (!rawToken) {
    return { hasCookie: false, session: null };
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc('poc_validate_member_session', {
    p_session_token_hash: sha256Hex(rawToken),
  });

  if (error || !data || data.status !== 'ok') {
    return { hasCookie: true, session: null };
  }

  return {
    hasCookie: true,
    session: {
      sessionId: data.session_id,
      invitationId: data.invitation_id,
      projectId: data.project_id,
      memberId: data.member_id,
      displayName: data.display_name,
      role: 'member',
      expiresAt: data.expires_at,
    },
  };
}

/**
 * Enforces PM-only authorization for a specific project (verifies owner_user_id).
 * Explicitly returns 403 if a valid member or a non-owner Google user attempts access.
 */
export async function requirePmOwner(
  request: NextRequest,
  projectId: string
): Promise<PmOnlyResult> {
  const pm = await getAuthenticatedPmUser();
  if (!pm) {
    const memberCheck = await getAuthenticatedMemberSession(request);
    if (memberCheck.session) {
      return {
        ok: false,
        status: 403,
        code: 'forbidden_member_cannot_access_pm_api',
        message: 'Forbidden: members cannot perform PM-only operations',
      };
    }
    return {
      ok: false,
      status: 401,
      code: 'unauthorized',
      message: 'Unauthorized: PM Google login required',
    };
  }

  const admin = createSupabaseAdminClient();
  const { data: project, error } = await admin
    .from('projects')
    .select('id, owner_user_id')
    .eq('id', projectId)
    .maybeSingle();

  if (error || !project || project.owner_user_id !== pm.userId) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden_not_owner',
      message: 'Forbidden: you are not the owner of this project',
    };
  }

  return { ok: true, pm };
}

/**
 * Authorizes either the project's PM owner OR a valid member session bound to projectId.
 * Rejects cross-project access, non-owner Google accounts, revoked/expired sessions, and anonymous calls.
 */
export async function authorizeProjectAccess(
  request: NextRequest,
  projectId: string
): Promise<ProjectActorResult> {
  const [pm, memberCheck] = await Promise.all([
    getAuthenticatedPmUser(),
    getAuthenticatedMemberSession(request),
  ]);

  if (pm) {
    const admin = createSupabaseAdminClient();
    const { data: project } = await admin
      .from('projects')
      .select('id, owner_user_id, plan_json')
      .eq('id', projectId)
      .maybeSingle();

    if (project && project.owner_user_id === pm.userId) {
      return {
        ok: true,
        actor: {
          role: 'pm',
          userId: pm.userId,
          email: pm.email,
          displayName: pm.displayName,
          projectId,
        },
      };
    }

    if (project) {
      const planJson = normalizePlanJson(project.plan_json);
      const gEntry = planJson.googleMembers?.[pm.userId];
      if (gEntry?.memberId) {
        const { data: mem } = await admin
          .from('members')
          .select('id, display_name')
          .eq('id', gEntry.memberId)
          .eq('project_id', projectId)
          .eq('role', 'member')
          .maybeSingle();

        if (mem) {
          return {
            ok: true,
            actor: {
              role: 'member',
              sessionId: `google:${pm.userId}`,
              invitationId: 'share-code',
              memberId: mem.id,
              displayName: mem.display_name || pm.displayName,
              projectId,
              expiresAt: '2099-12-31T23:59:59.000Z',
            },
          };
        }
      }
    }
  }

  if (memberCheck.session) {
    if (memberCheck.session.projectId !== projectId) {
      return {
        ok: false,
        status: 403,
        code: 'forbidden_cross_project',
        message: 'Forbidden: member session is bound to a different project',
      };
    }
    return {
      ok: true,
      actor: {
        role: 'member',
        sessionId: memberCheck.session.sessionId,
        invitationId: memberCheck.session.invitationId,
        memberId: memberCheck.session.memberId,
        displayName: memberCheck.session.displayName,
        projectId,
        expiresAt: memberCheck.session.expiresAt,
      },
    };
  }

  if (pm) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden_not_owner',
      message: 'Forbidden: signed-in Google account is not the owner of this project',
    };
  }

  if (memberCheck.hasCookie) {
    return {
      ok: false,
      status: 401,
      code: 'session_invalid_or_revoked',
      message: 'Unauthorized: member session expired or invitation revoked',
    };
  }

  return {
    ok: false,
    status: 401,
    code: 'unauthorized',
    message: 'Unauthorized: login or valid member invitation required',
  };
}
