import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createNexusServer } from './index';
import { migrations } from './migrations';

const testPassword = 'appearance-password-123';

test('accent preference is validated, account-specific, persisted, and resettable', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-appearance-settings-'));
  let server = await createNexusServer({ dataDir, port: 0 });
  const request = async (
    method: 'POST' | 'PATCH' | 'GET',
    url: string,
    payload?: object,
    cookie?: string,
  ) => {
    const response = await server.app.inject({
      method,
      url,
      payload,
      headers: cookie ? { cookie } : {},
    });
    return {
      status: response.statusCode,
      body: response.json() as any,
      cookie: response.headers['set-cookie']?.toString().split(';')[0],
    };
  };
  try {
    const alice = await request('POST', '/api/auth/register', {
      username: 'appearancealice',
      displayName: 'Appearance Alice',
      password: testPassword,
    });
    const bob = await request('POST', '/api/auth/register', {
      username: 'appearancebob',
      displayName: 'Appearance Bob',
      password: testPassword,
    });
    expect(alice.status).toBe(200);
    expect(bob.status).toBe(200);
    expect(
      (await request('GET', '/api/bootstrap', undefined, alice.cookie)).body.settings.accentColor,
    ).toBeNull();
    expect((await request('PATCH', '/api/settings', { accentColor: 'red' }, alice.cookie)).status).toBe(400);
    expect((await request('PATCH', '/api/settings', { accentColor: '#12345g' }, alice.cookie)).status).toBe(
      400,
    );
    expect((await request('PATCH', '/api/settings', { accentColor: '#9a33c4' }, alice.cookie)).status).toBe(
      200,
    );
    expect((await request('PATCH', '/api/settings', { theme: 'light' }, alice.cookie)).status).toBe(200);
    expect((await request('GET', '/api/bootstrap', undefined, alice.cookie)).body.settings).toMatchObject({
      theme: 'light',
      accentColor: '#9A33C4',
    });
    expect(
      (await request('GET', '/api/bootstrap', undefined, bob.cookie)).body.settings.accentColor,
    ).toBeNull();
    await server.stop();
    server = await createNexusServer({ dataDir, port: 0 });
    expect((await request('GET', '/api/bootstrap', undefined, alice.cookie)).body.settings.accentColor).toBe(
      '#9A33C4',
    );
    expect((await request('PATCH', '/api/settings', { accentColor: null }, alice.cookie)).status).toBe(200);
    expect(
      (await request('GET', '/api/bootstrap', undefined, alice.cookie)).body.settings.accentColor,
    ).toBeNull();
    expect(() =>
      server.database.sqlite
        .prepare('UPDATE user_settings SET accent_color=? WHERE user_id=?')
        .run('#ZZZZZZ', alice.body.user.id),
    ).toThrow();
  } finally {
    await server.stop();
    if (dirname(resolve(dataDir)) === resolve(tmpdir())) rmSync(dataDir, { recursive: true, force: true });
  }
});

test('existing settings rows migrate with the default accent intact', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-appearance-migration-'));
  try {
    const sqlite = new DatabaseSync(join(dataDir, 'nexus.db'));
    sqlite.exec(
      'PRAGMA foreign_keys = ON; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    migrations.slice(0, -1).forEach((migration, index) => {
      sqlite.exec(migration);
      sqlite.prepare('INSERT INTO schema_migrations (version,applied_at) VALUES (?,?)').run(index + 1, 1);
    });
    sqlite
      .prepare('INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
      .run('appearance-legacy-user', 'legacyappearance', 'Legacy Appearance', 'unused', 1);
    sqlite
      .prepare('INSERT INTO user_settings (user_id,theme,reduce_motion,notifications) VALUES (?,?,?,?)')
      .run('appearance-legacy-user', 'aurora', 1, 0);
    sqlite.close();
    const server = await createNexusServer({ dataDir, port: 0 });
    try {
      expect(
        server.database.sqlite
          .prepare('SELECT theme,accent_color,reduce_motion,notifications FROM user_settings WHERE user_id=?')
          .get('appearance-legacy-user'),
      ).toMatchObject({
        theme: 'aurora',
        accent_color: null,
        reduce_motion: 1,
        notifications: 0,
      });
    } finally {
      await server.stop();
    }
  } finally {
    if (dirname(resolve(dataDir)) === resolve(tmpdir())) rmSync(dataDir, { recursive: true, force: true });
  }
});
