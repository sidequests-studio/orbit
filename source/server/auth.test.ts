import { scryptSync } from 'node:crypto';
import { expect, test } from 'vitest';
import { hashPassword, verifyPassword } from './auth.js';

test('asynchronous password hashing preserves the existing stored format and Unicode passwords', async () => {
  const password = 'Existing password أهلاً 🔐';
  const salt = 'e4229c5f197c143475163a977117bbce';
  const legacy = `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
  expect(await verifyPassword(password, legacy)).toBe(true);
  expect(await verifyPassword('wrong password', legacy)).toBe(false);
  const [first, second] = await Promise.all([hashPassword(password), hashPassword(password)]);
  expect(first).toMatch(/^[a-f0-9]{32}:[a-f0-9]{128}$/);
  expect(first).not.toBe(second);
  const [newSalt, key] = first.split(':');
  expect(scryptSync(password, newSalt, 64).toString('hex')).toBe(key);
  expect(await verifyPassword(password, second)).toBe(true);
  expect(await verifyPassword(password, 'broken record')).toBe(false);
  expect(await verifyPassword(password, `${salt}:abc`)).toBe(false);
});
