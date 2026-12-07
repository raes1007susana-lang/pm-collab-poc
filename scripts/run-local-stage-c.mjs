/**
 * Starts the built Next.js server on 127.0.0.1:3000, runs scripts/stage-c-verify.mjs,
 * and stops the server cleanly when finished.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';

const nodeBin = process.execPath;
const nextBin = path.resolve(process.cwd(), 'node_modules/next/dist/bin/next');
const verifyScript = path.resolve(process.cwd(), 'scripts/stage-c-verify.mjs');
const baseUrl = 'http://127.0.0.1:3000';
const extraArgs = process.argv.slice(2);

async function waitForHealth(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Timed out waiting for local Next.js server /api/health');
}

async function main() {
  const server = spawn(nodeBin, [nextBin, 'start', '-H', '127.0.0.1', '-p', '3000'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'production' },
  });

  server.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    if (text.trim()) process.stderr.write(`[next stderr] ${text}`);
  });

  try {
    await waitForHealth();
    const exitCode = await new Promise((resolve) => {
      const child = spawn(nodeBin, [verifyScript, baseUrl, ...extraArgs], {
        stdio: 'inherit',
        env: process.env,
      });
      child.on('exit', (code) => resolve(code ?? 1));
    });
    process.exitCode = exitCode;
  } finally {
    server.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    if (!server.killed) {
      server.kill('SIGKILL');
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
