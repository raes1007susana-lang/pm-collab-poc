'use client';

import { createBrowserClient } from '@supabase/ssr';

let cachedBrowserClient: ReturnType<typeof createBrowserClient> | null = null;

/**
 * Browser-side Supabase client used ONLY for initiating PM Google OAuth
 * and signing out. Database tables are locked by RLS + REVOKE ALL.
 */
export function createSupabaseBrowserClient() {
  if (cachedBrowserClient) {
    return cachedBrowserClient;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY');
  }

  cachedBrowserClient = createBrowserClient(url, anonKey);
  return cachedBrowserClient;
}
