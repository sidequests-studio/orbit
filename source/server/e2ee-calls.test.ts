// 0.68.3 (4 Dec 2026): end-to-end encryption, part 3 — calls in direct and group chats. The host pins each call to one
// chat key, so everyone in it derives the same keys and check code, and keeps apps that can't encrypt calls out.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomServiceClient } from 'livekit-server-sdk';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import {
  chatKeyCommit,
  CALL_NONCE,
  E2EE_CALLS_NEEDED,
  generateAccountKeys,
  lockBackup,
  newChatKey,
  newRecoveryKey,
  publicAccountKeys,
  wrapChatKey,
  type AccountKeys,
} from '../shared/e2ee';
import type { E2eeChatState } from '../shared/types';

const livekit = {
  httpUrl: 'http://127.0.0.1:7880',
  wsUrl: 'ws://127.0.0.1:7880',
  apiKey: 'e2ee-calls-test-key',
  apiSecret: 'e2ee-calls-test-secret-long-enough-for-jwt-signing',
};

afterEach(() => vi.restoreAllMocks());

test('0.68.3: a call in an encrypted chat is pinned to one chat key, and apps that cannot encrypt it stay out', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-calls-'));
  vi.spyOn(RoomServiceClient.prototype, 'listParticipants').mockResolvedValue([]);
  const host = await createNexusServer({ dataDir, port: 0, livekit });
  const sockets: Socket[] = [];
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
    await request('PUT', '/api/e2ee/me', person.cookie, {
      keys: await publicAccountKeys(person.id, person.keys),
      backup: await lockBackup(person.id, await newRecoveryKey(), person.keys),
    });
    return person;
  };
  /** What an app does when a chat needs a new key: make one and lock a copy for every member. */
  const newEpoch = async (person: Person, chatId: string, epoch: number) => {
    const chatKey = newChatKey();
    const chat = (await request('GET', `/api/e2ee/chats/${chatId}`, person.cookie)).json() as E2eeChatState;
    const keys: Record<string, unknown> = {};
    for (const [userId, published] of Object.entries(chat.members))
      keys[userId] = await wrapChatKey(
        chatKey,
        { chatId, epoch },
        { userId, dh: published!.dh },
        { userId: person.id, keys: person.keys },
      );
    const commit = await chatKeyCommit(chatKey, chatId, epoch);
    const saved = await request('POST', `/api/e2ee/chats/${chatId}/epochs`, person.cookie, { epoch, keys, commit });
    expect(saved.statusCode, saved.body).toBe(200);
  };
  // Minutes pass when the test says so (a call's key pin outlives an empty call by one minute).
  const realNow = Date.now.bind(Date);
  let skew = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
  const aMinuteLater = () => (skew += 61_000);

  try {
    const amy = await register('ec_amy');
    const bo = await register('ec_bo');
    const chatId = (
      (await request('POST', '/api/conversations', amy.cookie, { userIds: [bo.id] })).json() as {
        id: string;
      }
    ).id;
    const ticket = async (person: Person, body: object) => {
      const response = await request('POST', `/api/calls/conversation/${chatId}/token`, person.cookie, body);
      const json = response.json() as { e2eeEpoch?: number; e2eeNonce?: string; error?: string };
      return { status: response.statusCode, body: json };
    };
    // 0.68.3 apps only refuse to fall back on a host that says it pins calls.
    expect((await request('GET', '/api/bootstrap', amy.cookie)).json().features).toContain('e2ee-calls');

    // A chat with no key yet: calls are as before (no key number, older apps welcome).
    const plain = await ticket(amy, {});
    expect(plain.status).toBe(200);
    expect(plain.body.e2eeEpoch).toBeUndefined();
    // The chat gets its key, but a call that just started without one stays without (everyone in it must agree).
    await newEpoch(amy, chatId, 1);
    expect((await ticket(bo, { e2ee: true })).body.e2eeEpoch).toBeUndefined();

    // A new call in the encrypted chat: an app that can't encrypt it (0.68.2) is told to update.
    aMinuteLater();
    expect(await ticket(bo, {})).toEqual({ status: 409, body: { error: E2EE_CALLS_NEEDED } });
    expect(await ticket(bo, { e2ee: 'yes' })).toMatchObject({ status: 400 });
    const first = await ticket(amy, { e2ee: true });
    expect(first).toMatchObject({ status: 200, body: { e2eeEpoch: 1 } });
    expect(first.body.e2eeNonce).toMatch(CALL_NONCE);
    // A newer key made right after the call started doesn't split it: both get the key it started with.
    // 0.68.5: a chat only gets a newer key when it needs one — here Bo's copy is dropped (as if it didn't open).
    await request('DELETE', `/api/e2ee/chats/${chatId}/keys/1`, bo.cookie);
    await newEpoch(bo, chatId, 2);
    expect((await ticket(bo, { e2ee: true })).body).toMatchObject({
      e2eeEpoch: 1,
      e2eeNonce: first.body.e2eeNonce,
    });
    // The next call: the newest key, and a new random value (new keys for every call, even on the same chat key).
    aMinuteLater();
    const second = await ticket(bo, { e2ee: true });
    expect(second.body.e2eeEpoch).toBe(2);
    expect(second.body.e2eeNonce).toMatch(CALL_NONCE);
    expect(second.body.e2eeNonce).not.toBe(first.body.e2eeNonce);

    // Direct (peer-to-peer) calls get the same pin and the same rule.
    const address = await host.start();
    const socket = connect(address, { extraHeaders: { cookie: bo.cookie }, transports: ['websocket'] });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });
    const room = { type: 'conversation', id: chatId };
    expect(await socket.emitWithAck('call:join', room)).toEqual({ error: E2EE_CALLS_NEEDED });
    expect(await socket.emitWithAck('call:join', { ...room, e2ee: true })).toEqual({
      peers: [],
      participants: [],
      e2eeEpoch: 2,
      e2eeNonce: second.body.e2eeNonce,
    });
    // While anyone is in the call, its key stays, however long and whatever new keys the chat gets.
    aMinuteLater();
    await request('DELETE', `/api/e2ee/chats/${chatId}/keys/2`, amy.cookie);
    await newEpoch(amy, chatId, 3);
    expect((await ticket(amy, { e2ee: true })).body.e2eeEpoch).toBe(2);
    // Once it's empty (and a minute passed), the next call starts on the newest key.
    socket.emit('call:leave', room);
    expect(await socket.emitWithAck('call:join', { type: 'channel', id: 'not-a-room' })).toEqual({
      error: 'Invalid call',
    });
    aMinuteLater();
    expect((await ticket(amy, { e2ee: true })).body.e2eeEpoch).toBe(3);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
