// 0.81 (release): edit history — the host keeps each replaced version (sealed ones as envelopes it can't open), the
// last 20, only for people who can read the message now, and none once the message is deleted.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import {
  generateAccountKeys,
  lockBackup,
  newChatKey,
  newRecoveryKey,
  openMessage,
  publicAccountKeys,
  readEnvelope,
  sealMessage,
  wrapChatKey,
  chatKeyCommit,
  type AccountKeys,
} from '../shared/e2ee';
import type { E2eeChatState, Message } from '../shared/types';
import { createNexusServer } from './index';
import { MAX_VERSIONS } from './editHistory';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Person = { id: string; cookie: string; keys: AccountKeys; sign: string };
type Version = {
  id: string;
  scopeId: string;
  author: { id: string };
  clientNonce: string | null;
  body: string;
  e2ee?: string;
  writtenAt: number;
};

async function kit(host: Host, names: string[]) {
  const call = (method: Method, url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { host: 'localhost', cookie }, payload });
  const people: Person[] = [];
  for (const username of names) {
    const response = await call('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    const id = response.json().user.id as string;
    const keys = await generateAccountKeys();
    const published = await publicAccountKeys(id, keys);
    const cookie = response.headers['set-cookie']!.toString().split(';')[0];
    await call('PUT', '/api/e2ee/me', cookie, {
      keys: published,
      backup: await lockBackup(id, await newRecoveryKey(), keys),
    });
    people.push({ id, cookie, keys, sign: published.sign });
  }
  const versions = (person: Person, messageId: string) =>
    call('GET', `/api/messages/${messageId}/edits`, person.cookie);
  return { call, people, versions };
}

test('readable messages: each edit keeps the version it replaced, for readers only, the last 20', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-edit-history-'));
  const host = await createNexusServer({ dataDir });
  try {
    const { call, people, versions } = await kit(host, ['eh_amy', 'eh_bo', 'eh_cy']);
    const [amy, bo, cy] = people;
    const serverId = (await call('POST', '/api/servers', amy.cookie, { name: 'History' })).json()
      .id as string;
    const code = (await call('POST', `/api/servers/${serverId}/invites`, amy.cookie, {})).json()
      .code as string;
    await call('POST', `/api/invites/${code}/join`, bo.cookie);
    const channelId = (
      await call('POST', `/api/servers/${serverId}/channels`, amy.cookie, { name: 'plain', type: 'text' })
    ).json().id as string;
    const sent = (
      await call('POST', `/api/messages/channel/${channelId}`, amy.cookie, {
        body: 'first',
        clientNonce: randomUUID(),
      })
    ).json<Message>();
    const edit = (body: string) => call('PATCH', `/api/messages/${sent.id}`, amy.cookie, { body });

    expect((await versions(bo, sent.id)).json()).toEqual([]);
    expect((await edit('second')).statusCode).toBe(200);
    // Saving the same text isn't an edit, so it keeps nothing.
    await edit('second');
    expect((await edit('third')).statusCode).toBe(200);
    const kept = (await versions(bo, sent.id)).json<Version[]>();
    expect(kept.map((version) => version.body)).toEqual(['second', 'first']);
    expect(kept[1].writtenAt).toBe(sent.createdAt);
    expect(kept[0]).toMatchObject({ id: sent.id, scopeId: channelId, author: { id: amy.id } });
    expect(kept[0].e2ee).toBeUndefined();
    // Someone who can't read the channel gets nothing.
    expect((await versions(cy, sent.id)).statusCode).toBe(403);

    for (let index = 0; index < 25; index++) await edit(`edit ${index}`);
    const capped = (await versions(amy, sent.id)).json<Version[]>();
    expect(capped).toHaveLength(MAX_VERSIONS);
    expect(capped[0].body).toBe('edit 23');
    expect(capped.at(-1)!.body).toBe('edit 4');
    // The current message is only the newest text (forwards and quotes take it from there).
    expect((await call('GET', `/api/messages/channel/${channelId}`, bo.cookie)).json().messages[0].body).toBe(
      'edit 24',
    );

    // Deleting the message deletes its history.
    expect((await call('DELETE', `/api/messages/${sent.id}`, amy.cookie)).statusCode).toBe(200);
    expect((await versions(amy, sent.id)).statusCode).toBe(404);
    const left = host.database.sqlite
      .prepare('SELECT COUNT(*) AS n FROM message_versions WHERE message_id=?')
      .get(sent.id) as { n: number };
    expect(left.n).toBe(0);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('sealed edits: the old envelope is kept with the same nonce and opens on a reader’s device', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-edit-history-e2ee-'));
  const host = await createNexusServer({ dataDir });
  try {
    const { call, people, versions } = await kit(host, ['es_amy', 'es_bo', 'es_cy']);
    const [amy, bo, cy] = people;
    const chatId = (await call('POST', '/api/conversations', amy.cookie, { userIds: [bo.id] })).json()
      .id as string;
    const chatKey = newChatKey();
    const chat = (await call('GET', `/api/e2ee/chats/${chatId}`, amy.cookie)).json<E2eeChatState>();
    const keys: Record<string, unknown> = {};
    for (const [userId, published] of Object.entries(chat.members))
      keys[userId] = await wrapChatKey(
        chatKey,
        { chatId, epoch: 1 },
        { userId, dh: published!.dh },
        { userId: amy.id, keys: amy.keys },
      );
    expect(
      (
        await call('POST', `/api/e2ee/chats/${chatId}/epochs`, amy.cookie, {
          epoch: 1,
          keys,
          commit: await chatKeyCommit(chatKey, chatId, 1),
        })
      ).statusCode,
    ).toBe(200);
    const clientNonce = randomUUID();
    const seal = (text: string) =>
      sealMessage(
        { text },
        { chatId, epoch: 1, chatKey, nonce: clientNonce },
        { userId: amy.id, keys: amy.keys },
      );
    const first = await seal('meet at 5');
    const sent = await call('POST', `/api/messages/conversation/${chatId}`, amy.cookie, {
      clientNonce,
      e2ee: first,
    });
    expect(sent.statusCode, sent.body).toBe(200);
    const id = sent.json<Message>().id;
    for (const text of ['meet at 6', 'meet at 7']) {
      const edited = await call('PATCH', `/api/messages/${id}`, amy.cookie, { e2ee: await seal(text) });
      expect(edited.statusCode, edited.body).toBe(200);
    }
    // A sealed edit can't reuse another message's nonce, history or not.
    const stolen = await sealMessage(
      { text: 'x' },
      { chatId, epoch: 1, chatKey, nonce: randomUUID() },
      { userId: amy.id, keys: amy.keys },
    );
    expect((await call('PATCH', `/api/messages/${id}`, amy.cookie, { e2ee: stolen })).statusCode).toBe(400);

    const kept = (await versions(bo, id)).json<Version[]>();
    expect(kept).toHaveLength(2);
    expect(kept.every((version) => version.body === '' && version.clientNonce === clientNonce)).toBe(true);
    // The host stores only envelopes; the reader opens them exactly like the message.
    const opened = [];
    for (const version of kept) {
      const envelope = readEnvelope(version.e2ee)!;
      expect(envelope).toMatchObject({ c: chatId, a: amy.id, n: clientNonce });
      opened.push((await openMessage(envelope, chatKey, amy.sign)).text);
    }
    expect(opened).toEqual(['meet at 6', 'meet at 5']);
    expect(kept[1].e2ee).toBe(first);
    expect(
      JSON.stringify(host.database.sqlite.prepare('SELECT * FROM message_versions').all()),
    ).not.toContain('meet at');
    // Not in the chat: nothing.
    expect((await versions(cy, id)).statusCode).toBe(403);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
