import { NextRequest, NextResponse } from 'next/server';
import { authorizeProjectAccess, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

/**
 * Idempotent subtask creation (P09):
 * Requires a client-generated UUID clientRequestId so retrying after network drop
 * or lost response never creates duplicate subtasks.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string; taskId: string }> }
) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  }

  const { projectId, taskId } = await context.params;
  if (!UUID_REGEX.test(projectId) || !UUID_REGEX.test(taskId)) {
    return NextResponse.json({ error: 'Invalid UUID' }, { status: 400 });
  }

  const auth = await authorizeProjectAccess(request, projectId);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.message, code: auth.code },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: { title?: unknown; clientRequestId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const clientRequestId =
    typeof body.clientRequestId === 'string' ? body.clientRequestId.trim() : '';

  if (!title || title.length > 200) {
    return NextResponse.json(
      { error: '子任務名稱須為 1–200 字' },
      { status: 400 }
    );
  }

  if (!UUID_REGEX.test(clientRequestId)) {
    return NextResponse.json(
      { error: 'clientRequestId must be a valid UUID' },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc('poc_create_subtask_idempotent', {
    p_project_id: projectId,
    p_task_id: taskId,
    p_title: title,
    p_client_request_id: clientRequestId,
  });

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (data?.status === 'not_found') {
    return NextResponse.json({ error: 'Task not found' }, { status: 404 });
  }

  return NextResponse.json(
    {
      ok: true,
      idempotentReplay: Boolean(data?.idempotent_replay),
      subtask: data?.subtask,
    },
    {
      status: data?.idempotent_replay ? 200 : 201,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}
