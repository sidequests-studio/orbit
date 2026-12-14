// 0.81.1 (security): a timeout reaches chat games, and one person can't flood message reports or problem reports.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import { MAX_OPEN_REPORTS } from './moderation';

type Account = { id: string; cookie: string };

async function host(prefix: string, owners: string[] = []) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-floods-${prefix}-`));
  const server = await createNexusServer({ dataDir, port: 0, owners });
  const call = async (who: Account, method: string, url: string, payload?: unknown, remoteAddress?: string) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { cookie: who.cookie },
      ...(remoteAddress ? { remoteAddress } : {}),
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  const register = async (username: string, remoteAddress?: string): Promise<Account> => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      ...(remoteAddress ? { remoteAddress } : {}),
      payload: { username, displayName: username, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    return { id: response.json().user.id, cookie: response.headers['set-cookie']!.toString().split(';')[0] };
  };
  /** A server owned by the first account, with the others joined through an invite. */
  const serverWith = async ([owner, ...others]: Account[]) => {
    const created = (await call(owner, 'POST', '/api/servers', { name: 'Club' })).body as {
      id: string;
      channelId: string;
    };
    const code = (await call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body.code;
    for (const person of others) expect((await call(person, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
    return created;
  };
  const done = async () => {
    await server.stop();
    removeTestTempDirectory(dataDir);
  };
  return { server, dataDir, call, register, serverWith, done };
}

// The rate limits count time with Date.now; the tests move it on instead of waiting.
let shift = 0;
const realNow = Date.now.bind(Date);
const moveClock = (ms: number) => {
  if (!vi.isMockFunction(Date.now)) vi.spyOn(Date, 'now').mockImplementation(() => realNow() + shift);
  shift += ms;
};
afterEach(() => {
  vi.restoreAllMocks();
  shift = 0;
});

test('a timed-out member (or one who has not accepted the rules) cannot join, play or guess in a channel game', async () => {
  const { io: connect } = await import('socket.io-client');
  const ctx = await host('games');
  const sockets: import('socket.io-client').Socket[] = [];
  try {
    const [owner, maker, quiet, newcomer] = await Promise.all(['fg_owner', 'fg_maker', 'fg_quiet', 'fg_new'].map((name) => ctx.register(name)));
    const club = await ctx.serverWith([owner, maker, quiet, newcomer]);
    const scope = { scopeType: 'channel', scopeId: club.channelId };
    const first = (await ctx.call(maker, 'POST', '/api/games', { ...scope, kind: 'draw' })).body as { messageId: string };
    const second = (await ctx.call(maker, 'POST', '/api/games', { ...scope, kind: 'draw' })).body as { messageId: string };
    expect((await ctx.call(quiet, 'POST', `/api/games/${first.messageId}/join`, {})).status).toBe(200);
    expect((await ctx.call(maker, 'POST', `/api/games/${first.messageId}/start`, {})).body).toMatchObject({
      status: 'playing',
      drawer: maker.id,
    });

    // Timed out: no joining, and a guess (shown to the whole channel) is refused.
    expect((await ctx.call(owner, 'PUT', `/api/servers/${club.id}/timeouts/${quiet.id}`, { minutes: 10 })).status).toBe(200);
    expect((await ctx.call(quiet, 'POST', `/api/games/${second.messageId}/join`, {})).status).toBe(403);
    const address = await ctx.server.start();
    const socket = await new Promise<import('socket.io-client').Socket>((resolve, reject) => {
      const made = connect(address, { extraHeaders: { cookie: quiet.cookie }, transports: ['websocket'] });
      sockets.push(made);
      made.once('connect', () => resolve(made));
      made.once('connect_error', reject);
    });
    expect(await socket.emitWithAck('game:guess', { messageId: first.messageId, text: 'zzzzzz talking anyway' })).toEqual({
      ok: false,
    });
    // The timeout over, they play again.
    expect((await ctx.call(owner, 'DELETE', `/api/servers/${club.id}/timeouts/${quiet.id}`)).status).toBe(200);
    expect((await ctx.call(quiet, 'POST', `/api/games/${second.messageId}/join`, {})).status).toBe(200);
    expect(await socket.emitWithAck('game:guess', { messageId: first.messageId, text: 'zzzzzz' })).toEqual({ ok: true });

    // The rules gate: not until they're accepted.
    expect((await ctx.call(owner, 'PUT', `/api/servers/${club.id}/rules`, { welcome: '', rules: 'Be kind' })).status).toBe(200);
    expect((await ctx.call(newcomer, 'POST', `/api/games/${second.messageId}/join`, {})).status).toBe(403);
    expect((await ctx.call(newcomer, 'POST', `/api/servers/${club.id}/rules/accept`)).status).toBe(200);
    expect((await ctx.call(newcomer, 'POST', `/api/games/${second.messageId}/join`, {})).status).toBe(200);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await ctx.done();
  }
});

test('one member cannot flood a server\'s message reports or the host\'s chat reports', async () => {
  const ctx = await host('reports');
  try {
    const [owner, attacker, honest, friend] = await Promise.all(
      ['fr_owner', 'fr_attacker', 'fr_honest', 'fr_friend'].map((name) => ctx.register(name)),
    );
    const club = await ctx.serverWith([owner, attacker, honest]);
    const messages: string[] = [];
    for (let index = 0; index <= MAX_OPEN_REPORTS; index += 1) {
      const sent = await ctx.call(owner, 'POST', `/api/messages/channel/${club.channelId}`, {
        body: `message ${index}`,
        clientNonce: randomUUID(),
        mentionRefs: [],
      });
      expect(sent.status).toBe(200);
      messages.push(sent.body.id);
    }
    expect((await ctx.call(honest, 'POST', `/api/messages/${messages[0]}/report`, { reason: 'real' })).status).toBe(200);
    const report = (who: Account, messageId: string) =>
      ctx.call(who, 'POST', `/api/messages/${messageId}/report`, { reason: 'junk', shownText: 'x'.repeat(4000) });

    // Ten a minute...
    for (const messageId of messages.slice(0, 10)) expect((await report(attacker, messageId)).status).toBe(200);
    expect((await report(attacker, messages[10])).status).toBe(429);
    // ...and no more than MAX_OPEN_REPORTS open at once (reporting one again is fine).
    moveClock(61_000);
    for (const messageId of messages.slice(10, MAX_OPEN_REPORTS)) expect((await report(attacker, messageId)).status).toBe(200);
    moveClock(61_000);
    const refused = await report(attacker, messages[MAX_OPEN_REPORTS]);
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatch(/too many open reports/);
    expect((await report(attacker, messages[0])).status).toBe(200);
    // The honest report is still there; closing one of the attacker's frees a place.
    const listed = (await ctx.call(owner, 'GET', `/api/servers/${club.id}/reports`)).body as {
      id: string;
      reporterName: string;
      body: string;
    }[];
    expect(listed).toHaveLength(MAX_OPEN_REPORTS + 1);
    expect(listed.filter((entry) => entry.reporterName === 'fr_honest')).toHaveLength(1);
    // A readable message shows its own text: what the reporter sent isn't stored.
    expect(listed.every((entry) => entry.body.startsWith('message '))).toBe(true);
    const own = listed.find((entry) => entry.reporterName === 'fr_attacker')!;
    expect((await ctx.call(owner, 'DELETE', `/api/servers/${club.id}/reports/${own.id}`)).status).toBe(200);
    expect((await report(attacker, messages[MAX_OPEN_REPORTS])).status).toBe(200);

    // A direct chat's reports (for whoever runs the host) have the same cap.
    expect((await ctx.call(attacker, 'POST', '/api/friends/requests', { username: 'fr_friend' })).status).toBe(200);
    expect((await ctx.call(friend, 'POST', `/api/friends/${attacker.id}/accept`)).status).toBe(200);
    const chat = (await ctx.call(attacker, 'POST', '/api/conversations', { userIds: [friend.id] })).body.id as string;
    const chatMessages: string[] = [];
    for (let index = 0; index <= MAX_OPEN_REPORTS; index += 1) {
      const sent = await ctx.call(friend, 'POST', `/api/messages/conversation/${chat}`, {
        body: `chat ${index}`,
        clientNonce: randomUUID(),
        mentionRefs: [],
      });
      expect(sent.status).toBe(200);
      chatMessages.push(sent.body.id);
    }
    for (let index = 0; index < MAX_OPEN_REPORTS; index += 1) {
      if (index % 10 === 0) moveClock(61_000);
      expect((await report(attacker, chatMessages[index])).status).toBe(200);
    }
    moveClock(61_000);
    const chatRefused = await report(attacker, chatMessages[MAX_OPEN_REPORTS]);
    expect(chatRefused.status).toBe(429);
    expect(chatRefused.body.error).toMatch(/too many open reports/);

    const db = new DatabaseSync(join(ctx.dataDir, 'nexus.db'), { readOnly: true });
    try {
      for (const table of ['message_reports', 'chat_reports'])
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE shown_text IS NOT NULL`).get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  } finally {
    await ctx.done();
  }
});

test('problem reports: a limit per account, no pushing out anyone else\'s, and a total cap', async () => {
  const ctx = await host('problems', ['@fp_owner']);
  try {
    const owner = await ctx.register('fp_owner');
    const attacker = await ctx.register('fp_attacker');
    const send = (who: Account, text: string, remoteAddress?: string) =>
      ctx.call(who, 'POST', '/api/problem-reports', { text, details: {}, log: '', screenshot: null }, remoteAddress);
    const listed = async () =>
      (await ctx.call(owner, 'GET', '/api/problem-reports')).body.reports as { id: string; from: { username: string }; text: string }[];
    expect((await send(owner, 'the real problem')).status).toBe(200);

    // Five in ten minutes per account, whatever address they come from.
    for (let index = 0; index < 5; index += 1) expect((await send(attacker, `junk ${index}`, '127.0.0.2')).status).toBe(200);
    expect((await send(attacker, 'junk from elsewhere', '127.0.0.3')).status).toBe(429);
    // Over time one account only ever keeps its own newest few: the owner's report stays.
    for (let batch = 1; batch < 20; batch += 1) {
      moveClock(601_000);
      for (let index = 0; index < 5; index += 1)
        expect((await send(attacker, `junk ${batch * 5 + index}`, '127.0.0.2')).status).toBe(200);
    }
    let reports = await listed();
    expect(reports.some((entry) => entry.text === 'the real problem')).toBe(true);
    expect(reports.filter((entry) => entry.from.username === 'fp_attacker').map((entry) => entry.text).sort()).toEqual(
      ['junk 95', 'junk 96', 'junk 97', 'junk 98', 'junk 99'],
    );

    // Many accounts together fill the reports up: new ones are refused, none are pushed out.
    vi.restoreAllMocks();
    const senders: Account[] = [];
    for (let index = 0; index < 19; index += 1) senders.push(await ctx.register(`fp_many${index}`, `10.0.${index}.1`));
    const statuses: number[] = [];
    for (const sender of senders)
      for (let index = 0; index < 5; index += 1) statuses.push((await send(sender, `many ${index}`)).status);
    expect(statuses.slice(0, -1).every((status) => status === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(409);
    const full = await send(owner, 'one more');
    expect(full.status).toBe(409);
    expect(full.body.error).toMatch(/full/);
    reports = await listed();
    expect(reports).toHaveLength(100);
    expect(reports.some((entry) => entry.text === 'the real problem')).toBe(true);
    // Clearing one makes room again.
    expect((await ctx.call(owner, 'DELETE', `/api/problem-reports/${reports.find((entry) => entry.from.username === 'fp_attacker')!.id}`)).status).toBe(200);
    expect((await send(owner, 'one more')).status).toBe(200);
  } finally {
    await ctx.done();
  }
});
