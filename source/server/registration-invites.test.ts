import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer, registrationModeFromEnv } from './index';
import { migrations } from './migrations';

const inviteScript = resolve('scripts/create-registration-invite.mjs');
const account = (username: string, invitationCode?: string) => ({
  username,
  displayName: username,
  password: 'test-password-123',
  ...(invitationCode === undefined ? {} : { invitationCode }),
});

function issueInvite(dataDir: string, hours?: number) {
  const args = [inviteScript, dataDir, ...(hours === undefined ? [] : ['--hours', String(hours)])];
  const output = execFileSync(process.execPath, args, { encoding: 'utf8' });
  const code = output.match(/Invitation code: ([A-Za-z0-9_-]{43})/)?.[1];
  if (!code) throw new Error('Invite command did not return a code');
  return code;
}

test('registration mode is strict and open mode keeps local sign-up available', async () => {
  expect(registrationModeFromEnv({})).toBe('open');
  expect(registrationModeFromEnv({}, true)).toBe('invite');
  expect(registrationModeFromEnv({}, false, '0.0.0.0')).toBe('invite');
  expect(registrationModeFromEnv({}, false, '::')).toBe('invite');
  expect(registrationModeFromEnv({ NEXUS_REGISTRATION_MODE: 'open' }, false, '0.0.0.0')).toBe('open');
  expect(registrationModeFromEnv({ NEXUS_REGISTRATION_MODE: 'open' }, true)).toBe('open');
  expect(registrationModeFromEnv({ NEXUS_REGISTRATION_MODE: 'invite' })).toBe('invite');
  expect(() => registrationModeFromEnv({ NEXUS_REGISTRATION_MODE: 'public' })).toThrow(
    'NEXUS_REGISTRATION_MODE must be open or invite',
  );
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-open-registration-'));
  try {
    const server = await createNexusServer({ dataDir });
    try {
      const config = await server.app.inject({ method: 'GET', url: '/api/auth/config' });
      expect(config.json()).toEqual({ registrationMode: 'open' });
      const registered = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: account('openuser'),
      });
      expect(registered.statusCode).toBe(200);
    } finally {
      await server.stop();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});

test('public origin requires an invitation when registration mode is unspecified', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-public-registration-'));
  try {
    const server = await createNexusServer({ dataDir, publicOrigin: 'https://chat.example.com' });
    try {
      const headers = { host: 'chat.example.com', origin: 'https://chat.example.com' };
      const config = await server.app.inject({ method: 'GET', url: '/api/auth/config', headers });
      expect(config.json()).toEqual({ registrationMode: 'invite' });
      const registered = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers,
        payload: account('publicuser'),
      });
      expect(registered.statusCode).toBe(403);
      expect(server.database.sqlite.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 0 });
    } finally {
      await server.stop();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});

test('invite mode requires one valid code for each new account and redeems atomically', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-invite-registration-'));
  try {
    const server = await createNexusServer({ dataDir, registrationMode: 'invite' });
    try {
      const register = (username: string, invitationCode?: string) =>
        server.app.inject({
          method: 'POST',
          url: '/api/auth/register',
          payload: account(username, invitationCode),
        });
      expect((await server.app.inject({ method: 'GET', url: '/api/auth/config' })).json()).toEqual({
        registrationMode: 'invite',
      });
      expect((await register('firstmissing')).statusCode).toBe(403);
      expect((await register('firstinvalid', 'invalid')).statusCode).toBe(403);
      expect(server.database.sqlite.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 0 });

      const firstCode = issueInvite(dataDir);
      const digest = createHash('sha256').update(`nexus-registration-invite-v1\0${firstCode}`).digest('hex');
      const stored = server.database.sqlite
        .prepare('SELECT token_hash,expires_at,consumed_at FROM registration_invites')
        .get() as { token_hash: string; expires_at: number; consumed_at: number | null };
      expect(stored.token_hash).toBe(digest);
      expect(stored.token_hash).not.toContain(firstCode);
      expect(stored.consumed_at).toBeNull();
      expect(stored.expires_at).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);

      const first = await register('firstuser', firstCode);
      expect(first.statusCode).toBe(200);
      expect(first.headers['set-cookie']).toBeTruthy();
      expect((await register('replayuser', firstCode)).statusCode).toBe(403);
      expect(server.database.sqlite.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 1 });

      const collisionCode = issueInvite(dataDir);
      expect((await register('firstuser', collisionCode)).statusCode).toBe(409);
      expect((await register('seconduser', collisionCode)).statusCode).toBe(200);

      const concurrentCode = issueInvite(dataDir);
      const concurrent = await Promise.all([
        register('concurrentone', concurrentCode),
        register('concurrenttwo', concurrentCode),
      ]);
      expect(concurrent.map((result) => result.statusCode).sort()).toEqual([200, 403]);
      expect(server.database.sqlite.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 3 });
    } finally {
      await server.stop();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});

test('expired invitation codes cannot create accounts', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-expired-invite-'));
  try {
    const server = await createNexusServer({ dataDir, registrationMode: 'invite' });
    try {
      const expiredCode = issueInvite(dataDir, 1);
      const expiredHash = createHash('sha256')
        .update(`nexus-registration-invite-v1\0${expiredCode}`)
        .digest('hex');
      // Expire it 1 ms after it was made (it must still be later than created_at), then let that moment pass.
      server.database.sqlite
        .prepare('UPDATE registration_invites SET expires_at=created_at+1 WHERE token_hash=?')
        .run(expiredHash);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: account('expireduser', expiredCode),
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: 'Invalid or expired invitation code' });
      expect(server.database.sqlite.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 0 });
    } finally {
      await server.stop();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});

test('a database error after redemption rolls back the account and invitation', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-invite-rollback-'));
  try {
    const server = await createNexusServer({ dataDir, registrationMode: 'invite' });
    try {
      const code = issueInvite(dataDir);
      const hash = createHash('sha256').update(`nexus-registration-invite-v1\0${code}`).digest('hex');
      server.database.sqlite.exec(`CREATE TRIGGER reject_test_settings BEFORE INSERT ON user_settings
        BEGIN SELECT RAISE(ABORT, 'test settings failure'); END;`);
      const failed = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: account('rollbackuser', code),
      });
      expect(failed.statusCode).toBe(500);
      expect(server.database.sqlite.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 0 });
      expect(
        server.database.sqlite
          .prepare('SELECT consumed_at FROM registration_invites WHERE token_hash=?')
          .get(hash),
      ).toEqual({ consumed_at: null });
      server.database.sqlite.exec('DROP TRIGGER reject_test_settings');
      const retried = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: account('rollbackuser', code),
      });
      expect(retried.statusCode).toBe(200);
      const knownWithoutCode = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: account('rollbackuser'),
      });
      const unknownWithoutCode = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: account('notregistered'),
      });
      expect(knownWithoutCode.statusCode).toBe(403);
      expect(knownWithoutCode.json()).toEqual(unknownWithoutCode.json());
    } finally {
      await server.stop();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});

test('old databases migrate without changing existing accounts', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-invite-upgrade-'));
  try {
    const legacy = new DatabaseSync(join(dataDir, 'nexus.db'));
    try {
      legacy.exec('PRAGMA foreign_keys=ON');
      legacy.exec(
        'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
      );
      migrations.slice(0, -1).forEach((migration, index) => {
        legacy.exec(migration);
        legacy.prepare('INSERT INTO schema_migrations (version,applied_at) VALUES (?,?)').run(index + 1, 1);
      });
      legacy
        .prepare('INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
        .run('legacy-id', 'legacyuser', 'Legacy User', 'unused', 1);
    } finally {
      legacy.close();
    }
    const server = await createNexusServer({ dataDir, registrationMode: 'invite' });
    try {
      expect(
        server.database.sqlite.prepare('SELECT username FROM users WHERE id=?').get('legacy-id'),
      ).toEqual({
        username: 'legacyuser',
      });
      expect(
        server.database.sqlite.prepare('SELECT max(version) AS version FROM schema_migrations').get(),
      ).toEqual({
        version: migrations.length,
      });
      const code = issueInvite(dataDir);
      const created = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: account('newuser', code),
      });
      expect(created.statusCode).toBe(200);
    } finally {
      await server.stop();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});

test('invite command rejects bad expiry without creating an invite', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-invite-cli-'));
  try {
    const server = await createNexusServer({ dataDir, registrationMode: 'invite' });
    try {
      const result = spawnSync(process.execPath, [inviteScript, dataDir, '--hours', '721'], {
        encoding: 'utf8',
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Expiration must be between 1 and 720 whole hours');
      expect(server.database.sqlite.prepare('SELECT count(*) AS n FROM registration_invites').get()).toEqual({
        n: 0,
      });
    } finally {
      await server.stop();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});
