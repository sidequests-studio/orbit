import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('notification feed pages authorized incoming messages and follows read, block, and channel permissions', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-notification-feed-'));
  const server = await createNexusServer({ dataDir });
  const request = async (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    cookie?: string,
    payload?: object,
  ) => {
    const response = await server.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
    return {
      status: response.statusCode,
      body: response.json() as any,
      cookie: response.headers['set-cookie']?.toString().split(';')[0],
    };
  };
  const register = async (username: string) => {
    const result = await request('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.status).toBe(200);
    return { id: result.body.user.id as string, cookie: result.cookie! };
  };
  try {
    const alice = await register('noticealice');
    const bob = await register('noticebob');
    const charlie = await register('noticecharlie');
    expect((await request('GET', '/api/notifications')).status).toBe(401);
    expect((await request('GET', '/api/notifications', bob.cookie)).body).toEqual({
      items: [],
      hasMore: false,
      nextCursor: null,
      unreadCount: 0,
    });

    const conversation = await request('POST', '/api/conversations', alice.cookie, {
      userIds: [bob.id],
    });
    expect(conversation.status).toBe(200);
    const conversationId = conversation.body.id as string;
    const messageIds: string[] = [];
    for (let index = 0; index < 31; index++) {
      const sent = await request('POST', `/api/messages/conversation/${conversationId}`, alice.cookie, {
        body: `Incoming ${index}`,
        clientNonce: randomUUID(),
      });
      expect(sent.status).toBe(200);
      messageIds.push(sent.body.id);
    }
    const first = await request('GET', '/api/notifications', bob.cookie);
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(30);
    expect(first.body.unreadCount).toBe(31);
    expect(first.body).toMatchObject({ hasMore: true });
    expect(first.body.items.every((item: any) => item.unread && item.scopeLabel === 'noticealice')).toBe(
      true,
    );
    const second = await request('GET', `/api/notifications?before=${first.body.nextCursor}`, bob.cookie);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ hasMore: false, nextCursor: null, unreadCount: 31 });
    expect(second.body.items).toHaveLength(1);
    expect(new Set([...first.body.items, ...second.body.items].map((item: any) => item.message.id))).toEqual(
      new Set(messageIds),
    );
    expect((await request('GET', '/api/notifications?summary=1', bob.cookie)).body).toMatchObject({
      items: [],
      unreadCount: 31,
    });
    expect((await request('GET', '/api/notifications', alice.cookie)).body.items).toHaveLength(0);
    expect((await request('GET', '/api/notifications', charlie.cookie)).body.items).toHaveLength(0);
    expect((await request('GET', `/api/notifications?before=${randomUUID()}`, bob.cookie)).status).toBe(400);

    const read = await request('POST', `/api/reads/conversation/${conversationId}`, bob.cookie, {
      messageIds,
    });
    expect(read.status).toBe(200);
    expect((await request('GET', '/api/notifications?unread=1', bob.cookie)).body).toMatchObject({
      items: [],
      unreadCount: 0,
    });
    expect((await request('GET', '/api/notifications', bob.cookie)).body.items).toHaveLength(30);
    const latestId = first.body.items[0].message.id as string;
    expect(
      (await request('PATCH', `/api/messages/${latestId}`, alice.cookie, { body: 'Edited notice' })).status,
    ).toBe(200);
    expect((await request('GET', '/api/notifications', bob.cookie)).body.items[0].message.body).toBe(
      'Edited notice',
    );
    const threadReply = await request('POST', `/api/threads/${latestId}`, alice.cookie, {
      body: 'New reply in thread',
      clientNonce: randomUUID(),
    });
    expect(threadReply.status).toBe(200);
    expect((await request('GET', '/api/notifications?unread=1', bob.cookie)).body.items[0]).toMatchObject({
      unread: true,
      message: { id: threadReply.body.id, threadRootId: latestId },
    });
    expect((await request('DELETE', `/api/messages/${threadReply.body.id}`, alice.cookie)).status).toBe(200);
    expect((await request('GET', '/api/notifications?unread=1', bob.cookie)).body.unreadCount).toBe(0);

    expect((await request('POST', `/api/blocks/${alice.id}`, bob.cookie, {})).status).toBe(200);
    expect((await request('GET', '/api/notifications', bob.cookie)).body.items).toHaveLength(0);
    expect(
      (await request('GET', `/api/notifications?before=${first.body.nextCursor}`, bob.cookie)).status,
    ).toBe(400);
    expect((await request('DELETE', `/api/blocks/${alice.id}`, bob.cookie)).status).toBe(200);
    expect(
      (await request('PATCH', `/api/conversations/${conversationId}`, bob.cookie, { hidden: true })).status,
    ).toBe(200);
    expect((await request('GET', '/api/notifications', bob.cookie)).body.items).toHaveLength(0);
    expect(
      (await request('PATCH', `/api/conversations/${conversationId}`, bob.cookie, { hidden: false })).status,
    ).toBe(200);

    const community = await request('POST', '/api/servers', alice.cookie, { name: 'Notice Server' });
    expect(community.status).toBe(200);
    const invite = await request('POST', `/api/servers/${community.body.id}/invites`, alice.cookie, {});
    expect((await request('POST', `/api/invites/${invite.body.code}/join`, bob.cookie, {})).status).toBe(200);
    const channel = await request('POST', `/api/servers/${community.body.id}/channels`, alice.cookie, {
      name: 'private-notes',
      type: 'text',
      private: true,
    });
    expect(channel.status).toBe(200);
    const channelMessage = await request('POST', `/api/messages/channel/${channel.body.id}`, alice.cookie, {
      body: 'Private message',
      clientNonce: randomUUID(),
    });
    expect(channelMessage.status).toBe(200);
    expect(
      (await request('GET', '/api/notifications', bob.cookie)).body.items.some(
        (item: any) => item.message.id === channelMessage.body.id,
      ),
    ).toBe(false);
    expect(
      (
        await request('PUT', `/api/channels/${channel.body.id}/permissions`, alice.cookie, {
          subjectType: 'member',
          subjectId: bob.id,
          view: 'allow',
        })
      ).status,
    ).toBe(200);
    const visible = await request('GET', '/api/notifications', bob.cookie);
    expect(visible.body.items.find((item: any) => item.message.id === channelMessage.body.id)).toMatchObject({
      scopeLabel: '#private-notes',
      serverName: 'Notice Server',
      serverId: community.body.id,
      unread: true,
    });
    expect((await request('POST', `/api/blocks/${alice.id}`, bob.cookie, {})).status).toBe(200);
    expect((await request('GET', '/api/notifications', bob.cookie)).body.items).toHaveLength(0);
  } finally {
    await server.stop();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
