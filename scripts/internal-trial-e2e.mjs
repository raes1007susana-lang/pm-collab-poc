/**
 * Internal Trial End-to-End Verification (Two Independent Real Chrome Contexts)
 *
 * Tests the exact internal trial workflow requested by PM against the live deployment:
 * 1. Browser #1 (PM): logs in -> creates project -> adds 組員 A -> creates task assigned to
 *    組員 A with due_date (2026-12-20) & initial subtask -> generates 組員 A exclusive link.
 * 2. Browser #2 (組員 A, fresh incognito, zero login): clicks #token link -> hash stripped ->
 *    sees assigned task ("指派給我"), assignee, due_date -> updates progress_status ("進行中"),
 *    progress_note, and checks subtask.
 * 3. Concurrent edit: 組員 A updates progress_note AT THE SAME TIME PM changes due_date (2026-12-28).
 * 4. Reload BOTH browsers -> confirms BOTH due_date (2026-12-28) AND progress (進行中 + note +
 *    checked subtask) are persisted in Supabase and visible on both sides.
 * 5. Security & Revocation UI check: 組員 A attempting to PATCH due_date or assignee via API is
 *    rejected (403); PM revoking 組員 A link causes open Browser #2 UI to show Access Denied (401).
 *
 * Usage:
 *   node scripts/internal-trial-e2e.mjs <baseUrl>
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
  throw new Error('No Chromium-based browser (Chrome/Edge) found');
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
      user_metadata: { full_name: '內部試用 PM', poc_fictional_test_user: true },
    });
    if (error) throw new Error(`updateUserById failed: ${error.message}`);
    return existing.id;
  }
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: '內部試用 PM', poc_fictional_test_user: true },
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
    // Step 1: PM logs in, creates project, adds 組員 A, assigns a new task with assignee + due_date
    await pmPage.goto(baseUrl, { waitUntil: 'networkidle' });
    await pmPage.fill('input[type="email"]', pmEmail);
    await pmPage.fill('input[type="password"]', pmPassword);
    await pmPage.click('button[type="submit"]');
    await pmPage.waitForSelector('text=已登入 PM', { timeout: 15000 });

    const tag = new Date().toISOString().slice(11, 19);
    const projectName = `內部試用派工測試 (${tag})`;

    await pmPage.fill('input[placeholder*="輸入專案名稱"]', projectName);
    await pmPage.click('button:has-text("建立專案")');
    await pmPage.waitForSelector(`text=${projectName}`, { timeout: 15000 });

    await pmPage
      .locator('div.row', { hasText: projectName })
      .locator('a', { hasText: '進入派工與任務板' })
      .first()
      .click();
    await pmPage.waitForURL(/\/project\/[0-9a-f-]+$/i, { timeout: 15000 });
    const projectId = pmPage.url().split('/project/')[1];
    await pmPage.waitForSelector('[data-testid="pm-create-task-card"]', { timeout: 15000 });

    // Add 組員 A & generate exclusive link
    await pmPage.fill('[data-testid="new-member-input"]', '組員 A');
    await pmPage.click('[data-testid="add-member-btn"]');
    await pmPage.waitForSelector('[data-testid="generate-invite-組員 A"]', { timeout: 15000 });

    await pmPage.click('[data-testid="generate-invite-組員 A"]');
    await pmPage.waitForSelector('[data-testid="invite-url-組員 A"]', { timeout: 15000 });
    const inviteUrlA =
      (await pmPage.textContent('[data-testid="invite-url-組員 A"]'))?.trim() || '';

    const revokeBtnA = pmPage
      .locator('[data-testid="pm-members-card"] div.row', { hasText: '組員 A' })
      .locator('button[data-testid^="revoke-invite-"]')
      .first();
    const revokeTestIdA = await revokeBtnA.getAttribute('data-testid');

    // PM creates work-assignment task assigned to 組員 A with due_date=2026-12-20
    const assignedTaskTitle = `整理訪談紀錄與分工 (${tag})`;
    const initialDueDate = '2026-12-20';
    const initialSubtask = `完成初版重點摘要 (${tag})`;

    await pmPage.fill('[data-testid="new-task-title"]', assignedTaskTitle);
    const optionValue = await pmPage
      .locator('[data-testid="new-task-assignee"] option', { hasText: '組員 A' })
      .first()
      .getAttribute('value');
    await pmPage.selectOption('[data-testid="new-task-assignee"]', optionValue || '');
    await pmPage.fill('[data-testid="new-task-duedate"]', initialDueDate);
    await pmPage.fill('[data-testid="new-task-subtask"]', initialSubtask);
    await pmPage.click('[data-testid="create-task-btn"]');

    const pmTaskCard = pmPage.locator('.task-card', { hasText: assignedTaskTitle }).first();
    await pmTaskCard.waitFor({ timeout: 15000 });
    const taskCardTestId = (await pmTaskCard.getAttribute('data-testid')) || '';
    const taskId = taskCardTestId.replace('task-card-', '');

    const pmAssigneeText = (await pmTaskCard.locator('[data-testid="task-assignee-display"]').textContent()) || '';
    const pmDueText = (await pmTaskCard.locator('[data-testid="task-duedate-committed"]').textContent()) || '';

    assertCheck(
      'Step 1 (PM): Create task with assignee (組員 A) & due date (2026-12-20)',
      Boolean(taskId) &&
        pmAssigneeText.includes('組員 A') &&
        pmDueText.includes(initialDueDate) &&
        inviteUrlA.includes('/invite#'),
      `projectId=${projectId}, taskId=${taskId}, assignee="${pmAssigneeText.trim()}", due="${pmDueText.trim()}"`
    );

    // Step 2: Browser #2 (組員 A) opens exclusive link -> sees assignment -> updates progress
    await memberPage.goto(inviteUrlA, { waitUntil: 'domcontentloaded' });
    await memberPage.waitForURL(new RegExp(`/project/${projectId}$`), { timeout: 15000 });
    await memberPage.waitForSelector('[data-testid="actor-badge"]', { timeout: 15000 });

    const memberBadge = (await memberPage.textContent('[data-testid="actor-badge"]'))?.trim() || '';
    const memberUrlClean = !memberPage.url().includes('#');
    const pmFormHidden = (await memberPage.locator('[data-testid="pm-create-task-card"]').count()) === 0;

    // Filter to "指派給我" and locate assigned task
    await memberPage.click('[data-testid="filter-my-tasks"]');
    const memberTaskCard = memberPage
      .locator(`[data-testid="task-card-${taskId}"]`)
      .first();
    await memberTaskCard.waitFor({ timeout: 10000 });
    const hasAssignedToMeBadge =
      (await memberTaskCard.locator('[data-testid="assigned-to-me-badge"]').count()) === 1;
    const memberSeesDue =
      ((await memberTaskCard.locator('[data-testid="task-duedate-committed"]').textContent()) || '').includes(
        initialDueDate
      );

    assertCheck(
      'Step 2A (Member): Opens #token link without login, hash stripped, sees assigned task & deadline',
      memberBadge.includes('組員 A') &&
        memberUrlClean &&
        pmFormHidden &&
        hasAssignedToMeBadge &&
        memberSeesDue,
      `badge="${memberBadge}", hashStripped=${memberUrlClean}, pmFormHidden=${pmFormHidden}, assignedToMe=${hasAssignedToMeBadge}, seesDue=${memberSeesDue}`
    );

    // Member updates progress_status -> in_progress, checks subtask, and writes initial progress_note
    await memberTaskCard.locator('[data-testid="task-progress-select"]').selectOption('in_progress');
    await waitForCondition(async () => {
      const b = await memberTaskCard.locator('[data-testid="task-progress-badge"]').textContent();
      return Boolean(b?.includes('進行中'));
    }, 10000);

    const memberSubCheckbox = memberTaskCard.locator('input[type="checkbox"]').first();
    await memberSubCheckbox.click();
    await waitForCondition(async () => await memberSubCheckbox.isChecked(), 10000);

    const noteStep1 = `初版進度回報：已整理一半 (${tag})`;
    await memberTaskCard.locator('[data-testid="task-progress-note-input"]').fill(noteStep1);
    await memberTaskCard.locator('[data-testid="task-progress-note-save"]').click();
    await waitForCondition(async () => {
      const n = await memberTaskCard.locator('[data-testid="task-progress-note-committed"]').textContent();
      return Boolean(n?.includes(noteStep1));
    }, 10000);

    // Wait for PM browser to auto-sync member's progress (measure sync)
    const tSyncStart = Date.now();
    const pmSawMemberProgress = await waitForCondition(async () => {
      const statusTxt = await pmTaskCard.locator('[data-testid="task-progress-badge"]').textContent();
      const noteTxt = await pmTaskCard.locator('[data-testid="task-progress-note-committed"]').textContent();
      const subChecked = await pmTaskCard.locator('input[type="checkbox"]').first().isChecked();
      return Boolean(statusTxt?.includes('進行中')) && Boolean(noteTxt?.includes(noteStep1)) && subChecked;
    }, 12000);
    const syncLatencyMs = Date.now() - tSyncStart;

    assertCheck(
      'Step 2B (Member -> PM auto-sync): Member progress status, note & subtask synced to PM browser',
      pmSawMemberProgress,
      `synced=${pmSawMemberProgress} (${syncLatencyMs}ms)`
    );

    // Step 3: Concurrent update — Member updates progress_note AT THE SAME TIME PM changes due_date!
    const updatedDueDate = '2026-12-28';
    const updatedNote = `並發進度更新 v2：已完成 85%，待確認 (${tag})`;

    await pmTaskCard.locator('[data-testid="task-duedate-input"]').fill(updatedDueDate);
    await memberTaskCard.locator('[data-testid="task-progress-note-input"]').fill(updatedNote);

    await Promise.all([
      pmTaskCard.locator('[data-testid="task-duedate-save"]').click(),
      memberTaskCard.locator('[data-testid="task-progress-note-save"]').click(),
    ]);

    const bothConvergedBeforeReload = await waitForCondition(async () => {
      const pmD = (await pmTaskCard.locator('[data-testid="task-duedate-committed"]').textContent()) || '';
      const pmN = (await pmTaskCard.locator('[data-testid="task-progress-note-committed"]').textContent()) || '';
      const memD = (await memberTaskCard.locator('[data-testid="task-duedate-committed"]').textContent()) || '';
      const memN = (await memberTaskCard.locator('[data-testid="task-progress-note-committed"]').textContent()) || '';
      return (
        pmD.includes(updatedDueDate) &&
        pmN.includes(updatedNote) &&
        memD.includes(updatedDueDate) &&
        memN.includes(updatedNote)
      );
    }, 12000);

    assertCheck(
      'Step 3 (Concurrent PM due_date + Member progress_note): Both saved and converged without overwrite',
      bothConvergedBeforeReload,
      `dueDate=${updatedDueDate}, noteSaved=${bothConvergedBeforeReload}`
    );

    // Step 4: Reload BOTH independent browsers and verify both due_date AND progress persisted!
    await Promise.all([
      pmPage.reload({ waitUntil: 'networkidle' }),
      memberPage.reload({ waitUntil: 'networkidle' }),
    ]);

    const pmCardAfter = pmPage.locator(`[data-testid="task-card-${taskId}"]`).first();
    const memCardAfter = memberPage.locator(`[data-testid="task-card-${taskId}"]`).first();
    await pmCardAfter.waitFor({ timeout: 15000 });
    await memCardAfter.waitFor({ timeout: 15000 });

    const pmDueAfter = (await pmCardAfter.locator('[data-testid="task-duedate-committed"]').textContent()) || '';
    const pmStatusAfter = (await pmCardAfter.locator('[data-testid="task-progress-badge"]').textContent()) || '';
    const pmNoteAfter = (await pmCardAfter.locator('[data-testid="task-progress-note-committed"]').textContent()) || '';
    const pmSubAfter = await pmCardAfter.locator('input[type="checkbox"]').first().isChecked();

    const memDueAfter = (await memCardAfter.locator('[data-testid="task-duedate-committed"]').textContent()) || '';
    const memStatusAfter = (await memCardAfter.locator('[data-testid="task-progress-badge"]').textContent()) || '';
    const memNoteAfter = (await memCardAfter.locator('[data-testid="task-progress-note-committed"]').textContent()) || '';
    const memSubAfter = await memCardAfter.locator('input[type="checkbox"]').first().isChecked();

    const reloadBothPreserved =
      pmDueAfter.includes(updatedDueDate) &&
      pmStatusAfter.includes('進行中') &&
      pmNoteAfter.includes(updatedNote) &&
      pmSubAfter === true &&
      memDueAfter.includes(updatedDueDate) &&
      memStatusAfter.includes('進行中') &&
      memNoteAfter.includes(updatedNote) &&
      memSubAfter === true;

    assertCheck(
      'Step 4 (Reload both browsers): Both PM and Member retain new due_date AND progress/subtask',
      reloadBothPreserved,
      `PM(due=${updatedDueDate}:${pmDueAfter.includes(updatedDueDate)}, status=${pmStatusAfter.trim()}, sub=${pmSubAfter}); Member(due=${updatedDueDate}:${memDueAfter.includes(updatedDueDate)}, status=${memStatusAfter.trim()}, sub=${memSubAfter})`
    );

    // Step 5: Role boundary & Revocation UI check
    const memberForbiddenDueStatus = await memberPage.evaluate(
      async ({ pid, tid }) => {
        const res = await fetch(`/api/projects/${pid}/tasks/${tid}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            field: 'due_date',
            expectedVersion: 2,
            value: '2029-01-01',
          }),
        });
        return res.status;
      },
      { pid: projectId, tid: taskId }
    );

    assertCheck(
      'Step 5A (Security): Member direct API call to modify due_date rejected with 403',
      memberForbiddenDueStatus === 403,
      `HTTP ${memberForbiddenDueStatus}`
    );

    // PM revokes 組員 A -> already-open Member browser transitions UI to Access Denied (401)
    await pmPage.click(`[data-testid="${revokeTestIdA}"]`);
    await pmPage.waitForSelector('[data-testid="save-state"]:has-text("已儲存")', {
      timeout: 15000,
    });

    const tRevoke = Date.now();
    let deniedShown = false;
    try {
      await memberPage.waitForSelector('[data-testid="access-denied-panel"]', {
        timeout: 10000,
      });
      deniedShown = true;
    } catch {
      deniedShown = false;
    }
    const revokeUiMs = Date.now() - tRevoke;

    assertCheck(
      'Step 5B (Revocation UI): Already-open Member browser automatically shows Access Denied after PM revoke',
      deniedShown,
      `deniedShown=${deniedShown} (${revokeUiMs}ms)`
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
  console.error('Internal trial E2E error:', err);
  process.exit(1);
});
