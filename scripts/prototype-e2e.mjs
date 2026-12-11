/**
 * Prototype-Integrated 3-Page + Deadline + Gantt E2E Verification
 * Uses two independent real Chrome incognito browser contexts against the live deployment.
 *
 * Verifies:
 * 1. 我的專案 (/): PM login -> project list (NO task/subtask forms on home page) -> "+ 建立新專案"
 * 2. 專案規劃 (/plan/new -> /project/:id/plan): Step 1 (name + independent Project Deadline 2027-01-15)
 *    -> Step 2 (phase) -> Step 3 (milestone) -> Step 4 (task) -> Step 5 (add member, assign, start/due dates)
 *    -> Step 6 (preview Gantt + Deadline line) -> finish into Project Home Page
 * 3. 專案主頁 (Direction D): left overview + independent Deadline, right weekly goal + compact task rows
 *    (no version numbers exposed) + Gantt chart + Member Management drawer for invite link
 * 4. Member Browser #2: opens #token link -> expands task -> updates status, progress note & subtask
 * 5. Critical Check A: PM modifies single task start_date & due_date -> Project Deadline stays 2027-01-15
 *    AND member progress is preserved after both browsers reload
 * 6. Critical Check B: PM removes Project Deadline (無固定期限) -> Deadline line disappears while
 *    scheduled task STILL renders on the Gantt chart!
 *
 * Usage:
 *   node scripts/prototype-e2e.mjs <baseUrl>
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

let passCount = 0;
let failCount = 0;

function assertCheck(name, passed, detail) {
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
      user_metadata: { full_name: 'PM 測試者', poc_fictional_test_user: true },
    });
    if (error) throw new Error(`updateUserById failed: ${error.message}`);
    return existing.id;
  }
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: 'PM 測試者', poc_fictional_test_user: true },
  });
  if (error || !data.user) {
    throw new Error(`createUser failed: ${error?.message ?? 'unknown'}`);
  }
  return data.user.id;
}

async function waitForCondition(fn, timeoutMs = 12000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

async function main() {
  const fileEnv = loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  const getVar = (k) => (process.env[k] || fileEnv[k] || '').trim();

  const baseUrl = (
    process.argv[2] ||
    getVar('APP_BASE_URL') ||
    'http://127.0.0.1:3000'
  ).replace(/\/+$/, '');
  const supabaseUrl = getVar('NEXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '');
  const serviceRoleKey = getVar('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
    process.exit(1);
  }

  const executablePath = findBrowserExecutable();
  console.log(`Target Base URL: ${baseUrl}`);
  console.log(`Browser: ${path.basename(executablePath)}`);
  console.log(`Timestamp: ${new Date().toISOString()}`);
  console.log('---');

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const pmEmail = 'poc-pm-owner@example.invalid';
  const pmPassword = `Poc!${crypto.randomBytes(12).toString('hex')}`;
  await ensurePmTestUser(admin, pmEmail, pmPassword);

  const browser = await chromium.launch({
    executablePath,
    headless: true,
  });

  const pmCtx = await browser.newContext();
  const memberCtx = await browser.newContext();
  const pmPage = await pmCtx.newPage();
  const memberPage = await memberCtx.newPage();

  try {
    // 1. 我的專案 (/)
    await pmPage.goto(baseUrl, { waitUntil: 'networkidle' });
    await pmPage.fill('#login-email', pmEmail);
    await pmPage.fill('#login-password', pmPassword);
    await pmPage.click('button[type="submit"]');
    await pmPage.waitForSelector('[data-testid="my-projects-page"]', { timeout: 15000 });

    const homeInputsCount = await pmPage.locator('input').count();
    const createBtnVisible = await pmPage
      .locator('[data-testid="create-new-project-btn"]')
      .isVisible();
    assertCheck(
      '1. 我的專案 (/): Clean project list, no task/subtask forms on home page',
      homeInputsCount === 0 && createBtnVisible,
      `inputsOnHome=${homeInputsCount}, createBtnVisible=${createBtnVisible}`
    );

    // 2. 獨立專案規劃頁 (/plan/new -> 6 steps)
    await pmPage.click('[data-testid="create-new-project-btn"]');
    await pmPage.waitForURL(/\/plan\/new$/, { timeout: 15000 });
    await pmPage.waitForSelector('[data-testid="project-planner-page"]', { timeout: 15000 });

    const tag = new Date().toISOString().slice(11, 19);
    const projectName = `整合原型驗證專案 (${tag})`;
    const projectDeadline = '2027-01-15';

    // Step 1: 專案定義 + 獨立 Deadline
    await pmPage.fill('[data-testid="plan-project-name"]', projectName);
    await pmPage.fill(
      '[data-testid="plan-project-purpose"]',
      '驗證獨立專案 Deadline、任務排程甘特圖與方向 D 協作流程'
    );
    await pmPage.fill('[data-testid="plan-project-deadline"]', projectDeadline);
    await pmPage.fill('[data-testid="plan-deadline-label"]', 'Pitch Day');
    await pmPage.click('[data-testid="plan-next-btn"]');
    await pmPage.waitForURL(/\/project\/[0-9a-f-]+\/plan\?step=2$/i, { timeout: 15000 });
    const projectId = pmPage.url().split('/project/')[1].split('/plan')[0];

    // Step 2: 階段規劃
    await pmPage.click('[data-testid="plan-add-phase"]');
    await pmPage.fill('[data-testid="phase-name-0"]', '第一版 MVP');
    await pmPage.click('[data-testid="plan-next-btn"]');

    // Step 3: 里程碑
    await pmPage.waitForSelector('[data-testid="plan-add-milestone"]', { timeout: 10000 });
    await pmPage.click('[data-testid="plan-add-milestone"]');
    await pmPage.fill('[data-testid="milestone-name-0"]', 'MVP 可操作原型');
    await pmPage.click('[data-testid="plan-next-btn"]');

    // Step 4: 主要任務
    const taskTitle = `建立網頁原型 (${tag})`;
    await pmPage.waitForSelector('[data-testid="plan-new-task-input"]', { timeout: 10000 });
    await pmPage.fill('[data-testid="plan-new-task-input"]', taskTitle);
    await pmPage.click('[data-testid="plan-add-task-btn"]');
    await pmPage.waitForSelector(`input[value="${taskTitle}"]`, { timeout: 15000 });
    await pmPage.click('[data-testid="plan-next-btn"]');

    // Step 5: 時程與分工 (點「新增成員」入口 -> 加入成員 + 指派負責人 + 任務起訖日)
    await pmPage.waitForSelector('[data-testid="plan-open-add-member"]', { timeout: 10000 });
    await pmPage.click('[data-testid="plan-open-add-member"]');
    await pmPage.waitForSelector('[data-testid="plan-member-name"]', { timeout: 10000 });
    await pmPage.fill('[data-testid="plan-member-name"]', '組員 A');
    await pmPage.fill('[data-testid="plan-member-specialty"]', '工程');
    await pmPage.click('[data-testid="plan-member-add-btn"]');
    await pmPage.waitForSelector('text=組員 A', { timeout: 15000 });

    const taskRowEl = pmPage.locator('[data-testid^="plan-task-row-"]').first();
    const taskRowTestId = (await taskRowEl.getAttribute('data-testid')) || '';
    const taskId = taskRowTestId.replace('plan-task-row-', '');

    await pmPage.click(`[data-testid="plan-task-assignee-${taskId}"]`);
    await pmPage
      .locator(`[data-testid="plan-task-assignee-menu-${taskId}"] label`, { hasText: '組員 A' })
      .click();
    await pmPage.keyboard.press('Escape');
    await new Promise((r) => setTimeout(r, 400));
    await pmPage.fill(`[data-testid="plan-task-start-${taskId}"]`, '2026-12-08');
    await pmPage.fill(`[data-testid="plan-task-due-${taskId}"]`, '2026-12-18');
    await new Promise((r) => setTimeout(r, 800));
    await pmPage.click('[data-testid="plan-next-btn"]');

    // Step 6: 規劃預覽（確認甘特圖與獨立 Deadline 標線）
    await pmPage.waitForSelector('[data-testid="plan-finish-btn"]', { timeout: 15000 });
    const previewHasDeadline =
      (await pmPage.locator('[data-testid="gantt-deadline-badge"]').count()) === 1;
    const previewHasTaskBar =
      (await pmPage.locator(`[data-testid="gantt-task-bar-${taskId}"]`).count()) === 1;

    await pmPage.click('[data-testid="plan-finish-btn"]');
    await pmPage.waitForURL(new RegExp(`/project/${projectId}$`), { timeout: 15000 });
    await pmPage.waitForSelector('[data-testid="project-home-page"]', { timeout: 15000 });

    assertCheck(
      '2. 獨立專案規劃頁 (6 steps): Defined project + Deadline, phase, milestone, task, assignee, start/due dates, Gantt preview',
      Boolean(projectId) && Boolean(taskId) && previewHasDeadline && previewHasTaskBar,
      `projectId=${projectId}, taskId=${taskId}, previewDeadlineLine=${previewHasDeadline}, previewTaskBar=${previewHasTaskBar}`
    );

    // 3. 專案主頁（方向 D）：預設收合任務列（無版本號）＋ 獨立 Deadline 標線 ＋ 成員管理抽屜
    const sidebarDlText = (await pmPage.textContent('[data-testid="sidebar-deadline"]')) || '';
    const homeHasDeadlineLine =
      (await pmPage.locator('[data-testid="gantt-deadline-line"]').count()) === 1;
    const homeDeadlineBadge =
      (await pmPage.textContent('[data-testid="gantt-deadline-badge"]'))?.trim() || '';
    const homeHasTaskBar =
      (await pmPage.locator(`[data-testid="gantt-task-bar-${taskId}"]`).count()) === 1;
    const taskDetailCollapsedByDefault =
      (await pmPage.locator(`[data-testid="task-detail-${taskId}"]`).count()) === 0;
    const rowText = (await pmPage.textContent(`[data-testid="task-row-${taskId}"]`)) || '';
    const noVersionNumbersVisible = !/\(v\d+\)/i.test(rowText);

    assertCheck(
      '3. 專案主頁 (方向 D): Compact default task row (no version numbers), independent Deadline & Gantt chart',
      sidebarDlText.includes('2027/01/15') &&
        homeHasDeadlineLine &&
        homeDeadlineBadge.includes('Pitch Day') &&
        homeHasTaskBar &&
        taskDetailCollapsedByDefault &&
        noVersionNumbersVisible,
      `sidebarDl="${sidebarDlText.replace(/\s+/g, ' ').trim()}", ganttDl="${homeDeadlineBadge}", taskBar=${homeHasTaskBar}, collapsedByDefault=${taskDetailCollapsedByDefault}, noVersionInRow=${noVersionNumbersVisible}`
    );

    // Open 成員管理 drawer & generate invite link for 組員 A
    await pmPage.click('[data-testid="open-member-mgmt-btn"]');
    await pmPage.waitForSelector('[data-testid="member-mgmt-drawer"]', { timeout: 10000 });
    await pmPage.click('[data-testid="generate-invite-組員 A"]');
    await pmPage.waitForSelector('[data-testid="invite-url-組員 A"]', { timeout: 15000 });
    const inviteUrlA =
      (await pmPage.textContent('[data-testid="invite-url-組員 A"]'))?.trim() || '';
    await pmPage.keyboard.press('Escape');
    await pmPage.waitForSelector('[data-testid="member-mgmt-drawer"]', {
      state: 'detached',
      timeout: 5000,
    });

    // 4. 組員點連結進入專案主頁，點開任務回報進度與子任務
    await memberPage.goto(inviteUrlA, { waitUntil: 'domcontentloaded' });
    await memberPage.waitForURL(new RegExp(`/project/${projectId}$`), { timeout: 15000 });
    await memberPage.waitForSelector('[data-testid="project-home-page"]', { timeout: 15000 });

    const memberBadge = (await memberPage.textContent('[data-testid="actor-badge"]'))?.trim() || '';
    const memberHashClean = !memberPage.url().includes('#');
    const pmControlsHidden =
      (await memberPage.locator('[data-testid="open-member-mgmt-btn"]').count()) === 0;

    await memberPage.click(`[data-testid="task-toggle-${taskId}"]`);
    await memberPage.waitForSelector(`[data-testid="task-detail-${taskId}"]`, {
      timeout: 10000,
    });

    await memberPage.selectOption('[data-testid="detail-status-select"]', 'in_progress');
    await waitForCondition(async () => {
      const s = await memberPage.textContent(`[data-testid="task-status-${taskId}"]`);
      return Boolean(s?.includes('進行中'));
    }, 10000);

    const memberNote = `組員A回報：核心頁面完成 70% (${tag})`;
    await memberPage.fill('[data-testid="detail-progress-note-input"]', memberNote);
    await memberPage.click('[data-testid="detail-progress-note-save"]');
    await waitForCondition(async () => {
      const n = await memberPage.textContent('[data-testid="detail-progress-note-committed"]');
      return Boolean(n?.includes(memberNote));
    }, 10000);

    const subTitle = `串接原型主頁 (${tag})`;
    await memberPage.click('[data-testid="detail-add-subtask-trigger"]');
    await memberPage.fill('[data-testid="detail-new-subtask-input"]', subTitle);
    await memberPage.click('[data-testid="detail-new-subtask-save"]');
    const memberSubCb = memberPage.locator('[data-testid^="subtask-checkbox-"]').first();
    await memberSubCb.waitFor({ timeout: 10000 });
    await memberSubCb.click();
    await waitForCondition(async () => await memberSubCb.isChecked(), 10000);

    const pmSyncedMemberWork = await waitForCondition(async () => {
      const st = await pmPage.textContent(`[data-testid="task-status-${taskId}"]`);
      const rTxt = await pmPage.textContent(`[data-testid="task-row-${taskId}"]`);
      return Boolean(st?.includes('進行中')) && Boolean(rTxt?.includes('1/1'));
    }, 12000);

    assertCheck(
      '4. 組員開連結回報進度: Direct entry, expands task, updates status/note/subtask, synced to PM',
      memberBadge.includes('組員 A') &&
        memberHashClean &&
        pmControlsHidden &&
        pmSyncedMemberWork,
      `badge="${memberBadge}", hashStripped=${memberHashClean}, pmHidden=${pmControlsHidden}, pmAutoSynced=${pmSyncedMemberWork}`
    );

    // 5. 關鍵驗證 A：修改單筆任務的起訖日，專案 Deadline 保持原值 (2027-01-15)，組員進度不流失
    await pmPage.click(`[data-testid="task-toggle-${taskId}"]`);
    await pmPage.waitForSelector('[data-testid="detail-start-date-input"]', {
      timeout: 10000,
    });
    await pmPage.fill('[data-testid="detail-start-date-input"]', '2026-12-10');
    await pmPage.click('[data-testid="detail-start-date-save"]');
    await new Promise((r) => setTimeout(r, 700));
    await pmPage.fill('[data-testid="detail-due-date-input"]', '2026-12-24');
    await pmPage.click('[data-testid="detail-due-date-save"]');
    await waitForCondition(async () => {
      const dueTxt = await pmPage.textContent(`[data-testid="task-due-${taskId}"]`);
      return Boolean(dueTxt?.includes('12/24'));
    }, 10000);

    // Reload BOTH browsers
    await Promise.all([
      pmPage.reload({ waitUntil: 'networkidle' }),
      memberPage.reload({ waitUntil: 'networkidle' }),
    ]);
    await pmPage.waitForSelector('[data-testid="sidebar-deadline"]', { timeout: 15000 });
    await memberPage.waitForSelector(`[data-testid="task-due-${taskId}"]`, { timeout: 15000 });

    const pmSidebarDlAfterTaskEdit =
      (await pmPage.textContent('[data-testid="sidebar-deadline"]')) || '';
    const pmGanttDlAfterTaskEdit =
      (await pmPage.textContent('[data-testid="gantt-deadline-badge"]'))?.trim() || '';
    const memberDueAfterReload =
      (await memberPage.textContent(`[data-testid="task-due-${taskId}"]`))?.trim() || '';
    const memberStatusAfterReload =
      (await memberPage.textContent(`[data-testid="task-status-${taskId}"]`))?.trim() || '';

    await memberPage.click(`[data-testid="task-toggle-${taskId}"]`);
    const memberNoteAfterReload =
      (await memberPage.textContent('[data-testid="detail-progress-note-committed"]')) || '';

    assertCheck(
      '5. 關鍵驗證 A (修改任務日期不影響專案 Deadline，且重整後進度與期限皆保留)',
      pmSidebarDlAfterTaskEdit.includes('2027/01/15') &&
        pmGanttDlAfterTaskEdit.includes('1/15') &&
        memberDueAfterReload.includes('12/24') &&
        memberStatusAfterReload.includes('進行中') &&
        memberNoteAfterReload.includes(memberNote),
      `projectDeadlineStill="2027/01/15" (gantt="${pmGanttDlAfterTaskEdit}"), taskDue="${memberDueAfterReload}", status="${memberStatusAfterReload}", notePreserved=${memberNoteAfterReload.includes(memberNote)}`
    );

    // 6. 關鍵驗證 B：移除專案 Deadline（無固定期限）後，已排程任務仍顯示於甘特圖上
    await pmPage.click('[data-testid="edit-plan-btn"]');
    await pmPage.waitForURL(new RegExp(`/project/${projectId}/plan`), { timeout: 15000 });
    await pmPage.waitForSelector('[data-testid="plan-no-deadline"]', { timeout: 15000 });

    await pmPage.check('[data-testid="plan-no-deadline"]');
    await pmPage.click('[data-testid="plan-step-6"]');
    await pmPage.waitForSelector('[data-testid="plan-finish-btn"]', { timeout: 15000 });
    await pmPage.click('[data-testid="plan-finish-btn"]');
    await pmPage.waitForURL(new RegExp(`/project/${projectId}$`), { timeout: 15000 });
    await pmPage.reload({ waitUntil: 'networkidle' });
    await pmPage.waitForSelector('[data-testid="gantt-section"]', { timeout: 15000 });

    const sidebarNoDlText =
      (await pmPage.textContent('[data-testid="sidebar-deadline"]'))?.trim() || '';
    const deadlineLineGone =
      (await pmPage.locator('[data-testid="gantt-deadline-line"]').count()) === 0;
    const scheduledTaskStillOnGantt =
      (await pmPage.locator(`[data-testid="gantt-task-bar-${taskId}"]`).count()) === 1;

    assertCheck(
      '6. 關鍵驗證 B (移除專案 Deadline 後，已排程任務仍正常顯示於甘特圖)',
      sidebarNoDlText.includes('無固定期限') &&
        deadlineLineGone &&
        scheduledTaskStillOnGantt,
      `sidebar="${sidebarNoDlText}", deadlineLineRemoved=${deadlineLineGone}, taskBarStillOnGantt=${scheduledTaskStillOnGantt}`
    );

    console.log('---');
    console.log(`Summary: ${passCount} passed, ${failCount} failed`);
  } finally {
    await pmCtx.close();
    await memberCtx.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Prototype E2E error:', err);
  process.exit(1);
});
