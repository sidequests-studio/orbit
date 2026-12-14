// 0.79: the apps keep their badges from the live notices instead of fetching the start-up data after every message.
// The notices must carry what they need, and the apps' rules (client/badgeUpdates.ts) must land on the server's own
// counts — checked here against a fresh start-up data after each step.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import type { Bootstrap } from '../shared/types';
import { readCountsOf, withNewMessage, withReadCounts } from '../client/badgeUpdates';
import { createNexusServer } from './index';

test('notices carry the reply author, time, chat and read counts the apps need, and match the server', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-live-badges-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  let socket: Socket | null = null;
  const call = async (cookie: string | undefined, method: string, url: string, payload?: object) => {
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
    const result = await call(undefined, 'POST', '/api/auth/register', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.status).toBe(200);
    return { id: result.body.user.id as string, cookie: result.cookie! };
  };
  const send = async (cookie: string, type: string, id: string, body: string, extra: object = {}) => {
    const result = await call(cookie, 'POST', `/api/messages/${type}/${id}`, {
      body,
      clientNonce: randomUUID(),
      ...extra,
    });
    expect(result.status).toBe(200);
    return result.body.id as string;
  };
  try {
    const alice = await register('badgealice');
    const bob = await register('badgebob');
    const created = await call(alice.cookie, 'POST', '/api/servers', { name: 'Badges' });
    const channelId = created.body.channelId as string;
    const invite = await call(alice.cookie, 'POST', `/api/servers/${created.body.id}/invites`, {});
    expect((await call(bob.cookie, 'POST', `/api/invites/${invite.body.code}/join`, {})).status).toBe(200);
    const dm = (await call(alice.cookie, 'POST', '/api/conversations', { userIds: [bob.id] })).body;
    const url = await server.start();
    socket = connect(url, { extraHeaders: { cookie: bob.cookie }, transports: ['websocket'] });
    await new Promise<void>((resolve, reject) => {
      socket!.once('connect', () => resolve());
      socket!.once('connect_error', reject);
    });
    const events: { name: string; payload: any }[] = [];
    socket.onAny((name, payload) => events.push({ name, payload }));
    const next = (name: string, match: (payload: any) => boolean) =>
      new Promise<any>((resolve) => {
        const look = () => {
          const found = events.find((event) => event.name === name && match(event.payload));
          if (found) {
            events.splice(events.indexOf(found), 1);
            resolve(found.payload);
          } else setTimeout(look, 10);
        };
        look();
      });
    const startup = async () => (await call(bob.cookie, 'GET', '/api/bootstrap')).body as Bootstrap;
    const channelOf = (data: Bootstrap) =>
      data.servers.flatMap((entry) => entry.channels).find((channel) => channel.id === channelId)!;
    const chatOf = (data: Bootstrap) => data.conversations.find((conversation) => conversation.id === dm.id)!;

    // Bob's own message, then Alice's reply to it: "for you", with its author and the server's time.
    const bobMessage = await send(bob.cookie, 'channel', channelId, 'hello');
    await next('message:changed', (event) => event.authorId === bob.id);
    let local = await startup();
    const reply = await send(alice.cookie, 'channel', channelId, 'answer', { replyTo: bobMessage });
    const replyNotice = await next('message:changed', (event) => event.authorId === alice.id);
    expect(replyNotice).toMatchObject({ kind: 'created', replyToAuthorId: bob.id });
    expect(typeof replyNotice.createdAt).toBe('number');
    local = withNewMessage(local, replyNotice, bob.id)!;
    expect(channelOf(local)).toMatchObject({ unread: 1, mentions: 1 });
    expect(channelOf(await startup())).toMatchObject({ unread: channelOf(local).unread, mentions: 1 });

    // A plain message counts as unread, not "for you".
    await send(alice.cookie, 'channel', channelId, 'plain');
    local = withNewMessage(
      local,
      await next('message:changed', (event) => event.authorId === alice.id),
      bob.id,
    )!;
    expect(channelOf(local)).toMatchObject({ unread: 2, mentions: 1 });
    expect(channelOf(await startup())).toMatchObject({ unread: 2, mentions: 1 });

    // Reading sends the chat's counts with the notice.
    await call(bob.cookie, 'POST', `/api/reads/channel/${channelId}`, {});
    const readChannel = readCountsOf(await next('navigation:updated', (event) => event?.reason === 'read'));
    expect(readChannel).toEqual({ type: 'channel', id: channelId, unread: 0, mentions: 0 });
    local = withReadCounts(local, readChannel!)!;
    expect(channelOf(local)).toMatchObject(channelOf(await startup()));

    // A direct message: the chat is named in "something changed", and its time orders the list.
    const dmMessage = await send(alice.cookie, 'conversation', dm.id, 'psst');
    expect(await next('navigation:updated', (event) => event?.reason === 'message')).toEqual({
      reason: 'message',
      type: 'conversation',
      id: dm.id,
    });
    const dmNotice = await next('message:changed', (event) => event.type === 'conversation');
    local = withNewMessage(local, dmNotice, bob.id)!;
    const fresh = await startup();
    expect(chatOf(local)).toMatchObject({ unread: chatOf(fresh).unread, mentions: chatOf(fresh).mentions });
    expect(chatOf(local).lastMessageAt).toBe(chatOf(fresh).lastMessageAt);
    await call(bob.cookie, 'POST', `/api/reads/conversation/${dm.id}`, { messageIds: [dmMessage] });
    expect(readCountsOf(await next('navigation:updated', (event) => event?.reason === 'read'))).toEqual({
      type: 'conversation',
      id: dm.id,
      unread: 0,
      mentions: 0,
    });

    // A deletion says so (it may take back an unread message, so the apps check soon).
    expect((await call(alice.cookie, 'DELETE', `/api/messages/${reply}`)).status).toBe(200);
    expect(await next('message:changed', (event) => event.kind === 'updated')).toMatchObject({
      deleted: true,
    });
  } finally {
    socket?.disconnect();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
