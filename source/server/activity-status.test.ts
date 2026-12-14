import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { io as connect, type Socket } from 'socket.io-client';
import { createNexusServer } from './index';
import { migrations } from './migrations';

function removeTestDirectory(path: string) {
  if (dirname(resolve(path)) !== resolve(tmpdir())) throw new Error('Unsafe test directory');
  rmSync(path, { recursive: true, force: true });
}

const dataDir = mkdtempSync(join(tmpdir(), 'nexus-activity-status-'));
let server: Awaited<ReturnType<typeof createNexusServer>>;
let address = '';
let aliceCookie = '';
let bobCookie = '';
let aliceId = '';
let aliceSocket: Socket;
let bobSocket: Socket;

const request = async (method: 'GET' | 'PATCH', path: string, cookie?: string, payload?: object) => {
  const response = await server.app.inject({
    method,
    url: path,
    payload,
    headers: cookie ? { cookie } : {},
  });
  return { status: response.statusCode, body: response.json() as any };
};

function nextEvent<T>(socket: Socket, name: string, accepts: (value: T) => boolean) {
  return new Promise<T>((resolveEvent, reject) => {
    const timeout = setTimeout(() => {
      socket.off(name, onEvent);
      reject(new Error(`Timed out waiting for ${name}`));
    }, 4000);
    const onEvent = (value: T) => {
      if (!accepts(value)) return;
      clearTimeout(timeout);
      socket.off(name, onEvent);
      resolveEvent(value);
    };
    socket.on(name, onEvent);
  });
}

async function connectUser(cookie: string) {
  const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
  await new Promise<void>((resolveConnection, reject) => {
    socket.once('connect', () => resolveConnection());
    socket.once('connect_error', reject);
  });
  return socket;
}

beforeAll(async () => {
  server = await createNexusServer({ dataDir, port: 0 });
  for (const name of ['alice', 'bob']) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: name, displayName: name, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    if (name === 'alice') {
      aliceCookie = String(response.headers['set-cookie']).split(';')[0];
      aliceId = response.json().user.id;
    } else bobCookie = String(response.headers['set-cookie']).split(';')[0];
  }
  address = await server.start();
  bobSocket = await connectUser(bobCookie);
  aliceSocket = await connectUser(aliceCookie);
});

afterAll(async () => {
  aliceSocket?.disconnect();
  bobSocket?.disconnect();
  if (server) await server.stop();
  removeTestDirectory(dataDir);
});

test('activity is account-owned, bounded, and shared with signed-in clients', async () => {
  expect((await request('PATCH', '/api/me', undefined, { activityText: 'Private edit' })).status).toBe(401);
  const expiresAt = Date.now() + 60_000;
  const set = await request('PATCH', '/api/me', aliceCookie, {
    activityText: '  Building Orbit  ',
    activityExpiresAt: expiresAt,
  });
  expect(set.status).toBe(200);
  expect(set.body).toMatchObject({
    id: aliceId,
    activityText: 'Building Orbit',
    activityExpiresAt: expiresAt,
  });
  const bobView = await request('GET', '/api/bootstrap', bobCookie);
  expect(bobView.body.users.find((person: { id: string }) => person.id === aliceId)).toMatchObject({
    activityText: 'Building Orbit',
    activityExpiresAt: expiresAt,
  });
  expect((await request('PATCH', '/api/me', aliceCookie, { activityText: 'x'.repeat(141) })).status).toBe(
    400,
  );
  expect((await request('PATCH', '/api/me', aliceCookie, { activityText: 'two\nlines' })).status).toBe(400);
  expect((await request('PATCH', '/api/me', aliceCookie, { activityExpiresAt: Date.now() - 1 })).status).toBe(
    400,
  );
  expect(
    (await request('PATCH', '/api/me', aliceCookie, { activityExpiresAt: Date.now() + 31 * 86400000 }))
      .status,
  ).toBe(400);
  expect(
    (await request('PATCH', '/api/me', aliceCookie, { activityText: '', activityExpiresAt: expiresAt }))
      .status,
  ).toBe(400);
  const cleared = await request('PATCH', '/api/me', aliceCookie, { activityText: '' });
  expect(cleared.body).toMatchObject({ activityText: '', activityExpiresAt: null });
  expect((await request('PATCH', '/api/me', aliceCookie, { activityExpiresAt: expiresAt })).status).toBe(400);
  server.database.sqlite
    .prepare('UPDATE users SET activity_text=?,activity_expires_at=? WHERE id=?')
    .run('Expired text', Date.now() - 1, aliceId);
  expect(
    (await request('GET', '/api/bootstrap', bobCookie)).body.users.find(
      (person: { id: string }) => person.id === aliceId,
    ),
  ).toMatchObject({ activityText: '', activityExpiresAt: null });
  expect((await request('PATCH', '/api/me', aliceCookie, { activityExpiresAt: null })).body).toMatchObject({
    activityText: '',
    activityExpiresAt: null,
  });
  expect(
    server.database.sqlite.prepare('SELECT activity_text FROM users WHERE id=?').get(aliceId),
  ).toMatchObject({ activity_text: '' });
});

test('expiration clears stored activity and announces the change', async () => {
  const expiresAt = Date.now() + 1000;
  const set = await request('PATCH', '/api/me', aliceCookie, {
    activityText: 'Short break',
    activityExpiresAt: expiresAt,
  });
  expect(set.status).toBe(200);
  const expiredEvent = nextEvent<{ userId: string }>(
    bobSocket,
    'user:updated',
    ({ userId }) =>
      userId === aliceId &&
      (
        server.database.sqlite.prepare('SELECT activity_text FROM users WHERE id=?').get(aliceId) as {
          activity_text: string;
        }
      ).activity_text === '',
  );
  await expiredEvent;
  expect(
    (await request('GET', '/api/bootstrap', bobCookie)).body.users.find(
      (person: { id: string }) => person.id === aliceId,
    ),
  ).toMatchObject({
    activityText: '',
    activityExpiresAt: null,
  });
  expect(
    server.database.sqlite
      .prepare('SELECT activity_text,activity_expires_at FROM users WHERE id=?')
      .get(aliceId),
  ).toMatchObject({ activity_text: '', activity_expires_at: null });
});

test('switching invisibility updates connected users immediately', async () => {
  const hidden = nextEvent<{ userId: string; online: boolean }>(
    bobSocket,
    'presence:changed',
    (event) => event.userId === aliceId && !event.online,
  );
  expect((await request('PATCH', '/api/me', aliceCookie, { status: 'invisible' })).status).toBe(200);
  await hidden;
  const visible = nextEvent<{ userId: string; online: boolean }>(
    bobSocket,
    'presence:changed',
    (event) => event.userId === aliceId && event.online,
  );
  expect((await request('PATCH', '/api/me', aliceCookie, { status: 'online' })).status).toBe(200);
  await visible;
});

test('existing databases add activity fields without changing accounts', async () => {
  const oldDir = mkdtempSync(join(tmpdir(), 'nexus-activity-upgrade-'));
  try {
    const legacy = new DatabaseSync(join(oldDir, 'nexus.db'));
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
    const upgraded = await createNexusServer({ dataDir: oldDir, port: 0 });
    try {
      expect(
        upgraded.database.sqlite
          .prepare('SELECT username,activity_text,activity_expires_at FROM users WHERE id=?')
          .get('legacy-id'),
      ).toMatchObject({ username: 'legacyuser', activity_text: '', activity_expires_at: null });
      expect(upgraded.database.sqlite.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual({
        n: migrations.length,
      });
    } finally {
      await upgraded.stop();
    }
  } finally {
    removeTestDirectory(oldDir);
  }
});
