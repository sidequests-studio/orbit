// 0.62 Day 1 features. Item numbers are the list's numbers.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import { watchableUrl } from './voiceExtras';

type Account = { id: string; cookie: string };

async function host(prefix: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-f062-${prefix}-`));
  const server = await createNexusServer({ dataDir, port: 0 });
  const call = async (who: Account, method: string, url: string, payload?: unknown) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { host: 'localhost', cookie: who.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  const register = async (username: string): Promise<Account> => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: 'localhost' },
      payload: { username, displayName: username, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    return { id: response.json().user.id, cookie: response.headers['set-cookie']!.toString().split(';')[0] };
  };
  const done = async () => {
    await server.stop();
    removeTestTempDirectory(dataDir);
  };
  return { call, register, done };
}

test('#4 #12 #14 #21 #22: timeouts, rules, stats, reports and invite tracking', async () => {
  const ctx = await host('mod');
  try {
    const [owner, amy] = await Promise.all(['md_owner', 'md_amy'].map(ctx.register));
    const created = (await ctx.call(owner, 'POST', '/api/servers', { name: 'Club' })).body as {
      id: string;
      channelId: string;
    };
    const code = (await ctx.call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body.code;
    expect((await ctx.call(amy, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
    const send = (who: Account, body: string) =>
      ctx.call(who, 'POST', `/api/messages/channel/${created.channelId}`, {
        body,
        clientNonce: randomUUID(),
        mentionRefs: [],
      });
    const serverOf = async (who: Account) =>
      (await ctx.call(who, 'GET', '/api/bootstrap')).body.servers.find((s: { id: string }) => s.id === created.id);

    // #22: the owner sees who brought Amy in, with which code.
    expect((await ctx.call(owner, 'GET', `/api/servers/${created.id}/invite-joins`)).body).toMatchObject([
      { userId: amy.id, code, invitedBy: owner.id, invitedByName: 'md_owner' },
    ]);
    expect((await ctx.call(amy, 'GET', `/api/servers/${created.id}/invite-joins`)).status).toBe(403);

    // #12: with rules set, Amy accepts them before she can post; admins never have to.
    await ctx.call(owner, 'PUT', `/api/servers/${created.id}/rules`, { welcome: 'Hi!', rules: 'Be kind' });
    expect((await serverOf(amy)).rules).toEqual({ welcome: 'Hi!', rules: 'Be kind', mustAccept: true });
    expect((await send(amy, 'hello')).status).toBe(403);
    expect((await send(owner, 'welcome')).status).toBe(200);
    await ctx.call(amy, 'POST', `/api/servers/${created.id}/rules/accept`);
    expect((await serverOf(amy)).rules.mustAccept).toBe(false);
    const posted = await send(amy, 'hello');
    expect(posted.status).toBe(200);

    // #21: the owner gets Amy's report on the owner's message; Amy can't report her own.
    expect((await ctx.call(amy, 'POST', `/api/messages/${posted.body.id}/report`, { reason: 'x' })).status).toBe(400);
    const ownerMessage = (await send(owner, 'rude words')).body.id;
    expect((await ctx.call(amy, 'POST', `/api/messages/${ownerMessage}/report`, { reason: 'Rude' })).status).toBe(
      200,
    );
    const reports = (await ctx.call(owner, 'GET', `/api/servers/${created.id}/reports`)).body;
    expect(reports).toMatchObject([{ messageId: ownerMessage, reason: 'Rude', reporterName: 'md_amy' }]);
    expect((await serverOf(owner)).reports).toBe(1);
    await ctx.call(owner, 'DELETE', `/api/servers/${created.id}/reports/${reports[0].id}`);
    expect((await serverOf(owner)).reports).toBe(0);

    // #4: a 10-minute timeout stops Amy posting; the owner can't be timed out; the log has it.
    expect((await ctx.call(amy, 'PUT', `/api/servers/${created.id}/timeouts/${owner.id}`, { minutes: 10 })).status).toBe(
      403,
    );
    expect((await ctx.call(owner, 'PUT', `/api/servers/${created.id}/timeouts/${owner.id}`, { minutes: 10 })).status).toBe(
      403,
    );
    expect((await ctx.call(owner, 'PUT', `/api/servers/${created.id}/timeouts/${amy.id}`, { minutes: 7 })).status).toBe(
      400,
    );
    expect((await ctx.call(owner, 'PUT', `/api/servers/${created.id}/timeouts/${amy.id}`, { minutes: 10 })).status).toBe(
      200,
    );
    expect((await serverOf(amy)).timeoutUntil).toBeGreaterThan(Date.now());
    expect(Object.keys((await serverOf(owner)).timeouts)).toEqual([amy.id]);
    const refused = await send(amy, 'let me talk');
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/timed out/);
    await ctx.call(owner, 'DELETE', `/api/servers/${created.id}/timeouts/${amy.id}`);
    expect((await send(amy, 'thanks')).status).toBe(200);
    const actions = (await ctx.call(owner, 'GET', `/api/servers/${created.id}/audit`)).body.items.map(
      (item: { action: string }) => item.action,
    );
    expect(actions).toEqual(expect.arrayContaining(['timeout.added', 'timeout.removed', 'report.added', 'rules.updated']));

    // #14: 4 messages by 2 people this month, all in the one channel.
    const stats = (await ctx.call(owner, 'GET', `/api/servers/${created.id}/stats?offset=60`)).body;
    expect(stats).toMatchObject({ messages: 4, people: 2, channels: [{ id: created.channelId, messages: 4 }] });
    expect(stats.hours.reduce((sum: number, n: number) => sum + n, 0)).toBe(4);
    expect(stats.weekdays[new Date(Date.now() + 60 * 60_000).getUTCDay()]).toBe(4);
  } finally {
    await ctx.done();
  }
});

test('#2 #11 #1: temporary voice rooms go when empty; call chat and watching need you in the call', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: Date.now() });
  const ctx = await host('temp');
  try {
    const [owner, amy] = await Promise.all(['tr_owner', 'tr_amy'].map(ctx.register));
    const created = (await ctx.call(owner, 'POST', '/api/servers', { name: 'Club' })).body as { id: string };
    const code = (await ctx.call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body.code;
    await ctx.call(amy, 'POST', `/api/invites/${code}/join`, {});
    // 0.63.2 (report 2): a member needs a role that may make temporary rooms.
    expect((await ctx.call(amy, 'POST', `/api/servers/${created.id}/temp-rooms`, { name: 'Early' })).status).toBe(403);
    const crew = (await ctx.call(owner, 'POST', `/api/servers/${created.id}/roles`, { name: 'Crew' })).body as { id: string };
    expect((await ctx.call(owner, 'PATCH', `/api/servers/${created.id}/roles/${crew.id}`, { tempRooms: true })).body).toMatchObject({
      tempRooms: true,
    });
    await ctx.call(owner, 'PUT', `/api/servers/${created.id}/roles/${crew.id}/members/${amy.id}`, {});
    const room = await ctx.call(amy, 'POST', `/api/servers/${created.id}/temp-rooms`, { name: "Amy's room" });
    expect(room.status).toBe(200);
    expect((await ctx.call(amy, 'POST', `/api/servers/${created.id}/temp-rooms`, { name: 'Two' })).status).toBe(409);
    const channels = async () =>
      (await ctx.call(owner, 'GET', '/api/bootstrap')).body.servers[0].channels as { id: string; temporary?: boolean }[];
    expect((await channels()).find((channel) => channel.id === room.body.id)).toMatchObject({ temporary: true });
    expect((await ctx.call(amy, 'POST', `/api/call-chat/channel/${room.body.id}`, { body: 'hi' })).status).toBe(403);
    expect(
      (await ctx.call(amy, 'POST', `/api/watch/channel/${room.body.id}`, { url: '/x', playing: true, time: 0 })).status,
    ).toBe(403);
    // Nobody came: two minutes later it is gone (and the regular channels stay).
    await vi.advanceTimersByTimeAsync(80_000);
    expect((await channels()).some((channel) => channel.id === room.body.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await channels()).some((channel) => channel.id === room.body.id)).toBe(false);
    expect((await channels()).length).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
    await ctx.done();
  }
});

test('#1: only Orbit videos and direct video links can be watched together', () => {
  expect(watchableUrl('/api/attachments/0b9f6c1e-2b7a-4c3e-9f1a-1234567890ab')).toBe(true);
  expect(watchableUrl('https://cdn.example.com/clip.mp4?x=1')).toBe(true);
  expect(watchableUrl('https://youtube.com/watch?v=1')).toBe(false);
  // 0.62.1 (report 1): real YouTube links.
  for (const link of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://m.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/live/dQw4w9WgXcQ?si=x',
  ])
    expect(watchableUrl(link)).toBe(true);
  expect(watchableUrl('http://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(false);
  expect(watchableUrl('https://evil.com/watch?v=dQw4w9WgXcQ')).toBe(false);
  expect(watchableUrl('http://example.com/clip.mp4')).toBe(false);
  expect(watchableUrl('javascript:alert(1)//.mp4')).toBe(false);
});

test('#5: what someone listens to shows to people who see them, and goes when it stops', async () => {
  const ctx = await host('music');
  try {
    const [amy, bob] = await Promise.all(['mu_amy', 'mu_bob'].map(ctx.register));
    expect((await ctx.call(amy, 'POST', '/api/friends/requests', { username: 'mu_bob' })).status).toBe(200);
    expect((await ctx.call(bob, 'POST', `/api/friends/${amy.id}/accept`)).status).toBe(200);
    const seen = async () =>
      (await ctx.call(bob, 'GET', '/api/bootstrap')).body.users.find((user: { id: string }) => user.id === amy.id)
        .listening;
    const song = { title: 'Blue', artist: 'Some Band' };
    expect((await ctx.call(amy, 'PUT', '/api/music/listening', { track: song })).status).toBe(200);
    expect(await seen()).toMatchObject(song);
    expect((await ctx.call(amy, 'PUT', '/api/music/listening', { track: { title: '', artist: '' } })).status).toBe(400);
    await ctx.call(amy, 'PATCH', '/api/me', { status: 'invisible' });
    expect(await seen()).toBeNull();
    await ctx.call(amy, 'PATCH', '/api/me', { status: 'online' });
    await ctx.call(amy, 'PUT', '/api/music/listening', { track: null });
    expect(await seen()).toBeNull();
  } finally {
    await ctx.done();
  }
});

test('#6: Connect Four, word chain and trivia rules', async () => {
  const { chainProblem, connectFourLine, dropCell } = await import('../shared/moreGames');
  const board = Array(42).fill('');
  for (const column of [0, 1, 2, 3]) board[dropCell(board, column)] = 'R';
  expect(connectFourLine(board, 35 + 3)).toEqual([35, 36, 37, 38]);
  for (let row = 0; row < 6; row++) board[dropCell(board, 6)] = 'Y';
  expect(dropCell(board, 6)).toBe(-1);
  expect(chainProblem([], 'Apple')).toBeNull();
  expect(chainProblem(['apple'], 'egg')).toBeNull();
  expect(chainProblem(['apple'], 'grape')).toMatch(/start with “E”/);
  expect(chainProblem(['apple', 'egg'], 'grape')).toBeNull();
  expect(chainProblem(['egg', 'grape', 'egg'].slice(0, 2), 'egg')).toMatch(/already used/);
  expect(chainProblem([], 'two words')).toMatch(/letters only/);
});

test('#6: games of three new kinds are played through the host', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.now() });
  const ctx = await host('games');
  try {
    const [amy, bob] = await Promise.all(['gm_amy', 'gm_bob'].map(ctx.register));
    expect((await ctx.call(amy, 'POST', '/api/friends/requests', { username: 'gm_bob' })).status).toBe(200);
    expect((await ctx.call(bob, 'POST', `/api/friends/${amy.id}/accept`)).status).toBe(200);
    const chat = (await ctx.call(amy, 'POST', '/api/conversations', { userIds: [bob.id] })).body.id;
    const make = async (kind: string, opponentId?: string) =>
      (await ctx.call(amy, 'POST', '/api/games', { scopeType: 'conversation', scopeId: chat, kind, opponentId })).body;
    // Connect Four: four in the bottom row wins.
    const c4 = await make('connect4', bob.id);
    for (const [who, column] of [
      [amy, 0],
      [bob, 0],
      [amy, 1],
      [bob, 1],
      [amy, 2],
      [bob, 2],
    ] as const)
      expect((await ctx.call(who, 'POST', `/api/games/${c4.messageId}/move`, { column })).status).toBe(200);
    expect((await ctx.call(bob, 'POST', `/api/games/${c4.messageId}/move`, { column: 3 })).status).toBe(409);
    const won = (await ctx.call(amy, 'POST', `/api/games/${c4.messageId}/move`, { column: 3 })).body;
    expect(won).toMatchObject({ status: 'won', winner: amy.id, line: [35, 36, 37, 38] });
    // Word chain: a wrong first letter is refused; running out of time puts you out and the other wins.
    const chain = await make('wordchain');
    await ctx.call(bob, 'POST', `/api/games/${chain.messageId}/join`);
    await ctx.call(amy, 'POST', `/api/games/${chain.messageId}/start`);
    expect((await ctx.call(amy, 'POST', `/api/games/${chain.messageId}/move`, { word: 'apple' })).status).toBe(200);
    expect((await ctx.call(bob, 'POST', `/api/games/${chain.messageId}/move`, { word: 'grape' })).status).toBe(409);
    await vi.advanceTimersByTimeAsync(21_000);
    const after = (await ctx.call(amy, 'GET', `/api/messages/conversation/${chat}`)).body.messages.find(
      (message: { id: string }) => message.id === chain.messageId,
    ).game;
    expect(after).toMatchObject({ status: 'finished', winner: amy.id, timedOut: bob.id });
    // Trivia: answers are scored when everyone has answered; others never see what you picked.
    const quiz = await make('trivia');
    await ctx.call(bob, 'POST', `/api/games/${quiz.messageId}/join`);
    const started = (await ctx.call(amy, 'POST', `/api/games/${quiz.messageId}/start`)).body;
    expect(started).toMatchObject({ status: 'playing', round: 1, rounds: 8 });
    expect(JSON.stringify(started)).not.toMatch(/"answer"/);
    expect((await ctx.call(amy, 'POST', `/api/games/${quiz.messageId}/move`, { choice: 0 })).body.answered).toEqual([
      amy.id,
    ]);
    expect((await ctx.call(amy, 'POST', `/api/games/${quiz.messageId}/move`, { choice: 1 })).status).toBe(409);
    const next = (await ctx.call(bob, 'POST', `/api/games/${quiz.messageId}/move`, { choice: 1 })).body;
    expect(next).toMatchObject({ round: 2, answered: [] });
    expect(next.last.right.length).toBeLessThanOrEqual(1);
    // Nobody answers the rest: the clock moves on, and it finishes.
    await vi.advanceTimersByTimeAsync(8 * 15_000);
    const done = (await ctx.call(amy, 'GET', `/api/messages/conversation/${chat}`)).body.messages.find(
      (message: { id: string }) => message.id === quiz.messageId,
    ).game;
    expect(done.status).toBe('finished');
  } finally {
    vi.useRealTimers();
    await ctx.done();
  }
});
