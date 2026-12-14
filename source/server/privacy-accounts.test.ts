// 0.81.1 (security): invisible gives nothing away, a removed account's name can't be taken first (which blocked
// the removal), and a direct chat never keeps a title the person who started it picked.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { openDatabase } from './db';
import { createNexusServer, HOST_PRIVACY } from './index';
import { DIRECT_CHAT_NAMES_MIGRATION, migrations } from './migrations';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Person = { id: string; cookie: string; username: string };

const kit = (host: Host) => {
  const send = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, cookie?: string, payload?: object) =>
    host.app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  const register = async (username: string): Promise<Person> => {
    const reply = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'tester-password-1',
    });
    expect(reply.statusCode).toBe(200);
    return { id: reply.json().user.id, cookie: String(reply.headers['set-cookie']).split(';')[0], username };
  };
  const befriend = async (a: Person, b: Person) => {
    expect((await send('POST', '/api/friends/requests', a.cookie, { username: b.username })).statusCode).toBe(200);
    expect((await send('POST', `/api/friends/${a.id}/accept`, b.cookie)).statusCode).toBe(200);
  };
  return { send, register, befriend };
};

test('0.81.1 (security): an invisible person shows nobody that they are idle, playing or closing the app', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-invisible-'));
  const host = await createNexusServer({ dataDir, port: 0, privacy: HOST_PRIVACY });
  const sockets: Socket[] = [];
  try {
    const { send, register, befriend } = kit(host);
    const [alice, bob, eve] = await Promise.all(['inv_alice', 'inv_bob', 'inv_eve'].map(register));
    await befriend(alice, bob);
    expect((await send('POST', `/api/blocks/${eve.id}`, bob.cookie)).statusCode).toBe(200);
    expect((await send('PATCH', '/api/me', bob.cookie, { status: 'invisible' })).statusCode).toBe(200);
    const address = await host.start();
    const live = async (who: Person) => {
      const socket = connect(address, { extraHeaders: { cookie: who.cookie }, transports: ['websocket'] });
      sockets.push(socket);
      const events: { name: string; value: { userId?: string } }[] = [];
      socket.onAny((name, value) => events.push({ name, value }));
      await new Promise<void>((resolve, reject) => {
        socket.once('voice:snapshot', () => resolve());
        socket.once('connect_error', reject);
      });
      return { socket, events, about: (name: string) => events.filter((e) => e.name === name && e.value?.userId === bob.id) };
    };
    const [aliceLive, eveLive, bobLive] = [await live(alice), await live(eve), await live(bob)];
    const awayAs = async (viewer: Person) =>
      (await send('GET', '/api/users?q=inv_bob', viewer.cookie)).json().find((u: { id: string }) => u.id === bob.id)
        ?.away;

    // Bob's PC goes idle: he sees it himself, his friend still can't tell him from someone offline.
    bobLive.socket.emit('presence:away', { away: true });
    await vi.waitFor(async () => expect(await awayAs(bob)).toBe(true));
    expect(await awayAs(alice)).toBe(false);

    // He starts and stops a game, starts another and closes the app: only his own apps hear of it.
    const game = { key: 'steam:730', name: 'Counter-Strike 2', storeUrl: null };
    expect((await send('PUT', '/api/games/playing', bob.cookie, { game })).statusCode).toBe(200);
    expect((await send('PUT', '/api/games/playing', bob.cookie, { game: null })).statusCode).toBe(200);
    await vi.waitFor(() => expect(bobLive.about('user:updated').length).toBeGreaterThanOrEqual(2));
    expect((await send('PUT', '/api/games/playing', bob.cookie, { game })).statusCode).toBe(200);
    bobLive.socket.disconnect();
    await vi.waitFor(async () => expect(await awayAs(bob)).toBe(false));
    // Anything sent to them before this answer has arrived by now.
    for (const { socket } of [aliceLive, eveLive]) await socket.emitWithAck('call:check', {});
    expect(eveLive.about('user:updated')).toEqual([]);
    expect(aliceLive.about('user:updated')).toEqual([]);
    expect(aliceLive.about('presence:changed')).toEqual([]);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('0.81.1 (security): a visible person’s games reach only the people who see them online', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-games-audience-'));
  const host = await createNexusServer({ dataDir, port: 0, privacy: HOST_PRIVACY });
  const sockets: Socket[] = [];
  try {
    const { send, register, befriend } = kit(host);
    const [alice, bob, eve, sam] = await Promise.all(['aud_alice', 'aud_bob', 'aud_eve', 'aud_sam'].map(register));
    await befriend(alice, bob);
    await befriend(eve, bob);
    expect((await send('POST', `/api/blocks/${eve.id}`, bob.cookie)).statusCode).toBe(200);
    const address = await host.start();
    const listen = async (who: Person) => {
      const socket = connect(address, { extraHeaders: { cookie: who.cookie }, transports: ['websocket'] });
      sockets.push(socket);
      const heard: string[] = [];
      socket.on('user:updated', ({ userId }: { userId: string }) => heard.push(userId));
      await new Promise<void>((resolve, reject) => {
        socket.once('voice:snapshot', () => resolve());
        socket.once('connect_error', reject);
      });
      return { socket, heard };
    };
    const [aliceEar, eveEar, samEar] = [await listen(alice), await listen(eve), await listen(sam)];
    const game = { key: 'steam:730', name: 'Counter-Strike 2', storeUrl: null };
    expect((await send('PUT', '/api/games/playing', bob.cookie, { game })).statusCode).toBe(200);
    await vi.waitFor(() => expect(aliceEar.heard).toContain(bob.id));
    for (const { socket } of [eveEar, samEar]) await socket.emitWithAck('call:check', {});
    // Eve was blocked; Sam isn't a friend (friends-only presence).
    expect(eveEar.heard).not.toContain(bob.id);
    expect(samEar.heard).not.toContain(bob.id);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('0.81.1 (security): taking the name a removed account gets doesn’t stop the removal', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-removed-name-'));
  const host = await createNexusServer({ dataDir });
  try {
    const { send, register } = kit(host);
    const victim = await register('del_victim');
    // The old name was "deleted_" and the first 12 hex characters of the (public) id: anyone could sign up as it.
    await register(`deleted_${victim.id.replace(/-/g, '').slice(0, 12)}`);
    expect(
      (await send('POST', '/api/account/delete', victim.cookie, { password: 'tester-password-1' })).statusCode,
    ).toBe(200);
    expect(
      (await send('POST', '/api/auth/login', undefined, { username: 'del_victim', password: 'tester-password-1' }))
        .statusCode,
    ).toBe(401);
    const { username } = host.database.sqlite.prepare('SELECT username FROM users WHERE id=?').get(victim.id) as {
      username: string;
    };
    // Sign-up and renaming only take letters, numbers and _: nobody can hold this name first.
    expect(username).not.toMatch(/^[a-zA-Z0-9_]+$/);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('0.81.1 (security): a direct chat never keeps a title its starter picked', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-dm-title-'));
  const host = await createNexusServer({ dataDir });
  try {
    const { send, register, befriend } = kit(host);
    const [mallory, alice] = await Promise.all(['dm_mallory', 'dm_alice'].map(register));
    await befriend(mallory, alice);
    const started = await send('POST', '/api/conversations', mallory.cookie, {
      userIds: [alice.id],
      name: 'Orbit Security Team',
    });
    expect(started.statusCode).toBe(200);
    expect(host.database.sqlite.prepare('SELECT name FROM conversations WHERE id=?').get(started.json().id)).toEqual({
      name: null,
    });
    const seen = (await send('GET', '/api/bootstrap', alice.cookie)).json();
    expect(seen.conversations.find((c: { id: string }) => c.id === started.json().id)?.name ?? null).toBeNull();
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('0.81.1 (security): upgrading clears titles already stored on direct chats (group names stay)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-dm-title-upgrade-'));
  const [dmId, groupId] = [randomUUID(), randomUUID()];
  try {
    const legacy = new DatabaseSync(join(dataDir, 'nexus.db'));
    legacy.exec('PRAGMA foreign_keys = ON');
    legacy.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    const upTo = migrations.indexOf(DIRECT_CHAT_NAMES_MIGRATION);
    expect(upTo).toBeGreaterThan(0);
    migrations.slice(0, upTo).forEach((migration, index) => {
      legacy.exec(migration);
      legacy.prepare('INSERT INTO schema_migrations (version,applied_at) VALUES (?,?)').run(index + 1, 1);
    });
    const insert = legacy.prepare('INSERT INTO conversations (id,name,kind,created_at) VALUES (?,?,?,1)');
    insert.run(dmId, 'Orbit Security Team', 'dm');
    insert.run(groupId, 'Friday games', 'group');
    legacy.close();

    const { sqlite, close } = await openDatabase(dataDir);
    try {
      const nameOf = (id: string) => (sqlite.prepare('SELECT name FROM conversations WHERE id=?').get(id) as {
        name: string | null;
      }).name;
      expect(nameOf(dmId)).toBeNull();
      expect(nameOf(groupId)).toBe('Friday games');
    } finally {
      close();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});
