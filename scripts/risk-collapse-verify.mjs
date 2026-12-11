/**
 * Round 3 Verification:
 * 1. Overdue tasks ("逾期 2 天") + Due today ("今天到期") alongside existing progress status (待開始/進行中/已完成),
 *    plus Tasks header "1 項逾期" badge
 * 2. Auto-cascade delay on Project Home Page pushing a successor past Project Deadline ->
 *    Sidebar displays "有任務排程超出 Deadline" and lists the offending task(s)
 * 3. Collapsible Tasks section: collapses into summary ("任務 4 項・1 項逾期"),
 *    re-expanding preserves active member filter, and individual task arrows still expand details/subtasks
 * 4. Overdue Project Deadline (past deadline & incomplete) -> Sidebar shows "專案已逾期 3 天"
 *
 * Usage:
 *   node scripts/risk-collapse-verify.mjs [baseUrl] [screenshotDir]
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

  const pmEmail = 'poc-pm-owner@example.invalid';
  const pmPassword = `Poc!${crypto.randomBytes(12).toString('hex')}`;
  await ensurePmTestUser(admin, pmEmail, pmPassword);

  const browser = await chromium.launch({
    executablePath: findBrowserExecutable(),
    headless: true,
  });

  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();

  const snap = async (filename) => {
    if (!screenshotDir) return;
    await page.screenshot({
      path: path.join(screenshotDir, filename),
      fullPage: false,
    });
  };

  try {
    const today = todayIso();
    const tag = new Date().toISOString().slice(11, 19);

    // Login as PM
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.fill('#login-email', pmEmail);
    await page.fill('#login-password', pmPassword);
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-testid="my-projects-page"]', { timeout: 15000 });

    // Create project with Deadline = today + 10 days
    await page.click('[data-testid="create-new-project-btn"]');
    await page.waitForSelector('[data-testid="plan-project-name"]', { timeout: 15000 });
    await page.fill('[data-testid="plan-project-name"]', `風險與收合驗收 (${tag})`);
    await page.fill('[data-testid="plan-project-purpose"]', '驗證任務逾期、順延超期提醒與任務區整區收合');
    await page.fill('[data-testid="plan-project-deadline"]', addDays(today, 10));
    await page.fill('[data-testid="plan-deadline-label"]', '正式交付日');
    await page.click('[data-testid="plan-next-btn"]');

    // Skip Step 2 -> Step 3 direct milestone
    await page.waitForSelector('[data-testid="plan-skip-step-2"]', { timeout: 15000 });
    await page.click('[data-testid="plan-skip-step-2"]');
    await page.waitForSelector('[data-testid="plan-add-milestone"]', { timeout: 10000 });
    await page.click('[data-testid="plan-add-milestone"]');
    await page.fill('[data-testid="milestone-name-0"]', '系統上線驗收');
    await page.click('[data-testid="plan-next-btn"]');

    // Step 4: Add 4 tasks
    await page.waitForSelector('[data-testid="plan-new-task-input"]', { timeout: 10000 });
    for (const t of ['線框圖設計', 'API 串接', '前端實作', '驗收與上線']) {
      await page.fill('[data-testid="plan-new-task-input"]', t);
      await page.click('[data-testid="plan-add-task-btn"]');
      await page.waitForSelector(`.task-edit-row input[value="${t}"]`, { timeout: 10000 });
    }

    // Step 5: Add member 王小明, schedule dates, set predecessor 前端實作 -> 驗收與上線
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="plan-open-add-member"]', { timeout: 10000 });
    await page.click('[data-testid="plan-open-add-member"]');
    await page.fill('[data-testid="plan-member-name"]', '王小明');
    await page.fill('[data-testid="plan-member-specialty"]', '前端');
    await page.click('[data-testid="plan-member-add-btn"]');
    await page.waitForSelector('text=王小明', { timeout: 10000 });

    const rows = await page.locator('[data-testid^="plan-task-row-"]').all();
    const tid = {};
    for (const r of rows) {
      const id = ((await r.getAttribute('data-testid')) || '').replace('plan-task-row-', '');
      const name = ((await r.locator('.tn').textContent()) || '').trim();
      if (name === '線框圖設計') tid.wire = id;
      else if (name === 'API 串接') tid.api = id;
      else if (name === '前端實作') tid.fe = id;
      else if (name === '驗收與上線') tid.launch = id;
    }

    const setDates = async (id, s, e) => {
      await page.fill(`[data-testid="plan-task-start-${id}"]`, s);
      await new Promise((r) => setTimeout(r, 250));
      await page.fill(`[data-testid="plan-task-due-${id}"]`, e);
      await new Promise((r) => setTimeout(r, 250));
    };

    // 線框圖設計: overdue by 2 days!
    await setDates(tid.wire, addDays(today, -6), addDays(today, -2));
    // API 串接: due TODAY!
    await setDates(tid.api, addDays(today, -3), today);
    // 前端實作: today+2 .. today+6
    await setDates(tid.fe, addDays(today, 2), addDays(today, 6));
    // 驗收與上線: today+7 .. today+10 (exactly on project deadline)
    await setDates(tid.launch, addDays(today, 7), addDays(today, 10));

    // Assign 王小明 to 驗收與上線
    await page.click(`[data-testid="plan-task-assignee-${tid.launch}"]`);
    await page
      .locator(`[data-testid="plan-task-assignee-menu-${tid.launch}"] label`, { hasText: '王小明' })
      .click();
    await page.keyboard.press('Escape');
    await new Promise((r) => setTimeout(r, 900));

    // Predecessor: 前端實作 -> 驗收與上線
    await page.click(`[data-testid="plan-task-pred-toggle-${tid.launch}"]`);
    await page.waitForSelector(`[data-testid="plan-task-pred-check-${tid.launch}-${tid.fe}"]:not([disabled])`, { timeout: 8000 });
    await page.check(`[data-testid="plan-task-pred-check-${tid.launch}-${tid.fe}"]`);
    await new Promise((r) => setTimeout(r, 600));
    await page.click(`[data-testid="plan-task-pred-toggle-${tid.launch}"]`);

    // Finish into Project Home Page
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="plan-finish-btn"]', { timeout: 10000 });
    await page.click('[data-testid="plan-finish-btn"]');
    await page.waitForSelector('[data-testid="project-home-page"]', { timeout: 15000 });

    // Set 線框圖設計 status to in_progress so we verify "逾期 2 天" + "進行中" coexist
    await page.click(`[data-testid="task-toggle-${tid.wire}"]`);
    await page.selectOption('[data-testid="detail-status-select"]', 'in_progress');
    await page.waitForFunction(
      (id) =>
        (document.querySelector(`[data-testid="task-status-${id}"]`)?.textContent || '').includes(
          '進行中'
        ),
      tid.wire,
      { timeout: 10000 }
    );
    await page.click(`[data-testid="task-toggle-${tid.wire}"]`);

    // 1. Check overdue badge ("逾期 2 天" + "進行中"), due today ("今天到期" + "待開始"), header "1 項逾期"
    const wireOverdueText =
      (await page.textContent(`[data-testid="task-overdue-${tid.wire}"]`))?.trim() || '';
    const wireStatusText =
      (await page.textContent(`[data-testid="task-status-${tid.wire}"]`))?.trim() || '';
    const apiTodayText =
      (await page.textContent(`[data-testid="task-due-today-${tid.api}"]`))?.trim() || '';
    const apiStatusText =
      (await page.textContent(`[data-testid="task-status-${tid.api}"]`))?.trim() || '';
    const headOverdueText =
      (await page.textContent('[data-testid="tasks-overdue-count"]'))?.trim() || '';
    const noDlRiskInitially =
      (await page.locator('[data-testid="deadline-exceeded-alert"]').count()) === 0;

    assertCheck(
      '1. Task overdue ("逾期 2 天" + "進行中"), due today ("今天到期" + "待開始"), header "1 項逾期"',
      wireOverdueText === '逾期 2 天' &&
        wireStatusText === '進行中' &&
        apiTodayText === '今天到期' &&
        apiStatusText === '待開始' &&
        headOverdueText === '1 項逾期' &&
        noDlRiskInitially,
      `wire="${wireOverdueText}/${wireStatusText}", api="${apiTodayText}/${apiStatusText}", header="${headOverdueText}", noRiskYet=${noDlRiskInitially}`
    );

    // 2. Trigger auto-cascade RIGHT ON Project Home Page so 驗收與上線 exceeds Project Deadline!
    await page.click(`[data-testid="task-toggle-${tid.fe}"]`);
    await page.fill('[data-testid="detail-due-date-input"]', addDays(today, 9));
    await page.click('[data-testid="detail-due-date-save"]');
    await page.waitForSelector('[data-testid="cascade-reschedule-modal"]', { timeout: 8000 });
    await page.click('[data-testid="cascade-confirm-btn"]');
    await page.waitForSelector('[data-testid="cascade-reschedule-modal"]', {
      state: 'detached',
      timeout: 10000,
    });
    await page.waitForSelector('[data-testid="deadline-exceeded-alert"]', { timeout: 10000 });
    await page.click(`[data-testid="task-toggle-${tid.fe}"]`);

    const dlRiskText =
      (await page.textContent('[data-testid="deadline-exceeded-alert"]'))?.trim() || '';
    await snap('r3-01-overdue-and-deadline-risk.png');

    assertCheck(
      '2. Auto-cascade exceeding Project Deadline shows "有任務排程超出 Deadline" + offending task name',
      dlRiskText.includes('有任務排程超出 Deadline') && dlRiskText.includes('驗收與上線'),
      `riskBox="${dlRiskText.replace(/\s+/g, ' ')}"`
    );

    // 3. Filter by 王小明 -> Collapse Tasks section -> check summary -> Re-expand -> check filter preserved & task arrow works
    await page.click('button.avb[title="王小明"]');
    const onlyWangBeforeCollapse =
      (await page.locator(`[data-testid="task-row-${tid.launch}"]`).count()) === 1 &&
      (await page.locator(`[data-testid="task-row-${tid.wire}"]`).count()) === 0;

    await page.click('[data-testid="toggle-tasks-section"]');
    await page.waitForSelector('[data-testid="tasks-collapsed-summary"]', { timeout: 5000 });
    const listHidden =
      (await page.locator('[data-testid="tasks-list-body"]').count()) === 0;
    const collapsedSummaryText =
      (await page.textContent('[data-testid="tasks-collapsed-summary"]'))?.trim() || '';
    await snap('r3-02-tasks-collapsed-summary.png');

    // Re-expand Tasks section
    await page.click('[data-testid="toggle-tasks-section"]');
    await page.waitForSelector('[data-testid="tasks-list-body"]', { timeout: 5000 });
    const filterPreservedAfterExpand =
      (await page.locator(`[data-testid="task-row-${tid.launch}"]`).count()) === 1 &&
      (await page.locator(`[data-testid="task-row-${tid.wire}"]`).count()) === 0;

    // Expand individual task row detail via arrow
    await page.click(`[data-testid="task-toggle-${tid.launch}"]`);
    const detailOpenedAfterExpand =
      (await page.locator(`[data-testid="task-detail-${tid.launch}"]`).count()) === 1;

    assertCheck(
      '3. Tasks section collapses to summary ("任務 4 項・1 項逾期"), re-expanding preserves member filter & task detail arrow',
      onlyWangBeforeCollapse &&
        listHidden &&
        collapsedSummaryText.includes('任務 4 項') &&
        collapsedSummaryText.includes('1 項逾期') &&
        filterPreservedAfterExpand &&
        detailOpenedAfterExpand,
      `summary="${collapsedSummaryText}", filterPreserved=${filterPreservedAfterExpand}, detailOpens=${detailOpenedAfterExpand}`
    );

    // 4. Project overall Deadline overdue (set Deadline = today - 3 days) -> sidebar shows "專案已逾期 3 天"
    await page.click('[data-testid="edit-plan-btn"]');
    await page.waitForSelector('[data-testid="plan-project-deadline"]', { timeout: 10000 });
    await page.fill('[data-testid="plan-project-deadline"]', addDays(today, -3));
    await page.click('[data-testid="plan-step-6"]');
    await page.waitForSelector('[data-testid="plan-finish-btn"]', { timeout: 10000 });
    await page.click('[data-testid="plan-finish-btn"]');
    await page.waitForSelector('[data-testid="project-overdue-alert"]', { timeout: 15000 });

    const projOverdueText =
      (await page.textContent('[data-testid="project-overdue-alert"]'))?.trim() || '';
    await snap('r3-03-project-overdue.png');

    assertCheck(
      '4. Overdue incomplete project displays "專案已逾期 3 天" in left sidebar',
      projOverdueText.includes('專案已逾期 3 天'),
      `sidebarOverdue="${projOverdueText.replace(/\s+/g, ' ')}"`
    );

    console.log('---');
    console.log(`Summary: ${passCount} passed, ${failCount} failed`);
  } finally {
    await ctx.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Round 3 verify error:', err);
  process.exit(1);
});
