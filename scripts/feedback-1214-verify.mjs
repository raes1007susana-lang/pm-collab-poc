/**
 * 12/14 Seven Feedback Items E2E Verification Script
 *
 * Uses a realistic rich test project:
 * - 3 phases, 4 milestones + unassigned tasks ("未歸屬里程碑")
 * - 24 tasks (21 active + 3 done)
 * - 5 members (PM with email display name + 4 team members) with multi-assignee tasks
 * - 3 blocked tasks with blocker reasons across different milestones + unassigned
 * - Mix of overdue, due-today, upcoming, and unscheduled tasks
 * - Tasks with mixed completed/incomplete subtasks
 *
 * Usage:
 *   node scripts/feedback-1214-verify.mjs [baseUrl] [screenshotDir]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';

function loadEnvFile(filePath) {
  const env = {};
  if (!fs.existsSync(filePath)) return env;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

function findBrowserExecutable() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chromium browser found');
}

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

let passCount = 0;
let failCount = 0;
const results = [];

function assertCheck(name, passed, detail) {
  results.push({ name, passed, detail });
  if (passed) {
    passCount++;
    console.log(`[PASS] ${name} — ${detail}`);
  } else {
    failCount++;
    console.log(`[FAIL] ${name} — ${detail}`);
    process.exitCode = 1;
  }
}

async function ensurePmTestUser(admin, email, password) {
  const { data: listed, error: listErr } = await admin.auth.admin.listUsers({
    page: 1,
    perPage: 200,
  });
  if (listErr) throw new Error(`listUsers failed: ${listErr.message}`);
  const existing = listed.users.find(
    (u) => u.email?.toLowerCase() === email.toLowerCase()
  );
  if (existing) {
    const { error } = await admin.auth.admin.updateUserById(existing.id, {
      password,
      email_confirm: true,
      user_metadata: { full_name: '', poc_fictional_test_user: true },
    });
    if (error) throw new Error(`updateUserById failed: ${error.message}`);
    return existing.id;
  }
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: '', poc_fictional_test_user: true },
  });
  if (error || !data.user) {
    throw new Error(`createUser failed: ${error?.message ?? 'unknown'}`);
  }
  return data.user.id;
}

async function seedRichTestProject(admin, pmUserId, pmEmail, today) {
  const tag = new Date().toISOString().slice(11, 19);
  const { data: created, error: createErr } = await admin.rpc(
    'poc_create_project_with_owner',
    {
      p_name: `12/14 專案主頁驗收測試 (${tag})`,
      p_owner_user_id: pmUserId,
      p_owner_display_name: pmEmail, // Email-style PM name to verify Item 7!
    }
  );
  if (createErr || !created?.project?.id) {
    throw new Error(`create project failed: ${createErr?.message}`);
  }
  const projectId = created.project.id;

  // Fetch PM member row
  const { data: pmMembers } = await admin
    .from('members')
    .select('id, display_name, role')
    .eq('project_id', projectId);
  const pmMember = pmMembers.find((m) => m.role === 'pm');

  // Add 4 team members
  const memberSpecs = [
    { display_name: '林小美', specialty: 'UI/UX 設計' },
    { display_name: '陳志明', specialty: '前端工程' },
    { display_name: '王大衛', specialty: '後端架構' },
    { display_name: '張雅婷', specialty: 'QA 測試' },
  ];
  const memberIds = { pm: pmMember.id };
  for (const spec of memberSpecs) {
    const { data: mem, error: memErr } = await admin
      .from('members')
      .insert({
        project_id: projectId,
        display_name: spec.display_name,
        role: 'member',
        specialty: spec.specialty,
        user_id: null,
      })
      .select('id, display_name')
      .single();
    if (memErr || !mem) throw new Error(`insert member failed: ${memErr?.message}`);
    memberIds[spec.display_name] = mem.id;
  }

  const phases = [
    { id: 'ph-1', name: '階段一：探索與規劃', goal: '對齊需求與架構', s: addDays(today, -12), e: addDays(today, 2) },
    { id: 'ph-2', name: '階段二：核心開發', goal: '完成前後端串接與測試', s: addDays(today, -2), e: addDays(today, 14) },
    { id: 'ph-3', name: '階段三：驗收上線', goal: '壓測與正式發布', s: addDays(today, 12), e: addDays(today, 22) },
  ];

  const milestones = [
    { id: 'ms-1', ph: 'ph-1', name: 'M1 需求定案與原型', date: addDays(today, 1), st: 'plan', expect: '原型確認', cr: '全體確認互動稿', records: [] },
    { id: 'ms-2', ph: 'ph-2', name: 'M2 核心模組開發', date: addDays(today, 8), st: 'plan', expect: '核心 API 與前端完成', cr: '核心流程可操作', records: [] },
    { id: 'ms-3', ph: 'ph-2', name: 'M3 整合測試與壓測', date: addDays(today, 14), st: 'plan', expect: 'E2E 零嚴重錯誤', cr: '回應時間 < 300ms', records: [] },
    { id: 'ms-4', ph: 'ph-3', name: 'M4 正式上線驗收', date: addDays(today, 21), st: 'plan', expect: '順利發布', cr: '監控與回滾演練完成', records: [] },
  ];

  // 24 realistic tasks: 21 active + 3 done
  // Spread across ms-1 (5 active + 1 done), ms-2 (6 active + 1 done), ms-3 (4 active), ms-4 (3 active + 1 done), unassigned (3 active)
  const M = memberIds;
  const taskSpecs = [
    // --- M1 (5 active + 1 done) ---
    { key: 'm1_t1', ms: 'ms-1', title: '完成使用者訪談與痛點彙整', start: addDays(today, -10), due: addDays(today, -4), status: 'done', assignees: [M['林小美'], M.pm] },
    { key: 'm1_t2', ms: 'ms-1', title: '設計主頁互動原型與元件規範', start: addDays(today, -6), due: addDays(today, -2), status: 'in_progress', assignees: [M['林小美'], M['陳志明'], M.pm], subtasks: [{ title: '繪製主頁待辦與側欄線框圖', done: true }, { title: '補齊卡片狀態色票對照表', done: false }, { title: '整理平板斷點間距規格', done: false }] },
    { key: 'm1_t3', ms: 'ms-1', title: '盤點資料表欄位與權限規則', start: addDays(today, -4), due: today, status: 'todo', assignees: [M['王大衛']] },
    { key: 'm1_t4', ms: 'ms-1', title: '確認第三方登入與邀請連結條款', start: addDays(today, -3), due: addDays(today, 2), status: 'in_progress', assignees: [M.pm] },
    { key: 'm1_t5', ms: 'ms-1', title: '產出驗收標準檢核清單', start: addDays(today, -1), due: addDays(today, 4), status: 'todo', assignees: [M['張雅婷'], M.pm] },
    { key: 'm1_t6', ms: 'ms-1', title: '整理舊版回饋與優先序對照表', start: addDays(today, -2), due: addDays(today, 1), status: 'todo', assignees: [M['林小美']] },

    // --- M2 (6 active + 1 done) ---
    { key: 'm2_t1', ms: 'ms-2', title: '建置 Supabase RPC 併發更新鎖', start: addDays(today, -8), due: addDays(today, -3), status: 'done', assignees: [M['王大衛']] },
    { key: 'm2_t2', ms: 'ms-2', title: '實作任務交付確認與防誤觸流程', start: addDays(today, -3), due: today, status: 'in_progress', assignees: [M['陳志明'], M['林小美']], subtasks: [{ title: '獨立交付區塊版面', done: true }, { title: '勾選框串接確認視窗', done: false }] },
    { key: 'm2_t3', ms: 'ms-2', title: '串接金流 Webhook 簽章驗證', start: addDays(today, -4), due: addDays(today, 3), status: 'blocked', blocker: '等待財務部門提供正式環境 Webhook Secret 與白名單 IP', assignees: [M['王大衛'], M.pm, M['陳志明']] },
    { key: 'm2_t4', ms: 'ms-2', title: '實作依里程碑折疊與雙排序工具列', start: addDays(today, -1), due: addDays(today, 5), status: 'in_progress', assignees: [M['陳志明']] },
    { key: 'm2_t5', ms: 'ms-2', title: '甘特圖依賴箭頭效能最佳化', start: addDays(today, 1), due: addDays(today, 7), status: 'todo', assignees: [M['陳志明'], M['王大衛']] },
    { key: 'm2_t6', ms: 'ms-2', title: '撰寫 API 欄位衝突處理單元測試', start: addDays(today, 2), due: addDays(today, 8), status: 'todo', assignees: [M['王大衛'], M['張雅婷']] },
    { key: 'm2_t7', ms: 'ms-2', title: '優化負責人頭像與多人展開名單', start: addDays(today, 0), due: addDays(today, 6), status: 'in_progress', assignees: [M['林小美'], M['陳志明'], M['王大衛'], M['張雅婷']] },

    // --- M3 (4 active) ---
    { key: 'm3_t1', ms: 'ms-3', title: '撰寫跨瀏覽器 E2E 驗收腳本', start: addDays(today, 3), due: addDays(today, 10), status: 'todo', assignees: [M['張雅婷']] },
    { key: 'm3_t2', ms: 'ms-3', title: '執行 500 併發壓測與慢查詢調校', start: addDays(today, 5), due: addDays(today, 12), status: 'blocked', blocker: '測試環境資料庫 CPU 配額已滿，需維運升級 Staging 規格', assignees: [M['王大衛'], M['張雅婷']] },
    { key: 'm3_t3', ms: 'ms-3', title: '行動裝置與平板響應式版面健檢', start: addDays(today, 4), due: addDays(today, 11), status: 'in_progress', assignees: [M['林小美'], M['張雅婷']] },
    { key: 'm3_t4', ms: 'ms-3', title: '資安權限邊界與邀請撤銷回歸驗證', start: addDays(today, 6), due: addDays(today, 14), status: 'todo', assignees: [M['張雅婷'], M['王大衛']] },

    // --- M4 (3 active + 1 done) ---
    { key: 'm4_t1', ms: 'ms-4', title: '準備上線公告與操作手冊大綱', start: addDays(today, -5), due: addDays(today, -1), status: 'done', assignees: [M.pm] },
    { key: 'm4_t2', ms: 'ms-4', title: '設定正式環境錯誤追蹤與告警規則', start: addDays(today, 10), due: addDays(today, 17), status: 'todo', assignees: [M['王大衛']] },
    { key: 'm4_t3', ms: 'ms-4', title: '安排內部試用回饋與最後修補', start: addDays(today, 12), due: addDays(today, 19), status: 'todo', assignees: [M.pm, M['林小美'], M['陳志明']] },
    { key: 'm4_t4', ms: 'ms-4', title: '執行正式部署與回滾腳本演練', start: addDays(today, 15), due: addDays(today, 21), status: 'todo', assignees: [M['王大衛'], M['張雅婷'], M.pm] },

    // --- 未歸屬里程碑 (3 active) ---
    { key: 'un_t1', ms: null, title: '補申請品牌字體商業授權憑證', start: addDays(today, -2), due: today, status: 'blocked', blocker: '採購單尚未完成主管簽核，無法下載正式字體檔', assignees: [M['林小美'], M.pm] },
    { key: 'un_t2', ms: null, title: '整理外部顧問合約與保密條款歸檔', start: addDays(today, 1), due: addDays(today, 9), status: 'in_progress', assignees: [M.pm] },
    { key: 'un_t3', ms: null, title: '評估下季度多專案儀表板延伸需求', start: null, due: null, status: 'todo', assignees: [M.pm, M['林小美']] },
  ];

  const taskIds = {};
  const taskAssignees = {};

  for (const spec of taskSpecs) {
    const primaryAssignee = spec.assignees[0] ?? null;
    const { data: task, error: tErr } = await admin
      .from('tasks')
      .insert({
        project_id: projectId,
        milestone_id: spec.ms,
        title: spec.title,
        start_date: spec.start,
        due_date: spec.due,
        assignee_member_id: primaryAssignee,
        progress_status: spec.status,
        progress_note: spec.status === 'in_progress' ? '持續推進中' : '',
        blocker: spec.blocker || '',
      })
      .select('id')
      .single();
    if (tErr || !task) throw new Error(`insert task ${spec.title} failed: ${tErr?.message}`);
    taskIds[spec.key] = task.id;
    taskAssignees[task.id] = spec.assignees;

    if (spec.subtasks) {
      for (const st of spec.subtasks) {
        const { data: subRpc, error: subErr } = await admin.rpc(
          'poc_create_subtask_idempotent',
          {
            p_project_id: projectId,
            p_task_id: task.id,
            p_title: st.title,
            p_client_request_id: crypto.randomUUID(),
          }
        );
        if (subErr) throw new Error(`create subtask failed: ${subErr.message}`);
        if (st.done && subRpc?.subtask?.id) {
          await admin
            .from('subtasks')
            .update({ completed: true, completed_version: 2 })
            .eq('id', subRpc.subtask.id);
        }
      }
    }
  }

  // Update project metadata + plan_json
  const { error: updErr } = await admin
    .from('projects')
    .update({
      purpose: '驗證 12/14 七項專案主頁日常操作回饋：防誤交付、卡關定位、里程碑收合、雙排序、狀態標記、今天到期、頭像與多人名單',
      deadline: addDays(today, 22),
      deadline_label: '正式交付日',
      weekly_goal: '完成 12/14 七項主頁體驗修正並通過 24 項任務壓力驗收',
      weekly_note: '重點確認新增子任務絕不誤交付、卡關任務一鍵定位展開',
      planned: true,
      plan_json: {
        phases,
        milestones,
        dependencies: {
          [taskIds.m2_t4]: [taskIds.m1_t2],
          [taskIds.m3_t1]: [taskIds.m2_t2, taskIds.m2_t4],
        },
        taskAssignees,
      },
    })
    .eq('id', projectId);
  if (updErr) throw new Error(`update project failed: ${updErr.message}`);

  return { projectId, memberIds, taskIds };
}

async function main() {
  const fileEnv = loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  const getVar = (k) => (process.env[k] || fileEnv[k] || '').trim();

  const baseUrl = (process.argv[2] || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const screenshotDir = process.argv[3] || '';
  if (screenshotDir) {
    fs.mkdirSync(screenshotDir, { recursive: true });
  }

  const supabaseUrl = getVar('NEXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '');
  const serviceRoleKey = getVar('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('Missing Supabase env vars');
    process.exit(1);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Use email-like PM account to verify Item 7 never shows truncated raw email
  const pmEmail = 'raes.pm.verify1214@example.invalid';
  const pmPassword = `Poc!${crypto.randomBytes(12).toString('hex')}`;
  const pmUserId = await ensurePmTestUser(admin, pmEmail, pmPassword);

  const today = todayIso();
  const { projectId, memberIds, taskIds } = await seedRichTestProject(
    admin,
    pmUserId,
    pmEmail,
    today
  );
  console.log(`Seeded 24-task test project: ${projectId}`);

  const browser = await chromium.launch({
    executablePath: findBrowserExecutable(),
    headless: true,
  });

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 920 } });
  const page = await ctx.newPage();

  const snap = async (filename, opts = {}) => {
    if (!screenshotDir) return;
    await page.screenshot({
      path: path.join(screenshotDir, filename),
      fullPage: Boolean(opts.fullPage),
    });
  };

  try {
    // 0. Login as PM and navigate to the 24-task test project homepage
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#login-email', { timeout: 15000 });
    await page.fill('#login-email', pmEmail);
    await page.fill('#login-password', pmPassword);
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-testid="my-projects-page"]', { timeout: 20000 });

    await page.goto(`${baseUrl}/project/${projectId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="project-home-page"]', { timeout: 20000 });
    await page.waitForSelector(`[data-testid="task-row-${taskIds.m1_t2}"]`, { timeout: 20000 });

    // Capture full overview screenshot of the 24-task homepage
    await snap('00-overview-list-due.png');

    // =========================================================================
    // CHECK 5: 讓待開始與進行中更好辨認（藍色實心點 vs 灰藍空心點）
    // =========================================================================
    const statusStyles = await page.evaluate(
      ({ inProgId, todoId }) => {
        const getDotInfo = (id) => {
          const tag = document.querySelector(`[data-testid="task-status-${id}"]`);
          const dot = tag?.querySelector('.st-dot');
          if (!tag || !dot) return null;
          const tagCs = getComputedStyle(tag);
          const dotCs = getComputedStyle(dot);
          return {
            text: tag.textContent?.trim() || '',
            dotClass: dot.className,
            dotBg: dotCs.backgroundColor,
            dotBorder: dotCs.borderTopWidth + ' ' + dotCs.borderTopStyle + ' ' + dotCs.borderTopColor,
            tagColor: tagCs.color,
            tagWeight: tagCs.fontWeight,
          };
        };
        return {
          inProg: getDotInfo(inProgId),
          todo: getDotInfo(todoId),
        };
      },
      { inProgId: taskIds.m1_t2, todoId: taskIds.m1_t3 }
    );

    const item5Pass =
      statusStyles.inProg?.text === '進行中' &&
      statusStyles.todo?.text === '待開始' &&
      statusStyles.inProg?.dotBg !== 'rgba(0, 0, 0, 0)' &&
      statusStyles.todo?.dotBg === 'rgba(0, 0, 0, 0)' &&
      statusStyles.inProg?.tagColor !== statusStyles.todo?.tagColor;

    assertCheck(
      'Item 5: 待開始(灰藍空心點) vs 進行中(藍色實心點)清晰可辨',
      item5Pass,
      `inProg=${JSON.stringify(statusStyles.inProg)}, todo=${JSON.stringify(statusStyles.todo)}`
    );

    // =========================================================================
    // CHECK 6: 凸顯今天到期（淡暖底 + 「今天到期」，與一般日期及逾期清楚區分）
    // =========================================================================
    const dueBadgeStyles = await page.evaluate(
      ({ todayId, overdueId }) => {
        const tEl = document.querySelector(`[data-testid="task-due-today-${todayId}"]`);
        const oEl = document.querySelector(`[data-testid="task-overdue-${overdueId}"]`);
        if (!tEl || !oEl) return null;
        const tCs = getComputedStyle(tEl);
        const oCs = getComputedStyle(oEl);
        return {
          todayText: tEl.textContent?.trim(),
          todayBg: tCs.backgroundColor,
          todayColor: tCs.color,
          todayRadius: tCs.borderRadius,
          overdueText: oEl.textContent?.trim(),
          overdueBg: oCs.backgroundColor,
          overdueColor: oCs.color,
        };
      },
      { todayId: taskIds.m1_t3, overdueId: taskIds.m1_t2 }
    );

    const item6Pass =
      Boolean(dueBadgeStyles) &&
      dueBadgeStyles.todayText === '今天到期' &&
      dueBadgeStyles.todayBg !== 'rgba(0, 0, 0, 0)' &&
      dueBadgeStyles.todayBg !== dueBadgeStyles.overdueBg &&
      dueBadgeStyles.overdueText.startsWith('逾期');

    assertCheck(
      'Item 6: 「今天到期」淡暖底凸顯，與一般日期及逾期清楚分開',
      item6Pass,
      JSON.stringify(dueBadgeStyles)
    );

    // =========================================================================
    // CHECK 7: 負責人頭像與上方篩選一致、簡短名稱不顯示截斷 Email、多人可展開完整名單
    // =========================================================================
    const ownerVisuals = await page.evaluate(
      ({ pmTaskId, multiTaskId, pmEmailStr }) => {
        const topPmBtn = document.querySelector(`button.avb[title="${pmEmailStr}"]`);
        const pmRowCell = document.querySelector(`[data-testid="task-owner-${pmTaskId}"]`);
        const pmRowAv = pmRowCell?.querySelector('.t-av');
        const pmRowText = pmRowCell?.textContent?.trim() || '';

        const multiCell = document.querySelector(`[data-testid="task-owner-${multiTaskId}"]`);
        const multiBtn = multiCell?.querySelector(`[data-testid="task-owner-expand-${multiTaskId}"]`);
        return {
          topPmBg: topPmBtn ? getComputedStyle(topPmBtn).backgroundColor : null,
          topPmInitial: topPmBtn?.textContent?.trim() || null,
          rowPmBg: pmRowAv ? getComputedStyle(pmRowAv).backgroundColor : null,
          rowPmInitial: pmRowAv?.textContent?.trim() || null,
          rowPmText: pmRowText,
          hasRawAtInRow: pmRowText.includes('@'),
          multiBtnText: multiBtn?.textContent?.trim() || '',
        };
      },
      { pmTaskId: taskIds.m1_t4, multiTaskId: taskIds.m2_t7, pmEmailStr: pmEmail }
    );

    // Click multi-assignee trigger on m2_t7 (4 assignees) centered in viewport and verify popover lists all 4
    await page.evaluate((tid) => {
      document
        .querySelector(`[data-testid="task-row-${tid}"]`)
        ?.scrollIntoView({ behavior: 'instant', block: 'center' });
    }, taskIds.m2_t7);
    await page.waitForTimeout(150);
    await page.click(`[data-testid="task-owner-expand-${taskIds.m2_t7}"]`);
    await page.waitForSelector(`[data-testid="task-owner-popover-${taskIds.m2_t7}"]`, { timeout: 5000 });
    const popoverText =
      (await page.textContent(`[data-testid="task-owner-popover-${taskIds.m2_t7}"]`)) || '';
    await snap('07-multi-assignee-popover-and-status-badges.png');

    // Close popover
    await page.keyboard.press('Escape');
    await page.waitForSelector(`[data-testid="task-owner-popover-${taskIds.m2_t7}"]`, {
      state: 'detached',
      timeout: 5000,
    });

    const item7Pass =
      ownerVisuals.topPmBg === ownerVisuals.rowPmBg &&
      ownerVisuals.topPmInitial === ownerVisuals.rowPmInitial &&
      !ownerVisuals.hasRawAtInRow &&
      ownerVisuals.multiBtnText.includes('+3') &&
      popoverText.includes('林小美') &&
      popoverText.includes('陳志明') &&
      popoverText.includes('王大衛') &&
      popoverText.includes('張雅婷');

    assertCheck(
      'Item 7: 頭像顏色與上方一致、簡短名稱無截斷 Email、多人展開完整名單',
      item7Pass,
      `colorMatch=${ownerVisuals.topPmBg === ownerVisuals.rowPmBg} (${ownerVisuals.rowPmBg}), rowPm="${ownerVisuals.rowPmText}", multiBtn="${ownerVisuals.multiBtnText}", popoverAll4=${popoverText.includes('林小美') && popoverText.includes('張雅婷')}`
    );

    // =========================================================================
    // CHECK 1 (PRIORITY): 避免誤交付
    // 1A: 展開任務，新增子任務按 Enter 只送出子任務、絕不誤交付
    // 1B: 「確認交付」在獨立區塊，和新增子任務輸入框/按鈕拉開距離
    // 1C: 點任務列勾選框走同一個確認流程，子任務未全完成顯示提示，取消後維持原狀
    // 1D: 點獨立「確認交付」按鈕走同一個確認流程，顯示未完成提示，仍可由負責人確認交付
    // =========================================================================
    await page.locator(`[data-testid="task-toggle-${taskIds.m1_t2}"]`).scrollIntoViewIfNeeded();
    await page.click(`[data-testid="task-toggle-${taskIds.m1_t2}"]`);
    await page.waitForSelector(`[data-testid="task-detail-${taskIds.m1_t2}"]`, { timeout: 5000 });

    // Trigger subtask input
    await page.click(`[data-testid="detail-add-subtask-trigger"]`);
    await page.waitForSelector(`[data-testid="detail-new-subtask-input"]`, { timeout: 5000 });
    await page.fill(`[data-testid="detail-new-subtask-input"]`, '驗證按 Enter 僅新增子任務');

    // Measure separation between subtask form and standalone delivery zone BEFORE pressing Enter
    const layoutSep = await page.evaluate((tid) => {
      const form = document.querySelector(`[data-testid="subtask-add-form-${tid}"]`);
      const zone = document.querySelector(`[data-testid="task-deliver-zone-${tid}"]`);
      const deliverBtn = document.querySelector(`[data-testid="detail-deliver-btn-${tid}"]`);
      if (!form || !zone || !deliverBtn) return null;
      const fRect = form.getBoundingClientRect();
      const zRect = zone.getBoundingClientRect();
      const bRect = deliverBtn.getBoundingClientRect();
      return {
        verticalGapPx: Math.round(zRect.top - fRect.bottom),
        zoneHasBorder: getComputedStyle(zone).borderTopWidth !== '0px',
        zoneBg: getComputedStyle(zone).backgroundColor,
        deliverInsideSubtaskForm: form.contains(deliverBtn),
        btnHorizontalOffsetFromInput: Math.round(bRect.left - fRect.left),
      };
    }, taskIds.m1_t2);

    await snap('01a-subtask-input-separated-from-deliver.png');

    // Press Enter inside subtask input!
    await page.press(`[data-testid="detail-new-subtask-input"]`, 'Enter');

    // Wait for the new subtask to appear in DOM
    await page.waitForSelector('text=驗證按 Enter 僅新增子任務', { timeout: 10000 });
    await page.waitForTimeout(400);
    await snap('01a-after-enter-subtask-added.png');

    const afterEnterState = await page.evaluate((tid) => {
      const statusText =
        document.querySelector(`[data-testid="task-status-${tid}"]`)?.textContent?.trim() || '';
      const modalOpen = Boolean(
        document.querySelector('[data-testid="deliver-confirm-modal"]')
      );
      const detailStillOpen = Boolean(
        document.querySelector(`[data-testid="task-detail-${tid}"]`)
      );
      const warnText =
        document
          .querySelector(`[data-testid="task-deliver-subtask-warn-${tid}"]`)
          ?.textContent?.trim() || '';
      return { statusText, modalOpen, detailStillOpen, warnText };
    }, taskIds.m1_t2);

    assertCheck(
      'Item 1A+1B (優先): 按 Enter 新增子任務只送出子任務、絕不誤交付，且確認交付已移至獨立區塊拉開',
      afterEnterState.statusText === '進行中' &&
        !afterEnterState.modalOpen &&
        afterEnterState.detailStillOpen &&
        afterEnterState.warnText.includes('3／4') &&
        Boolean(layoutSep) &&
        layoutSep.verticalGapPx >= 16 &&
        !layoutSep.deliverInsideSubtaskForm &&
        layoutSep.zoneHasBorder,
      `status="${afterEnterState.statusText}", modalOpen=${afterEnterState.modalOpen}, detailOpen=${afterEnterState.detailStillOpen}, gap=${layoutSep?.verticalGapPx}px, warn="${afterEnterState.warnText}"`
    );

    // Close detail, then test Item 1C: clicking task row checkbox opens unified confirmation modal with incomplete warning!
    await page.click(`[data-testid="task-toggle-${taskIds.m1_t2}"]`);
    await page.click(`[data-testid="task-checkbox-${taskIds.m1_t2}"]`);
    await page.waitForSelector('[data-testid="deliver-confirm-modal"]', { timeout: 5000 });
    const checkboxModalWarn =
      (await page.textContent('[data-testid="deliver-incomplete-warning"]'))?.trim() || '';
    await snap('01b-checkbox-triggers-confirm-modal-with-subtask-warning.png');

    // Cancel modal and verify task was NOT delivered
    await page.click('[data-testid="deliver-cancel-btn"]');
    await page.waitForSelector('[data-testid="deliver-confirm-modal"]', {
      state: 'detached',
      timeout: 5000,
    });
    const statusAfterCancel =
      (await page.textContent(`[data-testid="task-status-${taskIds.m1_t2}"]`))?.trim() || '';

    assertCheck(
      'Item 1C: 任務列勾選框走同一個確認流程，子任務未全完成顯示提示，取消後維持進行中',
      checkboxModalWarn.includes('尚有 3 項子任務未完成') &&
        checkboxModalWarn.includes('驗證按 Enter 僅新增子任務') &&
        statusAfterCancel === '進行中',
      `warn="${checkboxModalWarn.slice(0, 60)}...", statusAfterCancel="${statusAfterCancel}"`
    );

    // Item 1D: Open another task with incomplete subtasks (m2_t2) and confirm delivery despite unfinished subtask!
    await page.locator(`[data-testid="task-toggle-${taskIds.m2_t2}"]`).scrollIntoViewIfNeeded();
    await page.click(`[data-testid="task-toggle-${taskIds.m2_t2}"]`);
    await page.waitForSelector(`[data-testid="detail-deliver-btn-${taskIds.m2_t2}"]`, { timeout: 5000 });
    await page.click(`[data-testid="detail-deliver-btn-${taskIds.m2_t2}"]`);
    await page.waitForSelector('[data-testid="deliver-confirm-modal"]', { timeout: 5000 });
    const detailModalWarn =
      (await page.textContent('[data-testid="deliver-incomplete-warning"]'))?.trim() || '';
    await page.click('[data-testid="deliver-confirm-btn"]');
    await page.waitForSelector('[data-testid="deliver-confirm-modal"]', {
      state: 'detached',
      timeout: 10000,
    });
    // Wait until m2_t2 moves out of active list into completed count (3 -> 4)
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="toggle-completed-tasks"]')?.textContent || '').includes(
          '已完成 4 項'
        ),
      { timeout: 10000 }
    );

    assertCheck(
      'Item 1D: 子任務未全完成時顯示提示，仍可由負責人確認正式交付',
      detailModalWarn.includes('尚有 1 項子任務未完成'),
      `detailModalWarn="${detailModalWarn.slice(0, 50)}...", completed section updated to 已完成 4 項`
    );

    // =========================================================================
    // CHECK 3 & CHECK 4: 依里程碑收合待辦 + 兩種排序（「依期限」與「進行中優先」）
    // Verify BOTH sorts work with member filter AND milestone grouping!
    // =========================================================================
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);

    // 4A: List view + 依期限 vs 進行中優先
    const listDueOrder = await page.evaluate(() => {
      const rows = Array.from(
        document.querySelectorAll('[data-testid="tasks-list-body"] [data-testid^="task-row-"]')
      );
      return rows.map((r) => ({
        id: (r.getAttribute('data-testid') || '').replace('task-row-', ''),
        status: r.querySelector('[data-testid^="task-status-"]')?.textContent?.trim() || '',
        due: r.querySelector('.due-date-txt')?.textContent?.trim() || '',
      }));
    });

    await page.click('[data-testid="sort-mode-in-progress"]');
    await page.waitForTimeout(150);
    const listInProgOrder = await page.evaluate(() => {
      const rows = Array.from(
        document.querySelectorAll('[data-testid="tasks-list-body"] [data-testid^="task-row-"]')
      );
      return rows.map((r) => ({
        id: (r.getAttribute('data-testid') || '').replace('task-row-', ''),
        status: r.querySelector('[data-testid^="task-status-"]')?.textContent?.trim() || '',
      }));
    });
    await snap('04-list-in-progress-first.png');

    // Verify all '進行中' appear strictly before '卡關中' and '待開始'
    const statusOrderRanks = listInProgOrder.map((x) =>
      x.status === '進行中' ? 0 : x.status === '卡關中' ? 1 : 2
    );
    const inProgSortedMonotonic = statusOrderRanks.every(
      (r, idx) => idx === 0 || r >= statusOrderRanks[idx - 1]
    );
    const firstIsInProg = listInProgOrder[0]?.status === '進行中';

    // 3A: Switch to 「依里程碑」 view (collapsed by default)
    await page.click('[data-testid="view-mode-milestone"]');
    await page.waitForSelector('[data-testid="milestone-groups-list"]', { timeout: 5000 });

    const msSummary = await page.evaluate(() => {
      const groups = Array.from(document.querySelectorAll('[data-testid^="ms-group-toggle-"]'));
      return groups.map((g) => ({
        key: (g.getAttribute('data-testid') || '').replace('ms-group-toggle-', ''),
        expanded: g.getAttribute('aria-expanded'),
        name: g.querySelector('.ms-group-name')?.textContent?.trim() || '',
        count: g.querySelector('.ms-group-count')?.textContent?.trim() || '',
      }));
    });
    await snap('03a-milestone-groups-collapsed.png');

    // Expand M2 individually and verify in-progress-first ordering INSIDE M2, then switch to 依期限 inside M2!
    await page.click('[data-testid="ms-group-toggle-ms-2"]');
    await page.waitForSelector('[data-testid="ms-group-body-ms-2"]', { timeout: 5000 });
    const m2InProgStatuses = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll('[data-testid="ms-group-body-ms-2"] [data-testid^="task-status-"]')
      ).map((el) => el.textContent?.trim() || '')
    );

    // Also expand 「未歸屬里程碑」 to verify unassigned tasks sit inside it
    await page.click('[data-testid="ms-group-toggle-__unassigned__"]');
    await page.waitForSelector('[data-testid="ms-group-body-__unassigned__"]', { timeout: 5000 });
    await snap('03b-milestone-groups-expanded-in-progress-sort.png');

    // Now test BOTH sorts WITH member filter (陳志明) + milestone grouping!
    await page.click('button.avb[title="陳志明"]');
    await page.waitForTimeout(150);
    // Inside M2 for 陳志明: m2_t3 (卡關中, due +3), m2_t4 (進行中, due +5), m2_t7 (進行中, due +6), m2_t5 (待開始, due +7)
    const chenM2InProg = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll('[data-testid="ms-group-body-ms-2"] [data-testid^="task-row-"]')
      ).map((r) => ({
        title: r.querySelector('.tname .n')?.textContent?.trim() || '',
        status: r.querySelector('[data-testid^="task-status-"]')?.textContent?.trim() || '',
      }))
    );

    await page.click('[data-testid="sort-mode-due"]');
    await page.waitForTimeout(150);
    const chenM2Due = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll('[data-testid="ms-group-body-ms-2"] [data-testid^="task-row-"]')
      ).map((r) => ({
        title: r.querySelector('.tname .n')?.textContent?.trim() || '',
        status: r.querySelector('[data-testid^="task-status-"]')?.textContent?.trim() || '',
      }))
    );
    await snap('04b-milestone-plus-member-filter-plus-due-sort.png');

    const hasAll5Groups =
      msSummary.length === 5 &&
      msSummary.some((g) => g.name === '未歸屬里程碑' && g.count === '待辦 3 項') &&
      msSummary.every((g) => g.expanded === 'false');

    assertCheck(
      'Item 3: 依里程碑檢視顯示各里程碑名稱與待辦數、可個別展開、無歸屬放「未歸屬里程碑」',
      hasAll5Groups,
      `groups=${msSummary.map((g) => `${g.name}(${g.count})`).join(', ')}`
    );

    const sortWorksEverywhere =
      firstIsInProg &&
      inProgSortedMonotonic &&
      m2InProgStatuses[0] === '進行中' &&
      chenM2InProg[0]?.status === '進行中' &&
      chenM2Due[0]?.title.includes('金流 Webhook') &&
      chenM2Due[0]?.status === '卡關中';

    assertCheck(
      'Item 4: 「依期限」與「進行中優先」切換正常，且與負責人篩選、里程碑分組完整相容',
      sortWorksEverywhere,
      `listInProgFirst=${listInProgOrder[0]?.status}, chenM2(inProg)=${chenM2InProg.map((x) => x.status).join('→')}, chenM2(due)=${chenM2Due.map((x) => `${x.status}:${x.title.slice(0, 6)}`).join('→')}`
    );

    // =========================================================================
    // CHECK 2 (PRIORITY): 讓卡關能直接定位
    // Note: Right now we are in 依里程碑 view, filtered to 陳志明, and M3 is COLLAPSED!
    // Click 「3 項卡關」 -> directly shows all 3 blocked tasks, assignees, and blocker reasons!
    // Then click 「展開任務詳情 ›」 on the M3 blocked task (assigned to 王大衛 & 張雅婷, NOT 陳志明!)
    // -> must auto-clear conflicting filter, auto-expand M3, open its task detail, and scroll into view!
    // =========================================================================
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await page.click('[data-testid="blocked-summary-trigger"]');
    await page.waitForSelector('[data-testid="blocked-tasks-panel"]', { timeout: 5000 });

    const blockedPanelData = await page.evaluate(
      ({ b1, b2, b3 }) => {
        const readItem = (id) => ({
          exists: Boolean(document.querySelector(`[data-testid="blocked-item-${id}"]`)),
          owner:
            document
              .querySelector(`[data-testid="blocked-item-owner-${id}"]`)
              ?.textContent?.trim() || '',
          reason:
            document
              .querySelector(`[data-testid="blocked-item-reason-${id}"]`)
              ?.textContent?.trim() || '',
        });
        return { b1: readItem(b1), b2: readItem(b2), b3: readItem(b3) };
      },
      { b1: taskIds.m2_t3, b2: taskIds.m3_t2, b3: taskIds.un_t1 }
    );
    await snap('02a-blocked-panel-open.png');

    // One-click jump to M3 blocked task (m3_t2) while M3 is collapsed and filter is 陳志明!
    await page.click(`[data-testid="blocked-jump-${taskIds.m3_t2}"]`);
    await page.waitForSelector(`[data-testid="task-detail-${taskIds.m3_t2}"]`, { timeout: 5000 });
    await page.waitForTimeout(450);

    const jumpedTaskVisible = await page.evaluate((tid) => {
      const row = document.querySelector(`[data-testid="task-row-${tid}"]`);
      const detail = document.querySelector(`[data-testid="task-detail-${tid}"]`);
      if (!row || !detail) return { ok: false };
      const rect = row.getBoundingClientRect();
      return {
        ok: true,
        inViewport: rect.top >= -40 && rect.top <= window.innerHeight,
        detailText: detail.textContent?.includes('測試環境資料庫 CPU 配額已滿') || false,
        ms3Expanded:
          document
            .querySelector('[data-testid="ms-group-toggle-ms-3"]')
            ?.getAttribute('aria-expanded') === 'true',
      };
    }, taskIds.m3_t2);
    await snap('02b-blocked-one-click-jumped-detail.png');

    const item2Pass =
      blockedPanelData.b1.exists &&
      blockedPanelData.b2.exists &&
      blockedPanelData.b3.exists &&
      blockedPanelData.b1.reason.includes('Webhook Secret') &&
      blockedPanelData.b2.reason.includes('CPU 配額已滿') &&
      blockedPanelData.b3.reason.includes('採購單尚未完成') &&
      blockedPanelData.b2.owner.includes('王大衛') &&
      blockedPanelData.b2.owner.includes('張雅婷') &&
      jumpedTaskVisible.ok &&
      jumpedTaskVisible.inViewport &&
      jumpedTaskVisible.detailText &&
      jumpedTaskVisible.ms3Expanded;

    assertCheck(
      'Item 2 (優先): 點「3 項卡關」直接顯示任務、負責人與原因，並可一鍵自動展開對應里程碑與任務詳情',
      item2Pass,
      `all3Shown=${blockedPanelData.b1.exists && blockedPanelData.b2.exists && blockedPanelData.b3.exists}, jumpedInView=${jumpedTaskVisible.inViewport}, ms3AutoExpanded=${jumpedTaskVisible.ms3Expanded}`
    );

    console.log('---');
    console.log(`Project URL: ${baseUrl}/project/${projectId}`);
    console.log(`Summary: ${passCount} passed, ${failCount} failed`);
  } finally {
    await ctx.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error('12/14 feedback verification error:', err);
  process.exit(1);
});
