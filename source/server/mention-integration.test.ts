import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('mentions retain stable IDs, notify once, survive forwards and edits, and clear on deletion', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-mentions-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  let bobSocket: Socket | null = null;
  let charlieSocket: Socket | null = null;
  const send = async (method: string, url: string, cookie?: string, payload?: object) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: cookie ? { cookie } : {},
      payload,
    });
    return {
      status: response.statusCode,
      body: response.json() as any,
      cookie: response.headers['set-cookie']?.toString().split(';')[0],
    };
  };
  const register = async (username: string) => {
    const result = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.status).toBe(200);
    return { id: result.body.user.id as string, cookie: result.cookie! };
  };
  try {
    const alice = await register('mentionalice');
    const bob = await register('mentionbob');
    const charlie = await register('mentioncharlie');
    const created = await send('POST', '/api/servers', alice.cookie, { name: 'Mention Server' });
    expect(created.status).toBe(200);
    const serverId = created.body.id as string;
    const generalId = created.body.channelId as string;
    const invite = await send('POST', `/api/servers/${serverId}/invites`, alice.cookie, {});
    for (const peer of [bob, charlie])
      expect((await send('POST', `/api/invites/${invite.body.code}/join`, peer.cookie, {})).status).toBe(200);
    const updates = await send('POST', `/api/servers/${serverId}/channels`, alice.cookie, {
      name: 'updates',
      type: 'text',
    });
    expect(updates.status).toBe(200);
    const updatesId = updates.body.id as string;
    const url = await server.start();
    const openSocket = async (cookie: string) => {
      const socket = connect(url, { extraHeaders: { cookie }, transports: ['websocket'] });
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
      });
      return socket;
    };
    bobSocket = await openSocket(bob.cookie);
    charlieSocket = await openSocket(charlie.cookie);

    const rawBody = '  😀 ping @mentionbob and #updates  ';
    const userStart = rawBody.indexOf('@mentionbob');
    const channelStart = rawBody.indexOf('#updates');
    const mentionRefs = [
      { kind: 'user', id: bob.id, start: userStart, end: userStart + '@mentionbob'.length },
      { kind: 'channel', id: updatesId, start: channelStart, end: channelStart + '#updates'.length },
    ];
    const nonce = randomUUID();
    const createdEvent = new Promise<any>((resolve) => bobSocket!.once('message:changed', resolve));
    const bystanderEvent = new Promise<any>((resolve) => charlieSocket!.once('message:changed', resolve));
    const original = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: rawBody,
      mentionRefs,
      clientNonce: nonce,
    });
    expect(original.status).toBe(200);
    expect(original.body.body).toBe(rawBody.trim());
    expect(original.body.mentions).toEqual([
      {
        ...mentionRefs[0],
        start: userStart - 2,
        end: userStart + '@mentionbob'.length - 2,
        label: '@mentionbob',
      },
      {
        ...mentionRefs[1],
        start: channelStart - 2,
        end: channelStart + '#updates'.length - 2,
        label: '#updates',
      },
    ]);
    expect(await createdEvent).toMatchObject({
      kind: 'created',
      messageId: original.body.id,
      mentionUserIds: [bob.id],
    });
    expect(await bystanderEvent).not.toHaveProperty('mentionUserIds');
    const retry = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: rawBody,
      mentionRefs,
      clientNonce: nonce,
    });
    expect(retry.body.id).toBe(original.body.id);
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM mention_alerts WHERE message_id=?')
        .get(original.body.id),
    ).toEqual({ n: 1 });
    const bobFeed = await send('GET', '/api/notifications', bob.cookie);
    const charlieFeed = await send('GET', '/api/notifications', charlie.cookie);
    expect(bobFeed.body.items.find((item: any) => item.message.id === original.body.id)?.mentioned).toBe(
      true,
    );
    expect(charlieFeed.body.items.find((item: any) => item.message.id === original.body.id)?.mentioned).toBe(
      false,
    );
    expect((await send('GET', '/api/notifications?mentions=1', bob.cookie)).body.items).toMatchObject([
      { mentioned: true, message: { id: original.body.id } },
    ]);
    expect((await send('GET', '/api/notifications?mentions=1', charlie.cookie)).body.items).toEqual([]);
    expect((await send('POST', `/api/reads/channel/${generalId}`, bob.cookie, {})).status).toBe(200);
    expect((await send('POST', `/api/reads/channel/${generalId}`, charlie.cookie, {})).status).toBe(200);
    expect((await send('GET', '/api/notifications?mentions=1&unread=1', bob.cookie)).body.items).toEqual([]);

    const forwarded = await send('POST', `/api/messages/channel/${updatesId}`, alice.cookie, {
      body: original.body.body,
      forwardedFrom: original.body.id,
      clientNonce: randomUUID(),
    });
    expect(forwarded.status).toBe(200);
    expect(forwarded.body.mentions.map((item: any) => item.id)).toEqual([bob.id, updatesId]);
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM mention_alerts WHERE message_id=?')
        .get(forwarded.body.id),
    ).toEqual({ n: 0 });
    expect(
      (await send('GET', '/api/notifications', bob.cookie)).body.items.find(
        (item: any) => item.message.id === forwarded.body.id,
      )?.mentioned,
    ).toBe(false);
    expect((await send('GET', '/api/notifications?mentions=1', bob.cookie)).body.items).toHaveLength(1);

    const paddedForward = await send('POST', `/api/messages/channel/${updatesId}`, alice.cookie, {
      body: `  ${original.body.body}  `,
      forwardedFrom: original.body.id,
      clientNonce: randomUUID(),
    });
    expect(paddedForward.status).toBe(200);
    expect(paddedForward.body.body).toBe(original.body.body);
    expect(paddedForward.body.mentions.map((item: any) => item.id)).toEqual([bob.id, updatesId]);
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM mention_alerts WHERE message_id=?')
        .get(paddedForward.body.id),
    ).toEqual({ n: 0 });

    const editBody = 'Changed to @mentioncharlie';
    const editStart = editBody.indexOf('@mentioncharlie');
    const editedEvent = new Promise<any>((resolve) => charlieSocket!.once('mention:created', resolve));
    const edited = await send('PATCH', `/api/messages/${original.body.id}`, alice.cookie, {
      body: editBody,
      mentionRefs: [
        { kind: 'user', id: charlie.id, start: editStart, end: editStart + '@mentioncharlie'.length },
      ],
    });
    expect(edited.status).toBe(200);
    expect(edited.body.mentions).toMatchObject([{ id: charlie.id }]);
    expect(await editedEvent).toMatchObject({ messageId: original.body.id, authorId: alice.id });
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM mention_alerts WHERE message_id=?')
        .get(original.body.id),
    ).toEqual({ n: 2 });
    expect(
      (await send('GET', '/api/notifications', bob.cookie)).body.items.find(
        (item: any) => item.message.id === original.body.id,
      )?.mentioned,
    ).toBe(false);
    expect(
      (await send('GET', '/api/notifications', charlie.cookie)).body.items.find(
        (item: any) => item.message.id === original.body.id,
      )?.mentioned,
    ).toBe(true);
    expect((await send('GET', '/api/notifications?mentions=1', bob.cookie)).body.items).toEqual([]);
    expect((await send('GET', '/api/notifications?mentions=1', charlie.cookie)).body.items).toMatchObject([
      { mentioned: true, message: { id: original.body.id } },
    ]);
    expect(
      (await send('GET', '/api/notifications?mentions=1&unread=1', charlie.cookie)).body.items,
    ).toMatchObject([{ unread: true, message: { id: original.body.id } }]);
    expect((await send('POST', `/api/reads/channel/${generalId}`, charlie.cookie, {})).status).toBe(200);
    expect((await send('GET', '/api/notifications?mentions=1&unread=1', charlie.cookie)).body.items).toEqual(
      [],
    );
    const readdedBob = await send('PATCH', `/api/messages/${original.body.id}`, alice.cookie, {
      body: '@mentionbob again',
      mentionRefs: [{ kind: 'user', id: bob.id, start: 0, end: '@mentionbob'.length }],
    });
    expect(readdedBob.status).toBe(200);
    expect(readdedBob.body.mentions).toMatchObject([{ id: bob.id }]);
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM mention_alerts WHERE message_id=?')
        .get(original.body.id),
    ).toEqual({ n: 2 });
    expect((await send('GET', '/api/notifications?mentions=1', bob.cookie)).body.items).toHaveLength(1);
    expect((await send('GET', '/api/notifications?mentions=1&unread=1', bob.cookie)).body.items).toEqual([]);
    expect((await send('GET', '/api/notifications?mentions=1', charlie.cookie)).body.items).toEqual([]);
    expect((await send('DELETE', `/api/messages/${original.body.id}`, alice.cookie)).status).toBe(200);
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM mention_alerts WHERE message_id=?')
        .get(original.body.id),
    ).toEqual({ n: 0 });
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM message_mentions WHERE message_id=?')
        .get(original.body.id),
    ).toEqual({ n: 0 });
    expect((await send('GET', '/api/notifications?mentions=1', bob.cookie)).body.items).toEqual([]);
  } finally {
    bobSocket?.disconnect();
    charlieSocket?.disconnect();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 20_000);

test('mention feed pages by alert time and rejects unrelated cursors', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-mention-pages-'));
  const server = await createNexusServer({ dataDir });
  const send = async (method: string, url: string, cookie?: string, payload?: object) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: cookie ? { cookie } : {},
      payload,
    });
    return {
      status: response.statusCode,
      body: response.json() as any,
      cookie: response.headers['set-cookie']?.toString().split(';')[0],
    };
  };
  const register = async (username: string) => {
    const result = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.status).toBe(200);
    return { id: result.body.user.id as string, cookie: result.cookie! };
  };
  try {
    const alice = await register('pagealice');
    const bob = await register('pagebob');
    const conversation = await send('POST', '/api/conversations', alice.cookie, { userIds: [bob.id] });
    expect(conversation.status).toBe(200);
    const conversationId = conversation.body.id as string;
    const messageUrl = `/api/messages/conversation/${conversationId}`;
    const body = 'Hello @pagebob';
    const plain = await send('POST', messageUrl, alice.cookie, { body, clientNonce: randomUUID() });
    expect(plain.status).toBe(200);
    const expected = [plain.body.id as string];
    for (let index = 0; index < 31; index++) {
      const sent = await send('POST', messageUrl, alice.cookie, {
        body: `${body} ${index}`,
        mentionRefs: [{ kind: 'user', id: bob.id, start: 6, end: 14 }],
        clientNonce: randomUUID(),
      });
      expect(sent.status).toBe(200);
      expected.push(sent.body.id);
    }
    const edit = await send('PATCH', `/api/messages/${plain.body.id}`, alice.cookie, {
      body,
      mentionRefs: [{ kind: 'user', id: bob.id, start: 6, end: 14 }],
    });
    expect(edit.status).toBe(200);
    const first = await send('GET', '/api/notifications?mentions=1', bob.cookie);
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(30);
    expect(first.body.hasMore).toBe(true);
    expect(first.body.items[0].message.id).toBe(plain.body.id);
    expect(first.body.items.every((item: any) => item.mentioned)).toBe(true);
    const second = await send(
      'GET',
      `/api/notifications?mentions=1&before=${first.body.nextCursor}`,
      bob.cookie,
    );
    expect(second.status).toBe(200);
    expect(second.body.items).toHaveLength(2);
    expect(second.body.hasMore).toBe(false);
    expect(new Set([...first.body.items, ...second.body.items].map((item: any) => item.message.id))).toEqual(
      new Set(expected),
    );
    const unrelated = await send('POST', messageUrl, alice.cookie, {
      body: 'No mention here',
      clientNonce: randomUUID(),
    });
    expect(unrelated.status).toBe(200);
    expect(
      (await send('GET', `/api/notifications?mentions=1&before=${unrelated.body.id}`, bob.cookie)).status,
    ).toBe(400);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 20_000);

test('mention targets obey scope permissions and invalid context never creates a ping', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-mention-permissions-'));
  const server = await createNexusServer({ dataDir });
  const send = async (method: string, url: string, cookie?: string, payload?: object) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: cookie ? { cookie } : {},
      payload,
    });
    return {
      status: response.statusCode,
      body: response.json() as any,
      cookie: response.headers['set-cookie']?.toString().split(';')[0],
    };
  };
  const register = async (username: string) => {
    const result = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.status).toBe(200);
    return { id: result.body.user.id as string, cookie: result.cookie! };
  };
  try {
    const alice = await register('scopealice');
    const bob = await register('scopebob');
    const outsider = await register('scopeoutsider');
    const created = await send('POST', '/api/servers', alice.cookie, { name: 'Scoped mentions' });
    const serverId = created.body.id as string;
    const generalId = created.body.channelId as string;
    const invite = await send('POST', `/api/servers/${serverId}/invites`, alice.cookie, {});
    expect((await send('POST', `/api/invites/${invite.body.code}/join`, bob.cookie, {})).status).toBe(200);
    const renamedTarget = await send('POST', `/api/servers/${serverId}/channels`, alice.cookie, {
      name: 'updates',
      type: 'text',
    });
    const targetId = renamedTarget.body.id as string;
    expect((await send('PATCH', `/api/channels/${targetId}`, alice.cookie, { name: 'news' })).status).toBe(
      200,
    );
    const staleLabel = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: 'See #updates',
      mentionRefs: [{ kind: 'channel', id: targetId, start: 4, end: 12 }],
      clientNonce: randomUUID(),
    });
    expect(staleLabel.status).toBe(200);
    expect(staleLabel.body.mentions).toEqual([
      { kind: 'channel', id: targetId, start: 4, end: 12, label: '#news' },
    ]);

    const secret = await send('POST', `/api/servers/${serverId}/channels`, alice.cookie, {
      name: 'secret',
      type: 'text',
      private: true,
    });
    const secretId = secret.body.id as string;
    const privateReference = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: 'See #secret',
      mentionRefs: [{ kind: 'channel', id: secretId, start: 4, end: 11 }],
      clientNonce: randomUUID(),
    });
    expect(privateReference.body.mentions).toMatchObject([{ id: secretId }]);
    const bobHistory = await send('GET', `/api/messages/channel/${generalId}`, bob.cookie);
    expect(
      bobHistory.body.messages.find((message: any) => message.id === privateReference.body.id)?.mentions,
    ).toEqual([]);
    const outside = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: '@scopeoutsider',
      mentionRefs: [{ kind: 'user', id: outsider.id, start: 0, end: 14 }],
      clientNonce: randomUUID(),
    });
    expect(outside.status).toBe(200);
    expect(outside.body.mentions).toEqual([]);
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM mention_alerts WHERE message_id=?')
        .get(outside.body.id),
    ).toEqual({ n: 0 });

    const syntax = 'Hi @scopebob `@scopebob` [@scopebob](https://example.com)';
    const offsets = [...syntax.matchAll(/@scopebob/g)].map((match) => match.index);
    const context = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: syntax,
      mentionRefs: offsets.map((start) => ({
        kind: 'user',
        id: bob.id,
        start,
        end: start + '@scopebob'.length,
      })),
      clientNonce: randomUUID(),
    });
    expect(context.status).toBe(200);
    expect(context.body.mentions).toMatchObject([{ id: bob.id, start: offsets[0] }]);
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM mention_alerts WHERE message_id=?')
        .get(context.body.id),
    ).toEqual({ n: 1 });
    const overlapping = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: '@scopebob',
      mentionRefs: [
        { kind: 'user', id: bob.id, start: 0, end: 9 },
        { kind: 'user', id: bob.id, start: 0, end: 9 },
      ],
      clientNonce: randomUUID(),
    });
    expect(overlapping.status).toBe(400);
    const outOfBounds = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: '@scopebob',
      mentionRefs: [{ kind: 'user', id: bob.id, start: 0, end: 999 }],
      clientNonce: randomUUID(),
    });
    expect(outOfBounds.status).toBe(400);
    const wrongIdentity = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: '@scopeoutsider',
      mentionRefs: [{ kind: 'user', id: bob.id, start: 0, end: 14 }],
      clientNonce: randomUUID(),
    });
    expect(wrongIdentity.status).toBe(200);
    expect(wrongIdentity.body.mentions).toEqual([]);

    expect((await send('POST', `/api/blocks/${bob.id}`, alice.cookie, {})).status).toBe(200);
    const blocked = await send('POST', `/api/messages/channel/${generalId}`, alice.cookie, {
      body: '@scopebob',
      mentionRefs: [{ kind: 'user', id: bob.id, start: 0, end: 9 }],
      clientNonce: randomUUID(),
    });
    expect(blocked.status).toBe(200);
    expect(blocked.body.mentions).toEqual([]);
    expect((await send('GET', '/api/notifications?mentions=1', bob.cookie)).body.items).toEqual([]);
    const authorHistoryAfterBlock = await send('GET', `/api/messages/channel/${generalId}`, alice.cookie);
    expect(
      authorHistoryAfterBlock.body.messages.find((message: any) => message.id === context.body.id)?.mentions,
    ).toEqual([]);
    expect((await send('DELETE', `/api/blocks/${bob.id}`, alice.cookie)).status).toBe(200);
    expect((await send('DELETE', `/api/servers/${serverId}/members/${bob.id}`, alice.cookie)).status).toBe(
      200,
    );
    const authorHistoryAfterRemoval = await send('GET', `/api/messages/channel/${generalId}`, alice.cookie);
    expect(
      authorHistoryAfterRemoval.body.messages.find((message: any) => message.id === context.body.id)
        ?.mentions,
    ).toEqual([]);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 20_000);
