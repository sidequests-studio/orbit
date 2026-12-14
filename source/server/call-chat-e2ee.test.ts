// 0.81.1 (security): a call's own text chat went through the host as plain text, even in end-to-end encrypted chats
// and channels (where the host refuses readable messages). There it is now sealed with the chat key like a message.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import {
  chatKeyCommit,
  E2EE_PLACEHOLDER,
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

test('0.81.1: call chat in an encrypted chat is sealed — the host takes no readable line there', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-chat-e2ee-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  const request = (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { host: 'localhost', cookie }, payload });
  type Person = { id: string; cookie: string; keys: AccountKeys };
  const register = async (username: string, withKeys = true): Promise<Person> => {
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
    if (withKeys)
      await request('PUT', '/api/e2ee/me', person.cookie, {
        keys: await publicAccountKeys(person.id, person.keys),
        backup: await lockBackup(person.id, await newRecoveryKey(), person.keys),
      });
    return person;
  };
  const me = (person: Person) => ({ userId: person.id, keys: person.keys });

  try {
    const amy = await register('cc_amy');
    const bo = await register('cc_bo');
    const cy = await register('cc_cy', false);
    const chatOf = async (person: Person, other: Person) =>
      (await request('POST', '/api/conversations', person.cookie, { userIds: [other.id] })).json().id as string;
    const chatId = await chatOf(amy, bo);
    // The chat's key, as Amy's app makes it.
    const chatKey = newChatKey();
    const chat = (await request('GET', `/api/e2ee/chats/${chatId}`, amy.cookie)).json() as E2eeChatState;
    const keys: Record<string, unknown> = {};
    for (const [userId, published] of Object.entries(chat.members))
      keys[userId] = await wrapChatKey(chatKey, { chatId, epoch: 1 }, { userId, dh: published!.dh }, me(amy));
    const commit = await chatKeyCommit(chatKey, chatId, 1);
    expect(
      (await request('POST', `/api/e2ee/chats/${chatId}/epochs`, amy.cookie, { epoch: 1, keys, commit })).statusCode,
    ).toBe(200);

    // Bo is in the encrypted call.
    const address = await host.start();
    const socket = connect(address, { extraHeaders: { cookie: bo.cookie }, transports: ['websocket'] });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });
    expect(await socket.emitWithAck('call:join', { type: 'conversation', id: chatId, e2ee: true })).toMatchObject({
      e2eeEpoch: 1,
    });
    const path = `/api/call-chat/conversation/${chatId}`;
    const secret = 'the spare key is under the mat';

    // A readable line is refused there.
    const plain = await request('POST', path, bo.cookie, { body: secret });
    expect(plain.statusCode).toBe(400);
    expect(plain.json().error).toMatch(/end-to-end encrypted/);
    // A sealed line goes through; the host keeps and passes on only the envelope.
    const clientNonce = randomUUID();
    const e2ee = await sealMessage({ text: secret }, { chatId, epoch: 1, chatKey, nonce: clientNonce }, me(bo));
    const sent = await request('POST', path, bo.cookie, { e2ee, clientNonce });
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json()).toMatchObject({ authorId: bo.id, body: E2EE_PLACEHOLDER, e2ee, clientNonce });
    const kept = await request('GET', path, bo.cookie);
    expect(kept.json()).toHaveLength(1);
    expect(kept.body).not.toContain(secret);
    // One sealed by someone else (or for another message) is refused, like a message's.
    const amysNonce = randomUUID();
    const amys = await sealMessage({ text: 'hi' }, { chatId, epoch: 1, chatKey, nonce: amysNonce }, me(amy));
    expect((await request('POST', path, bo.cookie, { e2ee: amys, clientNonce: amysNonce })).statusCode).toBe(400);
    expect((await request('POST', path, bo.cookie, { e2ee, clientNonce: randomUUID() })).statusCode).toBe(400);

    // A chat that isn't encrypted (Cy's app has no keys) keeps readable call chat.
    const plainChat = await chatOf(bo, cy);
    expect(await socket.emitWithAck('call:join', { type: 'conversation', id: plainChat })).toMatchObject({
      peers: [],
    });
    const readable = await request('POST', `/api/call-chat/conversation/${plainChat}`, bo.cookie, { body: 'hi Cy' });
    expect(readable.statusCode, readable.body).toBe(200);
    expect(readable.json()).toMatchObject({ body: 'hi Cy' });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
