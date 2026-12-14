import { authRepository } from './persistence/authRepository';
import { newSession, sessionTokenHash, hashPassword } from './auth';
import { test, expect } from 'vitest';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';

test('password changes require the current secret and revoke other sessions without losing account data', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-account-security-'));
  const host = await createNexusServer({ dataDir });
  const send = (url: string, payload?: Record<string, unknown>, cookie?: string) =>
    host.app.inject({ method: payload ? 'POST' : 'GET', url, payload, headers: cookie ? { cookie } : {} });
  try {
    const first = await send('/api/auth/register', {
      username: 'passwordowner',
      displayName: 'Password Owner',
      password: 'original-password',
    });
    const firstCookie = String(first.headers['set-cookie']).split(';')[0];
    const second = await send('/api/auth/login', {
      username: 'passwordowner',
      password: 'original-password',
    });
    const secondCookie = String(second.headers['set-cookie']).split(';')[0];
    const rejected = await send(
      '/api/account/password',
      { currentPassword: 'wrong-password', newPassword: 'replacement-password' },
      firstCookie,
    );
    expect(rejected.statusCode).toBe(401);
    expect((await send('/api/bootstrap', undefined, secondCookie)).statusCode).toBe(200);
    const changed = await send(
      '/api/account/password',
      { currentPassword: 'original-password', newPassword: 'replacement-password' },
      firstCookie,
    );
    expect(changed.statusCode).toBe(200);
    const renewedCookie = String(changed.headers['set-cookie']).split(';')[0];
    expect((await send('/api/bootstrap', undefined, firstCookie)).statusCode).toBe(401);
    expect((await send('/api/bootstrap', undefined, secondCookie)).statusCode).toBe(401);
    expect((await send('/api/bootstrap', undefined, renewedCookie)).json().me.id).toBe(first.json().user.id);
    expect(
      (await send('/api/auth/login', { username: 'passwordowner', password: 'original-password' }))
        .statusCode,
    ).toBe(401);
    expect(
      (await send('/api/auth/login', { username: 'passwordowner', password: 'replacement-password' }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await send('/api/account/password', {
          currentPassword: 'original-password',
          newPassword: 'replacement-password',
        })
      ).statusCode,
    ).toBe(401);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('recovery stores no raw proof, consumes once under racing requests, and revokes existing sessions', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-recovery-code-'));
  const host = await createNexusServer({ dataDir });
  const send = (url: string, payload: Record<string, unknown>, cookie?: string) =>
    host.app.inject({ method: 'POST', url, payload, headers: cookie ? { cookie } : {} });
  try {
    const registered = await send('/api/auth/register', {
      username: 'recoveryowner',
      displayName: 'Recovery Owner',
      password: 'original-password',
    });
    const cookie = String(registered.headers['set-cookie']).split(';')[0];
    const proof = randomBytes(32).toString('hex');
    expect(
      (await send('/api/account/recovery', { currentPassword: 'wrong-password', proof }, cookie)).statusCode,
    ).toBe(401);
    expect(
      (await send('/api/account/recovery', { currentPassword: 'original-password', proof }, cookie))
        .statusCode,
    ).toBe(200);
    const stored = host.database.sqlite
      .prepare('SELECT recovery_hash FROM users WHERE id=?')
      .get(registered.json().user.id) as { recovery_hash: string };
    expect(stored.recovery_hash).not.toBe(proof);
    expect(stored.recovery_hash).toBe(
      createHash('sha256').update(`nexus-recovery:v1\0${registered.json().user.id}\0${proof}`).digest('hex'),
    );
    expect(
      (
        await send('/api/auth/recover', {
          username: 'unknown-user',
          proof,
          newPassword: 'replacement-password',
        })
      ).statusCode,
    ).toBe(401);
    const results = await Promise.all(
      ['replacement-first', 'replacement-second'].map((newPassword) =>
        send('/api/auth/recover', { username: 'recoveryowner', proof, newPassword }),
      ),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401]);
    expect(
      (await host.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie } })).statusCode,
    ).toBe(401);
    expect(
      (
        await send('/api/auth/recover', {
          username: 'recoveryowner',
          proof,
          newPassword: 'replacement-third',
        })
      ).statusCode,
    ).toBe(401);
    const winner = results[0].statusCode === 200 ? 'replacement-first' : 'replacement-second';
    expect((await send('/api/auth/login', { username: 'recoveryowner', password: winner })).statusCode).toBe(
      200,
    );
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('a credential operation cannot commit after its authorizing session is revoked', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-credential-revocation-'));
  const host = await createNexusServer({ dataDir });
  try {
    const registered = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'revokedowner', displayName: 'Revoked Owner', password: 'original-password' },
    });
    const id = registered.json().user.id;
    const token = String(registered.headers['set-cookie']).split(';')[0].split('=')[1];
    const accounts = authRepository(host.database);
    const before = accounts.credentialForId(id)!;
    const next = newSession(id);
    accounts.revokeSession(sessionTokenHash(token));
    expect(
      accounts.replacePassword(
        id,
        before.passwordHash,
        await hashPassword('replacement-password'),
        next.record,
        sessionTokenHash(token),
      ),
    ).toBe(false);
    expect(
      accounts.replaceRecovery(
        id,
        before.passwordHash,
        before.recoveryHash,
        'a'.repeat(64),
        sessionTokenHash(token),
      ),
    ).toBe(false);
    expect(accounts.credentialForId(id)).toEqual(before);
    expect(accounts.activeSessionUser(next.record.tokenHash, Date.now())).toBeNull();
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
