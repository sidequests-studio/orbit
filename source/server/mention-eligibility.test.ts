import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('channel mention suggestions include only viewable and unblocked members', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-mention-eligible-'));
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
    const alice = await register('eligiblealice');
    const bob = await register('eligiblebob');
    const charlie = await register('eligiblecharlie');
    const outsider = await register('eligibleoutsider');
    const created = await send('POST', '/api/servers', alice.cookie, { name: 'Eligibility Server' });
    const serverId = created.body.id as string;
    const invite = await send('POST', `/api/servers/${serverId}/invites`, alice.cookie, {});
    for (const member of [bob, charlie])
      expect((await send('POST', `/api/invites/${invite.body.code}/join`, member.cookie, {})).status).toBe(
        200,
      );
    const privateChannel = await send('POST', `/api/servers/${serverId}/channels`, alice.cookie, {
      name: 'private-chat',
      type: 'text',
      private: true,
    });
    const channelId = privateChannel.body.id as string;
    expect(
      (
        await send('PUT', `/api/channels/${channelId}/permissions`, alice.cookie, {
          subjectType: 'member',
          subjectId: bob.id,
          view: 'allow',
        })
      ).status,
    ).toBe(200);
    const mentionUrl = `/api/channels/${channelId}/mentionable-users`;
    expect((await send('GET', mentionUrl)).status).toBe(401);
    expect((await send('GET', `/api/channels/${randomUUID()}/mentionable-users`, alice.cookie)).status).toBe(
      404,
    );
    expect((await send('GET', mentionUrl, charlie.cookie)).status).toBe(403);
    expect((await send('GET', mentionUrl, outsider.cookie)).status).toBe(403);
    expect((await send('GET', mentionUrl, alice.cookie)).body.map((user: any) => user.id)).toEqual([
      alice.id,
      bob.id,
    ]);
    expect((await send('GET', mentionUrl, bob.cookie)).body.map((user: any) => user.id)).toEqual([
      alice.id,
      bob.id,
    ]);
    const voice = await send('POST', `/api/servers/${serverId}/channels`, alice.cookie, {
      name: 'voice-chat',
      type: 'voice',
    });
    expect((await send('GET', `/api/channels/${voice.body.id}/mentionable-users`, alice.cookie)).status).toBe(
      400,
    );
    expect((await send('POST', `/api/blocks/${alice.id}`, bob.cookie, {})).status).toBe(200);
    expect((await send('GET', mentionUrl, alice.cookie)).body.map((user: any) => user.id)).toEqual([
      alice.id,
    ]);
    expect((await send('GET', mentionUrl, bob.cookie)).body.map((user: any) => user.id)).toEqual([bob.id]);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a new DM mention makes an already read message unread until it is read again', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-mention-dm-unread-'));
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
    const alice = await register('dmunreadalice');
    const bob = await register('dmunreadbob');
    const conversation = await send('POST', '/api/conversations', alice.cookie, { userIds: [bob.id] });
    const conversationId = conversation.body.id as string;
    const sent = await send('POST', `/api/messages/conversation/${conversationId}`, alice.cookie, {
      body: 'Plain message',
      clientNonce: randomUUID(),
    });
    const messageId = sent.body.id as string;
    const unread = async () => {
      const bootstrap = await send('GET', '/api/bootstrap', bob.cookie);
      expect(bootstrap.status).toBe(200);
      return bootstrap.body.conversations.find((item: any) => item.id === conversationId)?.unread;
    };
    expect(await unread()).toBe(1);
    expect(
      (
        await send('POST', `/api/reads/conversation/${conversationId}`, bob.cookie, {
          messageIds: [messageId],
        })
      ).status,
    ).toBe(200);
    expect(await unread()).toBe(0);
    const body = 'Now ping @dmunreadbob';
    const start = body.indexOf('@dmunreadbob');
    const edited = await send('PATCH', `/api/messages/${messageId}`, alice.cookie, {
      body,
      mentionRefs: [{ kind: 'user', id: bob.id, start, end: start + '@dmunreadbob'.length }],
    });
    expect(edited.status).toBe(200);
    expect(edited.body.mentions).toMatchObject([{ id: bob.id }]);
    expect(await unread()).toBe(1);
    expect((await send('GET', '/api/notifications?summary=1', bob.cookie)).body.unreadCount).toBe(1);
    expect(
      (
        await send('POST', `/api/reads/conversation/${conversationId}`, bob.cookie, {
          messageIds: [messageId],
        })
      ).status,
    ).toBe(200);
    expect(await unread()).toBe(0);
    expect((await send('GET', '/api/notifications?summary=1', bob.cookie)).body.unreadCount).toBe(0);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
