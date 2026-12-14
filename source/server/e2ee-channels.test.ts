// 0.68.4 (4 Dec 2026): end-to-end encryption, part 4 — server channels. A channel's members are whoever can read it,
// so the 0.68 chat-key machinery carries over: keys locked for every reader, a new key once someone loses access.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RoomServiceClient } from 'livekit-server-sdk';
import { afterEach, expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { openDatabase } from './db';
import { E2EE_CHANNELS_MIGRATION } from './e2ee';
import { createNexusServer } from './index';
import { migrations } from './migrations';
import {
  E2EE_CALLS_NEEDED,
  E2EE_NEW_KEY_NEEDED,
  E2EE_PLACEHOLDER,
  generateAccountKeys,
  lockBackup,
  newChatKey,
  newRecoveryKey,
  publicAccountKeys,
  sealMessage,
  wrapChatKey,
  chatKeyCommit,
  type AccountKeys,
} from '../shared/e2ee';
import type { E2eeChatState } from '../shared/types';

const livekit = {
  httpUrl: 'http://127.0.0.1:7880',
  wsUrl: 'ws://127.0.0.1:7880',
  apiKey: 'e2ee-channels-test-key',
  apiSecret: 'e2ee-channels-test-secret-long-enough-for-jwt-signing',
};

afterEach(() => vi.restoreAllMocks());

test('0.68.4: a server channel is sealed for whoever can read it, and losing access means a new key', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-channels-'));
  vi.spyOn(RoomServiceClient.prototype, 'listParticipants').mockResolvedValue([]);
  const host = await createNexusServer({ dataDir, port: 0, livekit });
  const request = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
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
  const me = (person: Person) => ({ userId: person.id, keys: person.keys });
  /** What an app does when a channel needs a new key: make one and lock a copy for every reader (plus `extra`). */
  const newEpoch = async (person: Person, chatId: string, epoch: number, extra: Person[] = []) => {
    const chatKey = newChatKey();
    const chat = (await request('GET', `/api/e2ee/chats/${chatId}`, person.cookie)).json() as E2eeChatState;
    const readers = Object.entries(chat.members).map(([userId, published]) => ({
      userId,
      dh: published!.dh,
    }));
    for (const other of extra)
      readers.push({ userId: other.id, dh: (await publicAccountKeys(other.id, other.keys)).dh });
    const keys: Record<string, unknown> = {};
    for (const reader of readers)
      keys[reader.userId] = await wrapChatKey(chatKey, { chatId, epoch }, reader, me(person));
    const commit = await chatKeyCommit(chatKey, chatId, epoch);
    const saved = await request('POST', `/api/e2ee/chats/${chatId}/epochs`, person.cookie, { epoch, keys, commit });
    return { chatKey, status: saved.statusCode };
  };
  const db = new DatabaseSync(join(dataDir, 'nexus.db'), { readOnly: true });
  // Minutes pass when the test says so (a call's key pin outlives an empty call by one minute).
  const realNow = Date.now.bind(Date);
  let skew = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);

  try {
    const amy = await register('ch_amy');
    const bo = await register('ch_bo');
    const cy = await register('ch_cy');
    const out = await register('ch_out');
    expect((await request('GET', '/api/bootstrap', amy.cookie)).json().features).toContain('e2ee-channels');
    const created = await request('POST', '/api/servers', amy.cookie, { name: 'Sealed server' });
    expect(created.statusCode, created.body).toBe(200);
    const serverId = created.json().id as string;
    const code = (await request('POST', `/api/servers/${serverId}/invites`, amy.cookie, {})).json()
      .code as string;
    for (const person of [bo, cy])
      expect((await request('POST', `/api/invites/${code}/join`, person.cookie)).statusCode).toBe(200);
    const channel = await request('POST', `/api/servers/${serverId}/channels`, amy.cookie, {
      name: 'plans',
      type: 'text',
    });
    expect(channel.statusCode, channel.body).toBe(200);
    const channelId = channel.json().id as string;

    // Whoever can read the channel holds its keys; an outsider can't even ask.
    const state = (await request('GET', `/api/e2ee/chats/${channelId}`, amy.cookie)).json() as E2eeChatState;
    expect(Object.keys(state.members).sort()).toEqual([amy.id, bo.id, cy.id].sort());
    expect((await request('GET', `/api/e2ee/chats/${channelId}`, out.cookie)).statusCode).toBe(404);
    // Sharing a server is enough to fetch each other's public keys (to lock channel keys for them).
    const looked = (await request('GET', `/api/e2ee/users?ids=${cy.id},${out.id}`, bo.cookie)).json();
    expect(looked[cy.id]).toMatchObject({ dh: expect.any(String) });
    expect(looked[out.id]).toBeUndefined();

    const first = await newEpoch(amy, channelId, 1);
    expect(first.status).toBe(200);
    const sendSealed = async (
      person: Person,
      epoch: number,
      chatKey: Uint8Array<ArrayBuffer>,
      text: string,
      extra = {},
    ) => {
      const clientNonce = randomUUID();
      const e2ee = await sealMessage(
        { text },
        { chatId: channelId, epoch, chatKey, nonce: clientNonce },
        me(person),
      );
      return request('POST', `/api/messages/channel/${channelId}`, person.cookie, {
        clientNonce,
        e2ee,
        ...extra,
      });
    };
    const secret = 'the spare key is under the third flowerpot';
    const sent = await sendSealed(bo, 1, first.chatKey, secret);
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json()).toMatchObject({ body: E2EE_PLACEHOLDER, e2ee: expect.any(String) });
    // The host keeps no readable copy.
    expect(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE body LIKE '%flowerpot%'").get()).toEqual({
      n: 0,
    });

    // Readable text is refused in an encrypted channel; /roll stays (the host rolls it).
    const plain = (person: Person, body: string) =>
      request('POST', `/api/messages/channel/${channelId}`, person.cookie, {
        clientNonce: randomUUID(),
        body,
      });
    expect((await plain(cy, 'readable words')).statusCode).toBe(400);
    const roll = await plain(cy, '/roll');
    expect(roll.statusCode, roll.body).toBe(200);
    // A forum post's title goes inside the envelope, never beside it.
    expect((await sendSealed(amy, 1, first.chatKey, 'a post', { title: 'Visible title' })).statusCode).toBe(
      400,
    );
    // @everyone in a channel: owners and admins only, sealed or not.
    const everyone = async (person: Person) =>
      (await sendSealed(person, 1, first.chatKey, '@everyone hi', { everyone: true })).json()
        .mentionsEveryone;
    expect(await everyone(bo)).toBe(false);
    expect(await everyone(amy)).toBe(true);
    // ...and an edit can't turn it on for someone who may not use it.
    const nonce = randomUUID();
    const seal = (text: string) =>
      sealMessage({ text }, { chatId: channelId, epoch: 1, chatKey: first.chatKey, nonce }, me(bo));
    const quiet = await request('POST', `/api/messages/channel/${channelId}`, bo.cookie, {
      clientNonce: nonce,
      e2ee: await seal('hi all'),
    });
    const loud = await request('PATCH', `/api/messages/${quiet.json().id}`, bo.cookie, {
      e2ee: await seal('@everyone hi all'),
      everyone: true,
    });
    expect(loud.statusCode, loud.body).toBe(200);
    expect(loud.json().mentionsEveryone).toBe(false);
    // A report of a sealed message carries what the reporter's app showed; the admins see that.
    const reported = await request('POST', `/api/messages/${sent.json().id}/report`, cy.cookie, {
      reason: 'test',
      shownText: secret,
    });
    expect(reported.statusCode, reported.body).toBe(200);
    expect((await request('GET', `/api/servers/${serverId}/reports`, amy.cookie)).json()[0]).toMatchObject({
      body: secret,
      shownByReporter: true,
    });

    // A voice channel's calls are sealed with its own key; an app that can't is told to update.
    const voice = await request('POST', `/api/servers/${serverId}/channels`, amy.cookie, {
      name: 'talk',
      type: 'voice',
    });
    const voiceId = voice.json().id as string;
    expect((await newEpoch(amy, voiceId, 1)).status).toBe(200);
    const ticket = (person: Person, body: object) =>
      request('POST', `/api/calls/channel/${voiceId}/token`, person.cookie, body);
    expect((await ticket(bo, {})).json()).toEqual({ error: E2EE_CALLS_NEEDED });
    expect((await ticket(bo, { e2ee: true })).json()).toMatchObject({
      e2eeEpoch: 1,
      e2eeNonce: expect.any(String),
    });

    // Losing access: cy is removed. The next message needs a new key, and that key must leave cy out.
    expect(
      (await request('DELETE', `/api/servers/${serverId}/members/${cy.id}`, amy.cookie)).statusCode,
    ).toBe(200);
    const refused = await sendSealed(bo, 1, first.chatKey, 'after cy left');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe(E2EE_NEW_KEY_NEEDED);
    const after = (await request('GET', `/api/e2ee/chats/${channelId}`, bo.cookie)).json() as E2eeChatState;
    expect(after.stale).toBe(true);
    expect(Object.keys(after.members).sort()).toEqual([amy.id, bo.id].sort());
    // Only people who can post make a channel's keys (a reader can't lock everyone out with a broken one).
    const setSend = (send: 'deny' | 'inherit') =>
      request('PUT', `/api/channels/${channelId}/permissions`, amy.cookie, {
        subjectType: 'member',
        subjectId: bo.id,
        send,
      });
    expect((await setSend('deny')).statusCode).toBe(200);
    expect((await newEpoch(bo, channelId, 2)).status).toBe(403);
    expect((await setSend('inherit')).statusCode).toBe(200);
    expect((await newEpoch(bo, channelId, 2, [cy])).status).toBe(400);
    const second = await newEpoch(bo, channelId, 2);
    expect(second.status).toBe(200);
    expect((await sendSealed(bo, 2, second.chatKey, 'after cy left')).statusCode).toBe(200);
    expect((await request('GET', `/api/e2ee/chats/${channelId}`, cy.cookie)).statusCode).toBe(404);

    // The next call in the voice channel doesn't start on the key cy still holds; with a new one it does.
    skew += 61_000;
    expect((await ticket(bo, { e2ee: true })).json()).toEqual({ error: E2EE_NEW_KEY_NEEDED });
    expect((await newEpoch(bo, voiceId, 2)).status).toBe(200);
    expect((await ticket(bo, { e2ee: true })).json()).toMatchObject({ e2eeEpoch: 2 });

    // A deleted channel takes its keys with it.
    expect((await request('DELETE', `/api/channels/${channelId}`, amy.cookie)).statusCode).toBe(200);
    for (const table of ['e2ee_scope_epochs', 'e2ee_scope_keys'])
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE chat_id=?`).get(channelId)).toEqual({
        n: 0,
      });
  } finally {
    db.close();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('0.68.4: upgrading keeps every 0.68 chat key, and a deleted chat still takes its keys with it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-channels-upgrade-'));
  const [userId, chatId] = [randomUUID(), randomUUID()];
  try {
    const legacy = new DatabaseSync(join(dataDir, 'nexus.db'));
    legacy.exec('PRAGMA foreign_keys = ON');
    legacy.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    const upTo = migrations.indexOf(E2EE_CHANNELS_MIGRATION);
    expect(upTo).toBeGreaterThan(0);
    migrations.slice(0, upTo).forEach((migration, index) => {
      legacy.exec(migration);
      legacy.prepare('INSERT INTO schema_migrations (version,applied_at) VALUES (?,?)').run(index + 1, 1);
    });
    legacy
      .prepare('INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
      .run(userId, 'keyholder', 'Key holder', 'unused', 1);
    legacy.prepare("INSERT INTO conversations (id,name,kind,created_at) VALUES (?,NULL,'dm',1)").run(chatId);
    legacy
      .prepare('INSERT INTO e2ee_epochs (chat_id,epoch,created_by,members,created_at) VALUES (?,1,?,?,1)')
      .run(chatId, userId, JSON.stringify([userId]));
    legacy
      .prepare('INSERT INTO e2ee_chat_keys (chat_id,epoch,user_id,wrapped,created_at) VALUES (?,1,?,?,1)')
      .run(chatId, userId, '{"wrapped":"kept"}');
    legacy.close();

    const { sqlite, close } = await openDatabase(dataDir);
    try {
      expect(
        sqlite.prepare('SELECT chat_id, epoch, created_by, members FROM e2ee_scope_epochs').all(),
      ).toEqual([{ chat_id: chatId, epoch: 1, created_by: userId, members: JSON.stringify([userId]) }]);
      expect(sqlite.prepare('SELECT chat_id, user_id, wrapped FROM e2ee_scope_keys').all()).toEqual([
        { chat_id: chatId, user_id: userId, wrapped: '{"wrapped":"kept"}' },
      ]);
      sqlite.prepare('DELETE FROM conversations WHERE id=?').run(chatId);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM e2ee_scope_keys').get()).toEqual({ n: 0 });
    } finally {
      close();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});
