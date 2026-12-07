/**
 * Stage B Verification Script (P01, P02, and Anonymous Access Rejection)
 *
 * Reads local .env.local (never prints any secret values) and verifies:
 * 1. P01: GET /api/health returns 200 OK and exposes no secret values.
 * 2. Anonymous API rejection: GET /api/stage-b/projects without credentials returns 401.
 * 3. Direct Supabase PostgREST rejection: anon key cannot read public.projects or call RPCs.
 * 4. P02: Authorized POST -> GET -> PATCH -> GET verifies real Supabase PostgreSQL persistence.
 *
 * Usage:
 *   node scripts/stage-b-verify.mjs [baseUrl]
 *   Example (local):  node scripts/stage-b-verify.mjs http://localhost:3000
 *   Example (Vercel): node scripts/stage-b-verify.mjs https://your-app.vercel.app
 */

import fs from 'node:fs';
import path from 'node:path';

function loadEnvFile(filePath) {
  const env = {};
  if (!fs.existsSync(filePath)) {
    return env;
  }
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

function assertCheck(name, passed, detail) {
  const mark = passed ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${name} — ${detail}`);
  if (!passed) {
    process.exitCode = 1;
  }
}

async function main() {
  const fileEnv = loadEnvFile(path.resolve(process.cwd(), '.env.local'));
  const getVar = (k) => (process.env[k] || fileEnv[k] || '').trim();

  const baseUrl = (
    process.argv[2] ||
    getVar('APP_BASE_URL') ||
    'http://localhost:3000'
  ).replace(/\/+$/, '');

  const supabaseUrl = getVar('NEXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '');
  const supabaseAnonKey = getVar('NEXT_PUBLIC_SUPABASE_ANON_KEY');
  const stageBSecret = getVar('POC_STAGE_B_TEST_SECRET');

  console.log(`Target Base URL: ${baseUrl}`);
  console.log(`Timestamp: ${new Date().toISOString()}`);
  console.log('---');

  if (!stageBSecret || stageBSecret.startsWith('replace-with-')) {
    console.error(
      'ERROR: POC_STAGE_B_TEST_SECRET is missing or still a placeholder in .env.local'
    );
    process.exit(1);
  }

  // 1. P01: Health endpoint
  const healthRes = await fetch(`${baseUrl}/api/health`);
  const healthText = await healthRes.text();
  let healthJson = null;
  try {
    healthJson = JSON.parse(healthText);
  } catch {
    // ignore parse error
  }
  const leaksSecret =
    healthText.includes(stageBSecret) ||
    (supabaseAnonKey && healthText.includes(supabaseAnonKey));

  assertCheck(
    'P01 /api/health',
    healthRes.status === 200 && Boolean(healthJson?.ok) && !leaksSecret,
    `HTTP ${healthRes.status}, ok=${healthJson?.ok}, envConfigured=${JSON.stringify(
      healthJson?.envConfigured ?? null
    )}, secretLeaked=${leaksSecret}`
  );

  // 2. Anonymous API rejection (GET & POST without auth)
  const anonGetRes = await fetch(`${baseUrl}/api/stage-b/projects`);
  const anonPostRes = await fetch(`${baseUrl}/api/stage-b/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectName: 'Unauthorized Attempt' }),
  });
  assertCheck(
    'Anonymous API rejection (GET /api/stage-b/projects)',
    anonGetRes.status === 401,
    `HTTP ${anonGetRes.status}`
  );
  assertCheck(
    'Anonymous API rejection (POST /api/stage-b/projects)',
    anonPostRes.status === 401,
    `HTTP ${anonPostRes.status}`
  );

  // 3. Direct Supabase PostgREST anon rejection (verifies RLS + REVOKE)
  if (supabaseUrl && supabaseAnonKey) {
    const directTableRes = await fetch(
      `${supabaseUrl}/rest/v1/projects?select=id,name`,
      {
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${supabaseAnonKey}`,
        },
      }
    );
    const directTableBody = await directTableRes.text();
    assertCheck(
      'Direct Supabase PostgREST anon SELECT rejected',
      directTableRes.status === 401 || directTableRes.status === 403,
      `HTTP ${directTableRes.status}, body=${directTableBody.slice(0, 140)}`
    );

    const directRpcRes = await fetch(
      `${supabaseUrl}/rest/v1/rpc/poc_validate_member_session`,
      {
        method: 'POST',
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${supabaseAnonKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_session_token_hash: '0'.repeat(64) }),
      }
    );
    const directRpcBody = await directRpcRes.text();
    assertCheck(
      'Direct Supabase PostgREST anon RPC rejected',
      directRpcRes.status === 401 ||
        directRpcRes.status === 403 ||
        directRpcRes.status === 404,
      `HTTP ${directRpcRes.status}, body=${directRpcBody.slice(0, 140)}`
    );
  } else {
    console.log(
      '[SKIP] Direct Supabase PostgREST check (NEXT_PUBLIC_SUPABASE_URL / ANON_KEY not set in .env.local)'
    );
  }

  // 4. P02: Authorized write -> read -> atomic patch -> readback
  const tag = new Date().toISOString().slice(11, 19);
  const createRes = await fetch(`${baseUrl}/api/stage-b/projects`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-poc-stage-b-secret': stageBSecret,
    },
    body: JSON.stringify({
      projectName: `POC 虛構驗證專案 (${tag})`,
      taskTitle: `虛構測試任務 (${tag})`,
      dueDate: '2026-12-31',
      subtaskTitle: `虛構子任務 (${tag})`,
    }),
  });
  const createJson = await createRes.json().catch(() => ({}));
  assertCheck(
    'P02 Authorized POST create project/task/subtask',
    createRes.status === 201 &&
      Boolean(createJson?.project?.id) &&
      Boolean(createJson?.task?.id) &&
      Boolean(createJson?.subtask?.id),
    `HTTP ${createRes.status}, projectId=${createJson?.project?.id ?? 'none'}, taskId=${
      createJson?.task?.id ?? 'none'
    }, subtaskId=${createJson?.subtask?.id ?? 'none'}`
  );

  if (createRes.status !== 201) {
    console.error('Create response error:', createJson?.error ?? createJson);
    process.exit(1);
  }

  const projectId = createJson.project.id;
  const taskId = createJson.task.id;
  const initialVersion = createJson.task.title_version;

  const updatedTitle = `已原子更新任務 (${tag})`;
  const patchRes = await fetch(
    `${baseUrl}/api/stage-b/projects/${projectId}/tasks/${taskId}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'x-poc-stage-b-secret': stageBSecret,
      },
      body: JSON.stringify({
        field: 'title',
        expectedVersion: initialVersion,
        value: updatedTitle,
      }),
    }
  );
  const patchJson = await patchRes.json().catch(() => ({}));
  assertCheck(
    'P02 Authorized PATCH atomic field update',
    patchRes.status === 200 &&
      patchJson?.status === 'updated' &&
      patchJson?.task?.title === updatedTitle &&
      patchJson?.task?.title_version === initialVersion + 1,
    `HTTP ${patchRes.status}, status=${patchJson?.status}, title_version=${patchJson?.task?.title_version}`
  );

  // Stale version conflict sanity check
  const conflictRes = await fetch(
    `${baseUrl}/api/stage-b/projects/${projectId}/tasks/${taskId}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'x-poc-stage-b-secret': stageBSecret,
      },
      body: JSON.stringify({
        field: 'title',
        expectedVersion: initialVersion, // stale!
        value: '不應覆蓋的舊版送出',
      }),
    }
  );
  const conflictJson = await conflictRes.json().catch(() => ({}));
  assertCheck(
    'P02 Stale version rejected with 409 Conflict',
    conflictRes.status === 409 && conflictJson?.status === 'conflict',
    `HTTP ${conflictRes.status}, status=${conflictJson?.status}, current_version=${conflictJson?.current_task?.title_version}`
  );

  // Readback verification
  const readRes = await fetch(`${baseUrl}/api/stage-b/projects`, {
    headers: { 'x-poc-stage-b-secret': stageBSecret },
  });
  const readJson = await readRes.json().catch(() => ({}));
  const foundTask = (readJson?.tasks ?? []).find((t) => t.id === taskId);
  assertCheck(
    'P02 Readback from Supabase confirms persisted update',
    readRes.status === 200 &&
      foundTask?.title === updatedTitle &&
      foundTask?.title_version === initialVersion + 1,
    `HTTP ${readRes.status}, totalProjects=${readJson?.projects?.length ?? 0}, readbackTitle="${
      foundTask?.title ?? ''
    }", version=${foundTask?.title_version ?? 'none'}`
  );
}

main().catch((err) => {
  console.error('Verification script error:', err);
  process.exit(1);
});
