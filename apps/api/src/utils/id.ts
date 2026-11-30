import crypto from 'node:crypto';

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Generates a lexicographically sortable 26-character ULID string.
 */
export function createUlid(nowMs: number = Date.now()): string {
  let time = Math.max(0, Math.floor(nowMs));
  const timeChars = new Array<string>(10);
  for (let i = 9; i >= 0; i--) {
    timeChars[i] = CROCKFORD_ALPHABET[time % 32] ?? '0';
    time = Math.floor(time / 32);
  }

  const randomBytes = crypto.randomBytes(10);
  let randChars = '';
  // 16 Crockford base32 characters = 80 bits from 10 random bytes
  let bitBuffer = 0;
  let bitsInBuffer = 0;
  for (const byte of randomBytes) {
    bitBuffer = (bitBuffer << 8) | byte;
    bitsInBuffer += 8;
    while (bitsInBuffer >= 5) {
      bitsInBuffer -= 5;
      const idx = (bitBuffer >>> bitsInBuffer) & 31;
      randChars += CROCKFORD_ALPHABET[idx] ?? '0';
    }
  }

  return `${timeChars.join('')}${randChars.slice(0, 16)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
