import { NextResponse } from 'next/server';
import { getEnvStatus } from '@/lib/env';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      service: 'collab-tool-internal-trial',
      stage: 'internal-trial-v1',
      envConfigured: getEnvStatus(),
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}
