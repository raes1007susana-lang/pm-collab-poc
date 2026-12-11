/**
 * Round 2 Verification:
 * 1. Multi-predecessor selection (3 predecessors: 設備就緒, 操作 SOP 定稿, 診所確認時段 -> 診所教育訓練)
 *    with removable chips, cycle detection, latest-predecessor schedule check, and collision-only cascade prompt
 * 2. Gantt chart "顯示依賴線" toggle switch (shows all deps when ON, highlights clicked task's upstream/downstream,
 *    hides SVG lines when OFF while task detail still lists all predecessors)
 * 3. Multi-assignee per task (2 assignees: 陳醫師, 林工程師 on 診所教育訓練), both names shown in list & detail,
 *    both members find the task via member filter, shared dates/status/progress counted once, persisted across reload
 * 4. Backwards compatibility: existing projects with legacy single-assignee / single-predecessor open cleanly
 *
 * Usage:
 *   node scripts/multi-deps-assignees-verify.mjs [baseUrl] [screenshotDir]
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
    // Login as PM
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.fill('#login-email', pmEmail);
    await page.fill('#login-password', pmPassword);
    await page.click('button[type="submit"]');
    await page.waitForSelector('[data-testid="my-projects-page"]', { timeout: 15000 });

    // Record an existing project link before creating new one (to verify legacy backwards-compat later)
    const existingProjectHref = await page
      .locator('[data-testid^="project-item-"]')
      .first()
      .getAttribute('href');

    const tag = new Date().toISOString().slice(11, 19);

    // Create new project for "3 predecessors + 2 assignees" verification
    await page.click('[data-testid="create-new-project-btn"]');
    await page.waitForSelector('[data-testid="plan-project-name"]', { timeout: 15000 });

    await page.fill('[data-testid="plan-project-name"]', `診所導入驗收 (${tag})`);
    await page.fill('[data-testid="plan-project-purpose"]', '驗證三前置任務、雙負責人與依賴線開關');
    await page.fill('[data-testid="plan-project-deadline"]', '2026-12-25');
    await page.fill('[data-testid="plan-deadline-label"]', '診所啟用日');
    await page.click('[data-testid="plan-next-btn"]');

    // Skip Step 2 -> Step 3 direct milestone
    await page.waitForSelector('[data-testid="plan-skip-step-2"]', { timeout: 15000 });
    await page.click('[data-testid="plan-skip-step-2"]');
    await page.waitForSelector('[data-testid="plan-add-milestone"]', { timeout: 10000 });
    await page.click('[data-testid="plan-add-milestone"]');
    await page.fill('[data-testid="milestone-name-0"]', '完成診所導入訓練');
    await page.click('[data-testid="plan-next-btn"]');

    // Step 4: Add 4 tasks (3 predecessors + 1 target task)
    await page.waitForSelector('[data-testid="plan-new-task-input"]', { timeout: 10000 });
    const titles = ['設備就緒', '操作 SOP 定稿', '診所確認時段', '診所教育訓練'];
    for (const title of titles) {
      await page.fill('[data-testid="plan-new-task-input"]', title);
      await page.click('[data-testid="plan-add-task-btn"]');
      await page.waitForSelector(`.task-edit-row input[value="${title}"]`, { timeout: 10000 });
    }

    // Step 5: Add 2 members (陳醫師, 林工程師)
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="plan-open-add-member"]', { timeout: 10000 });
    await page.click('[data-testid="plan-open-add-member"]');
    await page.fill('[data-testid="plan-member-name"]', '陳醫師');
    await page.fill('[data-testid="plan-member-specialty"]', '臨床');
    await page.click('[data-testid="plan-member-add-btn"]');
    await page.waitForSelector('text=陳醫師', { timeout: 10000 });

    await page.fill('[data-testid="plan-member-name"]', '林工程師');
    await page.fill('[data-testid="plan-member-specialty"]', '工程');
    await page.click('[data-testid="plan-member-add-btn"]');
    await page.waitForSelector('text=林工程師', { timeout: 10000 });

    // Set milestone target date: 2026-12-18 (so cascade to 12/19 triggers milestone conflict warning too!)
    await page.locator('[data-testid^="plan-milestone-date-"]').first().fill('2026-12-18');

    // Collect task IDs
    const rows = await page.locator('[data-testid^="plan-task-row-"]').all();
    const tid = {};
    for (const r of rows) {
      const id = ((await r.getAttribute('data-testid')) || '').replace('plan-task-row-', '');
      const name = ((await r.locator('.tn').textContent()) || '').trim();
      if (name === '設備就緒') tid.equip = id;
      else if (name === '操作 SOP 定稿') tid.sop = id;
      else if (name === '診所確認時段') tid.slot = id;
      else if (name === '診所教育訓練') tid.training = id;
    }

    // Schedule initial dates:
    // equip: 12/01 - 12/06
    // sop:   12/02 - 12/10
    // slot:  12/04 - 12/12  (latest predecessor!)
    // training: 12/14 - 12/16
    const setDates = async (id, s, e) => {
      await page.fill(`[data-testid="plan-task-start-${id}"]`, s);
      await new Promise((r) => setTimeout(r, 300));
      await page.fill(`[data-testid="plan-task-due-${id}"]`, e);
      await new Promise((r) => setTimeout(r, 300));
    };
    await setDates(tid.equip, '2026-12-01', '2026-12-06');
    await setDates(tid.sop, '2026-12-02', '2026-12-10');
    await setDates(tid.slot, '2026-12-04', '2026-12-12');
    await setDates(tid.training, '2026-12-14', '2026-12-16');

    // Assign BOTH 陳醫師 and 林工程師 to 診所教育訓練
    await page.click(`[data-testid="plan-task-assignee-${tid.training}"]`);
    await page
      .locator(`[data-testid="plan-task-assignee-menu-${tid.training}"] label`, { hasText: '陳醫師' })
      .click();
    await new Promise((r) => setTimeout(r, 400));
    await page
      .locator(`[data-testid="plan-task-assignee-menu-${tid.training}"] label`, { hasText: '林工程師' })
      .click();
    await new Promise((r) => setTimeout(r, 400));
    await page.keyboard.press('Escape');

    const trainingAssigneeBtnText =
      (await page.textContent(`[data-testid="plan-task-assignee-${tid.training}"]`))?.trim() || '';

    // Assign single assignee 林工程師 to 設備就緒
    await page.click(`[data-testid="plan-task-assignee-${tid.equip}"]`);
    await page
      .locator(`[data-testid="plan-task-assignee-menu-${tid.equip}"] label`, { hasText: '林工程師' })
      .click();
    await new Promise((r) => setTimeout(r, 350));
    await page.keyboard.press('Escape');

    // Select ALL 3 predecessors for 診所教育訓練
    await page.click(`[data-testid="plan-task-pred-toggle-${tid.training}"]`);
    await page.waitForSelector(`[data-testid="plan-task-pred-panel-${tid.training}"]`, { timeout: 5000 });
    await page.check(`[data-testid="plan-task-pred-check-${tid.training}-${tid.equip}"]`);
    await new Promise((r) => setTimeout(r, 350));
    await page.check(`[data-testid="plan-task-pred-check-${tid.training}-${tid.sop}"]`);
    await new Promise((r) => setTimeout(r, 350));
    await page.check(`[data-testid="plan-task-pred-check-${tid.training}-${tid.slot}"]`);
    await new Promise((r) => setTimeout(r, 350));

    // Test chip remove & re-add
    await page.click(`[data-testid="plan-task-pred-remove-${tid.training}-${tid.sop}"]`);
    await new Promise((r) => setTimeout(r, 350));
    const removedChipGone =
      (await page.locator(`[data-testid="plan-task-pred-chip-${tid.training}-${tid.sop}"]`).count()) === 0;
    await page.check(`[data-testid="plan-task-pred-check-${tid.training}-${tid.sop}"]`);
    await new Promise((r) => setTimeout(r, 350));
    await page.click(`[data-testid="plan-task-pred-toggle-${tid.training}"]`);

    const chipCount = await page
      .locator(`[data-testid^="plan-task-pred-chip-${tid.training}-"]`)
      .count();

    await snap('r2-01-step5-multi-pred-and-assignee.png');

    // Verify cycle check: on 設備就緒, 診所教育訓練 must be disabled
    await page.click(`[data-testid="plan-task-pred-toggle-${tid.equip}"]`);
    await page.waitForSelector(`[data-testid="plan-task-pred-panel-${tid.equip}"]`, { timeout: 5000 });
    const cycleCheckboxDisabled = await page
      .locator(`[data-testid="plan-task-pred-check-${tid.equip}-${tid.training}"]`)
      .isDisabled();
    await page.click(`[data-testid="plan-task-pred-toggle-${tid.equip}"]`);

    assertCheck(
      '1. Multi-predecessor (3 chips, remove/re-add, cycle guard) + Multi-assignee (2 members)',
      chipCount === 3 &&
        removedChipGone &&
        cycleCheckboxDisabled &&
        trainingAssigneeBtnText.includes('陳醫師') &&
        trainingAssigneeBtnText.includes('林工程師'),
      `chips=${chipCount}, removeWorked=${removedChipGone}, cycleDisabled=${cycleCheckboxDisabled}, assignees="${trainingAssigneeBtnText}"`
    );

    // 2. Test latest-predecessor collision rule:
    // (a) Delay 設備就緒 12/06 -> 12/11 (latest pred is still 12/12; training starts 12/14 -> NO collision!)
    await page.fill(`[data-testid="plan-task-due-${tid.equip}"]`, '2026-12-11');
    await new Promise((r) => setTimeout(r, 500));
    const noModalOnNonBlocking1 =
      (await page.locator('[data-testid="cascade-reschedule-modal"]').count()) === 0;

    // (b) Delay 操作 SOP 定稿 12/10 -> 12/13 (next day is 12/14 == training start -> still NO collision!)
    await page.fill(`[data-testid="plan-task-due-${tid.sop}"]`, '2026-12-13');
    await new Promise((r) => setTimeout(r, 500));
    const noModalOnNonBlocking2 =
      (await page.locator('[data-testid="cascade-reschedule-modal"]').count()) === 0;

    // (c) Delay 設備就緒 12/11 -> 12/16 (latest pred now 12/16 -> earliest start 12/17 > 12/14 -> COLLISION!)
    await page.fill(`[data-testid="plan-task-due-${tid.equip}"]`, '2026-12-16');
    await page.waitForSelector('[data-testid="cascade-reschedule-modal"]', { timeout: 8000 });
    const modalText =
      (await page.textContent('[data-testid="cascade-reschedule-modal"]')) || '';
    const modalCorrect =
      modalText.includes('診所教育訓練') &&
      modalText.includes('陳醫師、林工程師') &&
      modalText.includes('12/17–12/19') &&
      modalText.includes('完成診所導入訓練'); // milestone 12/18 conflict!

    await page.click('[data-testid="cascade-confirm-btn"]');
    await page.waitForSelector('[data-testid="cascade-reschedule-modal"]', {
      state: 'detached',
      timeout: 10000,
    });
    await new Promise((r) => setTimeout(r, 600));

    const trainingStartAfter = await page
      .locator(`[data-testid="plan-task-start-${tid.training}"]`)
      .inputValue();
    const trainingDueAfter = await page
      .locator(`[data-testid="plan-task-due-${tid.training}"]`)
      .inputValue();

    assertCheck(
      '2. Cascade triggers ONLY on real collision using latest predecessor end date',
      noModalOnNonBlocking1 &&
        noModalOnNonBlocking2 &&
        modalCorrect &&
        trainingStartAfter === '2026-12-17' &&
        trainingDueAfter === '2026-12-19',
      `noFalse1=${noModalOnNonBlocking1}, noFalse2=${noModalOnNonBlocking2}, modalCorrect=${modalCorrect}, newDates=${trainingStartAfter}..${trainingDueAfter}`
    );

    // Finish planning into Project Home Page
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="plan-finish-btn"]', { timeout: 10000 });
    await page.click('[data-testid="plan-finish-btn"]');
    await page.waitForSelector('[data-testid="project-home-page"]', { timeout: 15000 });
    await page.waitForSelector('[data-testid="gantt-dependency-svg"]', { timeout: 10000 });

    // Reload browser to verify full persistence in Supabase!
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="project-home-page"]', { timeout: 15000 });
    await page.waitForSelector('[data-testid="gantt-toggle-deps"]', { timeout: 10000 });

    // 3. Check persisted 2 assignees in task list & detail + filtering by BOTH assignees
    const rowOwnerText =
      (await page.textContent(`[data-testid="task-owner-${tid.training}"]`))?.trim() || '';
    const trainingRowCountAll = await page
      .locator(`[data-testid="task-row-${tid.training}"]`)
      .count();

    // Filter by 陳醫師 -> finds 診所教育訓練
    await page.click('button.avb[title="陳醫師"]');
    const visibleForChen =
      (await page.locator(`[data-testid="task-row-${tid.training}"]`).count()) === 1;
    const equipHiddenForChen =
      (await page.locator(`[data-testid="task-row-${tid.equip}"]`).count()) === 0;

    // Filter by 林工程師 -> finds 診所教育訓練 AND 設備就緒
    await page.click('button.avb[title="林工程師"]');
    const visibleForLin =
      (await page.locator(`[data-testid="task-row-${tid.training}"]`).count()) === 1;
    const equipVisibleForLin =
      (await page.locator(`[data-testid="task-row-${tid.equip}"]`).count()) === 1;

    // Back to 全部
    await page.click('button.chip:has-text("全部")');

    assertCheck(
      '3. Reload persistence + multi-assignee list display + both assignees find shared task via filter (counted once)',
      rowOwnerText === '陳醫師、林工程師' &&
        trainingRowCountAll === 1 &&
        visibleForChen &&
        equipHiddenForChen &&
        visibleForLin &&
        equipVisibleForLin,
      `rowOwner="${rowOwnerText}", countAll=${trainingRowCountAll}, chen=${visibleForChen}, lin=${visibleForLin}`
    );

    // 4. Gantt "顯示依賴線" toggle switch: ON (shows all 3 lines) -> click task (highlights 3) -> OFF (hides lines, detail still shows 3 preds) -> ON
    const switchOnByDefault =
      (await page.locator('[data-testid="gantt-toggle-deps"]').getAttribute('aria-checked')) === 'true';
    const initialDepLines = await page
      .locator('[data-testid^="gantt-dep-line-"]')
      .count();

    await page.click(`[data-testid="gantt-task-bar-${tid.training}"]`);
    const highlightedDirectLines = await page
      .locator('[data-testid^="gantt-dep-line-"][data-dep-role="direct"]')
      .count();
    await snap('r2-02-gantt-deps-on-highlighted.png');

    // Toggle OFF
    await page.click('[data-testid="gantt-toggle-deps"]');
    const switchOff =
      (await page.locator('[data-testid="gantt-toggle-deps"]').getAttribute('aria-checked')) === 'false';
    const svgHiddenWhenOff =
      (await page.locator('[data-testid="gantt-dependency-svg"]').count()) === 0;
    await snap('r2-03-gantt-deps-off.png');

    // Open task detail while switch is OFF -> predecessors MUST still be visible!
    await page.click(`[data-testid="task-toggle-${tid.training}"]`);
    const detailPredText =
      (await page.textContent(`[data-testid="detail-predecessors-${tid.training}"]`)) || '';
    const detailHasAll3Preds =
      detailPredText.includes('設備就緒') &&
      detailPredText.includes('操作 SOP 定稿') &&
      detailPredText.includes('診所確認時段');

    // Toggle back ON -> lines reappear
    await page.click('[data-testid="gantt-toggle-deps"]');
    const svgBackOn =
      (await page.locator('[data-testid="gantt-dependency-svg"]').count()) === 1;

    assertCheck(
      '4. Gantt "顯示依賴線" switch toggles SVG lines cleanly while task detail retains all 3 predecessors',
      switchOnByDefault &&
        initialDepLines === 3 &&
        highlightedDirectLines === 3 &&
        switchOff &&
        svgHiddenWhenOff &&
        detailHasAll3Preds &&
        svgBackOn,
      `defaultOn=${switchOnByDefault}, lines=${initialDepLines}, highlighted=${highlightedDirectLines}, hiddenOff=${svgHiddenWhenOff}, detailPreds="${detailPredText.trim()}", backOn=${svgBackOn}`
    );

    // 5. Backwards compatibility: open an existing project from earlier round
    let legacyOk = true;
    let legacyDetail = 'no prior project found';
    if (existingProjectHref) {
      await page.goto(`${baseUrl}${existingProjectHref}`, { waitUntil: 'networkidle' });
      const loadedHomeOrPlan =
        (await page.locator('[data-testid="project-home-page"]').count()) === 1 ||
        (await page.locator('[data-testid="project-planner-page"]').count()) === 1;
      legacyOk = loadedHomeOrPlan;
      legacyDetail = `opened ${existingProjectHref}, loaded=${loadedHomeOrPlan}`;
    }
    assertCheck(
      '5. Backwards compatibility: existing project opens cleanly without errors',
      legacyOk,
      legacyDetail
    );

    console.log('---');
    console.log(`Summary: ${passCount} passed, ${failCount} failed`);
  } finally {
    await ctx.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Round 2 verify error:', err);
  process.exit(1);
});
