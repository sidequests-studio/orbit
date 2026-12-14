// 0.82 (legal): who agreed to which Terms, the notice for accounts made before them, and the owner's legal details.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { LEGAL_VERSION } from '../shared/legal';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

test('sign-up records the Terms, older accounts are asked once, and only the owner names who runs the server', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-legal-'));
  const host = await createNexusServer({ dataDir, owners: ['boss'], registrationMode: 'open' });
  const send = (method: 'GET' | 'POST' | 'PUT', url: string, cookie?: string, payload?: object) =>
    host.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  const register = async (username: string, extra: object = {}) => {
    const reply = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'tester-password-1',
      ...extra,
    });
    expect(reply.statusCode).toBe(200);
    return { id: reply.json().user.id as string, cookie: String(reply.headers['set-cookie']).split(';')[0] };
  };
  const needed = async (cookie: string) => (await send('GET', '/api/legal/me', cookie)).json().needed;
  try {
    const boss = await register('boss', { acceptedTerms: LEGAL_VERSION });
    const script = await register('script');
    const old = await register('old');
    const versions = host.database.sqlite.prepare('SELECT version FROM legal_acceptance WHERE user_id=?');
    expect(versions.all(boss.id)).toEqual([{ version: LEGAL_VERSION }]);
    expect(versions.all(script.id)).toEqual([]);
    expect(await needed(boss.cookie)).toBe(false);
    expect(await needed(script.cookie)).toBe(false);

    // An account from before the Terms (the migration's 'none' row) is asked once.
    host.database.sqlite
      .prepare("INSERT INTO legal_acceptance (user_id, version, accepted_at) VALUES (?, 'none', 1)")
      .run(old.id);
    expect(await needed(old.cookie)).toBe(true);
    expect((await send('POST', '/api/legal/accept', old.cookie, { version: '2000-01-01' })).statusCode).toBe(
      409,
    );
    expect((await send('POST', '/api/legal/accept', old.cookie, { version: LEGAL_VERSION })).statusCode).toBe(
      200,
    );
    expect(await needed(old.cookie)).toBe(false);
    expect((await send('GET', '/api/legal/me')).statusCode).toBe(401);

    // Public, before signing in.
    expect((await send('GET', '/api/auth/legal')).json()).toEqual({
      version: LEGAL_VERSION,
      operator: null,
      contact: null,
    });
    const details = { operator: 'Sidequests Studio', contact: 'legal@example.com' };
    expect((await send('PUT', '/api/owner/legal', script.cookie, details)).statusCode).toBe(403);
    expect(
      (await send('PUT', '/api/owner/legal', boss.cookie, { ...details, contact: 'javascript:alert(1)' }))
        .statusCode,
    ).toBe(400);
    expect((await send('PUT', '/api/owner/legal', boss.cookie, details)).statusCode).toBe(200);
    expect((await send('GET', '/api/auth/legal')).json()).toEqual({ version: LEGAL_VERSION, ...details });
    expect(
      (await send('PUT', '/api/owner/legal', boss.cookie, { operator: '', contact: '' })).statusCode,
    ).toBe(200);
    expect((await send('GET', '/api/auth/legal')).json().operator).toBeNull();

    // Expired sign-ins are deleted; the Owner page still shows when the account was last seen.
    host.database.sqlite.prepare('DELETE FROM sessions WHERE user_id=?').run(script.id);
    const accounts = (await send('GET', '/api/owner/accounts', boss.cookie)).json().accounts as {
      user: { id: string };
      lastSeenAt: number | null;
    }[];
    expect(accounts.find((account) => account.user.id === script.id)?.lastSeenAt).toBeGreaterThan(0);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
