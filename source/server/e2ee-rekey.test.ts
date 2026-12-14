import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import {
  chatKeyCommit,
  generateAccountKeys,
  lockBackup,
  newChatKey,
  newRecoveryKey,
  publicAccountKeys,
  wrapChatKey,
  type AccountKeys,
} from '../shared/e2ee';
import type { E2eeChatState } from '../shared/types';

afterEach(() => vi.restoreAllMocks());

// 0.81.1 (security): dropping your own copy of a chat's newest key let you make a new one, so a member could replace
// a key that worked for everyone with one nobody else could open (junk copies), again and again, and keep the others
// from sending. One member now replaces a working key at most once in five minutes; the others aren't held up.
test('one member cannot replace a working chat key again and again', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-rekey-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const request = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { host: 'localhost', cookie }, payload });
  type Person = { id: string; cookie: string; keys: AccountKeys };
  const register = async (username: string): Promise<Person> => {
    const response = await request('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    const person = {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
      keys: await generateAccountKeys(),
    };
    const saved = await request('PUT', '/api/e2ee/me', person.cookie, {
      keys: await publicAccountKeys(person.id, person.keys),
      backup: await lockBackup(person.id, await newRecoveryKey(), person.keys),
    });
    expect(saved.statusCode, saved.body).toBe(200);
    return person;
  };
  const state = async (person: Person, chatId: string) =>
    (await request('GET', `/api/e2ee/chats/${chatId}`, person.cookie)).json() as E2eeChatState;
  const newEpoch = async (person: Person, chatId: string, epoch: number) => {
    const chatKey = newChatKey();
    const keys: Record<string, unknown> = {};
    for (const [userId, published] of Object.entries((await state(person, chatId)).members))
      if (published)
        keys[userId] = await wrapChatKey(
          chatKey,
          { chatId, epoch },
          { userId, dh: published.dh },
          { userId: person.id, keys: person.keys },
        );
    const commit = await chatKeyCommit(chatKey, chatId, epoch);
    return (await request('POST', `/api/e2ee/chats/${chatId}/epochs`, person.cookie, { epoch, keys, commit }))
      .statusCode;
  };
  const drop = async (person: Person, chatId: string, epoch: number) =>
    expect((await request('DELETE', `/api/e2ee/chats/${chatId}/keys/${epoch}`, person.cookie)).statusCode).toBe(200);

  try {
    const [amy, bo, cy] = [await register('rk_amy'), await register('rk_bo'), await register('rk_cy')];
    const chatId = (await request('POST', '/api/conversations', amy.cookie, { userIds: [bo.id, cy.id] })).json()
      .id as string;
    expect(await newEpoch(amy, chatId, 1)).toBe(200);

    // Bo's copy doesn't open: he drops it and makes a new key, as before.
    await drop(bo, chatId, 1);
    expect(await newEpoch(bo, chatId, 2)).toBe(200);
    // Doing it again right away is refused (this was the loop: drop your copy, plant a key only you can open).
    await drop(bo, chatId, 2);
    expect(await newEpoch(bo, chatId, 3)).toBe(429);
    expect((await state(cy, chatId)).latest).toBe(2);
    // Someone else whose copy doesn't open still can.
    await drop(cy, chatId, 2);
    expect(await newEpoch(cy, chatId, 3)).toBe(200);
    // Five minutes on, Bo can again.
    await drop(bo, chatId, 3);
    const later = Date.now() + 5 * 60_000 + 1_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect(await newEpoch(bo, chatId, 4)).toBe(200);
    // After someone left, a new key is never held up.
    expect((await request('POST', `/api/conversations/${chatId}/leave`, amy.cookie)).statusCode).toBe(200);
    expect((await state(bo, chatId)).stale).toBe(true);
    expect(await newEpoch(bo, chatId, 5)).toBe(200);
  } finally {
    vi.restoreAllMocks();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
