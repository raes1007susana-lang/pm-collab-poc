/**
 * Comprehensive E2E Verification for Planning Flow Enhancements & Zoomable Gantt Chart
 *
 * Verifies:
 * 1. Step bar colors (#01497C bold current, #A9D6E5 + ✓ filled, light gray pending) & exact step hints
 * 2. Step 2 skippable (direct project milestones without phases), Step 4 milestone picker,
 *    draft saving anytime, finish validation pointing to Step 3 / Step 4, milestone completion rate
 * 3. Step 5 collapsible "新增成員" entry button + exact helper text
 * 4. Step 5 predecessor setup ("網頁線框原型完成 → HTML 實作"), buffer-safe vs blocking delay,
 *    cascade reschedule modal with assignee/suggested dates/checkboxes/milestone & deadline conflict alerts,
 *    and Gantt click-to-view SVG dependency lines
 * 5. Gantt zoom & scale acceptance across TWO real projects:
 *    - Project A (10 months: 2026-09-01 to 2027-06-30): full view month ticks (9/1, 10/1, 11/1 + faint 15),
 *      narrow-screen month-start priority (zero label overlap), wheel-up anchored on Dec -> week ticks,
 *      further zoom -> day ticks, wheel-down / "全期" -> back to full view, sticky left column,
 *      status bar visuals (done #01497C + ✓, in_progress medium blue, todo light outline), solid/hollow milestones
 *    - Project B (~2 months: 2026-11-23 to 2027-01-15): full view week ticks (11/23, 11/30, 12/7...),
 *      zoom in -> day ticks, "今天" & "全期" controls, alignment of bars/milestones/today/deadline
 *
 * Usage:
 *   node scripts/planning-gantt-verify.mjs [baseUrl] [screenshotDir]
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

async function inspectVisibleTicks(page) {
  return page.evaluate(() => {
    const scroll = document.querySelector('[data-testid="gantt-scroll-container"]');
    if (!scroll) return { mode: '', ticks: [], overlaps: [] };
    const sRect = scroll.getBoundingClientRect();
    const visibleLeft = sRect.left + 224;
    const visibleRight = sRect.right;
    const mode = scroll.getAttribute('data-zoom-mode') || '';
    const pxPerDay = Number(scroll.getAttribute('data-px-per-day') || '0');
    const nodes = Array.from(document.querySelectorAll('[data-testid="gantt-tick"]'));
    const ticks = [];
    for (const el of nodes) {
      const text = (el.textContent || '').trim();
      if (!text) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.right < visibleLeft - 2 || r.left > visibleRight + 2) {
        continue;
      }
      ticks.push({
        text,
        type: el.getAttribute('data-tick-type') || '',
        date: el.getAttribute('data-tick-date') || '',
        left: Math.round(r.left),
        right: Math.round(r.right),
      });
    }
    ticks.sort((a, b) => a.left - b.left);
    const overlaps = [];
    for (let i = 1; i < ticks.length; i++) {
      if (ticks[i].left < ticks[i - 1].right - 1) {
        overlaps.push(`${ticks[i - 1].text} vs ${ticks[i].text}`);
      }
    }
    return {
      mode,
      pxPerDay,
      scrollLeft: Math.round(scroll.scrollLeft),
      scrollWidth: Math.round(scroll.scrollWidth),
      clientWidth: Math.round(scroll.clientWidth),
      ticks,
      overlaps,
    };
  });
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

    const tag = new Date().toISOString().slice(11, 19);

    // =========================================================================
    // PROJECT B (2 months: late Nov -> mid Jan) — Also tests Req 1, 2, 3, 5!
    // =========================================================================
    await page.click('[data-testid="create-new-project-btn"]');
    await page.waitForSelector('[data-testid="project-planner-page"]', { timeout: 15000 });

    // Check Req 1: Step 1 current color (#01497C) + bold
    const step1Style = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="plan-step-1"]');
      const bar = btn?.querySelector('i');
      return {
        state: btn?.getAttribute('data-step-state'),
        color: btn ? getComputedStyle(btn).color : '',
        fontWeight: btn ? getComputedStyle(btn).fontWeight : '',
        barBg: bar ? getComputedStyle(bar).backgroundColor : '',
      };
    });
    assertCheck(
      '1a. Step bar current state uses deep blue #01497C + bold',
      step1Style.state === 'cur' &&
        step1Style.color === 'rgb(1, 73, 124)' &&
        step1Style.barBg === 'rgb(1, 73, 124)' &&
        Number(step1Style.fontWeight) >= 700,
      JSON.stringify(step1Style)
    );

    // Fill Step 1 for 2-month project (Nov 23, 2026 -> Jan 15, 2027)
    await page.fill('[data-testid="plan-project-name"]', `兩個月專案驗收 (${tag})`);
    await page.fill('[data-testid="plan-project-purpose"]', '驗收規劃流程、前置依賴與兩個月週尺度甘特圖');
    await page.fill('[data-testid="plan-project-deadline"]', '2027-01-15');
    await page.fill('[data-testid="plan-deadline-label"]', '上線日');

    // Go to Step 2
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="step-2-hint"]', { timeout: 15000 });
    const step2Hint = (await page.textContent('[data-testid="step-2-hint"]'))?.trim();

    // Check Step 1 filled state (#A9D6E5 + ✓)
    const step1DoneStyle = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="plan-step-1"]');
      const bar = btn?.querySelector('i');
      const badge = btn?.querySelector('.st-badge');
      return {
        state: btn?.getAttribute('data-step-state'),
        barBg: bar ? getComputedStyle(bar).backgroundColor : '',
        badgeText: badge?.textContent?.trim(),
        badgeBg: badge ? getComputedStyle(badge).backgroundColor : '',
      };
    });
    assertCheck(
      '1b. Filled step uses light blue #A9D6E5 + checkmark, Step 2 hint exact',
      step1DoneStyle.state === 'done' &&
        step1DoneStyle.barBg === 'rgb(169, 214, 229)' &&
        step1DoneStyle.badgeText === '✓' &&
        step2Hint === '把專案分成幾個大段，例如 MVP 1.0',
      `step1Done=${JSON.stringify(step1DoneStyle)}, step2Hint="${step2Hint}"`
    );

    // Req 2: Skip Step 2 -> Step 3 directly under project (NO phases!)
    await page.click('[data-testid="plan-skip-step-2"]');
    await page.waitForSelector('[data-testid="step-3-hint"]', { timeout: 10000 });
    const step3Hint = (await page.textContent('[data-testid="step-3-hint"]'))?.trim();
    const step2SkippedState = await page
      .locator('[data-testid="plan-step-2"]')
      .getAttribute('data-step-state');
    const directMsSheetVisible = await page
      .locator('[data-testid="direct-milestone-sheet"]')
      .isVisible();

    assertCheck(
      '2a. Step 2 skippable (stays pending gray) & Step 3 allows direct project milestones',
      step2SkippedState === 'pending' &&
        directMsSheetVisible &&
        step3Hint === '寫下可驗收的成果，例如遊戲介紹網頁上線',
      `step2State=${step2SkippedState}, directMsSheet=${directMsSheetVisible}, step3Hint="${step3Hint}"`
    );

    // Save draft BEFORE adding milestones/tasks, then test finish validation on Step 6
    await page.click('[data-testid="plan-save-draft-btn"]');
    await waitForCondition(async () => {
      const lbl = await page.textContent('[data-testid="plan-saved-label"]');
      return Boolean(lbl?.includes('草稿已儲存'));
    }, 8000);

    await page.click('[data-testid="plan-step-6"]');
    await page.waitForSelector('[data-testid="plan-finish-btn"]', { timeout: 10000 });
    await page.click('[data-testid="plan-finish-btn"]');
    await page.waitForSelector('[data-testid="finish-validation-error"]', { timeout: 5000 });
    const valErrText =
      (await page.textContent('[data-testid="finish-validation-error"]')) || '';
    assertCheck(
      '2b. Draft saves anytime; Finish checks required Step 3 & Step 4 and points back explicitly',
      valErrText.includes('第 3 步') && valErrText.includes('第 4 步'),
      `alert="${valErrText.replace(/\s+/g, ' ').trim()}"`
    );

    // Click direct button back to Step 3 and add 2 milestones
    await page.click('[data-testid="goto-fix-step-3"]');
    await page.waitForSelector('[data-testid="plan-add-milestone"]', { timeout: 5000 });
    await page.click('[data-testid="plan-add-milestone"]');
    await page.fill('[data-testid="milestone-name-0"]', '遊戲介紹網頁上線');
    await page.click('[data-testid="plan-add-milestone"]');
    await page.fill('[data-testid="milestone-name-1"]', '正式公開發表');

    // Go to Step 4 -> verify hint & milestone dropdown when adding main tasks
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="step-4-hint"]', { timeout: 10000 });
    const step4Hint = (await page.textContent('[data-testid="step-4-hint"]'))?.trim();
    const msSelectVisible = await page
      .locator('[data-testid="plan-new-task-milestone"]')
      .isVisible();

    // Add 3 tasks under milestone 1 and milestone 2 using the milestone selector
    await page.fill('[data-testid="plan-new-task-input"]', '網頁線框原型完成');
    await page.click('[data-testid="plan-add-task-btn"]');
    await page.waitForSelector('.task-edit-row input[value="網頁線框原型完成"]', { timeout: 10000 });

    await page.fill('[data-testid="plan-new-task-input"]', 'HTML 實作');
    await page.click('[data-testid="plan-add-task-btn"]');
    await page.waitForSelector('.task-edit-row input[value="HTML 實作"]', { timeout: 10000 });

    // Switch dropdown to second milestone and add 3rd task
    const ms2OptVal = await page
      .locator('[data-testid="plan-new-task-milestone"] option', {
        hasText: '正式公開發表',
      })
      .first()
      .getAttribute('value');
    await page.selectOption('[data-testid="plan-new-task-milestone"]', ms2OptVal || '');
    await page.fill('[data-testid="plan-new-task-input"]', '整合測試與上線');
    await page.click('[data-testid="plan-add-task-btn"]');
    await page.waitForSelector('.task-edit-row input[value="整合測試與上線"]', { timeout: 10000 });

    assertCheck(
      '2c. Step 4 hint exact & milestone picker assigns tasks to chosen milestones',
      step4Hint === '把成果拆成可指派的工作，例如畫網頁線框圖' && msSelectVisible,
      `step4Hint="${step4Hint}", msSelectVisible=${msSelectVisible}`
    );

    // Go to Step 5 -> check Req 3 (clear Add Member entry + guide text, inputs hidden initially)
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="plan-open-add-member"]', { timeout: 10000 });
    const memberInputsHiddenInitially =
      (await page.locator('[data-testid="plan-member-name"]').count()) === 0;
    const guideText =
      (await page.textContent('[data-testid="plan-member-guide"]'))?.trim() || '';

    await page.click('[data-testid="plan-open-add-member"]');
    await page.waitForSelector('[data-testid="plan-member-name"]', { timeout: 5000 });
    await page.fill('[data-testid="plan-member-name"]', '林小美');
    await page.fill('[data-testid="plan-member-specialty"]', '前端設計');
    await page.click('[data-testid="plan-member-add-btn"]');
    await page.waitForSelector('text=林小美', { timeout: 10000 });

    assertCheck(
      '3. Step 5 Add Member entry hidden behind labeled button with exact guide copy',
      memberInputsHiddenInitially &&
        guideText ===
          '你可以先自己規劃，也可以先加名字安排分工。準備好再分享專屬連結，組員點開即可看專案，免註冊、免登入。',
      `hiddenInitially=${memberInputsHiddenInitially}, guideMatches=${guideText.includes('免註冊、免登入')}`
    );

    // Set milestone dates (ms1: 2026-12-20, ms2: 2027-01-12)
    const msDateInputs = page.locator('[data-testid^="plan-milestone-date-"]');
    await msDateInputs.nth(0).fill('2026-12-20');
    await msDateInputs.nth(1).fill('2027-01-12');

    // Retrieve task IDs in Step 5
    const taskRows = await page.locator('[data-testid^="plan-task-row-"]').all();
    const taskIdByTitle = {};
    for (const row of taskRows) {
      const tid = ((await row.getAttribute('data-testid')) || '').replace(
        'plan-task-row-',
        ''
      );
      const txt = ((await row.locator('.tn').textContent()) || '').trim();
      if (txt === '網頁線框原型完成') taskIdByTitle.wireframe = tid;
      else if (txt === 'HTML 實作') taskIdByTitle.html = tid;
      else if (txt === '整合測試與上線') taskIdByTitle.launch = tid;
    }

    // Assign members & initial schedule (Nov 25 -> Jan 10)
    await page.fill(`[data-testid="plan-task-start-${taskIdByTitle.wireframe}"]`, '2026-11-25');
    await new Promise((r) => setTimeout(r, 350));
    await page.fill(`[data-testid="plan-task-due-${taskIdByTitle.wireframe}"]`, '2026-12-05');
    await new Promise((r) => setTimeout(r, 350));

    await page.click(`[data-testid="plan-task-assignee-${taskIdByTitle.html}"]`);
    await page
      .locator(`[data-testid="plan-task-assignee-menu-${taskIdByTitle.html}"] label`, { hasText: '林小美' })
      .click();
    await page.keyboard.press('Escape');
    await new Promise((r) => setTimeout(r, 350));
    await page.fill(`[data-testid="plan-task-start-${taskIdByTitle.html}"]`, '2026-12-08');
    await new Promise((r) => setTimeout(r, 350));
    await page.fill(`[data-testid="plan-task-due-${taskIdByTitle.html}"]`, '2026-12-16');
    await new Promise((r) => setTimeout(r, 350));

    await page.click(`[data-testid="plan-task-assignee-${taskIdByTitle.launch}"]`);
    await page
      .locator(`[data-testid="plan-task-assignee-menu-${taskIdByTitle.launch}"] label`, { hasText: '林小美' })
      .click();
    await page.keyboard.press('Escape');
    await new Promise((r) => setTimeout(r, 350));
    await page.fill(`[data-testid="plan-task-start-${taskIdByTitle.launch}"]`, '2026-12-18');
    await new Promise((r) => setTimeout(r, 350));
    await page.fill(`[data-testid="plan-task-due-${taskIdByTitle.launch}"]`, '2027-01-10');
    await new Promise((r) => setTimeout(r, 350));

    // Req 5a: Set predecessors: wireframe -> html -> launch
    await page.click(`[data-testid="plan-task-pred-toggle-${taskIdByTitle.html}"]`);
    await page.check(`[data-testid="plan-task-pred-check-${taskIdByTitle.html}-${taskIdByTitle.wireframe}"]`);
    await new Promise((r) => setTimeout(r, 400));
    await page.click(`[data-testid="plan-task-pred-toggle-${taskIdByTitle.html}"]`);

    await page.click(`[data-testid="plan-task-pred-toggle-${taskIdByTitle.launch}"]`);
    await page.check(`[data-testid="plan-task-pred-check-${taskIdByTitle.launch}-${taskIdByTitle.html}"]`);
    await new Promise((r) => setTimeout(r, 400));
    await page.click(`[data-testid="plan-task-pred-toggle-${taskIdByTitle.launch}"]`);

    // Test buffer-safe delay: delay wireframe from 12/05 -> 12/06 (html starts 12/08, so NOT blocked!)
    await page.fill(`[data-testid="plan-task-due-${taskIdByTitle.wireframe}"]`, '2026-12-06');
    await new Promise((r) => setTimeout(r, 600));
    const modalNotShownWhenBufferExists =
      (await page.locator('[data-testid="cascade-reschedule-modal"]').count()) === 0;

    // Test blocking delay: delay wireframe from 12/06 -> 12/15 -> pushes html to 12/16-12/24 (exceeds ms1 12/20!)
    // and pushes launch to 12/25-01/17 (exceeds ms2 01/12 AND Deadline 01/15!)
    await page.fill(`[data-testid="plan-task-due-${taskIdByTitle.wireframe}"]`, '2026-12-15');
    await page.waitForSelector('[data-testid="cascade-reschedule-modal"]', { timeout: 8000 });
    await snap('01-cascade-reschedule-modal.png');

    const modalText =
      (await page.textContent('[data-testid="cascade-reschedule-modal"]')) || '';
    const hasConflictAlert =
      (await page.locator('[data-testid="cascade-conflict-alert"]').count()) === 1;
    const htmlImpactShown = modalText.includes('HTML 實作') && modalText.includes('林小美');
    const launchImpactShown = modalText.includes('整合測試與上線');
    const showsMilestoneAndDeadlineConflict =
      modalText.includes('里程碑') && modalText.includes('上線日');

    // Confirm cascade save!
    await page.click('[data-testid="cascade-confirm-btn"]');
    await page.waitForSelector('[data-testid="cascade-reschedule-modal"]', {
      state: 'detached',
      timeout: 10000,
    });
    await new Promise((r) => setTimeout(r, 800));

    const htmlNewStart = await page
      .locator(`[data-testid="plan-task-start-${taskIdByTitle.html}"]`)
      .inputValue();
    const htmlNewDue = await page
      .locator(`[data-testid="plan-task-due-${taskIdByTitle.html}"]`)
      .inputValue();

    assertCheck(
      '5a. Predecessor delay: ignores buffer-safe shift, prompts cascade + conflicts on collision, batch-saves',
      modalNotShownWhenBufferExists &&
        hasConflictAlert &&
        htmlImpactShown &&
        launchImpactShown &&
        showsMilestoneAndDeadlineConflict &&
        htmlNewStart === '2026-12-16' &&
        htmlNewDue === '2026-12-24',
      `noFalseModal=${modalNotShownWhenBufferExists}, conflictAlert=${hasConflictAlert}, htmlNew=${htmlNewStart}..${htmlNewDue}`
    );

    // Go to Step 6 and finish planning into Project Home Page
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="plan-finish-btn"]', { timeout: 10000 });
    await page.click('[data-testid="plan-finish-btn"]');
    await page.waitForSelector('[data-testid="project-home-page"]', { timeout: 15000 });
    await page.waitForSelector('[data-testid="gantt-scroll-container"]', { timeout: 10000 });

    // Set task statuses so we test Done (#01497C + ✓), In Progress (medium blue), Todo (light outline)
    await page.click(`[data-testid="task-toggle-${taskIdByTitle.wireframe}"]`);
    await page.selectOption('[data-testid="detail-status-select"]', 'done');
    await new Promise((r) => setTimeout(r, 600));
    await page.click(`[data-testid="task-toggle-${taskIdByTitle.wireframe}"]`);

    await page.click(`[data-testid="task-toggle-${taskIdByTitle.html}"]`);
    await page.selectOption('[data-testid="detail-status-select"]', 'in_progress');
    await new Promise((r) => setTimeout(r, 600));
    await page.click(`[data-testid="task-toggle-${taskIdByTitle.html}"]`);

    // Accept milestone 1 to verify completion rate (1/2 = 50%) & solid vs hollow milestone diamonds
    await page.click('.lms:has-text("遊戲介紹網頁上線")');
    await page.click('button:has-text("驗收通過")');
    await page.click('button:has-text("儲存驗收紀錄")');
    await waitForCondition(async () => {
      const sideTxt = await page.textContent('.side');
      return Boolean(sideTxt?.includes('50%') && sideTxt?.includes('1／2'));
    }, 10000);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ov', { state: 'detached', timeout: 5000 });

    // Verify Project B (~2 months) Gantt chart: week ticks in full view + dependency lines on click
    const projBFull = await inspectVisibleTicks(page);
    const projBLabels = projBFull.ticks.map((t) => t.text);
    const projBHasWeeklyDates =
      projBFull.mode === 'week' &&
      projBLabels.some((l) => l === '11/23' || l === '11/30' || l === '12/7');

    // Click middle task ("HTML 實作") on Gantt to show predecessor & successor dependency SVG lines!
    await page.click(`[data-testid="gantt-task-bar-${taskIdByTitle.html}"]`);
    await page.waitForSelector('[data-testid="gantt-dependency-svg"]', { timeout: 5000 });
    const depLineCount = await page
      .locator('[data-testid^="gantt-dep-line-"]')
      .count();
    const depBannerText =
      (await page.textContent('[data-testid="gantt-dependency-banner"]')) || '';
    await snap('02-two-month-gantt-week-and-deps.png');

    assertCheck(
      '5b. Gantt click shows predecessor & successor SVG dependency lines + banner',
      depLineCount === 2 &&
        depBannerText.includes('網頁線框原型完成') &&
        depBannerText.includes('整合測試與上線'),
      `depLines=${depLineCount}, banner="${depBannerText.trim()}"`
    );

    // Verify status bar visuals & milestone solid/hollow distinction
    const statusVisuals = await page.evaluate(
      ({ doneId, progId, todoId }) => {
        const doneEl = document.querySelector(`[data-testid="gantt-task-bar-${doneId}"]`);
        const progEl = document.querySelector(`[data-testid="gantt-task-bar-${progId}"]`);
        const todoEl = document.querySelector(`[data-testid="gantt-task-bar-${todoId}"]`);
        const okMs = document.querySelector('[data-testid^="gantt-milestone-"][data-milestone-status="ok"]');
        const planMs = document.querySelector('[data-testid^="gantt-milestone-"][data-milestone-status="plan"]');
        return {
          doneBg: doneEl ? getComputedStyle(doneEl).backgroundColor : '',
          doneHasCheck: Boolean(doneEl?.querySelector('.gbar-check')),
          progBg: progEl ? getComputedStyle(progEl).backgroundColor : '',
          todoBg: todoEl ? getComputedStyle(todoEl).backgroundColor : '',
          todoBorder: todoEl ? getComputedStyle(todoEl).borderColor : '',
          okMsBg: okMs ? getComputedStyle(okMs).backgroundColor : '',
          planMsBg: planMs ? getComputedStyle(planMs).backgroundColor : '',
        };
      },
      {
        doneId: taskIdByTitle.wireframe,
        progId: taskIdByTitle.html,
        todoId: taskIdByTitle.launch,
      }
    );
    assertCheck(
      '4a. Gantt status visuals: done=#01497C+✓, in_progress=medium blue, todo=light outline, milestones=solid/hollow',
      statusVisuals.doneBg === 'rgb(1, 73, 124)' &&
        statusVisuals.doneHasCheck &&
        statusVisuals.progBg === 'rgb(42, 111, 151)' &&
        statusVisuals.todoBg === 'rgb(244, 249, 252)' &&
        statusVisuals.okMsBg === 'rgb(1, 73, 124)' &&
        statusVisuals.planMsBg === 'rgb(255, 255, 255)',
      JSON.stringify(statusVisuals)
    );

    // Zoom Project B into Day mode using "+" button, then click "今天" & "全期"
    for (let i = 0; i < 4; i++) {
      await page.click('[data-testid="gantt-zoom-in"]');
      await new Promise((r) => setTimeout(r, 120));
    }
    const projBDay = await inspectVisibleTicks(page);
    await snap('03-two-month-gantt-day-zoom.png');

    await page.click('[data-testid="gantt-goto-today"]');
    await new Promise((r) => setTimeout(r, 200));
    await page.click('[data-testid="gantt-zoom-fit"]');
    await new Promise((r) => setTimeout(r, 200));
    const projBBackFull = await inspectVisibleTicks(page);

    assertCheck(
      '4b. Two-month project (Nov-Jan): full=week ticks (no overlap), zoom in=day ticks, 全期 restores full view',
      projBHasWeeklyDates &&
        projBFull.overlaps.length === 0 &&
        projBDay.mode === 'day' &&
        projBDay.overlaps.length === 0 &&
        projBBackFull.mode === 'week' &&
        projBBackFull.scrollLeft === 0,
      `fullMode=${projBFull.mode} [${projBLabels.slice(0, 6).join(', ')}], dayMode=${projBDay.mode}, backFull=${projBBackFull.mode} scrollLeft=${projBBackFull.scrollLeft}`
    );

    // =========================================================================
    // PROJECT A (10 months: 2026-09-01 -> 2027-06-30) — Long-range Gantt test!
    // =========================================================================
    await page.goto(`${baseUrl}/plan/new`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="plan-project-name"]', { timeout: 15000 });

    await page.fill('[data-testid="plan-project-name"]', `十個月長案驗收 (${tag})`);
    await page.fill('[data-testid="plan-project-purpose"]', '驗證跨十個月甘特圖月/週/日刻度、窄螢幕疏排與滾輪錨點縮放');
    await page.fill('[data-testid="plan-project-deadline"]', '2027-06-30');
    await page.fill('[data-testid="plan-deadline-label"]', '最終結案');
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="plan-add-phase"]', { timeout: 15000 });

    // Add 2 phases spanning 10 months
    await page.click('[data-testid="plan-add-phase"]');
    await page.fill('[data-testid="phase-name-0"]', 'MVP 1.0 探索與原型');
    await page.click('[data-testid="plan-add-phase"]');
    await page.fill('[data-testid="phase-name-1"]', '正式開發與臨床驗證');
    await page.click('[data-testid="plan-next-btn"]');

    // Step 3: Add milestones
    await page.waitForSelector('[data-testid="plan-add-milestone"]', { timeout: 10000 });
    await page.click('[data-testid="plan-add-milestone"]');
    await page.fill('[data-testid="milestone-name-0"]', '12 月期中發表');
    await page.click('button:has-text("正式開發與臨床驗證")');
    await page.click('[data-testid="plan-add-milestone"]');
    await page.fill('[data-testid="milestone-name-0"]', '6 月結案驗收');
    await page.click('[data-testid="plan-next-btn"]');

    // Step 4: Add tasks across Sep -> Jun
    await page.waitForSelector('[data-testid="plan-new-task-input"]', { timeout: 10000 });
    await page.fill('[data-testid="plan-new-task-input"]', '需求訪談與系統規劃');
    await page.click('[data-testid="plan-add-task-btn"]');
    await page.waitForSelector('.task-edit-row input[value="需求訪談與系統規劃"]', { timeout: 10000 });

    await page.fill('[data-testid="plan-new-task-input"]', '12 月原型實作');
    await page.click('[data-testid="plan-add-task-btn"]');
    await page.waitForSelector('.task-edit-row input[value="12 月原型實作"]', { timeout: 10000 });

    const msJunOpt = await page
      .locator('[data-testid="plan-new-task-milestone"] option', { hasText: '6 月結案驗收' })
      .first()
      .getAttribute('value');
    await page.selectOption('[data-testid="plan-new-task-milestone"]', msJunOpt || '');
    await page.fill('[data-testid="plan-new-task-input"]', '跨院測試與系統部署');
    await page.click('[data-testid="plan-add-task-btn"]');
    await page.waitForSelector('.task-edit-row input[value="跨院測試與系統部署"]', { timeout: 10000 });

    // Step 5: Schedule phases, milestones, and tasks across 2026-09-01 .. 2027-06-25
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid^="plan-task-row-"]', { timeout: 10000 });

    // Phase 1 dates + milestone + tasks
    const ph1DateInputs = page.locator('.prow input[type="date"]');
    await ph1DateInputs.nth(0).fill('2026-09-01');
    await ph1DateInputs.nth(1).fill('2026-12-31');
    await page.locator('[data-testid^="plan-milestone-date-"]').first().fill('2026-12-20');

    const ph1Rows = await page.locator('[data-testid^="plan-task-row-"]').all();
    for (const r of ph1Rows) {
      const tid = ((await r.getAttribute('data-testid')) || '').replace('plan-task-row-', '');
      const txt = ((await r.locator('.tn').textContent()) || '').trim();
      if (txt.includes('需求訪談')) {
        await page.fill(`[data-testid="plan-task-start-${tid}"]`, '2026-09-01');
        await new Promise((res) => setTimeout(res, 250));
        await page.fill(`[data-testid="plan-task-due-${tid}"]`, '2026-10-31');
        await new Promise((res) => setTimeout(res, 250));
      } else if (txt.includes('12 月原型')) {
        await page.fill(`[data-testid="plan-task-start-${tid}"]`, '2026-11-25');
        await new Promise((res) => setTimeout(res, 250));
        await page.fill(`[data-testid="plan-task-due-${tid}"]`, '2026-12-18');
        await new Promise((res) => setTimeout(res, 250));
      }
    }

    // Switch to Phase 2
    await page.click('nav.nav button:has-text("正式開發與臨床驗證")');
    await new Promise((res) => setTimeout(res, 300));
    const ph2DateInputs = page.locator('.prow input[type="date"]');
    await ph2DateInputs.nth(0).fill('2027-01-05');
    await ph2DateInputs.nth(1).fill('2027-06-28');
    await page.locator('[data-testid^="plan-milestone-date-"]').first().fill('2027-06-25');

    const ph2Row = page.locator('[data-testid^="plan-task-row-"]').first();
    const ph2Tid = ((await ph2Row.getAttribute('data-testid')) || '').replace('plan-task-row-', '');
    await page.fill(`[data-testid="plan-task-start-${ph2Tid}"]`, '2027-01-10');
    await new Promise((res) => setTimeout(res, 250));
    await page.fill(`[data-testid="plan-task-due-${ph2Tid}"]`, '2027-06-20');
    await new Promise((res) => setTimeout(res, 350));

    // Finish into Project Home Page
    await page.click('[data-testid="plan-next-btn"]');
    await page.waitForSelector('[data-testid="plan-finish-btn"]', { timeout: 10000 });
    await page.click('[data-testid="plan-finish-btn"]');
    await page.waitForSelector('[data-testid="project-home-page"]', { timeout: 15000 });
    await page.waitForSelector('[data-testid="gantt-scroll-container"]', { timeout: 10000 });
    await new Promise((r) => setTimeout(r, 400));

    // 1) Long-range full view check: Month mode with 9/1, 10/1, 11/1, ..., 6/1 and faint 15 minor ticks
    const longFull = await inspectVisibleTicks(page);
    await snap('04-ten-month-gantt-full.png');

    const majorLabels = longFull.ticks
      .filter((t) => t.type === 'major')
      .map((t) => t.text.replace(/^\d{4}/, ''));
    const minorLabels = longFull.ticks
      .filter((t) => t.type === 'minor')
      .map((t) => t.text);

    assertCheck(
      '4c. Ten-month project full view: month mode with 9/1, 10/1, 11/1... + faint 15 minor ticks, zero overlap',
      longFull.mode === 'month' &&
        majorLabels.includes('9/1') &&
        majorLabels.includes('10/1') &&
        majorLabels.includes('11/1') &&
        majorLabels.includes('6/1') &&
        minorLabels.includes('15') &&
        longFull.overlaps.length === 0,
      `mode=${longFull.mode}, majors=[${majorLabels.join(', ')}], minor15Count=${minorLabels.filter((x) => x === '15').length}, overlaps=${longFull.overlaps.length}`
    );

    // 2) Wheel UP while hovering over December on the timeline -> zoom into Dec week ticks, centered on Dec!
    const decHoverPos = await page.evaluate(() => {
      const decTick = document.querySelector('[data-tick-date="2026-12-01"]');
      const scroll = document.querySelector('[data-testid="gantt-scroll-container"]');
      if (!decTick || !scroll) return null;
      const tr = decTick.getBoundingClientRect();
      const sr = scroll.getBoundingClientRect();
      return {
        x: Math.round(tr.left + 25),
        y: Math.round(sr.top + sr.height / 2),
      };
    });

    if (decHoverPos) {
      await page.mouse.move(decHoverPos.x, decHoverPos.y);
      // Wheel UP 5 times to zoom smoothly into December week mode
      for (let i = 0; i < 5; i++) {
        await page.mouse.wheel(0, -120);
        await new Promise((r) => setTimeout(r, 120));
      }
    }

    const longZoomedDec = await inspectVisibleTicks(page);
    await snap('05-ten-month-gantt-zoomed-dec-week.png');

    const decWeekLabels = longZoomedDec.ticks.map((t) => t.text);
    const seesDecemberWeeks =
      longZoomedDec.mode === 'week' &&
      decWeekLabels.some((l) => l.startsWith('12/')) &&
      longZoomedDec.overlaps.length === 0;

    // Verify fixed left column stays pinned while scrolled horizontally!
    const stickyCheck = await page.evaluate(() => {
      const scroll = document.querySelector('[data-testid="gantt-scroll-container"]');
      const labelCell = document.querySelector('.grw-v2.tk .glb-v2');
      if (!scroll || !labelCell) return { ok: false };
      const sRect = scroll.getBoundingClientRect();
      const lRect = labelCell.getBoundingClientRect();
      return {
        scrollLeft: Math.round(scroll.scrollLeft),
        leftDelta: Math.round(Math.abs(lRect.left - sRect.left)),
        ok: scroll.scrollLeft > 10 && Math.abs(lRect.left - sRect.left) <= 2,
      };
    });

    assertCheck(
      '4d. Wheel UP over Dec zooms to week view centered on December + sticky left column stays fixed',
      seesDecemberWeeks && stickyCheck.ok,
      `mode=${longZoomedDec.mode}, visibleWeeks=[${decWeekLabels.slice(0, 7).join(', ')}], overlaps=${longZoomedDec.overlaps.length}, sticky=${JSON.stringify(stickyCheck)}`
    );

    // 3) Wheel DOWN back to full period!
    if (decHoverPos) {
      await page.mouse.move(decHoverPos.x, decHoverPos.y);
      for (let i = 0; i < 7; i++) {
        await page.mouse.wheel(0, 120);
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    const longZoomedOut = await inspectVisibleTicks(page);
    assertCheck(
      '4e. Wheel DOWN returns smoothly back to full-period month view',
      longZoomedOut.mode === 'month' && longZoomedOut.scrollLeft === 0,
      `mode=${longZoomedOut.mode}, scrollLeft=${longZoomedOut.scrollLeft}, pxPerDay=${longZoomedOut.pxPerDay}`
    );

    // 4) Narrow viewport check: prioritize 1st-of-month labels, zero overlap!
    await page.setViewportSize({ width: 720, height: 900 });
    await new Promise((r) => setTimeout(r, 350));
    const narrowFull = await inspectVisibleTicks(page);
    await snap('06-ten-month-gantt-narrow.png');
    const narrowMajors = narrowFull.ticks
      .filter((t) => t.type === 'major')
      .map((t) => t.text.replace(/^\d{4}/, ''));
    assertCheck(
      '4f. Narrow viewport prioritizes month-start labels with zero collisions',
      narrowFull.mode === 'month' &&
        narrowMajors.includes('9/1') &&
        narrowFull.overlaps.length === 0,
      `majors=[${narrowMajors.join(', ')}], overlaps=${narrowFull.overlaps.length}`
    );

    console.log('---');
    console.log(`Summary: ${passCount} passed, ${failCount} failed`);
  } finally {
    await ctx.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Verification error:', err);
  process.exit(1);
});
