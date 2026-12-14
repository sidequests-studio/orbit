// 0.68.5 (encryption part 5): what a review of every route turned up — new chat keys only when a chat needs one, a
// broken copy that can be dropped, limits on the key routes, report text that goes with its message, and links being
// previewed kept out of the server's log.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import {
  chatKeyCommit,
  generateAccountKeys,
  lockBackup,
  newChatKey,
  newRecoveryKey,
  publicAccountKeys,
  sealMessage,
  wrapChatKey,
  type AccountKeys,
} from '../shared/e2ee';
import type { E2eeChatState } from '../shared/types';

test('0.68.5: chat keys, broken copies, limits, report text and the log', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-hardening-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const request = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    cookie: string,
    payload?: object,
  ) => host.app.inject({ method, url, headers: { host: 'localhost', cookie }, payload });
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
  const me = (person: Person) => ({ userId: person.id, keys: person.keys });
  const state = async (person: Person, chatId: string) =>
    (await request('GET', `/api/e2ee/chats/${chatId}`, person.cookie)).json() as E2eeChatState;
  const newEpoch = async (person: Person, chatId: string, epoch: number) => {
    const chatKey = newChatKey();
    const keys: Record<string, unknown> = {};
    for (const [userId, published] of Object.entries((await state(person, chatId)).members))
      keys[userId] = await wrapChatKey(chatKey, { chatId, epoch }, { userId, dh: published!.dh }, me(person));
    const commit = await chatKeyCommit(chatKey, chatId, epoch);
    const saved = await request('POST', `/api/e2ee/chats/${chatId}/epochs`, person.cookie, { epoch, keys, commit });
    return { chatKey, status: saved.statusCode, body: saved.body };
  };

  try {
    // Six people from one address (a household) set up encryption: the key routes count per account, not per address.
    const people: Person[] = [];
    for (const name of ['h_amy', 'h_bo', 'h_c', 'h_d', 'h_e', 'h_f']) people.push(await register(name));
    const [amy, bo] = people;
    const chatId = (await request('POST', '/api/conversations', amy.cookie, { userIds: [bo.id] })).json()
      .id as string;

    // A new chat key only when the chat needs one: its first, after someone left, or for someone without the newest.
    const first = await newEpoch(amy, chatId, 1);
    expect(first.status, first.body).toBe(200);
    expect((await newEpoch(amy, chatId, 2)).status).toBe(409);
    expect((await newEpoch(bo, chatId, 2)).status).toBe(409);
    // Bo's copy doesn't open (say someone locked a broken one): he drops it — only his own — and is missing it again,
    // so Amy's app locks him a good one; or his app may make a new key.
    expect((await request('DELETE', `/api/e2ee/chats/${chatId}/keys/1`, bo.cookie)).statusCode).toBe(200);
    expect((await state(bo, chatId)).mine[1]).toBeUndefined();
    expect((await state(amy, chatId)).mine[1]).toBeDefined();
    expect((await state(amy, chatId)).missing).toEqual([{ userId: bo.id, epoch: 1 }]);
    const second = await newEpoch(bo, chatId, 2);
    expect(second.status, second.body).toBe(200);

    // Password checks behind a key reset are limited like signing in (per account).
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt++)
      statuses.push(
        (
          await request('PUT', '/api/e2ee/me', amy.cookie, {
            keys: await publicAccountKeys(amy.id, amy.keys),
            backup: await lockBackup(amy.id, await newRecoveryKey(), amy.keys),
            password: 'not-the-password',
          })
        ).statusCode,
      );
    expect(statuses.slice(0, 4).every((status) => status !== 429)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // ...and Bo, from the same address, isn't held up by Amy's tries.
    expect((await state(bo, chatId)).latest).toBe(2);

    // A report keeps the text the reporter's app showed — until the message is deleted.
    const clientNonce = randomUUID();
    const e2ee = await sealMessage(
      { text: 'the flowerpot' },
      { chatId, epoch: 2, chatKey: second.chatKey, nonce: clientNonce },
      me(bo),
    );
    const sent = await request('POST', `/api/messages/conversation/${chatId}`, bo.cookie, {
      clientNonce,
      e2ee,
    });
    expect(sent.statusCode, sent.body).toBe(200);
    const messageId = sent.json().id as string;
    const reported = await request('POST', `/api/messages/${messageId}/report`, amy.cookie, {
      reason: 'test',
      shownText: 'the flowerpot',
    });
    expect(reported.statusCode, reported.body).toBe(200);
    expect((await request('DELETE', `/api/messages/${messageId}`, bo.cookie)).statusCode).toBe(200);
    const db = new DatabaseSync(join(dataDir, 'nexus.db'), { readOnly: true });
    try {
      expect(db.prepare('SELECT shown_text FROM chat_reports WHERE message_id=?').get(messageId)).toEqual({
        shown_text: null,
      });
    } finally {
      db.close();
    }

    // A link being previewed isn't written to the server's log.
    const secret = encodeURIComponent('http://10.0.0.1/the-secret-path');
    await request('GET', `/api/link-preview?url=${secret}`, amy.cookie);
    const log = () => readFileSync(join(dataDir, 'logs', 'nexus.log'), 'utf8');
    await vi.waitFor(() => expect(log()).toContain('/api/link-preview?'));
    expect(log()).not.toContain('the-secret-path');
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
