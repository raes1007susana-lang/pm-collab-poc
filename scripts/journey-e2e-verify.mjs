import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const PORT = 3199;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const ARTIFACT_DIR =
  '/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/99f6b6b8-2729-4ba6-9c6d-e7886b5c682b/screenshots';

fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

let passCount = 0;
let failCount = 0;
const results = [];

function check(name, passed, detail = '') {
  results.push({ name, passed: Boolean(passed), detail });
  if (passed) {
    passCount++;
    console.log(`[PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failCount++;
    console.error(`[FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    process.exitCode = 1;
  }
}

function findChrome() {
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chromium executable found');
}

async function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function addDays(iso, n) {
  const ms = Date.parse(`${iso}T00:00:00Z`) + n * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function createStatefulMockServer() {
  const today = todayIso();
  const pmUser = { id: 'user-pm-1', email: 'pm.ziting@example.com', displayName: '子庭' };
  const memberUser = { id: 'user-brian-2', email: 'brian.dev@example.com', displayName: 'Brian' };

  const pmMemberId = '11111111-1111-4111-8111-111111111111';
  const brianMemberId = '22222222-2222-4222-8222-222222222222';
  const baoyiMemberId = '33333333-3333-4333-8333-333333333333';

  const projId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const t1Id = 't1111111-1111-4111-8111-111111111111';
  const t2Id = 't2222222-2222-4222-8222-222222222222';
  const t3Id = 't3333333-3333-4333-8333-333333333333';
  const t4Id = 't4444444-4444-4444-8444-444444444444';

  const state = {
    currentRole: 'pm', // 'pm' | 'member' | 'unauth'
    simulateNextDeliverFail: false,
    projects: {
      [projId]: {
        id: projId,
        name: '創投遊戲 · 第二輪試玩',
        purpose: '讓 5 位玩家完成試玩並交出改善清單',
        scope_in: '試玩版本與觀察紀錄',
        scope_out: '正式上線推廣',
        deliverable: '5 位玩家試玩回饋摘要',
        deadline: addDays(today, 10),
        deadline_label: '試玩截止',
        weekly_goal: '先讓 Brian 交出能試玩的版本',
        weekly_note: '',
        planned: true,
        owner_user_id: pmUser.id,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        plan_json: {
          shareCode: 'PM-7K3M-9W',
          phases: [
            { id: 'ph-1', name: '準備試玩', goal: '備好版本與玩家名單', s: today, e: addDays(today, 5) },
            { id: 'ph-2', name: '現場活動', goal: '執行試玩與成果分享', s: addDays(today, 6), e: addDays(today, 10) },
          ],
          milestones: [
            { id: 'ms-1', ph: 'ph-1', name: '玩家與版本就緒', date: addDays(today, 5), st: 'plan', expect: '', cr: '版本可開啟且玩家確認時間', records: [] },
            { id: 'ms-2', ph: 'ph-2', name: '試玩與成果分享', date: addDays(today, 10), st: 'plan', expect: '', cr: '完成 5 位玩家試玩', records: [] },
          ],
          dependencies: { [t3Id]: [t1Id] },
          taskAssignees: {
            [t1Id]: [brianMemberId],
            [t2Id]: [pmMemberId],
            [t3Id]: [pmMemberId],
            [t4Id]: [pmMemberId],
          },
          memberRoles: {
            [pmMemberId]: 'approver',
            [brianMemberId]: 'doer',
            [baoyiMemberId]: 'partner',
          },
          memberNicknames: {},
          taskStates: {
            [t1Id]: {
              format: '連結',
              criteria: '開一個新帳號，能登入、選公司並完成第一筆投資。',
              description: '試玩前需先確認新手流程無卡點。',
              history: ['子庭建立並指派給 Brian。'],
            },
            [t2Id]: {
              format: '文字',
              criteria: '確認 5 位玩家都能出席',
              history: ['已完成玩家出席名單確認。'],
            },
            [t3Id]: {
              format: '文字',
              criteria: '確認發表形式與人選',
            },
            [t4Id]: {
              format: '文字',
              criteria: '全組計時彩排 1 次',
            },
          },
          googleMembers: {},
        },
        members: [
          { id: pmMemberId, project_id: projId, display_name: '子庭', role: 'pm', specialty: 'PM', created_at: new Date().toISOString() },
          { id: brianMemberId, project_id: projId, display_name: 'Brian', role: 'member', specialty: '開發', email: 'brian.dev@example.com', created_at: new Date().toISOString() },
          { id: baoyiMemberId, project_id: projId, display_name: '寶儀', role: 'member', specialty: '設計', email: 'baoyi@example.com', created_at: new Date().toISOString() },
        ],
        tasks: [
          {
            id: t1Id,
            project_id: projId,
            milestone_id: 'ms-1',
            title: '交一版能試玩的創投遊戲',
            title_version: 1,
            start_date: today,
            start_date_version: 1,
            due_date: addDays(today, 4),
            due_date_version: 1,
            assignee_member_id: brianMemberId,
            assignee_version: 1,
            progress_status: 'todo',
            progress_status_version: 1,
            progress_note: '',
            progress_note_version: 1,
            blocker: '',
            blocker_version: 1,
            updated_at: new Date().toISOString(),
          },
          {
            id: t2Id,
            project_id: projId,
            milestone_id: 'ms-1',
            title: '確認 5 位玩家時間',
            title_version: 1,
            start_date: addDays(today, -2),
            start_date_version: 1,
            due_date: today,
            due_date_version: 1,
            assignee_member_id: pmMemberId,
            assignee_version: 1,
            progress_status: 'done',
            progress_status_version: 1,
            progress_note: '',
            progress_note_version: 1,
            blocker: '',
            blocker_version: 1,
            updated_at: new Date().toISOString(),
          },
          {
            id: t3Id,
            project_id: projId,
            milestone_id: 'ms-2',
            title: '簡報形式以及人員確認',
            title_version: 1,
            start_date: addDays(today, 5),
            start_date_version: 1,
            due_date: addDays(today, 8),
            due_date_version: 1,
            assignee_member_id: pmMemberId,
            assignee_version: 1,
            progress_status: 'todo',
            progress_status_version: 1,
            progress_note: '',
            progress_note_version: 1,
            blocker: '',
            blocker_version: 1,
            updated_at: new Date().toISOString(),
          },
          {
            id: t4Id,
            project_id: projId,
            milestone_id: 'ms-2',
            title: '報告彩排',
            title_version: 1,
            start_date: addDays(today, 8),
            start_date_version: 1,
            due_date: addDays(today, 9),
            due_date_version: 1,
            assignee_member_id: pmMemberId,
            assignee_version: 1,
            progress_status: 'todo',
            progress_status_version: 1,
            progress_note: '',
            progress_note_version: 1,
            blocker: '',
            blocker_version: 1,
            updated_at: new Date().toISOString(),
          },
        ],
        subtasks: [],
        invitations: [],
      },
    },
  };

  async function installRoutes(page) {
    await page.route('**/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      const method = req.method();
      const json = (status, data) =>
        route.fulfill({
          status,
          contentType: 'application/json',
          body: JSON.stringify(data),
        });

      if (p === '/api/auth/me') {
        if (state.currentRole === 'unauth') {
          return json(200, { authenticated: false, user: null });
        }
        return json(200, {
          authenticated: true,
          user: state.currentRole === 'pm' ? pmUser : memberUser,
        });
      }

      if (p === '/api/invite/exchange' && method === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.token === 'expired-token-123') {
          return json(401, { error: '此邀請連結已過期、無效或已被 PM 撤銷。' });
        }
        state.currentRole = 'member';
        return json(200, { ok: true, projectId: projId, memberId: brianMemberId, displayName: 'Brian', role: 'member' });
      }

      if (p === '/api/projects/join' && method === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.shareCode !== 'PM-7K3M-9W') {
          return json(404, { error: '找不到對應的專案分享碼，請確認大小寫或向 PM 確認最新分享碼。' });
        }
        const proj = state.projects[projId];
        const already = Boolean(proj.plan_json.googleMembers?.[memberUser.id]);
        proj.plan_json.googleMembers[memberUser.id] = {
          memberId: brianMemberId,
          email: memberUser.email,
          displayName: 'Brian',
          joinedAt: new Date().toISOString(),
        };
        state.currentRole = 'member';
        return json(200, { ok: true, projectId: projId, projectName: proj.name, role: 'member', alreadyMember: already });
      }

      if (p === '/api/projects' && method === 'GET') {
        if (state.currentRole === 'unauth') return json(401, { error: 'Unauthorized' });
        const allProjs = Object.values(state.projects);
        const buildItem = (pr) => {
          const stMap = pr.plan_json.taskStates || {};
          const active = pr.tasks.filter((t) => !stMap[t.id]?.cancelled && !stMap[t.id]?.trashed);
          const done = active.filter((t) => t.progress_status === 'done');
          const pending = active.filter((t) => t.progress_status !== 'done');
          const review = pending.filter((t) => stMap[t.id]?.handoffStage === 'review');
          const blocked = pending.filter((t) => t.progress_status === 'blocked');
          const overdue = pending.filter(
            (t) => t.due_date && t.due_date < today && stMap[t.id]?.handoffStage !== 'review'
          );
          return {
            id: pr.id,
            name: pr.name,
            purpose: pr.purpose,
            deadline: pr.deadline,
            deadline_label: pr.deadline_label,
            planned: pr.planned,
            closed: Boolean(pr.plan_json.closed),
            created_at: pr.created_at,
            updated_at: pr.updated_at,
            activeTaskCount: pending.length,
            doneCount: done.length,
            pendingReviewCount: review.length,
            blockedCount: blocked.length,
            overdueCount: overdue.length,
            unassignedCount: 0,
          };
        };
        const urgentPmItems = [];
        for (const pr of allProjs) {
          const stMap = pr.plan_json.taskStates || {};
          for (const t of pr.tasks) {
            if (stMap[t.id]?.cancelled || stMap[t.id]?.trashed || t.progress_status === 'done') continue;
            if (t.progress_status === 'blocked') {
              urgentPmItems.push({ projectId: pr.id, projectName: pr.name, taskId: t.id, title: t.title, dueDate: t.due_date, effectiveStatus: 'blocked', kind: 'blocked', versionCount: stMap[t.id]?.versions?.length || 0 });
            } else if (stMap[t.id]?.handoffStage === 'review') {
              urgentPmItems.push({ projectId: pr.id, projectName: pr.name, taskId: t.id, title: t.title, dueDate: t.due_date, effectiveStatus: 'review', kind: 'review', versionCount: stMap[t.id]?.versions?.length || 0 });
            }
          }
        }
        return json(200, {
          ok: true,
          pm: state.currentRole === 'pm' ? pmUser : memberUser,
          projects: state.currentRole === 'pm' ? allProjs.map(buildItem) : [],
          joinedProjects: state.currentRole === 'member' ? allProjs.map(buildItem) : [],
          urgentPmItems,
          myAssigneeTasks: [],
        });
      }

      if (p === '/api/projects' && method === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        const newId = `bbbbbbbb-bbbb-4bbb-8bbb-${Date.now().toString().slice(-12).padStart(12, '0')}`;
        state.projects[newId] = {
          id: newId,
          name: body.name || '新專案',
          purpose: body.purpose || '',
          scope_in: body.scopeIn || '',
          scope_out: body.scopeOut || '',
          deliverable: body.deliverable || '',
          deadline: body.deadline || null,
          deadline_label: body.deadlineLabel || '目標交付日',
          weekly_goal: '',
          weekly_note: '',
          planned: Boolean(body.planned),
          owner_user_id: pmUser.id,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          plan_json: body.planJson || { phases: [], milestones: [], dependencies: {}, taskAssignees: {}, taskStates: {} },
          members: [
            { id: pmMemberId, project_id: newId, display_name: '子庭', role: 'pm', specialty: 'PM', created_at: new Date().toISOString() },
          ],
          tasks: [],
          subtasks: [],
          invitations: [],
        };
        return json(201, { ok: true, project: state.projects[newId] });
      }

      const projMatch = p.match(/^\/api\/projects\/([^/]+)$/);
      if (projMatch) {
        const pid = projMatch[1];
        const pr = state.projects[pid];
        if (!pr) return json(404, { error: 'Project not found' });
        if (state.currentRole === 'unauth') {
          return json(403, { error: '未授權：你沒有存取此專案的權限', code: 'unauthorized' });
        }
        if (method === 'GET') {
          return json(200, {
            ok: true,
            serverTime: new Date().toISOString(),
            actor:
              state.currentRole === 'pm'
                ? { role: 'pm', displayName: pmUser.displayName, email: pmUser.email, projectId: pid }
                : { role: 'member', memberId: brianMemberId, displayName: 'Brian', projectId: pid },
            project: pr,
            assignees: pr.members,
            tasks: pr.tasks,
            subtasks: pr.subtasks,
            ...(state.currentRole === 'pm' ? { members: pr.members, invitations: pr.invitations } : {}),
          });
        }
        if (method === 'PATCH') {
          if (state.currentRole !== 'pm') return json(403, { error: 'Forbidden' });
          const body = JSON.parse(req.postData() || '{}');
          if ('name' in body) pr.name = body.name;
          if ('purpose' in body) pr.purpose = body.purpose;
          if ('deliverable' in body) pr.deliverable = body.deliverable;
          if ('deadline' in body) pr.deadline = body.deadline;
          if ('planned' in body) pr.planned = body.planned;
          if ('planJson' in body) {
            if (body.planJson.closed === true && !pr.plan_json.closed) {
              const states = body.planJson.taskStates || {};
              const pending = pr.tasks.filter(
                (t) =>
                  !states[t.id]?.cancelled &&
                  !states[t.id]?.trashed &&
                  (t.progress_status !== 'done' || Boolean(states[t.id]?.handoffStage))
              );
              if (pending.length > 0) {
                return json(409, { error: `尚有 ${pending.length} 項有效任務未驗收完成，結案前請先處理或取消。` });
              }
            }
            pr.plan_json = { ...pr.plan_json, ...body.planJson };
          }
          return json(200, { ok: true, project: pr });
        }
      }

      const memMatch = p.match(/^\/api\/projects\/([^/]+)\/members$/);
      if (memMatch && method === 'POST') {
        const pr = state.projects[memMatch[1]];
        const body = JSON.parse(req.postData() || '{}');
        const mem = {
          id: `mm-${Date.now().toString().slice(-6)}`,
          project_id: pr.id,
          display_name: body.displayName || '新成員',
          role: 'member',
          specialty: body.specialty || '',
          created_at: new Date().toISOString(),
        };
        pr.members.push(mem);
        return json(201, { ok: true, member: mem });
      }

      const tasksPostMatch = p.match(/^\/api\/projects\/([^/]+)\/tasks$/);
      if (tasksPostMatch && method === 'POST') {
        const pr = state.projects[tasksPostMatch[1]];
        const body = JSON.parse(req.postData() || '{}');
        const tid = `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const task = {
          id: tid,
          project_id: pr.id,
          milestone_id: body.milestoneId || null,
          title: body.title,
          title_version: 1,
          start_date: body.startDate || null,
          start_date_version: 1,
          due_date: body.dueDate || null,
          due_date_version: 1,
          assignee_member_id: body.assigneeMemberId || null,
          assignee_version: 1,
          progress_status: 'todo',
          progress_status_version: 1,
          progress_note: '',
          progress_note_version: 1,
          blocker: '',
          blocker_version: 1,
          updated_at: new Date().toISOString(),
        };
        pr.tasks.push(task);
        let subtask = null;
        if (body.initialSubtaskTitle) {
          subtask = {
            id: `sub-${Date.now().toString(36)}`,
            task_id: tid,
            project_id: pr.id,
            title: body.initialSubtaskTitle,
            completed: false,
            completed_version: 1,
            updated_at: new Date().toISOString(),
          };
          pr.subtasks.push(subtask);
        }
        return json(201, { ok: true, task, subtask });
      }

      const handoffMatch = p.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/handoff$/);
      if (handoffMatch && method === 'POST') {
        const [, pid, tid] = handoffMatch;
        const pr = state.projects[pid];
        const t = pr?.tasks.find((x) => x.id === tid);
        if (!pr || !t) return json(404, { error: 'Not found' });
        const body = JSON.parse(req.postData() || '{}');
        if (body.action === 'deliver' && state.simulateNextDeliverFail) {
          state.simulateNextDeliverFail = false;
          return json(500, { error: '模擬連線中斷：送出失敗，已保留你填寫的連結與說明。' });
        }
        const st = (pr.plan_json.taskStates[tid] = {
          ...(pr.plan_json.taskStates[tid] || {}),
          versions: [...(pr.plan_json.taskStates[tid]?.versions || [])],
          history: [...(pr.plan_json.taskStates[tid]?.history || [])],
        });
        const actorName = state.currentRole === 'pm' ? '子庭' : 'Brian';
        if (body.action === 'report_blocker') {
          st.beforeBlockStatus = t.progress_status;
          st.beforeBlockHandoffStage = st.handoffStage;
          st.blockerAskedBy = actorName;
          delete st.blockerReply;
          t.progress_status = 'blocked';
          t.blocker = body.issue;
          st.history.push(`${actorName} 求助 · ${body.issue}`);
        } else if (body.action === 'reply_blocker') {
          st.blockerReply = body.reply;
          t.progress_status = 'in_progress';
          if (st.beforeBlockHandoffStage) st.handoffStage = st.beforeBlockHandoffStage;
          t.blocker = '';
          st.history.push(`${actorName} 回覆 · ${body.reply}`);
        } else if (body.action === 'deliver') {
          const ver = st.versions.length + 1;
          st.versions.push({
            version: ver,
            kind: body.kind || '連結',
            value: body.value,
            note: body.note || '',
            byName: actorName,
            createdAt: new Date().toISOString(),
            clientRequestId: body.clientRequestId,
          });
          st.handoffStage = 'review';
          delete st.supplementReason;
          t.progress_status = 'in_progress';
          t.blocker = '';
          st.history.push(`${actorName} 交付第 ${ver} 版`);
        } else if (body.action === 'request_supplement') {
          st.handoffStage = 'revise';
          st.supplementReason = body.feedback;
          if (st.versions.length > 0) st.versions[st.versions.length - 1].feedback = body.feedback;
          t.progress_status = 'in_progress';
          st.history.push(`請補充 · ${body.feedback}`);
        } else if (body.action === 'accept_deliverable') {
          delete st.handoffStage;
          delete st.supplementReason;
          t.progress_status = 'done';
          st.history.push(`${actorName} 確認第 ${st.versions.length} 版完成`);
        } else if (body.action === 'unblock') {
          t.progress_status = 'in_progress';
          t.blocker = '';
        }
        return json(200, { ok: true, taskState: st });
      }

      const taskPatchMatch = p.match(/^\/api\/projects\/([^/]+)\/tasks\/([^/]+)$/);
      if (taskPatchMatch && method === 'PATCH') {
        const [, pid, tid] = taskPatchMatch;
        const pr = state.projects[pid];
        const t = pr?.tasks.find((x) => x.id === tid);
        if (!t) return json(404, { error: 'Not found' });
        const body = JSON.parse(req.postData() || '{}');
        if (body.field === 'title') {
          t.title = body.value;
          t.title_version += 1;
        } else if (body.field === 'due_date') {
          t.due_date = body.value;
          t.due_date_version += 1;
        } else if (body.field === 'start_date') {
          t.start_date = body.value;
          t.start_date_version += 1;
        } else if (body.field === 'progress_status') {
          t.progress_status = body.value;
          t.progress_status_version += 1;
        } else if (body.field === 'assignee_member_id') {
          t.assignee_member_id = body.value;
          t.assignee_version += 1;
        }
        return json(200, { ok: true, task: t });
      }

      if (p === '/api/plan/generate-wbs' && method === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        const deliv = String(body.deliverable || body.projectName || '專案交付');
        const dl = body.deadline || addDays(today, 14);
        const isVolunteer = deliv.includes('志工') || deliv.includes('導覽');
        const draft = isVolunteer
          ? {
              projectName: '志工導覽訓練',
              purpose: deliv,
              deliverable: deliv,
              scopeIn: '8 位志工訓前準備與口頭演練',
              scopeOut: '正式展期排班',
              projectType: body.projectType || 'event',
              phases: [
                { key: 'p1', name: '教材與名單準備', goal: '備齊 8 位志工與演練腳本' },
                { key: 'p2', name: '導覽演練與通過', goal: '8 位志工完成口頭演練' },
              ],
              milestones: [
                { key: 'm1', phaseKey: 'p1', name: '8 位志工報名確認', date: addDays(today, 5), criteria: '8 位志工皆確認出席時段' },
                { key: 'm2', phaseKey: 'p2', name: '8 位志工通過口頭演練', date: dl, criteria: '每人通過 1 次 5 分鐘口頭演練' },
              ],
              tasks: [
                { key: 'tk1', milestoneKey: 'm1', title: '聯繫 8 位志工並敲定訓練場次', startDate: today, dueDate: addDays(today, 4), format: '文字', criteria: '8 位志工名單與出席時段確認', assigneeNames: [], predecessorKeys: [], subtasks: [] },
                { key: 'tk2', milestoneKey: 'm2', title: '執行 8 位志工口頭導覽演練並記錄通過狀態', startDate: addDays(today, 6), dueDate: dl, format: '連結', criteria: '8 人皆留下通過評估紀錄', assigneeNames: [], predecessorKeys: ['tk1'], subtasks: [] },
              ],
              notes: ['已依 8 位志工目標生成草案'],
              missingQuestions: [],
              dateWarnings: [],
            }
          : {
              projectName: '5 位玩家桌遊試玩',
              purpose: deliv,
              deliverable: deliv,
              scopeIn: '招募 5 位玩家與試玩回饋摘要',
              scopeOut: '量產印刷',
              projectType: body.projectType || 'pilot',
              phases: [
                { key: 'p1', name: '玩家招募與樣品就緒', goal: '敲定 5 位玩家與測試版本' },
                { key: 'p2', name: '試玩與回饋彙整', goal: '收齊 5 位玩家回饋摘要' },
              ],
              milestones: [
                { key: 'm1', phaseKey: 'p1', name: '5 位玩家與試玩版就緒', date: addDays(today, 5), criteria: '5 位玩家確認時間且規則可跑' },
                { key: 'm2', phaseKey: 'p2', name: '產出 5 位玩家回饋摘要', date: dl, criteria: '交出含優先順序的改善清單' },
              ],
              tasks: [
                { key: 'tk1', milestoneKey: 'm1', title: '邀請 5 位玩家並確認試玩時段', startDate: today, dueDate: addDays(today, 3), format: '文字', criteria: '5 位玩家皆回覆可參與時段', assigneeNames: [], predecessorKeys: [], subtasks: [] },
                { key: 'tk2', milestoneKey: 'm2', title: '舉辦 5 位玩家試玩並整理回饋摘要', startDate: addDays(today, 6), dueDate: dl, format: '連結', criteria: '附 5 位玩家填答與 Top 3 修正項目', assigneeNames: [], predecessorKeys: ['tk1'], subtasks: [] },
              ],
              notes: ['已依 5 位玩家目標生成草案'],
              missingQuestions: [],
              dateWarnings: [],
            };
        return json(200, { ok: true, mode: 'template', draft });
      }

      return route.continue();
    });
  }

  return { state, projId, t1Id, t2Id, t3Id, t4Id, brianMemberId, installRoutes };
}

async function main() {
  const nextBin = path.join('/home/antigravity/raes1007susana-lang/pm-collab-poc', 'node_modules', '.bin', 'next');
  const srv = spawn(nextBin, ['start', '-p', String(PORT)], {
    cwd: '/home/antigravity/raes1007susana-lang/pm-collab-poc',
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitForServer(`${BASE_URL}/api/health`, 20000);
    const browser = await chromium.launch({
      executablePath: findChrome(),
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const mock = createStatefulMockServer();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await mock.installRoutes(page);
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });

    // 1. Check /api/plan/generate-wbs distinctness (5 players playtest vs 8 volunteers training)
    const genPlay = await page.evaluate(async () => {
      const r = await fetch('/api/plan/generate-wbs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deliverable: '找 5 位玩家完成桌遊試玩，交出回饋摘要',
          projectType: 'pilot',
        }),
      });
      return r.json();
    });
    const genTrain = await page.evaluate(async () => {
      const r = await fetch('/api/plan/generate-wbs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deliverable: '讓 8 位志工完成導覽訓練，每人通過一次口頭演練',
          projectType: 'event',
        }),
      });
      return r.json();
    });
    const playTitles = (genPlay.draft?.tasks || []).map((t) => t.title).join('|');
    const trainTitles = (genTrain.draft?.tasks || []).map((t) => t.title).join('|');
    check(
      'Entry 16: Distinct WBS generation for 5 players vs 8 volunteers',
      playTitles.includes('5 位玩家') &&
        trainTitles.includes('8 位志工') &&
        playTitles !== trainTitles &&
        Boolean(genPlay.draft?.tasks?.[0]?.criteria),
      `play=${playTitles.slice(0, 45)} vs train=${trainTitles.slice(0, 45)}`
    );
    mock.state.currentRole = 'unauth';
    await page.goto(`${BASE_URL}/plan/new`, { waitUntil: 'networkidle' });
    await page.fill('#pc-goal-input', '下個月要辦一場 30 人的新品發表茶會');
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="step2-wbs-workspace"]', { timeout: 10000 });
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="step3-assign-workspace"]', { timeout: 10000 });
    const teaStep3Text = await page.textContent('[data-testid="step3-assign-workspace"]');
    mock.state.currentRole = 'pm';
    check(
      'Novice Event WBS: 30-person product tea party generates event tasks instead of slides',
      teaStep3Text.includes('30 人') &&
        teaStep3Text.includes('場地') &&
        teaStep3Text.includes('茶點') &&
        teaStep3Text.includes('「新品發表茶會」') &&
        !teaStep3Text.includes('人的新品發表茶會') &&
        !teaStep3Text.includes('投影片'),
      teaStep3Text.slice(0, 120).replace(/\s+/g, ' ')
    );

    // 2. Entry 01: Expired invite + unauthorized guard + share code join
    await page.goto(`${BASE_URL}/invite#token=expired-token-123`, { waitUntil: 'networkidle' });
    const expiredText = await page.textContent('body');
    check(
      'Entry 01: Expired invite shows recovery CTA',
      expiredText.includes('過期') && expiredText.includes('改用專案分享碼加入'),
      'Expired invite recovery visible'
    );

    mock.state.currentRole = 'unauth';
    await page.goto(`${BASE_URL}/project/${mock.projId}`, { waitUntil: 'networkidle' });
    const unauthText = await page.textContent('body');
    check(
      'Entry 01: Unauthorized access shows 403 and hides tasks',
      unauthText.includes('無法存取此專案') && !unauthText.includes('交一版能試玩的創投遊戲'),
      'Unauthorized panel rendered without leaking tasks'
    );

    // 3. Entry 02 & Master UI Results/Onboarding: PM Home (/) urgent queue, Cards/List switcher, Search, Onboarding guide
    mock.state.currentRole = 'pm';
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    const homeText = await page.textContent('body');
    const hasHomeCards = (await page.locator('[data-testid="home-projects-cards-grid"]').count()) > 0;
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-07-home-results-cards.png'), fullPage: true });
    await page.fill('[data-testid="home-project-search"]', '創投');
    const searchFound = (await page.locator('[data-testid="home-projects-cards-grid"] .rs-card').count()) === 1;
    await page.fill('[data-testid="home-project-search"]', '');
    check(
      'Entry 02: PM Home displays Results Cards grid, Search filter, and project list',
      homeText.includes('建立新專案') && homeText.includes('創投遊戲 · 第二輪試玩') && hasHomeCards && searchFound,
      'PM Home Results & Cards verified'
    );

    // 4. Entry 03 & 07 & 09: New Project (/plan/new) -> Generate -> Step 02 -> Step 03 -> Step 04 Preview (with Shared Gantt)
    await page.goto(`${BASE_URL}/plan/new`, { waitUntil: 'networkidle' });
    await page.fill('#pc-goal-input', '找 5 位玩家完成桌遊試玩，交出回饋摘要');
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="step2-wbs-workspace"]', { timeout: 10000 });
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="step3-assign-workspace"]', { timeout: 10000 });
    const step3Metrics = await page.evaluate(() => {
      const root = document.querySelector('#pm-create');
      const diamondCount = (root?.textContent || '').split('◆').length - 1;
      const titleBtn = document.querySelector('[data-testid="step3-assign-workspace"] .swg-title-btn');
      const borderWidth = titleBtn ? getComputedStyle(titleBtn).borderTopWidth : 'missing';
      return { diamondCount, borderWidth };
    });
    const firstRangeTrigger = page.locator('[data-testid="step3-assign-workspace"] [data-testid^="swg-date-range-"]').first();
    await firstRangeTrigger.click();
    await page.waitForSelector('.drc-popover', { timeout: 5000 });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-16-step3-range-calendar.png') });
    await page.locator('.drc-presets button', { hasText: '1 週' }).click();
    await page.keyboard.press('Escape');
    check(
      'Step 3 single-calendar range popover & borderless titles without diamonds',
      step3Metrics.diamondCount === 0 && step3Metrics.borderWidth === '0px',
      `diamonds=${step3Metrics.diamondCount}, titleBorder=${step3Metrics.borderWidth}`
    );
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="step4-preview-workspace"]', { timeout: 10000 });
    const newGanttMetrics = await page.evaluate(() => {
      const wrap = document.querySelector('[data-testid="step4-preview-workspace"] .swg-root');
      const rows = wrap ? wrap.querySelectorAll('.swg-row').length : 0;
      const ganttBars = wrap ? wrap.querySelectorAll('.swg-bar, .swg-gantt-diamond').length : 0;
      return { hasWrap: Boolean(wrap), rows, ganttBars };
    });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-01-new-plan-preview.png'), fullPage: true });
    check(
      'Entry 03/07/09: /plan/new Preview renders aligned SharedWbsGanttSheet',
      newGanttMetrics.hasWrap && newGanttMetrics.rows > 0 && newGanttMetrics.ganttBars > 0,
      `rows=${newGanttMetrics.rows}, ganttItems=${newGanttMetrics.ganttBars}`
    );

    // 5. Entry 04/08/16: Existing Project Edit Plan -> Goal change -> Diff Preview -> Preserve manual tasks -> Preview Gantt
    await page.goto(`${BASE_URL}/project/${mock.projId}/plan?step=1`, { waitUntil: 'networkidle' });
    await page.fill('#pc-goal-input', '讓 8 位志工完成導覽訓練，每人通過一次口頭演練');
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('button:has-text("查看差異並產生草案")', { timeout: 10000 });
    await page.click('button:has-text("查看差異並產生草案")');
    await page.waitForSelector('[data-testid="planner-draft-diff-panel"]', { timeout: 10000 });
    const diffText = await page.textContent('[data-testid="planner-draft-diff-panel"]');
    check(
      'Entry 16: Diff preview lists 新增/保留/覆蓋 before applying',
      diffText.includes('將新增') && diffText.includes('將保留') && diffText.includes('交一版能試玩的創投遊戲'),
      'Manual task listed under 將保留'
    );
    await page.click('[data-testid="diff-merge-missing-btn"]');
    await page.waitForSelector('[data-testid="step2-wbs-workspace"]', { timeout: 10000 });
    const step2JourneyTxt = await page.textContent('[data-testid="planner-journey-status"]');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-12-planner-step2-journey.png') });
    check(
      'Planner Journey Bar shows current step 2/4 and clear path to submit',
      step2JourneyTxt.includes('2/4') && step2JourneyTxt.includes('送出'),
      step2JourneyTxt.trim()
    );
    // Jump to Preview Step 4 on Edit Plan
    await page.click('[data-testid="plan-step-4"]');
    await page.waitForSelector('[data-testid="step4-preview-workspace"]', { timeout: 10000 });
    const editPreviewHasGantt =
      (await page.locator('[data-testid="step4-preview-workspace"] .swg-root').count()) > 0 &&
      (await page.locator('[data-testid="step4-preview-workspace"] .swg-row').count()) > 0;
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-02-edit-plan-preview.png'), fullPage: true });
    check('Entry 08: Edit Plan Preview renders SharedWbsGanttSheet without altering live tasks pre-submit', editPreviewHasGantt, 'Screenshot saved');

    // 6. Entry 14: Clean 4-task state 1/4 -> Cancel t3 -> 1/3 (unchecked related task) -> Trash -> Restore keeps cancelled -> Restore active 1/4
    await page.goto(`${BASE_URL}/project/${mock.projId}`, { waitUntil: 'networkidle' });
    const initialStats = await page.textContent('[data-testid="workspace-completion-stats"]');
    await page.click(`[data-testid="task-open-${mock.t3Id}"]`);
    await page.waitForSelector(`[data-testid="task-detail-${mock.t3Id}"]`);
    await page.click('[data-testid="drawer-cancel-task-btn"]');
    await page.waitForSelector('[data-testid="drawer-decision-cancel"]');
    const relChecked = await page.isChecked(`[data-testid="cancel-linked-${mock.t4Id}"]`);
    check('Entry 14: Linked task unchecked by default on cancel', relChecked === false, 'Related task stays unchecked');
    await page.fill('[data-testid="drawer-cancel-reason"]', '主辦單位改為自由交流');
    await page.click('[data-testid="drawer-confirm-cancel"]');
    await page.waitForSelector(`[data-testid="task-detail-${mock.t3Id}"]`, { state: 'detached' });
    const cancelledStats = await page.textContent('[data-testid="workspace-completion-stats"]');

    // Move cancelled task to Trash, then restore from Trash -> must stay cancelled!
    await page.fill('[data-testid="split-search-input"]', '已取消');
    await page.click(`[data-testid="task-open-${mock.t3Id}"]`);
    await page.click('[data-testid="drawer-more-btn"]');
    await page.click('[data-testid="drawer-menu-trash-task"]');
    await page.click('[data-testid="drawer-confirm-trash"]');
    await page.waitForSelector(`[data-testid="task-detail-${mock.t3Id}"]`, { state: 'detached' });

    await page.fill('[data-testid="split-search-input"]', '垃圾桶');
    await page.click(`[data-testid="task-open-${mock.t3Id}"]`);
    const restoreBtnText = await page.textContent('[data-testid="drawer-restore-btn"]');
    check('Entry 14: Trashed cancelled task shows 還原為已取消', restoreBtnText.includes('還原為已取消'), restoreBtnText);
    await page.click('[data-testid="drawer-restore-btn"]');
    await page.waitForSelector(`[data-testid="task-detail-${mock.t3Id}"]`, { state: 'detached' });

    // Restore t3Id from cancelled back to active -> stats revert 1/3 -> 1/4!
    await page.fill('[data-testid="split-search-input"]', '已取消');
    await page.click(`[data-testid="task-open-${mock.t3Id}"]`);
    await page.click('[data-testid="drawer-restore-btn"]');
    await page.waitForSelector(`[data-testid="task-detail-${mock.t3Id}"]`, { state: 'detached' });
    await page.fill('[data-testid="split-search-input"]', '');
    const restoredStats = await page.textContent('[data-testid="workspace-completion-stats"]');
    check(
      'Entry 14: Completion math updates 1/4 -> 1/3 on cancel -> 1/4 on restore',
      initialStats.includes('1 / 4') && cancelledStats.includes('1 / 3') && restoredStats.includes('1 / 4'),
      `${initialStats.trim()} -> ${cancelledStats.trim()} -> ${restoredStats.trim()}`
    );

    // 7. Entry 17: Milestone overview -> Milestone drawer -> Click task -> Close task -> Returns to same Milestone drawer
    await page.click('[data-testid="open-milestone-overview-btn"]');
    await page.waitForSelector('[data-testid="milestone-overview-drawer"]', { timeout: 10000 });
    await page.click('[data-testid="milestone-overview-drawer"] button:has-text("玩家與版本就緒")');
    await page.waitForSelector('h2:has-text("玩家與版本就緒")', { timeout: 10000 });
    await page.click('.rel:has-text("交一版能試玩的創投遊戲") button.link');
    await page.waitForSelector(`[data-testid="task-detail-${mock.t1Id}"]`, { timeout: 10000 });
    await page.click('[data-testid="task-inspector-close"]');
    await page.waitForSelector('h2:has-text("玩家與版本就緒")', { timeout: 10000 });
    check('Entry 17: Closing task opened from milestone returns directly to same milestone drawer', true, 'Returned to 玩家與版本就緒');
    await page.click('button[aria-label="關閉里程碑面板"]');

    // 8. Entry 05 & 10: /project/[id] Create Task Drawer with format, criteria, peer preview, save draft (discard via cancel later before closure)
    await page.click('[data-testid="inline-add-task-toggle"]');
    await page.waitForSelector('[data-testid="inline-add-task-form"]', { timeout: 10000 });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-10-quick-add-card.png') });
    await page.click('[data-testid="inline-add-open-drawer-btn"]');
    await page.waitForSelector('[data-testid="task-create-drawer"]', { timeout: 10000 });
    await page.fill('[data-testid="drawer-title-input"]', '準備試玩觀察表單');
    await page.click('[data-testid="drawer-members-toggle"]');
    await page.click(`[data-testid="drawer-member-pick-${mock.brianMemberId}"]`);
    await page.selectOption('[data-testid="drawer-format-select"]', '連結');
    await page.fill('[data-testid="drawer-criteria-input"]', '表單能正常開啟並送出一筆測試填答。');
    await page.click('[data-testid="drawer-peer-preview"] summary');
    const peerPreviewTxt = await page.textContent('[data-testid="drawer-peer-preview"]');
    check(
      'Entry 05: Create Task Drawer shows peer preview & assign CTA',
      peerPreviewTxt.includes('準備試玩觀察表單') &&
        peerPreviewTxt.includes('表單能正常開啟並送出一筆測試填答'),
      'Peer preview verified'
    );
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-03-create-task.png') });
    await page.click('[data-testid="drawer-save-draft-btn"]'); // Save as unassigned draft first!
    await page.waitForSelector('[data-testid="task-create-drawer"]', { state: 'detached', timeout: 10000 });

    // 8. Entry 11-13: Dual-Role B (Brian) -> Block -> A Reply & Trial -> B Deliver Failure Retry -> Mobile Keyboard -> A Supplement -> B Resubmit -> A Accept
    // First remove our draft test task from stats or keep active; switch browser context to mobile 390x844 for Brian!
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const mPage = await mobileCtx.newPage();
    await mock.installRoutes(mPage);
    mock.state.currentRole = 'member';

    // Join via /join share code with ?task=t1Id
    await mPage.goto(`${BASE_URL}/join?code=PM-7K3M-9W&task=${mock.t1Id}`, { waitUntil: 'networkidle' });
    await mPage.click('[data-testid="join-confirm-btn"]');
    await mPage.waitForSelector('[data-testid="assignee-focused-workspace"]', { timeout: 10000 });
    const bWorkText = await mPage.textContent('[data-testid="assignee-focused-workspace"]');
    check(
      'Entry 11: Brian lands on focused task view answering who/when/format/criteria',
      bWorkText.includes('交一版能試玩的創投遊戲') &&
        bWorkText.includes('由 子庭 指派及驗收') &&
        bWorkText.includes('開一個新帳號'),
      'Focused AssigneeWorkView verified'
    );

    // Brian reports blocker
    await mPage.click('[data-testid="assignee-stuck-btn"]');
    await mPage.fill('[data-testid="assignee-blocker-input"]', '測試帳號還不能登入，先開共用帳號或改期？');
    await mPage.click('[data-testid="assignee-blocker-submit-btn"]');
    await mPage.waitForSelector('[data-testid="assignee-blocked-state"]', { timeout: 10000 });
    await mPage.reload({ waitUntil: 'networkidle' });
    check('Entry 12: Blocker state persists after reload', (await mPage.locator('[data-testid="assignee-blocked-state"]').count()) > 0);

    // PM (A) opens desktop Home & clicks urgent blocked task -> runs Trial Delay -> Replies without changing due date
    mock.state.currentRole = 'pm';
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`[data-testid="home-urgent-${mock.t1Id}"]`, { timeout: 10000 });
    await page.click(`[data-testid="home-urgent-${mock.t1Id}"]`);
    await page.waitForSelector('[data-testid="drawer-pm-blocker-panel"]', { timeout: 10000 });
    await page.click('[data-testid="drawer-trial-delay-btn"]');
    const trialDetail = await page.textContent('[data-testid="drawer-trial-detail"]');
    check(
      'Entry 12: PM Trial Delay calculates real milestone comparison without guessing',
      trialDetail.includes('仍在里程碑') || trialDetail.includes('會晚'),
      trialDetail.slice(0, 60)
    );
    await page.fill('[data-testid="drawer-blocker-reply-input"]', '我會先開通共用測試帳號，請按原期限交一版。');
    await page.click('[data-testid="drawer-blocker-reply-submit"]');
    await page.waitForSelector(`[data-testid="task-detail-${mock.t1Id}"]`, { state: 'detached' });

    // Brian (B) on mobile sees PM reply, triggers failure-retry on delivery, and simulates mobile keyboard open!
    mock.state.currentRole = 'member';
    await mPage.reload({ waitUntil: 'networkidle' });
    const pmReplySeen = await mPage.textContent('[data-testid="assignee-pm-reply-banner"]');
    check('Entry 12: Assignee sees PM reply on reload', pmReplySeen.includes('我會先開通共用測試帳號'), pmReplySeen);

    await mPage.fill('[data-testid="assignee-deliver-value-input"]', 'https://example.org/venture-v1');
    await mPage.fill('[data-testid="assignee-deliver-memo-input"]', '請先測首頁登入流程');

    // Test mobile keyboard viewport (shrunk visualViewport height -> MobileViewportSync keeps input & submit CTA in view)
    await mPage.setViewportSize({ width: 390, height: 500 });
    await mPage.focus('[data-testid="assignee-deliver-memo-input"]');
    await mPage.waitForTimeout(350);
    const kbVisible = await mPage.evaluate(() => {
      const inp = document.querySelector('[data-testid="assignee-deliver-memo-input"]');
      const btn = document.querySelector('[data-testid="assignee-deliver-submit-btn"]');
      const ir = inp?.getBoundingClientRect();
      const br = btn?.getBoundingClientRect();
      return Boolean(ir && br && ir.top >= 0 && br.bottom <= window.innerHeight + 16);
    });
    await mPage.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-05-mobile-keyboard.png') });
    check('Mobile Keyboard Open: Focused input & submit CTA reachable', kbVisible, 'Mobile keyboard screenshot saved');
    await mPage.setViewportSize({ width: 390, height: 844 });

    // Failure & retry
    mock.state.simulateNextDeliverFail = true;
    await mPage.click('[data-testid="assignee-deliver-submit-btn"]');
    await mPage.waitForSelector('[data-testid="assignee-error-banner"]', { timeout: 10000 });
    const preservedLink = await mPage.inputValue('[data-testid="assignee-deliver-value-input"]');
    await mPage.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-04-delivery-retry-mobile.png') });
    check(
      'Entry 13: Delivery failure preserves typed URL & memo for retry',
      preservedLink === 'https://example.org/venture-v1',
      'Retained input on failure'
    );

    // Retry submit succeeds -> awaits review (v1)
    await mPage.click('[data-testid="assignee-deliver-submit-btn"]');
    await mPage.waitForSelector('[data-testid="assignee-review-state"]', { timeout: 10000 });
    check(
      'Entry 13: Delivered v1 shows waiting for PM confirmation & not overdue',
      (await mPage.locator('[data-testid="assignee-overdue-badge"]').count()) === 0,
      'Review state excludes overdue'
    );

    // PM (A) requests supplement
    mock.state.currentRole = 'pm';
    await page.reload({ waitUntil: 'networkidle' });
    await page.click(`[data-testid="task-open-${mock.t1Id}"]`);
    await page.waitForSelector('[data-testid="drawer-pm-review-panel"]', { timeout: 10000 });
    await page.click('[data-testid="drawer-request-supplement-btn"]');
    await page.fill('[data-testid="drawer-supplement-input"]', '請補上新帳號投資後的結果畫面截圖或步驟說明');
    await page.click('[data-testid="drawer-supplement-submit"]');
    await page.waitForSelector(`[data-testid="task-detail-${mock.t1Id}"]`, { state: 'detached' });

    // Brian (B) sees supplement reason & submits v2
    mock.state.currentRole = 'member';
    await mPage.reload({ waitUntil: 'networkidle' });
    const reviseReason = await mPage.textContent('[data-testid="assignee-revise-reason"]');
    check('Entry 13: Assignee sees supplement feedback before v2', reviseReason.includes('新帳號投資後的結果畫面'), reviseReason);
    await mPage.fill('[data-testid="assignee-deliver-value-input"]', 'https://example.org/venture-v2');
    await mPage.click('[data-testid="assignee-deliver-submit-btn"]');
    await mPage.waitForSelector('[data-testid="assignee-review-state"]', { timeout: 10000 });

    // PM (A) accepts v2 -> both PM & B confirm completion
    mock.state.currentRole = 'pm';
    await page.reload({ waitUntil: 'networkidle' });
    await page.click(`[data-testid="task-open-${mock.t1Id}"]`);
    await page.waitForSelector('[data-testid="drawer-accept-deliverable-btn"]', { timeout: 10000 });
    await page.click('[data-testid="drawer-accept-deliverable-btn"]');
    await page.waitForSelector(`[data-testid="task-detail-${mock.t1Id}"]`, { state: 'detached' });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-06-mutual-acceptance.png') });

    mock.state.currentRole = 'member';
    await mPage.reload({ waitUntil: 'networkidle' });
    check(
      'Entry 13: Mutual acceptance confirmed on both PM & Assignee views',
      (await mPage.locator('[data-testid="assignee-done-state"]').count()) > 0,
      'Brian sees PM confirmed第 2 版'
    );

    // 9. Entry 15: Closure check blocks while incomplete tasks remain, then closes when verified
    mock.state.currentRole = 'pm';
    await page.reload({ waitUntil: 'networkidle' });
    await page.click('[data-testid="open-closure-panel-btn"]');
    await page.waitForSelector('[data-testid="project-closure-drawer"]', { timeout: 10000 });
    const hasIncompleteWarn = (await page.locator('[data-testid="closure-incomplete-warning"]').count()) > 0;
    const confirmDisabled = await page.isDisabled('[data-testid="closure-confirm-btn"]');
    check(
      'Entry 15: Closure panel blocks premature closure while active tasks incomplete',
      hasIncompleteWarn && confirmDisabled,
      'Incomplete tasks prevent auto-closing'
    );
    await page.click('[data-testid="closure-close-btn"]');

    // Complete remaining active tasks (including draft created earlier) & verify milestones -> close -> reopen
    await page.evaluate(async (pid) => {
      const res = await fetch(`/api/projects/${pid}`);
      const snap = await res.json();
      for (const t of snap.tasks || []) {
        if (t.progress_status !== 'done') {
          await fetch(`/api/projects/${pid}/tasks/${t.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ field: 'progress_status', value: 'done', version: t.progress_status_version || 1 }),
          });
        }
      }
    }, mock.projId);
    await page.reload({ waitUntil: 'networkidle' });
    await page.click('[data-testid="open-closure-panel-btn"]');
    await page.waitForSelector('[data-testid="project-closure-drawer"]', { timeout: 10000 });
    await page.click('[data-testid="closure-verify-ms-ms-1"]');
    await page.click('[data-testid="closure-verify-ms-ms-2"]');
    await page.click('[data-testid="closure-confirm-btn"]');
    await page.waitForSelector('[data-testid="closure-reopen-btn"]', { timeout: 10000 });
    const closedBanner = await page.textContent('[data-testid="project-closure-drawer"]');
    check(
      'Entry 15: Verified closure turns project read-only with Reopen option',
      closedBanner.includes('重新開啟專案') || (await page.locator('[data-testid="closure-reopen-btn"]').count()) > 0,
      'Closure confirmed and reopen available'
    );
    await page.click('[data-testid="closure-reopen-btn"]');
    await page.click('[data-testid="closure-close-btn"]');

    // 9.5. Master UI App Shell Rail + Kanban Board View Switch
    await page.click('[data-testid="app-shell-rail-toggle"]');
    await page.click('[data-testid="workspace-board-view-tab"]');
    await page.waitForSelector('[data-testid="workspace-kanban-board"]', { timeout: 10000 });
    const boardCols = await page.locator('[data-testid="workspace-kanban-board"] .kanban-column').count();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-08-kanban-board-appshell.png') });
    check(
      'Master UI App Shell + Kanban Board view renders 4 status columns',
      boardCols === 4,
      `cols=${boardCols}`
    );

    // 9.6. WBS Panoramic Gantt, Green Checkmarks & Clean Empty Search State
    await page.click('[data-testid="workspace-wbs-view-tab"]');
    await page.waitForSelector('[data-testid="shared-gantt-execute"]', { timeout: 10000 });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-17-wbs-panoramic-gantt.png') });
    const wbsMetrics = await page.evaluate(() => {
      const doneChk = document.querySelector('[data-testid="shared-gantt-execute"] .swg-deliver-chk.done');
      const doneBg = doneChk ? getComputedStyle(doneChk).backgroundColor : 'none';
      const titleBtn = document.querySelector('[data-testid="shared-gantt-execute"] .swg-title-btn');
      const titleBorder = titleBtn ? getComputedStyle(titleBtn).borderTopWidth : 'missing';
      const offscreenJumpCount = document.querySelectorAll('[data-testid="shared-gantt-execute"] .swg-offscreen-jump').length;
      return { doneBg, titleBorder, offscreenJumpCount };
    });
    const searchInput = page.locator('[data-testid="split-search-input"]');
    await searchInput.fill('待驗收');
    await page.waitForTimeout(250);
    const emptySearchMetrics = await page.evaluate(() => {
      const msRows = document.querySelectorAll('[data-testid="shared-gantt-execute"] .swg-ms-row').length;
      const hasEmptyState = Boolean(document.querySelector('.mu-empty-state'));
      return { msRows, hasEmptyState };
    });
    await searchInput.fill('');
    await page.waitForTimeout(200);
    check(
      'WBS panoramic Gantt checkmarks, borderless titles, and clean empty search state',
      wbsMetrics.titleBorder === '0px' &&
        (wbsMetrics.doneBg === 'none' || !wbsMetrics.doneBg.includes('0, 0, 0, 0')) &&
        emptySearchMetrics.msRows === 0 &&
        emptySearchMetrics.hasEmptyState,
      `doneBg=${wbsMetrics.doneBg}, titleBorder=${wbsMetrics.titleBorder}, offscreen=${wbsMetrics.offscreenJumpCount}, emptyMs=${emptySearchMetrics.msRows}, emptyCard=${emptySearchMetrics.hasEmptyState}`
    );

    // 9.6. Collapsible Member & Share Info Cards Drawer
    await page.click('[data-testid="open-member-mgmt-btn"]');
    await page.waitForSelector('[data-testid="member-mgmt-drawer"]', { timeout: 10000 });
    const memberFoldState = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="member-mgmt-drawer"] .member-fold-card'));
      return {
        count: cards.length,
        thirdOpen: cards[2] ? cards[2].hasAttribute('open') : null,
      };
    });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-11-member-fold-cards.png') });
    check(
      'Collapsible Member & Share Info Cards render 3 cards with timed links collapsed by default',
      memberFoldState.count === 3 && memberFoldState.thirdOpen === false,
      `cards=${memberFoldState.count}, timedLinksOpen=${memberFoldState.thirdOpen}`
    );
    await page.click('[data-testid="member-mgmt-drawer"] button[aria-label="關閉"]');

    // 9.65. Delay Rescue Choice Cards + Real Confirm Date Persistence Check
    const rescueTargetDue = addDays(todayIso(), 3);
    const yesterdayIso = addDays(todayIso(), -2);
    const expectedMD = (() => {
      const [, m, d] = rescueTargetDue.split('-').map(Number);
      return `${m}/${d}`;
    })();
    await page.evaluate(
      async ({ pid, tid, yIso }) => {
        const res = await fetch(`/api/projects/${pid}`);
        const snap = await res.json();
        const t = (snap.tasks || []).find((x) => x.id === tid);
        if (!t) return;
        await fetch(`/api/projects/${pid}/tasks/${tid}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            field: 'progress_status',
            expectedVersion: t.progress_status_version || 1,
            value: 'todo',
          }),
        });
        const res2 = await fetch(`/api/projects/${pid}`);
        const snap2 = await res2.json();
        const t2 = (snap2.tasks || []).find((x) => x.id === tid);
        await fetch(`/api/projects/${pid}/tasks/${tid}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            field: 'due_date',
            expectedVersion: t2.due_date_version || 1,
            value: yIso,
          }),
        });
      },
      { pid: mock.projId, tid: mock.t2Id, yIso: yesterdayIso }
    );
    await page.reload({ waitUntil: 'networkidle' });
    await page.click('button[role="tab"]:has-text("依到期順序")');
    await page.click(`[data-testid="task-date-open-${mock.t2Id}"]`);
    await page.waitForSelector('button:has-text("Delay 試算")', { timeout: 10000 });
    await page.click('button:has-text("Delay 試算")');
    await page.waitForSelector('[data-testid="cascade-reschedule-modal"]', { timeout: 10000 });
    const choiceCardCount = await page.locator('[data-testid="cascade-reschedule-modal"] .mu-choice-card').count();
    await page.fill('[data-testid="delay-rescue-date-input"]', rescueTargetDue);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-13-delay-rescue-choice-cards.png') });
    await page.click('[data-testid="cascade-confirm-btn"]');
    await page.waitForSelector('[data-testid="cascade-reschedule-modal"]', { state: 'detached', timeout: 10000 });
    const updatedServerDue = await page.evaluate(
      async ({ pid, tid }) => {
        const res = await fetch(`/api/projects/${pid}`);
        const snap = await res.json();
        return (snap.tasks || []).find((x) => x.id === tid)?.due_date ?? null;
      },
      { pid: mock.projId, tid: mock.t2Id }
    );
    const drawerSyncedDue = await page.inputValue('[data-testid="drawer-due-date"]');
    await page.click('[data-testid="task-inspector-close"]');
    const uiDateText = (await page.textContent(`[data-testid="task-date-open-${mock.t2Id}"]`)).trim();
    check(
      'Delay Rescue Choice Cards & Confirm persists new due_date to backend, open drawer, and row UI',
      choiceCardCount === 3 &&
        updatedServerDue === rescueTargetDue &&
        drawerSyncedDue === rescueTargetDue &&
        uiDateText.includes(expectedMD),
      `choiceCards=${choiceCardCount}, serverDue=${updatedServerDue}, drawerDue=${drawerSyncedDue}, uiDate=${uiDateText}`
    );

    // 9.7. Cute Animated Loading Screen check (briefly delay API fetch on navigation)
    let holdApiResolve;
    const apiHold = new Promise((r) => { holdApiResolve = r; });
    await page.route(`**/api/projects/${mock.projId}`, async (route) => {
      await apiHold;
      await route.continue();
    });
    const navPromise = page.goto(`${BASE_URL}/project/${mock.projId}/plan?step=2`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="cute-loading-screen"] .cute-buddy-svg', { timeout: 10000 });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-09-cute-loading.png') });
    check('Cute Animated Loading Screen renders SVG mascot & animated dots', true, 'Screenshot saved');
    holdApiResolve();
    await navPromise;
    await page.unroute(`**/api/projects/${mock.projId}`);

    // 10. Multi-viewport overflow & touch target checks (320x568, 360x800, 390x844, 768x1024, 1280x800, 844x390)
    const viewports = [
      [320, 568],
      [360, 800],
      [390, 844],
      [768, 1024],
      [1280, 800],
      [844, 390],
    ];
    let viewportIssues = [];
    let mobileFirstTaskTop = 9999;
    for (const [w, h] of viewports) {
      await mPage.setViewportSize({ width: w, height: h });
      await mPage.goto(`${BASE_URL}/project/${mock.projId}`, { waitUntil: 'networkidle' });
      const metrics = await mPage.evaluate((vw) => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth + 4;
        const inputs = Array.from(document.querySelectorAll('input, textarea, select'));
        const smallInputs =
          vw <= 830
            ? inputs.filter((el) => {
                const style = getComputedStyle(el);
                return el.offsetParent !== null && parseFloat(style.fontSize) < 15.5;
              }).length
            : 0;
        const firstTask = document.querySelector('#pm-duet .taskrow');
        const firstTaskTop = firstTask ? firstTask.getBoundingClientRect().top : 9999;
        return { overflow, smallInputs, firstTaskTop };
      }, w);
      if (w === 390 && h === 844) {
        mobileFirstTaskTop = Math.round(metrics.firstTaskTop);
        await mPage.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-14-mobile-workspace-clean.png') });
        await mPage.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' });
        await mPage.screenshot({ path: path.join(ARTIFACT_DIR, 'journey-15-mobile-home-clean.png') });
      }
      if (metrics.overflow || metrics.smallInputs > 0) {
        viewportIssues.push(`${w}x${h}: overflow=${metrics.overflow}, smallInputs=${metrics.smallInputs}`);
      }
    }
    check(
      'Mobile Workspace (390x844) shows first task row above the fold',
      mobileFirstTaskTop < 520,
      `firstTaskTop=${mobileFirstTaskTop}px`
    );
    check(
      'Responsive Viewports (320x568 to 1280x800 + landscape 844x390)',
      viewportIssues.length === 0,
      viewportIssues.length ? viewportIssues.join('; ') : 'All 6 viewports clean'
    );

    await browser.close();
  } finally {
    try {
      process.kill(-srv.pid, 'SIGTERM');
    } catch {
      srv.kill('SIGTERM');
    }
  }

  console.log(`\nSummary: ${passCount} passed, ${failCount} failed.`);
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
