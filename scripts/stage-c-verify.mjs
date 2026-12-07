/**
 * Stage C Access Control & Revocation Verification Script
 * Covers: P03 (Email+Password PM vs non-owner), P04, P05, P11, P12 (access control),
 * plus optional verification that the deprecated Stage B test entry returns 404.
 *
 * Never prints any secret keys, passwords, or raw tokens.
 *
 * Usage:
 *   node scripts/stage-c-verify.mjs [baseUrl] [--expect-stage-b-removed]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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

class CookieJar {
  constructor() {
    this.cookies = new Map();
    this.lastSetCookies = [];
  }

  capture(response) {
    const setCookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [];
    this.lastSetCookies = setCookies;
    for (const raw of setCookies) {
      const firstPart = raw.split(';')[0];
      const eq = firstPart.indexOf('=');
      if (eq <= 0) continue;
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      if (!val || /max-age=0/i.test(raw)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  headerValue() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async fetch(url, init = {}) {
    const headers = new Headers(init.headers || {});
    const cookieHeader = this.headerValue();
    if (cookieHeader) {
      headers.set('cookie', cookieHeader);
    }
    const res = await fetch(url, { ...init, headers, redirect: 'manual' });
    this.capture(res);
    return res;
  }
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

async function ensureAuthTestUser(admin, email, password, displayName) {
  const { data: listed, error: listErr } = await admin.auth.admin.listUsers({
    page: 1,
    perPage: 200,
  });
  if (listErr) {
    throw new Error(`listUsers failed: ${listErr.message}`);
  }
  const existing = listed.users.find(
    (u) => u.email?.toLowerCase() === email.toLowerCase()
  );
  if (existing) {
    const { error: updErr } = await admin.auth.admin.updateUserById(
      existing.id,
      {
        password,
        email_confirm: true,
        user_metadata: { full_name: displayName, poc_fictional_test_user: true },
      }
    );
    if (updErr) throw new Error(`updateUserById failed: ${updErr.message}`);
    return existing.id;
  }

  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: displayName, poc_fictional_test_user: true },
  });
  if (createErr || !created.user) {
    throw new Error(`createUser failed: ${createErr?.message ?? 'unknown'}`);
  }
  return created.user.id;
}

async function main() {
  const fileEnv = loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  const getVar = (k) => (process.env[k] || fileEnv[k] || '').trim();

  const args = process.argv.slice(2);
  const expectStageBRemoved = args.includes('--expect-stage-b-removed');
  const urlArg = args.find((a) => !a.startsWith('--'));
  const baseUrl = (
    urlArg ||
    getVar('APP_BASE_URL') ||
    'http://127.0.0.1:3000'
  ).replace(/\/+$/, '');

  const supabaseUrl = getVar('NEXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '');
  const serviceRoleKey = getVar('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local');
    process.exit(1);
  }

  console.log(`Target Base URL: ${baseUrl}`);
  console.log(`Timestamp: ${new Date().toISOString()}`);
  console.log('---');

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Ephemeral test credentials (never logged)
  const pmEmail = 'poc-pm-owner@example.invalid';
  const nonOwnerEmail = 'poc-non-owner@example.invalid';
  const pmPassword = `Poc!${crypto.randomBytes(12).toString('hex')}`;
  const nonOwnerPassword = `Poc!${crypto.randomBytes(12).toString('hex')}`;

  await ensureAuthTestUser(admin, pmEmail, pmPassword, 'POC PM Owner');
  await ensureAuthTestUser(
    admin,
    nonOwnerEmail,
    nonOwnerPassword,
    'POC Non-Owner User'
  );

  const pmJar = new CookieJar();
  const nonOwnerJar = new CookieJar();
  const memberAJar = new CookieJar();
  const memberBJar = new CookieJar();
  const anonJar = new CookieJar();

  // Optional: Verify Stage B deprecated endpoints are removed (404)
  if (expectStageBRemoved) {
    const oldProjRes = await anonJar.fetch(`${baseUrl}/api/stage-b/projects`);
    const oldSessRes = await anonJar.fetch(`${baseUrl}/api/stage-b/session`);
    const healthRes = await anonJar.fetch(`${baseUrl}/api/health`);
    const healthJson = await healthRes.json().catch(() => ({}));
    assertCheck(
      'Stage B deprecation: /api/stage-b/projects returns 404',
      oldProjRes.status === 404,
      `HTTP ${oldProjRes.status}`
    );
    assertCheck(
      'Stage B deprecation: /api/stage-b/session returns 404',
      oldSessRes.status === 404,
      `HTTP ${oldSessRes.status}`
    );
    assertCheck(
      'Stage B deprecation: /api/health no longer reports stageBTestEntry',
      healthRes.status === 200 &&
        healthJson?.envConfigured?.stageBTestEntry === undefined,
      `HTTP ${healthRes.status}, envConfigured=${JSON.stringify(healthJson?.envConfigured)}`
    );
  }

  // P03 (Email+Password Supabase Auth): PM login & project creation
  const pmLoginRes = await pmJar.fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: pmEmail, password: pmPassword }),
  });
  const pmLoginJson = await pmLoginRes.json().catch(() => ({}));
  assertCheck(
    'P03-Email: PM Owner login via Supabase Auth',
    pmLoginRes.status === 200 && Boolean(pmLoginJson?.ok),
    `HTTP ${pmLoginRes.status}, userId=${pmLoginJson?.user?.id ?? 'none'}`
  );

  const tag = new Date().toISOString().slice(11, 19);
  const p1CreateRes = await pmJar.fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `主測試專案 (${tag})`,
      initialTaskTitle: `主任務 (${tag})`,
      initialDueDate: '2026-12-31',
      initialSubtaskTitle: `主子任務 (${tag})`,
    }),
  });
  const p1Json = await p1CreateRes.json().catch(() => ({}));
  const p1Id = p1Json?.project?.id;
  const p1TaskId = p1Json?.task?.id;
  const p1SubtaskId = p1Json?.subtask?.id;

  const p2CreateRes = await pmJar.fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `隔離測試專案 (${tag})`,
      initialTaskTitle: `隔離任務 (${tag})`,
      initialDueDate: '2026-12-31',
      initialSubtaskTitle: `隔離島子任務 (${tag})`,
    }),
  });
  const p2Json = await p2CreateRes.json().catch(() => ({}));
  const p2Id = p2Json?.project?.id;
  const p2TaskId = p2Json?.task?.id;

  assertCheck(
    'P03-Email: PM creates Main Project (P1) and Isolation Project (P2)',
    p1CreateRes.status === 201 &&
      p2CreateRes.status === 201 &&
      Boolean(p1Id) &&
      Boolean(p2Id),
    `P1=${p1Id ?? 'none'}, P2=${p2Id ?? 'none'}`
  );

  // P03: Non-owner logs in via Supabase Auth and cannot view/manage PM's projects
  const nonOwnerLoginRes = await nonOwnerJar.fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: nonOwnerEmail, password: nonOwnerPassword }),
  });
  assertCheck(
    'P03-Email: Non-owner account logs into Supabase Auth',
    nonOwnerLoginRes.status === 200,
    `HTTP ${nonOwnerLoginRes.status}`
  );

  const nonOwnerListRes = await nonOwnerJar.fetch(`${baseUrl}/api/projects`);
  const nonOwnerListJson = await nonOwnerListRes.json().catch(() => ({}));
  const nonOwnerSeesP1 = (nonOwnerListJson?.projects ?? []).some(
    (p) => p.id === p1Id || p.id === p2Id
  );
  assertCheck(
    'P03-Email: Non-owner project list excludes PM projects',
    nonOwnerListRes.status === 200 && !nonOwnerSeesP1,
    `HTTP ${nonOwnerListRes.status}, nonOwnerProjectCount=${
      (nonOwnerListJson?.projects ?? []).length
    }, seesPmProjects=${nonOwnerSeesP1}`
  );

  const nonOwnerReadP1 = await nonOwnerJar.fetch(`${baseUrl}/api/projects/${p1Id}`);
  const nonOwnerAddMem = await nonOwnerJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/members`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: '冒充新增成員' }),
    }
  );
  const nonOwnerPatchTask = await nonOwnerJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/tasks/${p1TaskId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field: 'title', expectedVersion: 1, value: '越權修改' }),
    }
  );
  assertCheck(
    'P03-Email: Non-owner blocked from reading/managing PM project',
    nonOwnerReadP1.status === 403 &&
      nonOwnerAddMem.status === 403 &&
      nonOwnerPatchTask.status === 403,
    `GET=${nonOwnerReadP1.status}, POST /members=${nonOwnerAddMem.status}, PATCH /task=${nonOwnerPatchTask.status}`
  );

  // P04: PM creates Member A & Member B and generates distinct Fragment #token invite links
  const memARes = await pmJar.fetch(`${baseUrl}/api/projects/${p1Id}/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: '成員 A' }),
  });
  const memAJson = await memARes.json().catch(() => ({}));
  const memBRes = await pmJar.fetch(`${baseUrl}/api/projects/${p1Id}/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: '成員 B' }),
  });
  const memBJson = await memBRes.json().catch(() => ({}));

  const invARes = await pmJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/invitations`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: memAJson?.member?.id }),
    }
  );
  const invAJson = await invARes.json().catch(() => ({}));

  const invBRes = await pmJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/invitations`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: memBJson?.member?.id }),
    }
  );
  const invBJson = await invBRes.json().catch(() => ({}));

  const invAUrl = invAJson?.inviteUrl || '';
  const invBUrl = invBJson?.inviteUrl || '';
  const tokenA = invAUrl.includes('#') ? invAUrl.split('#')[1] : '';
  const tokenB = invBUrl.includes('#') ? invBUrl.split('#')[1] : '';

  assertCheck(
    'P04: PM generates distinct Fragment #token links for Member A and B',
    invARes.status === 201 &&
      invBRes.status === 201 &&
      invAUrl.includes('/invite#') &&
      invBUrl.includes('/invite#') &&
      tokenA.length >= 40 &&
      tokenB.length >= 40 &&
      tokenA !== tokenB,
    `invAId=${invAJson?.invitation?.id ?? 'none'}, invBId=${
      invBJson?.invitation?.id ?? 'none'
    }, tokenLenA=${tokenA.length}, tokenLenB=${tokenB.length}, distinct=${
      tokenA !== tokenB
    }`
  );

  // P05: Fresh incognito sessions exchange Fragment #token without login/registration
  const exARes = await memberAJar.fetch(`${baseUrl}/api/invite/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenA }),
  });
  const exAJson = await exARes.json().catch(() => ({}));
  const cookieAttrsA = memberAJar.lastSetCookies.find((c) =>
    c.startsWith('poc_member_session=')
  ) || '';
  const hasHttpOnly = /httponly/i.test(cookieAttrsA);
  const hasSameSiteLax = /samesite=lax/i.test(cookieAttrsA);
  const requiresSecure = baseUrl.startsWith('https://');
  const hasSecure = !requiresSecure || /secure/i.test(cookieAttrsA);

  const memAReadRes = await memberAJar.fetch(`${baseUrl}/api/projects/${p1Id}`);
  const memAReadJson = await memAReadRes.json().catch(() => ({}));

  const exBRes = await memberBJar.fetch(`${baseUrl}/api/invite/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenB }),
  });
  const memBReadRes = await memberBJar.fetch(`${baseUrl}/api/projects/${p1Id}`);
  const memBReadJson = await memBReadRes.json().catch(() => ({}));

  assertCheck(
    'P05: Member A enters directly via #token with HttpOnly cookie & correct identity',
    exARes.status === 200 &&
      hasHttpOnly &&
      hasSameSiteLax &&
      hasSecure &&
      memAReadRes.status === 200 &&
      memAReadJson?.actor?.role === 'member' &&
      memAReadJson?.actor?.displayName === '成員 A' &&
      memAReadJson?.invitations === undefined &&
      memAReadJson?.members === undefined,
    `exchange=${exARes.status}, HttpOnly=${hasHttpOnly}, SameSite=Lax=${hasSameSiteLax}, SecureOK=${hasSecure}, actor=${memAReadJson?.actor?.displayName}, pmFieldsHidden=${
      memAReadJson?.invitations === undefined
    }`
  );

  assertCheck(
    'P05: Member B enters directly via #token with independent identity',
    exBRes.status === 200 &&
      memBReadRes.status === 200 &&
      memBReadJson?.actor?.role === 'member' &&
      memBReadJson?.actor?.displayName === '成員 B',
    `exchange=${exBRes.status}, GET=${memBReadRes.status}, actor=${memBReadJson?.actor?.displayName}`
  );

  // P12 (Access isolation): Member A cross-project & PM-only API rejection + unauth & forged tokens
  const memACrossRead = await memberAJar.fetch(`${baseUrl}/api/projects/${p2Id}`);
  const memACrossWrite = await memberAJar.fetch(
    `${baseUrl}/api/projects/${p2Id}/tasks/${p2TaskId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field: 'title', expectedVersion: 1, value: '跨專案攻擊' }),
    }
  );
  assertCheck(
    'P12: Member A rejected from reading/writing another project (P2)',
    memACrossRead.status === 403 && memACrossWrite.status === 403,
    `GET P2=${memACrossRead.status}, PATCH P2 task=${memACrossWrite.status}`
  );

  const memAPmList = await memberAJar.fetch(`${baseUrl}/api/projects`);
  const memAPmAddMem = await memberAJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/members`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: '成員自加' }),
    }
  );
  const memAPmInv = await memberAJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/invitations`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: memBJson?.member?.id }),
    }
  );
  const memAPmRevoke = await memberAJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/invitations/${invBJson?.invitation?.id}/revoke`,
    { method: 'POST' }
  );
  const memAPmDraft = await memberAJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/draft`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: p1TaskId,
        draftDueDate: '2027-01-15',
        draftNote: '成員嘗試寫草稿',
      }),
    }
  );
  assertCheck(
    'P12: Member A rejected from all PM-only APIs',
    memAPmList.status === 403 &&
      memAPmAddMem.status === 403 &&
      memAPmInv.status === 403 &&
      memAPmRevoke.status === 403 &&
      memAPmDraft.status === 403,
    `list=${memAPmList.status}, addMember=${memAPmAddMem.status}, createInv=${memAPmInv.status}, revoke=${memAPmRevoke.status}, draft=${memAPmDraft.status}`
  );

  const anonProjects = await anonJar.fetch(`${baseUrl}/api/projects`);
  const anonP1 = await anonJar.fetch(`${baseUrl}/api/projects/${p1Id}`);
  const badTokenRes = await anonJar.fetch(`${baseUrl}/api/invite/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'invalid-forged-token-0000000000000000' }),
  });
  const forgedCookieRes = await fetch(`${baseUrl}/api/projects/${p1Id}`, {
    headers: { cookie: 'poc_member_session=forged-session-token-1234567890' },
  });
  assertCheck(
    'P12: Unauthenticated & invalid/forged tokens rejected with 401',
    anonProjects.status === 401 &&
      anonP1.status === 401 &&
      badTokenRes.status === 401 &&
      forgedCookieRes.status === 401,
    `anonProjects=${anonProjects.status}, anonP1=${anonP1.status}, badToken=${badTokenRes.status}, forgedCookie=${forgedCookieRes.status}`
  );

  // P11: Revoke Member A invitation -> existing open session immediately loses read/write; Member B keeps working
  const memABeforeRevokeWrite = await memberAJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/subtasks/${p1SubtaskId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completed: true, expectedVersion: 1 }),
    }
  );
  assertCheck(
    'P11 (pre-check): Member A can write before revocation',
    memABeforeRevokeWrite.status === 200,
    `HTTP ${memABeforeRevokeWrite.status}`
  );

  const revokeARes = await pmJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/invitations/${invAJson?.invitation?.id}/revoke`,
    { method: 'POST' }
  );
  const revokeAJson = await revokeARes.json().catch(() => ({}));
  assertCheck(
    'P11: PM revokes Member A invitation and invalidates active sessions',
    revokeARes.status === 200 &&
      revokeAJson?.status === 'revoked' &&
      (revokeAJson?.revoked_sessions ?? 0) >= 1,
    `HTTP ${revokeARes.status}, revoked_sessions=${revokeAJson?.revoked_sessions}`
  );

  // Keep Member A's existing cookie (already-open browser window) and attempt read/poll & write
  const memAAfterRead = await memberAJar.fetch(`${baseUrl}/api/projects/${p1Id}`);
  const memAAfterPatchTask = await memberAJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/tasks/${p1TaskId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field: 'title', expectedVersion: 1, value: '撤銷後嘗試寫入' }),
    }
  );
  const memAAfterPatchSub = await memberAJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/subtasks/${p1SubtaskId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completed: false, expectedVersion: 2 }),
    }
  );
  const retryRevokedToken = await anonJar.fetch(`${baseUrl}/api/invite/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: tokenA }),
  });
  assertCheck(
    'P11: Member A existing open session immediately rejected on read/write & link cannot re-enter',
    memAAfterRead.status === 401 &&
      memAAfterPatchTask.status === 401 &&
      memAAfterPatchSub.status === 401 &&
      retryRevokedToken.status === 401,
    `pollGET=${memAAfterRead.status}, patchTask=${memAAfterPatchTask.status}, patchSubtask=${memAAfterPatchSub.status}, reExchange=${retryRevokedToken.status}`
  );

  const memBAfterARevokeRead = await memberBJar.fetch(
    `${baseUrl}/api/projects/${p1Id}`
  );
  const memBAfterARevokeWrite = await memberBJar.fetch(
    `${baseUrl}/api/projects/${p1Id}/subtasks/${p1SubtaskId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completed: false, expectedVersion: 2 }),
    }
  );
  assertCheck(
    'P11: Member B continues working normally after Member A is revoked',
    memBAfterARevokeRead.status === 200 && memBAfterARevokeWrite.status === 200,
    `GET=${memBAfterARevokeRead.status}, PATCH subtask=${memBAfterARevokeWrite.status}`
  );

  console.log('---');
  console.log(`Summary: ${passCount} passed, ${failCount} failed`);
}

main().catch((err) => {
  console.error('Stage C verification error:', err);
  process.exit(1);
});
