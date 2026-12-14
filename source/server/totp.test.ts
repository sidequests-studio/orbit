// 0.81 (release): two-step sign-in's codes against the RFCs' own test values.
import { expect, test } from 'vitest';
import { base32Encode, hotp, matchTotp, totpStep } from './totp';

const secret = Buffer.from('12345678901234567890');

test('HOTP gives RFC 4226’s values (appendix D)', () => {
  const expected = ['755224', '287082', '359152', '969429', '338314'];
  expected.push('254676', '287922', '162583', '399871', '520489');
  expect(expected.map((_, counter) => hotp(secret, counter))).toEqual(expected);
});

test('TOTP gives RFC 6238’s SHA-1 values (appendix B, 8 digits)', () => {
  const vectors: [number, string][] = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ];
  for (const [seconds, code] of vectors) expect(hotp(secret, totpStep(seconds * 1000), 8)).toBe(code);
});

test('the secret is base32 as authenticator apps read it', () => {
  expect(base32Encode(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  expect(base32Encode(Buffer.from('f'))).toBe('MY');
  expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
});

test('a code works in its own 30 s step and the ones either side, never further, never twice', () => {
  const now = 1_700_000_000_000;
  const step = totpStep(now);
  const code = (at: number) => hotp(secret, at);

  expect(matchTotp(secret, code(step), now, 0)).toBe(step);
  expect(matchTotp(secret, code(step - 1), now, 0)).toBe(step - 1);
  expect(matchTotp(secret, code(step + 1), now, 0)).toBe(step + 1);
  expect(matchTotp(secret, code(step - 2), now, 0)).toBeNull();
  expect(matchTotp(secret, code(step + 2), now, 0)).toBeNull();
  // Used once: that step and every earlier one are refused.
  expect(matchTotp(secret, code(step), now, step)).toBeNull();
  expect(matchTotp(secret, code(step - 1), now, step)).toBeNull();
  expect(matchTotp(secret, code(step + 1), now, step)).toBe(step + 1);
  expect(matchTotp(secret, '12345', now, 0)).toBeNull();
  expect(matchTotp(secret, 'abcdef', now, 0)).toBeNull();
});
