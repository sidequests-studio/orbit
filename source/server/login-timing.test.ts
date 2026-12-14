// 0.81.1 (security): signing in with an unknown username does the same password work as a wrong password, so the
// reply's timing doesn't tell which accounts exist.
import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from './index';
import { verifyPassword } from './auth';
import { removeTestTempDirectory } from '../tests/safeCleanup';

vi.mock('./auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./auth')>();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword) };
});

test('an unknown username is checked against a real password hash, like a known one', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-login-timing-'));
  const host = await createNexusServer({ dataDir, registrationMode: 'open' });
  const login = (username: string) =>
    host.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username, password: 'wrong-password-1' },
    });
  try {
    await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'alice', displayName: 'Alice', password: 'alice-password-1' },
    });
    const checks = vi.mocked(verifyPassword);
    checks.mockClear();
    expect((await login('alice')).json()).toEqual({ error: 'Invalid username or password' });
    expect(checks).toHaveBeenCalledTimes(1);
    expect((await login('nobody_here')).json()).toEqual({ error: 'Invalid username or password' });
    expect(checks).toHaveBeenCalledTimes(2);
    // A well-formed salt:hash, so scrypt really runs (a malformed one returns at once).
    expect(checks.mock.calls[1][1]).toMatch(/^[a-f0-9]{32}:[a-f0-9]{128}$/);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('a name or password longer than any account can have is refused before any password work', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-login-bounds-'));
  const host = await createNexusServer({ dataDir, registrationMode: 'open' });
  const login = (username: string, password: string) =>
    host.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  try {
    const checks = vi.mocked(verifyPassword);
    checks.mockClear();
    expect((await login('a'.repeat(25), 'wrong-password-1')).statusCode).toBe(400);
    expect((await login('alice', 'p'.repeat(129))).statusCode).toBe(400);
    expect(checks).not.toHaveBeenCalled();
    // The longest a real account has (24 and 128, like sign-up) is still checked.
    expect((await login('a'.repeat(24), 'p'.repeat(128))).statusCode).toBe(401);
    expect(checks).toHaveBeenCalledTimes(1);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
