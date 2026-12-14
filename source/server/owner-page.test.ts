// Day 2 #6: the Owner page — health, accounts (turn off / on, reset code, remove), sign-up mode and invite codes.
import { test, expect } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from './index';
import { lowDisk } from './ownerPage';
import { removeTestTempDirectory } from '../tests/safeCleanup';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
const cookieOf = (reply: { headers: Record<string, unknown> }) =>
  String(reply.headers['set-cookie']).split(';')[0];
const kit = (host: Host) => {
  const send = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookie?: string, payload?: object) =>
    host.app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  const register = async (username: string, invitationCode?: string) => {
    const reply = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: username[0].toUpperCase() + username.slice(1),
      password: 'tester-password-1',
      ...(invitationCode ? { invitationCode } : {}),
    });
    return { reply, cookie: cookieOf(reply), id: (reply.json() as { user?: { id: string } }).user?.id ?? '' };
  };
  const login = (username: string, password = 'tester-password-1') =>
    send('POST', '/api/auth/login', undefined, { username, password });
  return { send, register, login };
};

test('a low disk is under 2 GB or under 5 % free', () => {
  expect(lowDisk(1024 ** 3, 500 * 1024 ** 3)).toBe(true);
  expect(lowDisk(20 * 1024 ** 3, 500 * 1024 ** 3)).toBe(true);
  expect(lowDisk(100 * 1024 ** 3, 500 * 1024 ** 3)).toBe(false);
});

test('only whoever runs the server uses the Owner page; accounts can be turned off, on and given a reset code', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-owner-'));
  const host = await createNexusServer({ dataDir, owners: ['boss'], registrationMode: 'open' });
  const { send, register, login } = kit(host);
  try {
    const boss = await register('boss');
    const sam = await register('sam');
    expect((await send('GET', '/api/owner/health', sam.cookie)).statusCode).toBe(403);
    expect((await send('GET', '/api/owner/accounts', sam.cookie)).statusCode).toBe(403);
    expect((await send('POST', `/api/owner/accounts/${boss.id}/turn-off`, sam.cookie)).statusCode).toBe(403);

    const health = (await send('GET', '/api/owner/health', boss.cookie)).json();
    expect(health).toMatchObject({ accounts: 2, registrationMode: 'open' });
    expect(health.version).toMatch(/^\d+\.\d+\.\d+/);
    const accounts = (await send('GET', '/api/owner/accounts', boss.cookie)).json().accounts;
    expect(accounts.map((entry: { user: { username: string } }) => entry.user.username).sort()).toEqual([
      'boss',
      'sam',
    ]);
    expect(accounts.find((entry: { runsServer: boolean }) => entry.runsServer).user.username).toBe('boss');

    // Not yourself, and not someone else who runs the server.
    expect((await send('POST', `/api/owner/accounts/${boss.id}/turn-off`, boss.cookie)).statusCode).toBe(400);
    expect((await send('DELETE', `/api/owner/accounts/${boss.id}`, boss.cookie)).statusCode).toBe(400);

    // Turned off: signed out at once, can't sign in; turned on again: can.
    expect((await send('POST', `/api/owner/accounts/${sam.id}/turn-off`, boss.cookie)).statusCode).toBe(200);
    expect((await send('GET', '/api/bootstrap', sam.cookie)).statusCode).toBe(401);
    expect((await login('sam')).statusCode).toBe(403);
    expect(
      (await send('GET', '/api/owner/accounts', boss.cookie))
        .json()
        .accounts.find((entry: { user: { id: string } }) => entry.user.id === sam.id).state,
    ).toBe('off');
    // The age check's list stays only the age check's.
    expect((await send('GET', '/api/locked-accounts', boss.cookie)).json()).toEqual([]);
    expect((await send('POST', `/api/owner/accounts/${sam.id}/turn-on`, boss.cookie)).statusCode).toBe(200);
    expect((await login('sam')).statusCode).toBe(200);

    // A reset code works once with "Forgot password?".
    const code = 'AB'.repeat(32);
    const proof = createHash('sha256').update(`nexus-recovery-proof:v1\0NX${code}`).digest('hex');
    expect(
      (await send('POST', `/api/owner/accounts/${sam.id}/reset-code`, boss.cookie, { proof: 'not-a-proof' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await send('POST', `/api/owner/accounts/${sam.id}/reset-code`, boss.cookie, { proof })).statusCode,
    ).toBe(200);
    const recover = () =>
      send('POST', '/api/auth/recover', undefined, {
        username: 'sam',
        proof,
        newPassword: 'brand-new-password',
      });
    expect((await recover()).statusCode).toBe(200);
    expect((await login('sam', 'brand-new-password')).statusCode).toBe(200);
    expect((await recover()).statusCode).toBe(401);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('the sign-up switch and sign-up codes; the switch stays after a restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-owner-signup-'));
  let host = await createNexusServer({ dataDir, owners: ['boss'], registrationMode: 'open' });
  try {
    let tools = kit(host);
    const boss = await tools.register('boss');
    expect((await tools.send('PUT', '/api/owner/sign-up', boss.cookie, { mode: 'closed' })).statusCode).toBe(
      400,
    );
    expect((await tools.send('PUT', '/api/owner/sign-up', boss.cookie, { mode: 'invite' })).statusCode).toBe(
      200,
    );
    expect((await tools.send('GET', '/api/auth/config')).json()).toEqual({ registrationMode: 'invite' });
    expect((await tools.register('nocode')).reply.statusCode).toBe(403);

    const made = (await tools.send('POST', '/api/owner/invites', boss.cookie, { days: 7 })).json();
    const listed = (await tools.send('GET', '/api/owner/invites', boss.cookie)).json().invites;
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(made.code);
    expect((await tools.register('invited', made.code)).reply.statusCode).toBe(200);
    expect((await tools.send('GET', '/api/owner/invites', boss.cookie)).json().invites).toEqual([]);
    // A code deleted before it's used no longer works.
    const unused = (await tools.send('POST', '/api/owner/invites', boss.cookie, { days: 1 })).json();
    const [entry] = (await tools.send('GET', '/api/owner/invites', boss.cookie)).json().invites;
    expect((await tools.send('DELETE', `/api/owner/invites/${entry.id}`, boss.cookie)).statusCode).toBe(200);
    expect((await tools.register('late', unused.code)).reply.statusCode).toBe(403);

    // The settings file says "open"; the Owner page's "invite" wins after a restart.
    await host.stop();
    host = await createNexusServer({ dataDir, owners: ['boss'], registrationMode: 'open' });
    tools = kit(host);
    expect((await tools.send('GET', '/api/auth/config')).json()).toEqual({ registrationMode: 'invite' });
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('removing an account keeps its messages under "Deleted user" and frees its name', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-owner-remove-'));
  const host = await createNexusServer({ dataDir, owners: ['boss'], registrationMode: 'open' });
  const { send, register, login } = kit(host);
  try {
    const boss = await register('boss');
    const sam = await register('sam');
    const kim = await register('kim');
    const group = (
      await send('POST', '/api/conversations', sam.cookie, { userIds: [boss.id, kim.id] })
    ).json();
    expect(
      (
        await send('POST', `/api/messages/conversation/${group.id}`, sam.cookie, {
          body: 'hello from sam',
          clientNonce: randomUUID(),
          mentionRefs: [],
        })
      ).statusCode,
    ).toBe(200);
    const server = (await send('POST', '/api/servers', kim.cookie, { name: 'Kim’s place' })).json();

    // Kim owns a server: remove is refused (turning off still works).
    const refused = await send('DELETE', `/api/owner/accounts/${kim.id}`, boss.cookie);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toContain('Kim’s place');
    expect(server.id).toBeTruthy();

    expect((await send('DELETE', `/api/owner/accounts/${sam.id}`, boss.cookie)).statusCode).toBe(200);
    expect((await login('sam')).statusCode).toBe(401);
    expect((await send('GET', '/api/bootstrap', sam.cookie)).statusCode).toBe(401);
    const history = JSON.stringify(
      (await send('GET', `/api/messages/conversation/${group.id}`, boss.cookie)).json(),
    );
    expect(history).toContain('hello from sam');
    const accounts = (await send('GET', '/api/owner/accounts', boss.cookie)).json().accounts;
    expect(accounts.some((entry: { user: { id: string } }) => entry.user.id === sam.id)).toBe(false);
    expect((await send('GET', '/api/owner/health', boss.cookie)).json().accounts).toBe(2);
    // Sam left the group (the owner passed on) and the name can be taken again.
    const bootstrap = JSON.stringify((await send('GET', '/api/bootstrap', boss.cookie)).json());
    expect(bootstrap).toContain('Deleted user');
    expect(bootstrap).not.toContain('"username":"sam"');
    expect((await register('sam')).reply.statusCode).toBe(200);
    expect((await send('DELETE', `/api/owner/accounts/${sam.id}`, boss.cookie)).statusCode).toBe(404);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('0.81.1 (security): the Owner page stays with the account that held the owner name, not whoever takes it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-owner-name-'));
  let host = await createNexusServer({ dataDir, owners: ['boss', 'spare'], registrationMode: 'open' });
  try {
    let tools = kit(host);
    const boss = await tools.register('boss');
    const sam = await tools.register('sam');
    // A member can't rename into an owner name, even one nobody holds yet.
    expect((await tools.send('PUT', '/api/me/username', sam.cookie, { username: 'Spare' })).statusCode).toBe(409);
    // The owner renames away and still runs the server; the freed name gives nothing and can't be taken.
    expect((await tools.send('PUT', '/api/me/username', boss.cookie, { username: 'boss_two' })).statusCode).toBe(
      200,
    );
    expect((await tools.send('GET', '/api/owner/health', boss.cookie)).statusCode).toBe(200);
    expect((await tools.send('PUT', '/api/me/username', sam.cookie, { username: 'boss' })).statusCode).toBe(409);
    expect((await tools.register('BOSS')).reply.statusCode).toBe(409);
    expect((await tools.send('GET', '/api/owner/health', sam.cookie)).statusCode).toBe(403);
    // It stays after a restart.
    await host.stop();
    host = await createNexusServer({ dataDir, owners: ['boss', 'spare'], registrationMode: 'open' });
    tools = kit(host);
    expect((await tools.send('GET', '/api/owner/health', boss.cookie)).statusCode).toBe(200);
    expect((await tools.send('GET', '/api/owner/health', sam.cookie)).statusCode).toBe(403);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
