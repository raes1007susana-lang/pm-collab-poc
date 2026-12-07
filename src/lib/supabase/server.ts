import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { requireServerEnv } from '@/lib/env';

type CookieToSet = {
  name: string;
  value: string;
  options: CookieOptions;
};

/**
 * Server-side Supabase Auth client (used in Stage C for PM Google OAuth verification).
 */
export async function createSupabaseAuthServerClient() {
  const cookieStore = await cookies();
  const url = requireServerEnv('NEXT_PUBLIC_SUPABASE_URL');
  const anonKey = requireServerEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY');

  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: CookieToSet[]) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Ignore cookie writes from Server Components where headers are read-only
        }
      },
    },
  });
}
