// 0.81 (release): one-time codes as authenticator apps make them — HOTP (RFC 4226) on 30-second steps (RFC 6238).
import { createHmac, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;

/** RFC 4648 base32 without padding: how authenticator apps take a secret. */
export function base32Encode(bytes: Uint8Array): string {
  let value = 0;
  let bits = 0;
  let text = '';
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      text += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits ? text + ALPHABET[(value << (5 - bits)) & 31] : text;
}

export function hotp(secret: Uint8Array, counter: number, digits = 6): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', secret).update(message).digest();
  const offset = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

export const totpStep = (timeMs: number) => Math.floor(timeMs / STEP_MS);

/**
 * The step a 6-digit code belongs to — this one, the one before or the one after (a phone's clock may be a little
 * off) — or null. A step at or before `lastStep` was already used, so its code can't be used again.
 */
export function matchTotp(secret: Uint8Array, code: string, timeMs: number, lastStep: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = totpStep(timeMs);
  for (const step of [now - 1, now, now + 1])
    if (step > lastStep && timingSafeEqual(Buffer.from(hotp(secret, step)), Buffer.from(code))) return step;
  return null;
}
