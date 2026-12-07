import { createHash, randomBytes } from 'node:crypto';

/**
 * Generates a 256-bit high-entropy URL-safe token (base64url, 43 chars).
 */
export function generateHighEntropyToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Computes lowercase 64-char hex SHA-256 digest matching SQL CHECK (^[0-9a-f]{64}$).
 */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
