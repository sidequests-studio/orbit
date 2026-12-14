// 0.81.1 (security): the host kept any wrapped chat key a member sent, so a member who held a key could plant a bad
// copy for someone who lacked one — or hand members different keys for one epoch — and plant it again each time it
// was dropped. Each new epoch now carries a commitment to its key, and a copy its recipient dropped can't be refilled
// by the same sender for a while.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import {
  chatKeyCommit,
  generateAccountKeys,
  lockBackup,
  newChatKey,
  newRecoveryKey,
  publicAccountKeys,
  unwrapChatKey,
  wrapChatKey,
  type AccountKeys,
} from '../shared/e2ee';
import type { E2eeChatState } from '../shared/types';

test('0.81.1: new chat keys carry a commitment, and a dropped copy can’t be planted again by its sender', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-commit-'));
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
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
      keys: await generateAccountKeys(),
    };
  };
  const setUp = async (person: Person) =>
    expect(
      (
        await request('PUT', '/api/e2ee/me', person.cookie, {
          keys: await publicAccountKeys(person.id, person.keys),
          backup: await lockBackup(person.id, await newRecoveryKey(), person.keys),
        })
      ).statusCode,
    ).toBe(200);
  const me = (person: Person) => ({ userId: person.id, keys: person.keys });
  const state = async (person: Person, chatId: string) =>
    (await request('GET', `/api/e2ee/chats/${chatId}`, person.cookie)).json() as E2eeChatState;

  try {
    const [amy, mal, vic] = [await register('kc_amy'), await register('kc_mal'), await register('kc_vic')];
    await setUp(amy);
    await setUp(mal);
    // Vic's app sets up encryption later: the group's first key is made without her.
    const chatId = (await request('POST', '/api/conversations', amy.cookie, { userIds: [mal.id, vic.id] })).json()
      .id as string;
    const key1 = newChatKey();
    const keys: Record<string, unknown> = {};
    for (const [userId, published] of Object.entries((await state(amy, chatId)).members))
      if (published) keys[userId] = await wrapChatKey(key1, { chatId, epoch: 1 }, { userId, dh: published.dh }, me(amy));

    // An app that sends no commitment (older, or one that wants to hand out different keys) is refused.
    const bare = await request('POST', `/api/e2ee/chats/${chatId}/epochs`, amy.cookie, { epoch: 1, keys });
    expect(bare.statusCode).toBe(400);
    expect(bare.json().error).toMatch(/Update Orbit/);
    const commit = await chatKeyCommit(key1, chatId, 1);
    const made = await request('POST', `/api/e2ee/chats/${chatId}/epochs`, amy.cookie, { epoch: 1, keys, commit });
    expect(made.statusCode, made.body).toBe(200);
    // Every member reads the same commitment.
    expect((await state(mal, chatId)).epochs).toEqual([expect.objectContaining({ epoch: 1, commit })]);

    // Vic arrives and lacks the key. Mal plants her a copy of another key (validly signed, so it opens).
    await setUp(vic);
    expect((await state(amy, chatId)).missing).toEqual([{ userId: vic.id, epoch: 1 }]);
    const vicDh = (await publicAccountKeys(vic.id, vic.keys)).dh;
    const plant = async () =>
      (
        await request('POST', `/api/e2ee/chats/${chatId}/keys`, mal.cookie, {
          keys: [
            {
              epoch: 1,
              userId: vic.id,
              key: await wrapChatKey(newChatKey(), { chatId, epoch: 1 }, { userId: vic.id, dh: vicDh }, me(mal)),
            },
          ],
        })
      ).json() as { added: number };
    expect((await plant()).added).toBe(1);
    // Vic's app sees it isn't the committed key and drops it...
    const planted = (await state(vic, chatId)).mine[1];
    const opened = await unwrapChatKey(planted, { chatId, epoch: 1 }, me(vic), (await publicAccountKeys(mal.id, mal.keys)).sign);
    expect(await chatKeyCommit(opened, chatId, 1)).not.toBe(commit);
    expect((await request('DELETE', `/api/e2ee/chats/${chatId}/keys/1`, vic.cookie)).statusCode).toBe(200);
    // ...and Mal can't plant it again; Amy's honest copy gets in.
    expect((await plant()).added).toBe(0);
    expect((await state(vic, chatId)).mine[1]).toBeUndefined();
    const honest = await request('POST', `/api/e2ee/chats/${chatId}/keys`, amy.cookie, {
      keys: [
        {
          epoch: 1,
          userId: vic.id,
          key: await wrapChatKey(key1, { chatId, epoch: 1 }, { userId: vic.id, dh: vicDh }, me(amy)),
        },
      ],
    });
    expect(honest.json()).toEqual({ ok: true, added: 1 });
    const good = (await state(vic, chatId)).mine[1];
    const signer = (await publicAccountKeys(amy.id, amy.keys)).sign;
    expect(await chatKeyCommit(await unwrapChatKey(good, { chatId, epoch: 1 }, me(vic), signer), chatId, 1)).toBe(commit);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
