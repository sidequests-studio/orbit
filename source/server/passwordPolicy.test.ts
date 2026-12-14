// 0.81.1 (security): leaked, common and patterned passwords are refused at sign-up, password change and recovery.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { weakPasswordReason } from '../shared/passwordPolicy';
import { createNexusServer } from './index';

test('refuses leaked, common-word, patterned and username passwords; allows ordinary ones', () => {
  for (const weak of [
    'password123',
    'Password123!',
    'Welcome2024!',
    'qwertyuiop',
    '1234567890',
    '0987654321',
    'aaaaaaaaaaaa',
    'abcabcabcabc',
    '1212121212',
    'iloveyou123',
    'Orbit123456',
    // 0.81.1 (security): leetspeak forms of the lists' own words
    'P@ssw0rd12',
    'p@ssword123',
    'il0veyou123',
    'adm1n12345',
    'qw3rty12345',
    '@dmin12345',
    'he11o12345',
    // 0.81.1 (security): a run or repeat with a stray character or two at its ends is still that run or repeat
    'asdfghjkl1',
    'qwertyuiop1',
    'qwertyuiopz',
    '12345678910',
    '01234567890',
    '11111111112',
    'adminadmin',
    'adminadmin1',
    'trustno1234',
  ])
    expect(weakPasswordReason(weak), weak).not.toBeNull();
  expect(weakPasswordReason('amelia-rocks-2026', 'amelia')).toMatch(/username/);
  for (const fine of [
    'tester-password-1',
    'blue kettle under the stairs',
    'Gx7#mQ2!vR9p',
    'peer-password-123',
  ])
    expect(weakPasswordReason(fine, 'someone'), fine).toBeNull();
});

test('sign-up, a password change and recovery all refuse a weak password', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-password-policy-'));
  const host = await createNexusServer({ dataDir, registrationMode: 'open' });
  try {
    const send = (url: string, payload: object, cookie?: string) =>
      host.app.inject({ method: 'POST', url, payload, headers: cookie ? { cookie } : {} });
    const refused = await send('/api/auth/register', {
      username: 'weakling',
      displayName: 'W',
      password: 'Password123!',
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/leaked|common/);

    const ok = await send('/api/auth/register', {
      username: 'strongling',
      displayName: 'S',
      password: 'tester-password-1',
    });
    expect(ok.statusCode).toBe(200);
    const cookie = String(ok.headers['set-cookie']).split(';')[0];
    const change = await send(
      '/api/account/password',
      { currentPassword: 'tester-password-1', newPassword: 'qwertyuiop' },
      cookie,
    );
    expect(change.statusCode).toBe(400);
    const recover = await send('/api/auth/recover', {
      username: 'strongling',
      proof: 'a'.repeat(64),
      newPassword: 'strongling-2026',
    });
    expect(recover.statusCode).toBe(400);
    expect(recover.json().error).toMatch(/username/);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
