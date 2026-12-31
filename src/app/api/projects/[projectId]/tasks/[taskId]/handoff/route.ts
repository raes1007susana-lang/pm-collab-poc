import { NextRequest, NextResponse } from 'next/server';
import { authorizeProjectAccess, UUID_REGEX } from '@/lib/auth';
import { verifySameOrigin } from '@/lib/csrf';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  normalizePlanJson,
  type DeliverableFormat,
  type DeliverableVersion,
  type ProgressStatus,
  type TaskLifecycleState,
} from '@/lib/types';

export const dynamic = 'force-dynamic';

type HandoffAction =
  | 'start_working'
  | 'deliver'
  | 'report_blocker'
  | 'unblock'
  | 'reply_blocker'
  | 'request_supplement'
  | 'accept_deliverable';

const PM_ONLY_ACTIONS = new Set<HandoffAction>([
  'reply_blocker',
  'request_supplement',
  'accept_deliverable',
]);

function isValidHttpUrl(raw: string): boolean {
  try {
    if (!/^https?:\/\//i.test(raw)) return false;
    const parsed = new URL(raw);
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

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

  let body: {
    action?: unknown;
    kind?: unknown;
    value?: unknown;
    fileName?: unknown;
    fileSize?: unknown;
    note?: unknown;
    issue?: unknown;
    reply?: unknown;
    feedback?: unknown;
    clientRequestId?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const action = typeof body.action === 'string' ? (body.action as HandoffAction) : '';
  if (
    !action ||
    ![
      'start_working',
      'deliver',
      'report_blocker',
      'unblock',
      'reply_blocker',
      'request_supplement',
      'accept_deliverable',
    ].includes(action)
  ) {
    return NextResponse.json({ error: 'Invalid handoff action' }, { status: 400 });
  }

  if (PM_ONLY_ACTIONS.has(action as HandoffAction) && auth.actor.role !== 'pm') {
    return NextResponse.json(
      { error: '僅專案負責人（PM）可執行驗收或回覆操作', code: 'forbidden_pm_only' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const admin = createSupabaseAdminClient();
  const [projRes, taskRes] = await Promise.all([
    admin
      .from('projects')
      .select('id, plan_json')
      .eq('id', projectId)
      .maybeSingle(),
    admin
      .from('tasks')
      .select('id, project_id, milestone_id, title, progress_status, blocker, archived_at')
      .eq('id', taskId)
      .eq('project_id', projectId)
      .is('archived_at', null)
      .maybeSingle(),
  ]);

  if (projRes.error || taskRes.error) {
    return NextResponse.json(
      { error: projRes.error?.message || taskRes.error?.message || 'Database error' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (!projRes.data || !taskRes.data) {
    return NextResponse.json({ error: 'Task not found' }, { status: 404 });
  }

  const task = taskRes.data;
  const planJson = normalizePlanJson(projRes.data.plan_json);
  const prevState: TaskLifecycleState = planJson.taskStates?.[taskId] ?? {};
  if (prevState.cancelled || prevState.trashed) {
    return NextResponse.json(
      { error: '已取消或移入垃圾桶的任務不可進行交件或驗收操作' },
      { status: 409, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const actorName = auth.actor.displayName || (auth.actor.role === 'pm' ? 'PM' : '協作者');
  const actorMemberId = auth.actor.role === 'member' ? auth.actor.memberId : undefined;
  const nowIso = new Date().toISOString();
  const nextState: TaskLifecycleState = {
    ...prevState,
    versions: [...(prevState.versions ?? [])],
    history: [...(prevState.history ?? [])],
  };

  let nextProgressStatus: ProgressStatus | undefined;
  let nextBlocker: string | undefined;
  let idempotent = false;

  if (action === 'start_working') {
    nextProgressStatus = 'in_progress';
    nextState.history!.push(`${actorName} 已開始處理。`);
  } else if (action === 'deliver') {
    const kind: DeliverableFormat =
      body.kind === '連結' || body.kind === '文字' || body.kind === '檔案'
        ? body.kind
        : prevState.format || '連結';
    const rawVal = typeof body.value === 'string' ? body.value.trim() : '';
    const fileName = typeof body.fileName === 'string' ? body.fileName.trim() : '';
    const fileSize =
      typeof body.fileSize === 'number' && Number.isFinite(body.fileSize)
        ? body.fileSize
        : undefined;
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : '';
    const clientRequestId =
      typeof body.clientRequestId === 'string' ? body.clientRequestId.trim().slice(0, 80) : '';

    if (kind === '連結') {
      if (!isValidHttpUrl(rawVal)) {
        return NextResponse.json(
          { error: '請貼上完整連結，需以 https:// 或 http:// 開頭。' },
          { status: 400 }
        );
      }
    } else if (kind === '文字') {
      if (!rawVal) {
        return NextResponse.json({ error: '請填寫交付內容。' }, { status: 400 });
      }
    } else if (kind === '檔案') {
      if (!fileName && !rawVal) {
        return NextResponse.json({ error: '請先選擇要交付的檔案。' }, { status: 400 });
      }
    }

    if (
      clientRequestId &&
      nextState.versions!.some((v) => v.clientRequestId && v.clientRequestId === clientRequestId)
    ) {
      idempotent = true;
    } else {
      const nextVerNum = nextState.versions!.length + 1;
      const entry: DeliverableVersion = {
        version: nextVerNum,
        kind,
        value: (kind === '檔案' ? rawVal || fileName : rawVal).slice(0, 4000),
        ...(fileName ? { fileName: fileName.slice(0, 260) } : {}),
        ...(fileSize !== undefined ? { fileSize } : {}),
        ...(note ? { note } : {}),
        ...(actorMemberId ? { byMemberId: actorMemberId } : {}),
        byName: actorName.slice(0, 80),
        createdAt: nowIso,
        ...(clientRequestId ? { clientRequestId } : {}),
      };
      nextState.versions!.push(entry);
      nextState.handoffStage = 'review';
      delete nextState.supplementReason;
      nextProgressStatus = 'in_progress';
      nextBlocker = '';
      nextState.history!.push(`${actorName} 交付第 ${nextVerNum} 版，等待驗收。`);
    }
  } else if (action === 'report_blocker') {
    const issue = typeof body.issue === 'string' ? body.issue.trim().slice(0, 500) : '';
    if (!issue) {
      return NextResponse.json({ error: '請先寫下一句遇到的卡點與需要決定的事。' }, { status: 400 });
    }
    nextState.beforeBlockStatus =
      task.progress_status === 'blocked'
        ? prevState.beforeBlockStatus || 'in_progress'
        : (task.progress_status as ProgressStatus);
    if (prevState.handoffStage) {
      nextState.beforeBlockHandoffStage = prevState.handoffStage;
    }
    nextState.blockerAskedBy = actorName.slice(0, 80);
    delete nextState.blockerReply;
    delete nextState.blockerReplyAt;
    nextProgressStatus = 'blocked';
    nextBlocker = issue;
    nextState.history!.push(`${actorName} 求助 · ${issue}`);
  } else if (action === 'unblock') {
    const restored =
      prevState.beforeBlockStatus && prevState.beforeBlockStatus !== 'blocked'
        ? prevState.beforeBlockStatus
        : 'in_progress';
    nextProgressStatus = restored === 'done' ? 'in_progress' : restored;
    if (prevState.beforeBlockHandoffStage) {
      nextState.handoffStage = prevState.beforeBlockHandoffStage;
    }
    delete nextState.beforeBlockStatus;
    delete nextState.beforeBlockHandoffStage;
    nextBlocker = '';
    nextState.history!.push(`${actorName} 已自行解決卡點。`);
  } else if (action === 'reply_blocker') {
    const reply = typeof body.reply === 'string' ? body.reply.trim().slice(0, 1000) : '';
    if (!reply) {
      return NextResponse.json({ error: '請寫下你的決定或建議對方採用的下一步。' }, { status: 400 });
    }
    nextState.blockerReply = reply;
    nextState.blockerReplyAt = nowIso;
    const restored =
      prevState.beforeBlockStatus && prevState.beforeBlockStatus !== 'blocked'
        ? prevState.beforeBlockStatus
        : 'in_progress';
    nextProgressStatus = restored === 'done' ? 'in_progress' : restored;
    if (prevState.beforeBlockHandoffStage) {
      nextState.handoffStage = prevState.beforeBlockHandoffStage;
    }
    delete nextState.beforeBlockStatus;
    delete nextState.beforeBlockHandoffStage;
    nextBlocker = '';
    nextState.history!.push(`${actorName} 回覆求助 · ${reply}`);
  } else if (action === 'request_supplement') {
    const feedback =
      typeof body.feedback === 'string' ? body.feedback.trim().slice(0, 1000) : '';
    if (!feedback) {
      return NextResponse.json(
        { error: '退回請對方補充時，必須寫下具體要補充的內容。' },
        { status: 400 }
      );
    }
    nextState.handoffStage = 'revise';
    nextState.supplementReason = feedback;
    if (nextState.versions!.length > 0) {
      const lastIdx = nextState.versions!.length - 1;
      nextState.versions![lastIdx] = {
        ...nextState.versions![lastIdx],
        feedback,
        feedbackByName: actorName.slice(0, 80),
        feedbackAt: nowIso,
      };
    }
    nextProgressStatus = 'in_progress';
    nextBlocker = '';
    nextState.history!.push(`${actorName} 請對方補充 · ${feedback}`);
  } else if (action === 'accept_deliverable') {
    if (task.progress_status === 'done' && !prevState.handoffStage) {
      idempotent = true;
    } else {
      const verCount = nextState.versions!.length;
      delete nextState.handoffStage;
      delete nextState.supplementReason;
      nextProgressStatus = 'done';
      nextBlocker = '';
      nextState.history!.push(
        verCount > 0
          ? `${actorName} 確認第 ${verCount} 版完成。`
          : `${actorName} 已確認任務完成。`
      );
    }
  }

  if (idempotent) {
    return NextResponse.json(
      { ok: true, idempotent: true, taskState: prevState },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  nextState.history = nextState.history!.slice(-40);

  const nextPlanJson = {
    ...planJson,
    taskStates: {
      ...(planJson.taskStates ?? {}),
      [taskId]: nextState,
    },
  };

  if (nextProgressStatus !== undefined || nextBlocker !== undefined) {
    const taskUpdate: Record<string, unknown> = {};
    if (nextProgressStatus !== undefined) taskUpdate.progress_status = nextProgressStatus;
    if (nextBlocker !== undefined) taskUpdate.blocker = nextBlocker;
    const { error: tErr } = await admin
      .from('tasks')
      .update(taskUpdate)
      .eq('id', taskId)
      .eq('project_id', projectId);

    if (tErr) {
      return NextResponse.json(
        { error: tErr.message },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }

  const { error: pErr } = await admin
    .from('projects')
    .update({ plan_json: nextPlanJson })
    .eq('id', projectId);

  if (pErr) {
    return NextResponse.json(
      { error: pErr.message },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      taskState: nextState,
      progressStatus: nextProgressStatus ?? task.progress_status,
      blocker: nextBlocker ?? task.blocker,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
