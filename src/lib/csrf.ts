import type { NextRequest } from 'next/server';

/**
 * Basic same-origin CSRF protection for mutating browser requests.
 * Rejects requests whose Origin does not match the request host / APP_BASE_URL.
 */
export function verifySameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  if (!origin) {
    // Allow non-browser API tools (e.g. curl verification scripts) that omit Origin.
    // Browser cross-site POST/PATCH/DELETE requests always attach Origin.
    return true;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }

  const requestHost =
    request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (requestHost && originHost === requestHost) {
    return true;
  }

  const appBaseUrl = process.env.APP_BASE_URL?.trim();
  if (appBaseUrl) {
    try {
      if (new URL(appBaseUrl).host === originHost) {
        return true;
      }
    } catch {
      // Ignore malformed APP_BASE_URL
    }
  }

  return false;
}
