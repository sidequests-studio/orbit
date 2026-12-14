// The 0.60.0 bug list. Item numbers are the reports' numbers.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Account = { id: string; cookie: string };

async function host(prefix: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-bugs060-${prefix}-`));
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
  return { server, call, register, done };
}

async function friends(ctx: Awaited<ReturnType<typeof host>>, a: Account, b: Account, bName: string) {
  expect((await ctx.call(a, 'POST', '/api/friends/requests', { username: bName })).status).toBe(200);
  expect((await ctx.call(b, 'POST', `/api/friends/${a.id}/accept`)).status).toBe(200);
}

const PNG = (letter: string) => `data:image/png;base64,iVBORw0KGgo${letter.repeat(8)}`;

test('#1: a newer icon for the game being played replaces the first one (the anti-cheat launcher’s)', async () => {
  const ctx = await host('icon');
  try {
    const [amy, bob] = await Promise.all(['ic_amy', 'ic_bob'].map(ctx.register));
    await friends(ctx, amy, bob, 'ic_bob');
    const game = { key: 'epic:Sugar', name: 'Rocket League', storeUrl: null };
    const play = async (icon: string) =>
      (await ctx.call(bob, 'PUT', '/api/games/playing', { game: { ...game, icon } })).body.playing.icon;
    const seen = async () =>
      (await ctx.call(amy, 'GET', '/api/bootstrap')).body.users.find((user: any) => user.id === bob.id)
        .playing.icon;
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    expect(await play(PNG('A'))).toBe(PNG('A'));
    // A change right away is ignored (at most one every 10 s, so an app can't flood everyone with changes)…
    expect(await play(PNG('C'))).toBe(PNG('A'));
    // … the launcher handing over to the game, seconds later, goes through.
    vi.advanceTimersByTime(11_000);
    expect(await play(PNG('B'))).toBe(PNG('B'));
    expect(await seen()).toBe(PNG('B'));
    const listed = (await ctx.call(amy, 'GET', `/api/users/${bob.id}/games`)).body.games;
    expect(listed).toMatchObject([{ name: 'Rocket League', icon: PNG('B') }]);
  } finally {
    vi.useRealTimers();
    await ctx.done();
  }
});

test('#1: a game played while invisible stays off their list for others after it ends, until they’re visible', async () => {
  const ctx = await host('invis');
  try {
    const [amy, bob] = await Promise.all(['iv_amy', 'iv_bob'].map(ctx.register));
    await friends(ctx, amy, bob, 'iv_bob');
    const game = { key: 'steam:252950', name: 'Rocket League', storeUrl: null };
    const listed = async (who: Account) =>
      ((await ctx.call(who, 'GET', `/api/users/${bob.id}/games`)).body.games as { name: string }[]).map(
        (entry) => entry.name,
      );
    expect((await ctx.call(bob, 'PATCH', '/api/me', { status: 'invisible' })).status).toBe(200);
    expect((await ctx.call(bob, 'PUT', '/api/games/playing', { game })).status).toBe(200);
    expect(await listed(amy)).toEqual([]);
    // The game ends while they're still invisible: its "last played" would show it, so it stays off.
    expect((await ctx.call(bob, 'PUT', '/api/games/playing', { game: null })).status).toBe(200);
    expect(await listed(amy)).toEqual([]);
    expect(await listed(bob)).toEqual(['Rocket League']);
    expect((await ctx.call(bob, 'PATCH', '/api/me', { status: 'online' })).status).toBe(200);
    expect(await listed(amy)).toEqual(['Rocket League']);
  } finally {
    await ctx.done();
  }
});

test('#4: a turn that runs out passes to the other player; four missed in a row end the game', async () => {
  const { turnTimedOut, TURN_MS } = await import('./chatGames');
  const ttt = {
    kind: 'tictactoe' as const,
    players: ['a', 'b'] as [string, string],
    board: Array(9).fill(''),
    turn: 0 as const,
    status: 'playing' as const,
    winner: null,
    line: null,
    turnEndsAt: 1,
  };
  let next = turnTimedOut(ttt, 1000);
  expect(next).toMatchObject({
    turn: 1,
    status: 'playing',
    missed: 1,
    timedOut: 'a',
    turnEndsAt: 1000 + TURN_MS.tictactoe,
  });
  for (let index = 0; index < 3; index++) next = turnTimedOut(next as typeof ttt, 2000);
  expect(next).toMatchObject({ status: 'ended', missed: 4, turnEndsAt: null });

  const { START_FEN, parseFen } = await import('../shared/chess');
  const chess = {
    kind: 'chess' as const,
    players: ['w', 'b'] as [string, string],
    fen: START_FEN,
    moves: [],
    status: 'playing' as const,
    winner: null,
    check: false,
    lastMove: null,
    turnEndsAt: 1,
  };
  const passed = turnTimedOut(chess, 5000) as typeof chess & { fen: string };
  expect(parseFen(passed.fen).turn).toBe('b');
  expect(passed).toMatchObject({
    status: 'playing',
    missed: 1,
    timedOut: 'w',
    turnEndsAt: 5000 + TURN_MS.chess,
  });
  // In check there is no passing: running out of time loses.
  const checked = {
    ...chess,
    fen: 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3',
    check: true,
  };
  expect(turnTimedOut(checked, 5000)).toMatchObject({
    status: 'resigned',
    winner: 'b',
    timedOut: 'w',
    turnEndsAt: null,
  });
});

test('#4: the game being played shows at the bottom of its chat, and its turn has a countdown the host keeps', async () => {
  const ctx = await host('games');
  try {
    const [amy, bob, cy] = await Promise.all(['gm_amy', 'gm_bob', 'gm_cy'].map(ctx.register));
    await friends(ctx, amy, bob, 'gm_bob');
    const dm = (await ctx.call(amy, 'POST', '/api/conversations', { userIds: [bob.id] })).body;
    const active = async (who: Account) =>
      (await ctx.call(who, 'GET', `/api/games/active?scopeType=conversation&scopeId=${dm.id}`)) as {
        status: number;
        body: { message: { id: string; game: any } | null };
      };
    expect((await active(amy)).body.message).toBeNull();
    expect((await active(cy)).status).toBe(403);
    const started = Date.now();
    const created = (
      await ctx.call(amy, 'POST', '/api/games', {
        scopeType: 'conversation',
        scopeId: dm.id,
        kind: 'tictactoe',
        opponentId: bob.id,
      })
    ).body;
    const shown = (await active(bob)).body.message!;
    expect(shown.id).toBe(created.messageId);
    expect(shown.game.turnEndsAt).toBeGreaterThanOrEqual(started + 29_000);
    // A move gives the other player a fresh countdown.
    const moved = (await ctx.call(amy, 'POST', `/api/games/${created.messageId}/move`, { cell: 4 })).body;
    expect(moved).toMatchObject({ turn: 1, missed: 0 });
    expect(moved.turnEndsAt).toBeGreaterThan(shown.game.turnEndsAt - 1);
    // Giving up ends it: it stays at the bottom with its result for a while, without a countdown.
    const over = (await ctx.call(bob, 'POST', `/api/games/${created.messageId}/resign`, {})).body;
    expect(over).toMatchObject({ status: 'won', winner: amy.id, turnEndsAt: null });
    expect((await active(amy)).body.message?.game.status).toBe('won');
  } finally {
    await ctx.done();
  }
});

test('review: after the host was off, a game gets a fresh turn (no missed turns) and invisible play stays hidden', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-bugs060-restart-'));
  let server = await createNexusServer({ dataDir, port: 0 });
  const call = async (who: Account, method: string, url: string, payload?: unknown) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { host: 'localhost', cookie: who.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  try {
    const register = async (username: string): Promise<Account> => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { host: 'localhost' },
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      return {
        id: response.json().user.id,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const amy = await register('rs_amy');
    const bob = await register('rs_bob');
    expect((await call(amy, 'POST', '/api/friends/requests', { username: 'rs_bob' })).status).toBe(200);
    expect((await call(bob, 'POST', `/api/friends/${amy.id}/accept`)).status).toBe(200);
    const dm = (await call(amy, 'POST', '/api/conversations', { userIds: [bob.id] })).body;
    await call(amy, 'POST', '/api/games', {
      scopeType: 'conversation',
      scopeId: dm.id,
      kind: 'tictactoe',
      opponentId: bob.id,
    });
    expect((await call(bob, 'PATCH', '/api/me', { status: 'invisible' })).status).toBe(200);
    const game = { key: 'steam:252950', name: 'Rocket League', storeUrl: null };
    expect((await call(bob, 'PUT', '/api/games/playing', { game })).status).toBe(200);
    expect((await call(bob, 'PUT', '/api/games/playing', { game: null })).status).toBe(200);
    await server.stop();
    // The host comes back 5 minutes later: far past the 30 s turn.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 60_000 });
    server = await createNexusServer({ dataDir, port: 0 });
    const shown = (await call(amy, 'GET', `/api/games/active?scopeType=conversation&scopeId=${dm.id}`)).body
      .message.game;
    expect(shown).toMatchObject({ status: 'playing', turn: 0 });
    expect(shown.missed ?? 0).toBe(0);
    expect(shown.turnEndsAt).toBeGreaterThanOrEqual(Date.now() + 29_000);
    const listed = async () =>
      ((await call(amy, 'GET', `/api/users/${bob.id}/games`)).body.games as { name: string }[]).map(
        (entry) => entry.name,
      );
    expect(await listed()).toEqual([]);
    expect((await call(bob, 'PATCH', '/api/me', { status: 'online' })).status).toBe(200);
    expect(await listed()).toEqual(['Rocket League']);
  } finally {
    vi.useRealTimers();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
