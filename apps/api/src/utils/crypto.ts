import crypto from 'node:crypto';
import fs from 'node:fs';

/**
 * Hashes an anonymous client voter token using HMAC-SHA256 and a server secret salt.
 * Raw voter tokens and IPs are never persisted in SQLite or returned in exports.
 */
export function hashVoterToken(token: string, salt: string): string {
  return crypto.createHmac('sha256', salt).update(token).digest('hex');
}

export function sha256Text(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return hash.digest('hex');
}

export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}
