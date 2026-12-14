// 0.81 (Day 1, gap day): pronouns, mutual servers and friends, private notes, and deleting your own account.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Person = { id: string; cookie: string };
const kit = (host: Host) => {
  const send = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    cookie?: string,
    payload?: object,
  ) => host.app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  const register = async (username: string): Promise<Person> => {
    const reply = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'tester-password-1',
    });
    expect(reply.statusCode).toBe(200);
    return { id: reply.json().user.id, cookie: String(reply.headers['set-cookie']).split(';')[0] };
  };
  const befriend = async (first: Person, second: Person, secondName: string) => {
    expect(
      (await send('POST', '/api/friends/requests', first.cookie, { username: secondName })).statusCode,
    ).toBe(200);
    expect((await send('POST', `/api/friends/${first.id}/accept`, second.cookie)).statusCode).toBe(200);
  };
  return { send, register, befriend };
};
const withHost = async (run: (host: Host) => Promise<void>, owners?: string[]) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-profile-extras-'));
  const host = await createNexusServer({ dataDir, owners, registrationMode: 'open' });
  try {
    await run(host);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
};

test('pronouns are trimmed, one line, at most 40 characters, and everyone sees them', () =>
  withHost(async (host) => {
    const { send, register } = kit(host);
    const amy = await register('pron_amy');
    const ben = await register('pron_ben');
    const set = (pronouns: string) => send('PATCH', '/api/me', amy.cookie, { pronouns });

    expect((await set('  she/her  ')).json().pronouns).toBe('she/her');
    expect((await set('x'.repeat(41))).statusCode).toBe(400);
    expect((await set('she\nher')).statusCode).toBe(400);
    const seen = (await send('GET', '/api/users?q=pron_amy', ben.cookie)).json();
    expect(seen[0].pronouns).toBe('she/her');
    expect((await set('')).json().pronouns).toBe('');
  }));

test('mutuals list only the servers and friends both people have; strangers and blocks share nothing', () =>
  withHost(async (host) => {
    const { send, register, befriend } = kit(host);
    const amy = await register('mut_amy');
    const ben = await register('mut_ben');
    const cat = await register('mut_cat');
    const dan = await register('mut_dan');
    const eve = await register('mut_eve');
    const shared = (await send('POST', '/api/servers', amy.cookie, { name: 'Shared place' })).json().id;
    await send('POST', '/api/servers', amy.cookie, { name: 'Amy only' });
    await send('POST', '/api/servers', ben.cookie, { name: 'Ben only' });
    const invite = (await send('POST', `/api/servers/${shared}/invites`, amy.cookie)).json();
    expect((await send('POST', `/api/invites/${invite.code}/join`, ben.cookie)).statusCode).toBe(200);
    await befriend(amy, dan, 'mut_dan');
    await befriend(ben, dan, 'mut_dan');
    await befriend(amy, eve, 'mut_eve'); // Amy's friend only
    const mutuals = (viewer: Person, of: Person) => send('GET', `/api/users/${of.id}/mutuals`, viewer.cookie);

    expect((await mutuals(amy, ben)).json()).toEqual({ serverIds: [shared], friendIds: [dan.id] });
    expect((await mutuals(ben, amy)).json()).toEqual({ serverIds: [shared], friendIds: [dan.id] });
    expect((await mutuals(amy, cat)).json()).toEqual({ serverIds: [], friendIds: [] });
    expect((await send('GET', `/api/users/${randomUUID()}/mutuals`, amy.cookie)).statusCode).toBe(404);
    expect((await send('GET', `/api/users/${ben.id}/mutuals`)).statusCode).toBe(401);

    expect((await send('POST', `/api/blocks/${amy.id}`, ben.cookie)).statusCode).toBe(200);
    expect((await mutuals(amy, ben)).json()).toEqual({ serverIds: [], friendIds: [] });
    expect((await mutuals(ben, amy)).json()).toEqual({ serverIds: [], friendIds: [] });
  }));

test('a private note is read only by its writer, up to 256 characters, and an empty one is cleared', () =>
  withHost(async (host) => {
    const { send, register } = kit(host);
    const amy = await register('note_amy');
    const ben = await register('note_ben');
    const cat = await register('note_cat');
    const note = (viewer: Person, of: Person) => send('GET', `/api/users/${of.id}/note`, viewer.cookie);
    const write = (viewer: Person, of: Person, text: string) =>
      send('PUT', `/api/users/${of.id}/note`, viewer.cookie, { note: text });

    expect((await write(amy, ben, 'Met at the chess club')).json()).toEqual({
      note: 'Met at the chess club',
    });
    expect((await note(amy, ben)).json().note).toBe('Met at the chess club');
    // Nobody else reaches it: not the person it's about, not anyone else, not in any profile or start-up data.
    expect((await note(ben, ben)).json().note).toBe('');
    expect((await note(cat, ben)).json().note).toBe('');
    for (const viewer of [ben, cat])
      expect((await send('GET', '/api/bootstrap', viewer.cookie)).body).not.toContain('chess club');
    expect((await send('GET', '/api/users?q=note_ben', cat.cookie)).body).not.toContain('chess club');

    expect((await write(amy, ben, 'x'.repeat(257))).statusCode).toBe(400);
    expect((await write(amy, ben, 'x'.repeat(256))).statusCode).toBe(200);
    expect((await write(amy, ben, '   ')).json()).toEqual({ note: '' });
    expect((await note(amy, ben)).json().note).toBe('');
    expect((await write(amy, { id: randomUUID(), cookie: '' }, 'hi')).statusCode).toBe(404);
  }));

test('deleting your account needs your password, no servers of your own, and not running the host', () =>
  withHost(
    async (host) => {
      const { send, register } = kit(host);
      const boss = await register('boss');
      const sam = await register('del_sam');
      const kim = await register('del_kim');
      const remove = (person: Person, password: string) =>
        send('POST', '/api/account/delete', person.cookie, { password });
      await send('PATCH', '/api/me', sam.cookie, { pronouns: 'he/him', bio: 'Hello there' });
      await send('PUT', `/api/users/${boss.id}/note`, sam.cookie, { note: 'runs the place' });
      const group = (
        await send('POST', '/api/conversations', sam.cookie, { userIds: [boss.id, kim.id] })
      ).json();
      await send('POST', `/api/messages/conversation/${group.id}`, sam.cookie, {
        body: 'hello from sam',
        clientNonce: randomUUID(),
        mentionRefs: [],
      });
      const otherDevice = String(
        (
          await send('POST', '/api/auth/login', undefined, {
            username: 'del_sam',
            password: 'tester-password-1',
          })
        ).headers['set-cookie'],
      ).split(';')[0];
      const kimsServer = (await send('POST', '/api/servers', kim.cookie, { name: 'Kim’s place' })).json();

      expect((await remove(sam, 'not-the-password')).statusCode).toBe(401);
      const owns = await remove(kim, 'tester-password-1');
      expect(owns.statusCode).toBe(409);
      expect(owns.json().error).toContain('Kim’s place');
      expect((await remove(boss, 'tester-password-1')).statusCode).toBe(403);

      // 0.82 (legal): what only Sam had goes with the account.
      const sql = host.database.sqlite;
      sql.prepare("INSERT INTO reminders (id, user_id, scope_type, scope_id, text, due_at, created_at) VALUES ('r1', ?, 'conversation', ?, 'buy milk', 1, 1)").run(sam.id, group.id);
      sql.prepare("INSERT INTO scheduled_messages (id, user_id, scope_type, scope_id, body, send_at, created_at) VALUES ('s1', ?, 'conversation', ?, 'later', 9999999999999, 1)").run(sam.id, group.id);
      sql.prepare("INSERT INTO user_games (user_id, game_key, name, last_played_at) VALUES (?, 'g', 'Game', 1)").run(sam.id);
      sql.prepare("INSERT INTO status_timers (user_id, until, restore) VALUES (?, 9999999999999, 'online')").run(sam.id);
      const deleted = await remove(sam, 'tester-password-1');
      expect(deleted.statusCode).toBe(200);
      expect(String(deleted.headers['set-cookie'])).toContain('Max-Age=0');
      for (const cookie of [sam.cookie, otherDevice])
        expect((await send('GET', '/api/bootstrap', cookie)).statusCode).toBe(401);
      expect(
        (
          await send('POST', '/api/auth/login', undefined, {
            username: 'del_sam',
            password: 'tester-password-1',
          })
        ).statusCode,
      ).toBe(401);
      const seen = (await send('GET', '/api/bootstrap', boss.cookie)).json();
      const samNow = seen.users.find((entry: { id: string }) => entry.id === sam.id);
      expect(samNow).toMatchObject({ displayName: 'Deleted user', pronouns: '', bio: '' });
      expect(
        JSON.stringify((await send('GET', `/api/messages/conversation/${group.id}`, boss.cookie)).json()),
      ).toContain('hello from sam');
      expect(host.database.sqlite.prepare('SELECT COUNT(*) AS n FROM person_notes').get()).toEqual({ n: 0 });
      for (const table of ['reminders', 'scheduled_messages', 'user_games', 'status_timers'])
        expect(sql.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id=?`).get(sam.id)).toEqual({ n: 0 });

      // Once Kim's server is gone, Kim may go too.
      expect(
        (
          await send('DELETE', `/api/servers/${kimsServer.id}`, kim.cookie, {
            password: 'tester-password-1',
          })
        ).statusCode,
      ).toBe(200);
      expect((await remove(kim, 'tester-password-1')).statusCode).toBe(200);
    },
    ['boss'],
  ));
