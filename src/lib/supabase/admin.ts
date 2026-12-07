import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { requireServerEnv } from '@/lib/env';

let cachedAdminClient: SupabaseClient | null = null;

/**
 * Server-only Supabase client using service_role key.
 * NEVER import this module from Client Components.
 */
export function createSupabaseAdminClient(): SupabaseClient {
  if (typeof window !== 'undefined') {
    throw new Error('createSupabaseAdminClient must only run on the server');
  }

  if (cachedAdminClient) {
    return cachedAdminClient;
  }

  const url = requireServerEnv('NEXT_PUBLIC_SUPABASE_URL');
  const serviceRoleKey = requireServerEnv('SUPABASE_SERVICE_ROLE_KEY');

  cachedAdminClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return cachedAdminClient;
}
