import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';

export const STAGE_B_COOKIE_NAME = 'poc_stage_b_gate';

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function getExpectedStageBSecret(): string | null {
  const secret = process.env.POC_STAGE_B_TEST_SECRET?.trim();
  if (!secret || secret.length < 16) {
    return null;
  }
  return secret;
}

export function verifyStageBSecret(candidate: string | null | undefined): boolean {
  const expected = getExpectedStageBSecret();
  if (!expected || !candidate) {
    return false;
  }
  return timingSafeEqual(sha256Buffer(candidate), sha256Buffer(expected));
}

export function computeStageBCookieValue(secret: string): string {
  return sha256Hex(`stage-b-cookie:${secret}`);
}

export function isStageBAuthorized(request: NextRequest): boolean {
  const expected = getExpectedStageBSecret();
  if (!expected) {
    return false;
  }

  const headerSecret = request.headers.get('x-poc-stage-b-secret');
  if (headerSecret && verifyStageBSecret(headerSecret)) {
    return true;
  }

  const cookieValue = request.cookies.get(STAGE_B_COOKIE_NAME)?.value;
  if (!cookieValue) {
    return false;
  }

  const expectedCookie = computeStageBCookieValue(expected);
  return timingSafeEqual(sha256Buffer(cookieValue), sha256Buffer(expectedCookie));
}

/**
 * Ensures a fictional test PM user exists in Supabase Auth (auth.users)
 * so Stage B can verify P02 with real foreign keys to auth.users before
 * Stage C enables Google OAuth.
 */
export async function getOrCreateStageBTestPmUserId(): Promise<{
  userId: string;
  email: string;
}> {
  const email = (
    process.env.POC_STAGE_B_TEST_PM_EMAIL?.trim() || 'poc-test-pm@example.invalid'
  ).toLowerCase();

  const admin = createSupabaseAdminClient();
  const { data: listed, error: listError } = await admin.auth.admin.listUsers({
    page: 1,
    perPage: 100,
  });

  if (listError) {
    throw new Error(`Failed to query Supabase Auth users: ${listError.message}`);
  }

  const existing = listed.users.find(
    (user) => user.email?.toLowerCase() === email
  );
  if (existing) {
    return { userId: existing.id, email };
  }

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: {
      poc_fictional_test_user: true,
      display_name: 'POC Test PM (Stage B)',
    },
  });

  if (createError || !created.user) {
    throw new Error(
      `Failed to bootstrap Stage B test PM user: ${createError?.message ?? 'unknown error'}`
    );
  }

  return { userId: created.user.id, email };
}
