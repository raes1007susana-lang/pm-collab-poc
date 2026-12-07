/**
 * Stage D Real Multi-Browser Verification Suite (Playwright + Chrome/Edge)
 *
 * Uses independent real Chromium incognito browser contexts against the live deployment
 * (or localhost) to verify:
 * - P05 (UI): Member clicks Fragment #token URL -> URL hash stripped -> lands directly on project
 * - P06 (UI): Auto-sync both directions (A->B and B->A) with measured latency in ms
 * - P07 (UI): Concurrent edits to different fields (title vs due_date; due_date vs subtask)
 * - P08 (UI): Same-baseline conflict on due_date -> tests BOTH "Keep Current" and "Re-confirm" paths
 * - P09 (UI): Real network disconnect AND lost-response retry for adding subtask -> zero duplicates
 * - P12 (UI): PM draft does not touch official task; after member daily edits, PM publish preserves
 *             member's title & subtask updates while atomically updating due_date
 * - P10 (UI): Reload + fresh independent browser context reads identical persisted Supabase state
 * - P11 (UI): PM revokes Member A -> Member A's already-open browser UI automatically shows
 *             access-denied banner without reload; Member B continues working normally
 *
 * Usage:
 *   node scripts/stage-d-browser-verify.mjs <baseUrl>
 *   node scripts/stage-d-browser-verify.mjs <baseUrl> --redeploy-check <projectId> <expectedTitle> <expectedDueDate> <expectedSubtaskTitle>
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
  throw new Error('No Chromium-based browser (Chrome/Edge) found on system');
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
      user_metadata: { full_name: 'POC PM Owner', poc_fictional_test_user: true },
    });
    if (error) throw new Error(`updateUserById failed: ${error.message}`);
    return existing.id;
  }
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: 'POC PM Owner', poc_fictional_test_user: true },
  });
  if (error || !data.user) {
    throw new Error(`createUser failed: ${error?.message ?? 'unknown'}`);
  }
  return data.user.id;
}

async function waitForCondition(fn, timeoutMs = 10000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

async function loginPmInPage(page, baseUrl, email, password) {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForSelector('text=已登入 Supabase Auth', { timeout: 15000 });
}

async function runRedeployCheck(browser, baseUrl, pmEmail, pmPassword, args) {
  const [projectId, expectedTitle, expectedDueDate, expectedSubtaskTitle] = args;
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await loginPmInPage(page, baseUrl, pmEmail, pmPassword);
    await page.goto(`${baseUrl}/project/${projectId}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="task-title-committed"]', { timeout: 15000 });

    const titleText = await page.textContent('[data-testid="task-title-committed"]');
    const dueText = await page.textContent('[data-testid="task-duedate-committed"]');
    const subtaskTexts = await page.locator('[data-testid="subtask-title"]').allTextContents();

    const titleOk = Boolean(titleText && titleText.includes(expectedTitle));
    const dueOk = Boolean(dueText && dueText.includes(expectedDueDate));
    const subOk = subtaskTexts.some((t) => t.includes(expectedSubtaskTitle));

    assertCheck(
      'P10 (post-redeploy): Persisted data survives Vercel redeploy',
      titleOk && dueOk && subOk,
      `projectId=${projectId}, titleMatch=${titleOk} ("${titleText?.trim()}"), dueMatch=${dueOk} ("${dueText?.trim()}"), subtaskMatch=${subOk}`
    );
  } finally {
    await ctx.close();
  }
}

async function main() {
  const fileEnv = loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  const getVar = (k) => (process.env[k] || fileEnv[k] || '').trim();

  const argv = process.argv.slice(2);
  const baseUrl = (argv[0] || getVar('APP_BASE_URL') || 'http://127.0.0.1:3000').replace(
    /\/+$/,
    ''
  );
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

  try {
    const redeployIdx = argv.indexOf('--redeploy-check');
    if (redeployIdx !== -1) {
      await runRedeployCheck(
        browser,
        baseUrl,
        pmEmail,
        pmPassword,
        argv.slice(redeployIdx + 1)
      );
      console.log('---');
      console.log(`Summary: ${passCount} passed, ${failCount} failed`);
      return;
    }

    // 3 completely independent incognito browser contexts: PM, Member A, Member B
    const pmCtx = await browser.newContext();
    const memACtx = await browser.newContext();
    const memBCtx = await browser.newContext();

    const pmPage = await pmCtx.newPage();
    const pageA = await memACtx.newPage();
    const pageB = await memBCtx.newPage();

    try {
      // 1. PM logs in and creates a fresh test project via UI
      await loginPmInPage(pmPage, baseUrl, pmEmail, pmPassword);
      const tag = new Date().toISOString().slice(11, 19);
      const projectName = `階段 D 雙瀏覽器實測 (${tag})`;

      await pmPage.fill('input[placeholder="專案名稱"]', projectName);
      await pmPage.fill('input[placeholder="初始任務名稱"]', `初始任務 (${tag})`);
      await pmPage.fill('input[type="date"]', '2026-12-31');
      await pmPage.fill('input[placeholder="初始子任務名稱"]', `初始子任務 (${tag})`);
      await pmPage.click('button:has-text("建立測試專案")');
      await pmPage.waitForSelector(`text=${projectName}`, { timeout: 15000 });

      const projectLink = pmPage
        .locator('div.row', { hasText: projectName })
        .locator('a', { hasText: '進入專案管理' })
        .first();
      await projectLink.click();
      await pmPage.waitForURL(/\/project\/[0-9a-f-]+$/i, { timeout: 15000 });
      const projectId = pmPage.url().split('/project/')[1];
      await pmPage.waitForSelector('[data-testid="actor-badge"]', { timeout: 15000 });

      // Add Member A & Member B and generate invite links via UI
      await pmPage.fill('[data-testid="new-member-input"]', '成員 A');
      await pmPage.click('[data-testid="add-member-btn"]');
      await pmPage.waitForSelector('[data-testid="generate-invite-成員 A"]', {
        timeout: 15000,
      });

      await pmPage.fill('[data-testid="new-member-input"]', '成員 B');
      await pmPage.click('[data-testid="add-member-btn"]');
      await pmPage.waitForSelector('[data-testid="generate-invite-成員 B"]', {
        timeout: 15000,
      });

      await pmPage.click('[data-testid="generate-invite-成員 A"]');
      await pmPage.waitForSelector('[data-testid="invite-url-成員 A"]', {
        timeout: 15000,
      });
      const inviteUrlA = (
        await pmPage.textContent('[data-testid="invite-url-成員 A"]')
      )?.trim() || '';

      await pmPage.click('[data-testid="generate-invite-成員 B"]');
      await pmPage.waitForSelector('[data-testid="invite-url-成員 B"]', {
        timeout: 15000,
      });
      const inviteUrlB = (
        await pmPage.textContent('[data-testid="invite-url-成員 B"]')
      )?.trim() || '';

      // Extract Member A's invitationId for P11 later
      const invCardA = pmPage
        .locator('div.row', { hasText: '成員 A' })
        .locator('button[data-testid^="revoke-invite-"]')
        .first();
      const revokeTestIdA = await invCardA.getAttribute('data-testid');

      // 2. P05 (UI): Member A & Member B click Fragment #token links in independent incognito browsers
      await pageA.goto(inviteUrlA, { waitUntil: 'domcontentloaded' });
      await pageA.waitForURL(new RegExp(`/project/${projectId}$`), { timeout: 15000 });
      await pageA.waitForSelector('[data-testid="actor-badge"]', { timeout: 15000 });
      const badgeA = (await pageA.textContent('[data-testid="actor-badge"]'))?.trim() || '';
      const urlA = pageA.url();
      const pmPanelVisibleInA = await pageA.locator('[data-testid="pm-draft-panel"]').count();

      await pageB.goto(inviteUrlB, { waitUntil: 'domcontentloaded' });
      await pageB.waitForURL(new RegExp(`/project/${projectId}$`), { timeout: 15000 });
      await pageB.waitForSelector('[data-testid="actor-badge"]', { timeout: 15000 });
      const badgeB = (await pageB.textContent('[data-testid="actor-badge"]'))?.trim() || '';
      const urlB = pageB.url();

      assertCheck(
        'P05 (UI): Member A & B click #token links -> hash stripped -> direct entry with correct identities',
        badgeA.includes('成員 A') &&
          badgeB.includes('成員 B') &&
          !urlA.includes('#') &&
          !urlB.includes('#') &&
          pmPanelVisibleInA === 0,
        `badgeA="${badgeA}", badgeB="${badgeB}", hashStripped=${!urlA.includes('#') && !urlB.includes('#')}, pmPanelHidden=${pmPanelVisibleInA === 0}`
      );

      // 3. P06 (UI): Auto-sync both directions with measured latency (no manual refresh)
      const subCheckboxA = pageA.locator('input[type="checkbox"]').first();
      const subCheckboxB = pageB.locator('input[type="checkbox"]').first();

      // A checks -> measure when B sees checked
      await subCheckboxA.click();
      await pageA.waitForSelector('[data-testid="save-state"]:has-text("已儲存")', {
        timeout: 15000,
      });
      const tStartAB = Date.now();
      const syncedAB = await waitForCondition(
        async () => await subCheckboxB.isChecked(),
        10000
      );
      const latencyAB = Date.now() - tStartAB;

      // B unchecks -> measure when A sees unchecked
      await subCheckboxB.click();
      await pageB.waitForSelector('[data-testid="save-state"]:has-text("已儲存")', {
        timeout: 15000,
      });
      const tStartBA = Date.now();
      const syncedBA = await waitForCondition(
        async () => !(await subCheckboxA.isChecked()),
        10000
      );
      const latencyBA = Date.now() - tStartBA;

      assertCheck(
        'P06 (UI): Auto-sync A->B and B->A without manual refresh',
        syncedAB && syncedBA,
        `A->B synced=${syncedAB} (${latencyAB}ms after save), B->A synced=${syncedBA} (${latencyBA}ms after save)`
      );

      // 4. P07 (UI): Concurrent different fields (Part 1: title vs due_date; Part 2: due_date vs subtask)
      const p07Title = `P07 成員A並發改名 (${tag})`;
      const p07Due1 = '2027-02-14';

      await pageA.fill('[data-testid="task-title-input"]', p07Title);
      await pageB.fill('[data-testid="task-duedate-input"]', p07Due1);

      await Promise.all([
        pageA.click('[data-testid="task-title-save"]'),
        pageB.click('[data-testid="task-duedate-save"]'),
      ]);

      const convergedP07Part1 = await waitForCondition(async () => {
        const tA = await pageA.textContent('[data-testid="task-title-committed"]');
        const dA = await pageA.textContent('[data-testid="task-duedate-committed"]');
        const tB = await pageB.textContent('[data-testid="task-title-committed"]');
        const dB = await pageB.textContent('[data-testid="task-duedate-committed"]');
        return (
          Boolean(tA?.includes(p07Title)) &&
          Boolean(dA?.includes(p07Due1)) &&
          Boolean(tB?.includes(p07Title)) &&
          Boolean(dB?.includes(p07Due1))
        );
      }, 12000);

      // Part 2: Member A edits due_date while Member B toggles subtask checkbox simultaneously
      const p07Due2 = '2027-03-01';
      await pageA.fill('[data-testid="task-duedate-input"]', p07Due2);
      await Promise.all([
        pageA.click('[data-testid="task-duedate-save"]'),
        subCheckboxB.click(),
      ]);

      const convergedP07Part2 = await waitForCondition(async () => {
        const dA = await pageA.textContent('[data-testid="task-duedate-committed"]');
        const dB = await pageB.textContent('[data-testid="task-duedate-committed"]');
        const cA = await subCheckboxA.isChecked();
        const cB = await subCheckboxB.isChecked();
        return (
          Boolean(dA?.includes(p07Due2)) &&
          Boolean(dB?.includes(p07Due2)) &&
          cA === true &&
          cB === true
        );
      }, 12000);

      assertCheck(
        'P07 (UI): Concurrent edits to different fields preserved without overwrite',
        convergedP07Part1 && convergedP07Part2,
        `title+dueDate=${convergedP07Part1}, dueDate+subtask=${convergedP07Part2}`
      );

      // 5. P08 (UI): Same-baseline conflict on due_date (both Keep Current AND Re-confirm paths)
      // Ensure both pages are synced at due_date=2027-03-01 (v3)
      await waitForCondition(async () => {
        const bA = await pageA.textContent('[data-testid="task-duedate-save"]');
        const bB = await pageB.textContent('[data-testid="task-duedate-save"]');
        return Boolean(bA?.includes('v3')) && Boolean(bB?.includes('v3'));
      }, 8000);

      // Path 1: Both edit from baseline v3 -> A saves first (2027-04-10, v4) -> B submits -> conflict -> Keep Current
      await pageA.fill('[data-testid="task-duedate-input"]', '2027-04-10');
      await pageB.fill('[data-testid="task-duedate-input"]', '2027-05-20');
      await pageA.click('[data-testid="task-duedate-save"]');
      await waitForCondition(async () => {
        const dA = await pageA.textContent('[data-testid="task-duedate-committed"]');
        return Boolean(dA?.includes('2027-04-10') && dA?.includes('v4'));
      }, 10000);

      await pageB.click('[data-testid="task-duedate-save"]');
      await pageB.waitForSelector('[data-testid="conflict-panel"]', { timeout: 10000 });
      const latestVal1 = (await pageB.textContent('[data-testid="conflict-latest-value"]'))?.trim();
      const pendingVal1 = (await pageB.textContent('[data-testid="conflict-pending-value"]'))?.trim();
      const inputKept1 = await pageB.inputValue('[data-testid="task-duedate-input"]');

      await pageB.click('[data-testid="conflict-keep-current"]');
      await pageB.waitForSelector('[data-testid="conflict-panel"]', {
        state: 'detached',
        timeout: 10000,
      });
      const afterKeepVal = await pageB.inputValue('[data-testid="task-duedate-input"]');

      const p08Path1Ok =
        latestVal1 === '2027-04-10' &&
        pendingVal1 === '2027-05-20' &&
        inputKept1 === '2027-05-20' &&
        afterKeepVal === '2027-04-10';

      // Path 2: Both edit from baseline v4 -> A saves first (2027-06-01, v5) -> B submits -> conflict -> Re-confirm (2027-07-15, v6)
      await waitForCondition(async () => {
        const bA = await pageA.textContent('[data-testid="task-duedate-save"]');
        const bB = await pageB.textContent('[data-testid="task-duedate-save"]');
        return Boolean(bA?.includes('v4')) && Boolean(bB?.includes('v4'));
      }, 8000);

      await pageA.fill('[data-testid="task-duedate-input"]', '2027-06-01');
      await pageB.fill('[data-testid="task-duedate-input"]', '2027-07-15');
      await pageA.click('[data-testid="task-duedate-save"]');
      await waitForCondition(async () => {
        const dA = await pageA.textContent('[data-testid="task-duedate-committed"]');
        return Boolean(dA?.includes('2027-06-01') && dA?.includes('v5'));
      }, 10000);

      await pageB.click('[data-testid="task-duedate-save"]');
      await pageB.waitForSelector('[data-testid="conflict-panel"]', { timeout: 10000 });
      const latestVal2 = (await pageB.textContent('[data-testid="conflict-latest-value"]'))?.trim();
      const pendingVal2 = (await pageB.textContent('[data-testid="conflict-pending-value"]'))?.trim();

      await pageB.click('[data-testid="conflict-reconfirm"]');
      await pageB.waitForSelector('[data-testid="conflict-panel"]', {
        state: 'detached',
        timeout: 10000,
      });
      const convergedP08Path2 = await waitForCondition(async () => {
        const dA = await pageA.textContent('[data-testid="task-duedate-committed"]');
        const dB = await pageB.textContent('[data-testid="task-duedate-committed"]');
        return (
          Boolean(dA?.includes('2027-07-15') && dA?.includes('v6')) &&
          Boolean(dB?.includes('2027-07-15') && dB?.includes('v6'))
        );
      }, 12000);

      assertCheck(
        'P08 (UI): Same-field conflict shows latest & pending values; Keep Current and Re-confirm paths both pass',
        p08Path1Ok &&
          latestVal2 === '2027-06-01' &&
          pendingVal2 === '2027-07-15' &&
          convergedP08Path2,
        `path1KeepCurrent=${p08Path1Ok} (latest=${latestVal1}, pending=${pendingVal1}, afterKeep=${afterKeepVal}); path2Reconfirm=${convergedP08Path2} (latest=${latestVal2}, pending=${pendingVal2}, converged=2027-07-15 v6)`
      );

      // 6. P09 (UI): Network disconnect + Lost response after server commit -> input kept, no duplicate on retry
      const p09SubTitle = `P09 冪等子任務 (${tag})`;

      // 6A: Network disconnect (request never reaches server)
      await pageA.route('**/subtasks', async (route) => {
        if (route.request().method() === 'POST') {
          await route.abort('internetdisconnected');
        } else {
          await route.continue();
        }
      });

      await pageA.fill('[data-testid="new-subtask-input"]', p09SubTitle);
      await pageA.click('[data-testid="add-subtask-btn"]');
      await pageA.waitForSelector('[data-testid="save-state"]:has-text("儲存失敗")', {
        timeout: 10000,
      });
      const keptAfterDisconnect = await pageA.inputValue('[data-testid="new-subtask-input"]');
      const btnTextAfterDisconnect = (await pageA.textContent('[data-testid="add-subtask-btn"]'))?.trim();

      // 6B: Lost response AFTER server commits! (Real POST succeeds on server, then browser response aborted)
      await pageA.unroute('**/subtasks');
      let serverCommittedDuringLostResponse = false;
      await pageA.route('**/subtasks', async (route) => {
        if (route.request().method() === 'POST') {
          const response = await route.fetch();
          if (response.status() === 201) {
            serverCommittedDuringLostResponse = true;
          }
          await route.abort('connectionreset');
        } else {
          await route.continue();
        }
      });

      await pageA.click('[data-testid="add-subtask-btn"]');
      await pageA.waitForSelector('[data-testid="save-state"]:has-text("儲存失敗")', {
        timeout: 15000,
      });
      const keptAfterLostResp = await pageA.inputValue('[data-testid="new-subtask-input"]');

      // 6C: Network restored -> retry with the EXACT SAME clientRequestId -> idempotent replay, ZERO duplicates
      await pageA.unroute('**/subtasks');
      await pageA.click('[data-testid="add-subtask-btn"]');
      await pageA.waitForSelector('[data-testid="save-state"]:has-text("已儲存")', {
        timeout: 15000,
      });
      const feedbackP09 = (await pageA.textContent('[data-testid="feedback-message"]'))?.trim() || '';
      const inputClearedAfterRetry =
        (await pageA.inputValue('[data-testid="new-subtask-input"]')) === '';

      await waitForCondition(async () => {
        const listB = await pageB.locator('[data-testid="subtask-title"]').allTextContents();
        return listB.some((t) => t.includes(p09SubTitle));
      }, 10000);

      const countInA = (
        await pageA.locator('[data-testid="subtask-title"]').allTextContents()
      ).filter((t) => t.includes(p09SubTitle)).length;
      const countInB = (
        await pageB.locator('[data-testid="subtask-title"]').allTextContents()
      ).filter((t) => t.includes(p09SubTitle)).length;

      assertCheck(
        'P09 (UI): Disconnect & lost-response retry preserve input, never falsely show saved, zero duplicate subtasks',
        keptAfterDisconnect === p09SubTitle &&
          btnTextAfterDisconnect === '重試新增子任務' &&
          serverCommittedDuringLostResponse &&
          keptAfterLostResp === p09SubTitle &&
          inputClearedAfterRetry &&
          countInA === 1 &&
          countInB === 1,
        `disconnectKept=${keptAfterDisconnect === p09SubTitle}, serverCommittedOnLostResp=${serverCommittedDuringLostResponse}, lostRespKept=${keptAfterLostResp === p09SubTitle}, countInA=${countInA}, countInB=${countInB}, feedback="${feedbackP09}"`
      );

      // 7. P12 (UI): PM draft does NOT alter official due_date; member daily edits preserved on PM publish
      await pmPage.reload({ waitUntil: 'networkidle' });
      await pmPage.waitForSelector('[data-testid="draft-duedate-input"]', { timeout: 15000 });
      const p12DraftDate = '2027-09-30';
      await pmPage.fill('[data-testid="draft-duedate-input"]', p12DraftDate);
      await pmPage.fill('[data-testid="draft-note-input"]', 'P12 PM 正式規劃草稿');
      await pmPage.click('[data-testid="save-draft-btn"]');
      await pmPage.waitForSelector('[data-testid="publish-draft-btn"]', { timeout: 15000 });

      // Wait one poll cycle and verify official due_date is STILL 2027-07-15 for Member A & B
      await new Promise((r) => setTimeout(r, 3500));
      const dueBeforePublishA = (await pageA.textContent('[data-testid="task-duedate-committed"]')) || '';
      const dueBeforePublishB = (await pageB.textContent('[data-testid="task-duedate-committed"]')) || '';
      const draftIsolated =
        dueBeforePublishA.includes('2027-07-15') &&
        dueBeforePublishB.includes('2027-07-15') &&
        !dueBeforePublishA.includes(p12DraftDate);

      // Member A performs daily updates (rename task + add a new daily subtask) while draft is pending
      const p12MemberTitle = `P12 成員A日常改名 (${tag})`;
      const p12DailySubtask = `P12 成員A日常子任務 (${tag})`;
      await pageA.fill('[data-testid="task-title-input"]', p12MemberTitle);
      await pageA.click('[data-testid="task-title-save"]');
      await waitForCondition(async () => {
        const tA = await pageA.textContent('[data-testid="task-title-committed"]');
        return Boolean(tA?.includes(p12MemberTitle));
      }, 10000);

      await pageA.fill('[data-testid="new-subtask-input"]', p12DailySubtask);
      await pageA.click('[data-testid="add-subtask-btn"]');
      await waitForCondition(async () => {
        const listA = await pageA.locator('[data-testid="subtask-title"]').allTextContents();
        return listA.some((t) => t.includes(p12DailySubtask));
      }, 10000);

      // PM confirms publish of draft due_date (2027-09-30)
      await pmPage.click('[data-testid="publish-draft-btn"]');
      await pmPage.waitForSelector('[data-testid="publish-draft-btn"]', {
        state: 'detached',
        timeout: 15000,
      });

      // Verify official due_date updated to 2027-09-30 AND Member A's title + daily subtask are intact!
      const p12PublishPreserved = await waitForCondition(async () => {
        const dA = await pageA.textContent('[data-testid="task-duedate-committed"]');
        const tA = await pageA.textContent('[data-testid="task-title-committed"]');
        const sA = await pageA.locator('[data-testid="subtask-title"]').allTextContents();
        const dB = await pageB.textContent('[data-testid="task-duedate-committed"]');
        const tB = await pageB.textContent('[data-testid="task-title-committed"]');
        const sB = await pageB.locator('[data-testid="subtask-title"]').allTextContents();
        return (
          Boolean(dA?.includes(p12DraftDate)) &&
          Boolean(tA?.includes(p12MemberTitle)) &&
          sA.some((x) => x.includes(p12DailySubtask)) &&
          Boolean(dB?.includes(p12DraftDate)) &&
          Boolean(tB?.includes(p12MemberTitle)) &&
          sB.some((x) => x.includes(p12DailySubtask))
        );
      }, 12000);

      assertCheck(
        'P12 (UI): Draft does not alter official plan before confirm; publish updates due_date without overwriting member title or subtasks',
        draftIsolated && p12PublishPreserved,
        `draftIsolatedBeforePublish=${draftIsolated}, publishPreservedMemberUpdates=${p12PublishPreserved}`
      );

      // 8. P10 (UI): Reload + Fresh independent browser context reads exact persisted state
      await pageB.reload({ waitUntil: 'networkidle' });
      await pageB.waitForSelector('[data-testid="task-title-committed"]', { timeout: 15000 });
      const reloadTitleB = (await pageB.textContent('[data-testid="task-title-committed"]')) || '';
      const reloadDueB = (await pageB.textContent('[data-testid="task-duedate-committed"]')) || '';
      const reloadSubsB = await pageB.locator('[data-testid="subtask-title"]').allTextContents();

      const freshCtx = await browser.newContext();
      const freshPage = await freshCtx.newPage();
      let freshMatch = false;
      try {
        await freshPage.goto(inviteUrlB, { waitUntil: 'domcontentloaded' });
        await freshPage.waitForURL(new RegExp(`/project/${projectId}$`), { timeout: 15000 });
        await freshPage.waitForSelector('[data-testid="task-title-committed"]', { timeout: 15000 });
        const fTitle = (await freshPage.textContent('[data-testid="task-title-committed"]')) || '';
        const fDue = (await freshPage.textContent('[data-testid="task-duedate-committed"]')) || '';
        const fSubs = await freshPage.locator('[data-testid="subtask-title"]').allTextContents();
        freshMatch =
          fTitle.includes(p12MemberTitle) &&
          fDue.includes(p12DraftDate) &&
          fSubs.some((x) => x.includes(p09SubTitle)) &&
          fSubs.some((x) => x.includes(p12DailySubtask));
      } finally {
        await freshCtx.close();
      }

      const reloadMatch =
        reloadTitleB.includes(p12MemberTitle) &&
        reloadDueB.includes(p12DraftDate) &&
        reloadSubsB.some((x) => x.includes(p09SubTitle)) &&
        reloadSubsB.some((x) => x.includes(p12DailySubtask));

      assertCheck(
        'P10 (UI): Reload and fresh browser context read identical persisted Supabase data',
        reloadMatch && freshMatch,
        `reloadMatch=${reloadMatch}, freshBrowserMatch=${freshMatch}`
      );

      // 9. P11 (UI): PM revokes Member A -> Member A's ALREADY-OPEN browser UI transitions to Access Denied
      await pmPage.click(`[data-testid="${revokeTestIdA}"]`);
      await pmPage.waitForSelector('[data-testid="save-state"]:has-text("已儲存")', {
        timeout: 15000,
      });

      // Do NOT touch pageA; wait for its 3-second polling to receive 401 and switch UI!
      const tRevokeStart = Date.now();
      let pageAShowedDenied = false;
      try {
        await pageA.waitForSelector('[data-testid="access-denied-panel"]', {
          timeout: 10000,
        });
        pageAShowedDenied = true;
      } catch {
        pageAShowedDenied = false;
      }
      const revokeUiMs = Date.now() - tRevokeStart;
      const deniedHeading = pageAShowedDenied
        ? (await pageA.textContent('[data-testid="access-denied-panel"] h1'))?.trim()
        : 'not-shown';

      // Verify Member B's already-open browser STILL works normally
      await subCheckboxB.click();
      await pageB.waitForSelector('[data-testid="save-state"]:has-text("已儲存")', {
        timeout: 10000,
      });
      const bStillActive =
        (await pageB.locator('[data-testid="access-denied-panel"]').count()) === 0;

      assertCheck(
        'P11 (UI): Already-open Member A browser automatically shows access-denied banner after revoke; Member B unaffected',
        pageAShowedDenied && bStillActive,
        `pageAShowedDenied=${pageAShowedDenied} (${revokeUiMs}ms, heading="${deniedHeading}"), memberBStillWorking=${bStillActive}`
      );

      console.log('---');
      console.log(
        `P10_REDEPLOY_ARGS: ${projectId} "${p12MemberTitle}" "${p12DraftDate}" "${p12DailySubtask}"`
      );
      console.log(`Summary: ${passCount} passed, ${failCount} failed`);
    } finally {
      await pmCtx.close();
      await memACtx.close();
      await memBCtx.close();
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Stage D browser verification error:', err);
  process.exit(1);
});
