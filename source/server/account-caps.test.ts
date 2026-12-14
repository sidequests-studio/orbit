// 0.81.1 (security): a game library that keeps only what it shows, a cap on how many servers one account is in,
// and edits that share the spam cooldown of sends.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Person = { id: string; cookie: string };
// The cap index.ts sets (MAX_SERVER_MEMBERSHIPS); servers you own count.
const MEMBERSHIPS = 200;

const withHost = async (spamCooldown: boolean, run: (host: Host) => Promise<void>) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-account-caps-'));
  const host = await createNexusServer({ dataDir, port: 0, spamCooldown });
  try {
    await run(host);
  } finally {
    vi.restoreAllMocks();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
};
const call = (host: Host, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, cookie: string, payload?: object) =>
  host.app.inject({ method, url, headers: { cookie }, payload });
const register = async (host: Host, username: string): Promise<Person> => {
  const reply = await call(host, 'POST', '/api/auth/register', '', {
    username,
    displayName: username,
    password: 'test-password-123',
  });
  expect(reply.statusCode).toBe(200);
  return { id: reply.json().user.id, cookie: String(reply.headers['set-cookie']).split(';')[0] };
};

test('the game library keeps only the newest 200 games, so new keys cannot pile up icons without end', () =>
  withHost(false, async (host) => {
    const ana = await register(host, 'caps_games');
    const icon = `data:image/png;base64,${'A'.repeat(15_000)}`;
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now');
    for (let index = 0; index <= 200; index++) {
      clock.mockReturnValue(start + index * 1000);
      const reply = await call(host, 'PUT', '/api/games/playing', ana.cookie, {
        game: { key: `test:${index}`, name: `Game ${index}`, storeUrl: null, icon },
      });
      expect(reply.statusCode).toBe(200);
    }
    clock.mockRestore();
    const rows = host.database.sqlite
      .prepare('SELECT game_key FROM user_games WHERE user_id=?')
      .all(ana.id) as { game_key: string }[];
    const keys = new Set(rows.map((row) => row.game_key));
    expect(rows).toHaveLength(200);
    // The oldest went; the one played now (and the rest the library shows) stay.
    expect(keys.has('test:0')).toBe(false);
    expect(keys.has('test:1')).toBe(true);
    expect(keys.has('test:200')).toBe(true);
    const library = await call(host, 'GET', `/api/users/${ana.id}/games`, ana.cookie);
    expect(library.json().games).toHaveLength(200);
  }));

test('one account can be in at most 200 servers, by invite, by approval or by making one', () =>
  withHost(false, async (host) => {
    const owner = await register(host, 'caps_owner');
    const joiner = await register(host, 'caps_joiner');
    const filler = await register(host, 'caps_filler');
    const server = async () => {
      const made = await call(host, 'POST', '/api/servers', owner.cookie, { name: 'Caps' });
      expect(made.statusCode).toBe(200);
      const id = made.json().id as string;
      const invite = await call(host, 'POST', `/api/servers/${id}/invites`, owner.cookie, {});
      expect(invite.statusCode).toBe(200);
      return { id, code: invite.json().code as string };
    };
    const join = (code: string) => call(host, 'POST', `/api/invites/${code}/join`, joiner.cookie, {});
    const [a, b, c, d, gated] = [await server(), await server(), await server(), await server(), await server()];
    const rules = await call(host, 'PUT', `/api/servers/${gated.id}/join-rules`, owner.cookie, {
      approval: true,
      question: '',
      answer: '',
    });
    expect(rules.statusCode).toBe(200);
    // The joiner is already in 197 other servers.
    const sqlite = host.database.sqlite;
    const addServer = sqlite.prepare('INSERT INTO servers (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)');
    const addMember = sqlite.prepare(
      "INSERT INTO server_members (server_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
    );
    for (let index = 0; index < MEMBERSHIPS - 3; index++) {
      const id = randomUUID();
      addServer.run(id, `Filler ${index}`, filler.id, Date.now());
      addMember.run(id, joiner.id, Date.now());
    }
    // Asking to join waits for approval (not a member yet); three invites take them to the cap.
    expect((await join(gated.code)).statusCode).toBe(202);
    expect((await join(a.code)).statusCode).toBe(200);
    expect((await join(b.code)).statusCode).toBe(200);
    const count = () =>
      (sqlite.prepare('SELECT COUNT(*) AS n FROM server_members WHERE user_id=?').get(joiner.id) as { n: number }).n;
    expect(count()).toBe(MEMBERSHIPS - 1);
    expect((await join(c.code)).statusCode).toBe(200);
    expect(count()).toBe(MEMBERSHIPS);
    const refused = await join(d.code);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toMatch(/200 servers/);
    // A server they're already in still opens by its invite.
    expect((await join(a.code)).statusCode).toBe(200);
    // Approving them is refused too, and the request stays for later.
    const approve = await call(host, 'POST', `/api/servers/${gated.id}/join-requests/${joiner.id}`, owner.cookie, {
      approve: true,
    });
    expect(approve.statusCode).toBe(409);
    expect(approve.json().error).toMatch(/200 servers/);
    const waiting = await call(host, 'GET', `/api/servers/${gated.id}/join-requests`, owner.cookie);
    expect(waiting.json()).toHaveLength(1);
    // Making a server adds one too.
    const own = await call(host, 'POST', '/api/servers', joiner.cookie, { name: 'Mine' });
    expect(own.statusCode).toBe(403);
    expect(own.json().error).toMatch(/200 servers/);
    expect(count()).toBe(MEMBERSHIPS);
  }));

test('edits share the spam cooldown of sends, while a single edit still works', () =>
  withHost(true, async (host) => {
    const ana = await register(host, 'caps_edit_ana');
    const ben = await register(host, 'caps_edit_ben');
    const chat = await call(host, 'POST', '/api/conversations', ana.cookie, { userIds: [ben.id] });
    const chatId = chat.json().id as string;
    const sent = await call(host, 'POST', `/api/messages/conversation/${chatId}`, ana.cookie, {
      body: 'first',
      mentionRefs: [],
      clientNonce: randomUUID(),
    });
    expect(sent.statusCode).toBe(200);
    const edit = (body: string) =>
      call(host, 'PATCH', `/api/messages/${sent.json().id}`, ana.cookie, { body, mentionRefs: [] });
    // One send and five edits fit in 5 s; the sixth edit (the seventh action) is held back.
    const statuses: number[] = [];
    for (let index = 0; index < 6; index++) statuses.push((await edit(`edit ${index}`)).statusCode);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    // While cooling down, neither edits nor sends go through; someone else isn't affected.
    const held = await edit('again');
    expect(held.statusCode).toBe(429);
    expect(held.json().error).toMatch(/Cooling down/);
    expect(
      (
        await call(host, 'POST', `/api/messages/conversation/${chatId}`, ana.cookie, {
          body: 'more',
          mentionRefs: [],
          clientNonce: randomUUID(),
        })
      ).statusCode,
    ).toBe(429);
    expect(
      (
        await call(host, 'POST', `/api/messages/conversation/${chatId}`, ben.cookie, {
          body: 'hi',
          mentionRefs: [],
          clientNonce: randomUUID(),
        })
      ).statusCode,
    ).toBe(200);
  }));
