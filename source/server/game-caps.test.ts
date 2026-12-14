// 0.81.1 (security): one or two accounts can't take every running quiz or drawing game on the host.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Account = { id: string; cookie: string };

test('quizzes and drawing games: one running per host and three per chat', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-game-caps-'));
  const server = await createNexusServer({ dataDir });
  const call = async (who: Account, method: 'GET' | 'POST', url: string, payload?: object) => {
    const response = await server.app.inject({ method, url, headers: { cookie: who.cookie }, payload });
    return { status: response.statusCode, body: response.json() };
  };
  const register = async (username: string): Promise<Account> => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username, displayName: username, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    return { id: response.json().user.id, cookie: response.headers['set-cookie']!.toString().split(';')[0] };
  };
  try {
    const [amy, bob, cal, dan] = await Promise.all(['gc_amy', 'gc_bob', 'gc_cal', 'gc_dan'].map(register));
    const club = (await call(amy, 'POST', '/api/servers', { name: 'Club' })).body as {
      id: string;
      channelId: string;
    };
    const code = (await call(amy, 'POST', `/api/servers/${club.id}/invites`, {})).body.code;
    for (const person of [bob, cal, dan])
      expect((await call(person, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
    const channel = { scopeType: 'channel', scopeId: club.channelId };
    const chat = (await call(dan, 'POST', '/api/conversations', { userIds: [amy.id] })).body.id as string;
    const direct = { scopeType: 'conversation', scopeId: chat };
    /** `host` makes a game, `player` joins it, and `host` tries to start it. */
    const start = async (host: Account, player: Account, kind: 'trivia' | 'draw', scope = channel) => {
      const made = await call(host, 'POST', '/api/games', { ...scope, kind });
      expect(made.status).toBe(200);
      expect((await call(player, 'POST', `/api/games/${made.body.messageId}/join`, {})).status).toBe(200);
      return call(host, 'POST', `/api/games/${made.body.messageId}/start`, {});
    };

    for (const [kind, one, many] of [
      ['trivia', 'quiz', 'quizzes'],
      ['draw', 'drawing game', 'drawing games'],
    ] as const) {
      expect((await start(amy, bob, kind)).body.status).toBe('playing');
      // The same host can't start a second one anywhere.
      const second = await start(amy, dan, kind, direct);
      expect(second.status).toBe(409);
      expect(second.body.error).toBe(`You already have a ${one} running.`);
      // Other hosts can, up to three in one chat.
      expect((await start(bob, amy, kind)).body.status).toBe('playing');
      expect((await start(cal, amy, kind)).body.status).toBe('playing');
      const fourth = await start(dan, amy, kind);
      expect(fourth.status).toBe(429);
      expect(fourth.body.error).toBe(`This chat already has 3 ${many} running — wait for one to end.`);
      // Another chat still has room.
      expect((await start(dan, amy, kind, direct)).body.status).toBe('playing');
    }
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 30_000);
