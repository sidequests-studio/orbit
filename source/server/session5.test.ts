import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { io, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { buildPollBody } from '../shared/pollFormat';
import { createNexusServer } from './index';

test('session 5: invite previews, @everyone, replies, voters, poll closing, mark all read, typing, recording consent, broadcasts, deleting a server', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-session5-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  const request = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    cookie: string,
    payload?: object,
  ) => host.app.inject({ method, url, headers: { cookie }, payload });
  const register = async (username: string) => {
    const response = await request('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  const send = async (cookie: string, type: string, id: string, body: string, extra: object = {}) =>
    (
      await request('POST', `/api/messages/${type}/${id}`, cookie, {
        body,
        mentionRefs: [],
        clientNonce: crypto.randomUUID(),
        ...extra,
      })
    ).json();
  try {
    const owner = await register('s5_owner');
    const member = await register('s5_member');
    const created = await request('POST', '/api/servers', owner.cookie, { name: 'Session Five' });
    const serverId = created.json().id as string;
    const channelId = created.json().channelId as string;
    const invite = (await request('POST', `/api/servers/${serverId}/invites`, owner.cookie)).json();

    // Invite preview: name, members, whether you're in.
    const before = (await request('GET', `/api/invites/${invite.code}`, member.cookie)).json();
    expect(before).toMatchObject({ serverId, name: 'Session Five', members: 1, joined: false });
    // 0.73: signed out too, for an invite link's page.
    expect((await request('GET', `/api/invites/${invite.code}`, '')).json()).toMatchObject({
      name: 'Session Five',
      members: 1,
      joined: false,
    });
    // …and the PC app with a valid invite in the address (nothing is published here: 404, not "sign in"); nothing else.
    expect((await request('GET', `/api/app-update?invite=${invite.code}`, '')).statusCode).toBe(404);
    expect((await request('GET', '/api/app-update?invite=ABCDEF12', '')).statusCode).toBe(401);
    expect((await request('GET', '/api/app-update', '')).statusCode).toBe(401);
    expect((await request('GET', `/api/servers/${serverId}/invites`, '')).statusCode).toBe(401);
    expect((await request('POST', `/api/invites/${invite.code}/join`, member.cookie)).statusCode).toBe(200);
    expect((await request('GET', `/api/invites/${invite.code}`, member.cookie)).json()).toMatchObject({
      members: 2,
      joined: true,
    });
    expect((await request('GET', '/api/invites/ABCDEF12', member.cookie)).statusCode).toBe(404);

    // @everyone: owners/admins in servers, anyone in direct chats.
    expect((await send(member.cookie, 'channel', channelId, '@everyone hello')).mentionsEveryone).toBe(false);
    expect((await send(owner.cookie, 'channel', channelId, 'hey @everyone')).mentionsEveryone).toBe(true);
    expect((await send(owner.cookie, 'channel', channelId, 'mail me@everyone.com')).mentionsEveryone).toBe(
      false,
    );

    // Replies carry the original; reactions carry who reacted.
    const original = await send(owner.cookie, 'channel', channelId, 'the original');
    const reply = await send(member.cookie, 'channel', channelId, 'a reply', { replyTo: original.id });
    expect(reply.replyPreview).toMatchObject({
      id: original.id,
      author: { id: owner.id },
      body: 'the original',
      deleted: false,
    });
    const reacted = (
      await request('POST', `/api/messages/${original.id}/reactions`, member.cookie, { emoji: '👍' })
    ).json();
    expect(reacted.reactions).toEqual([{ emoji: '👍', count: 1, mine: true, userIds: [member.id] }]);

    // Polls refuse votes once they close, and choices that don't exist.
    const open = await send(
      owner.cookie,
      'channel',
      channelId,
      buildPollBody({ title: 'Open?', choices: ['a', 'b'], multiple: false, endsAt: Date.now() + 3_600_000 }),
    );
    const closed = await send(
      owner.cookie,
      'channel',
      channelId,
      buildPollBody({ title: 'Closed?', choices: ['a', 'b'], multiple: false, endsAt: Date.now() - 120_000 }),
    );
    const vote = (id: string, emoji: string) =>
      request('POST', `/api/messages/${id}/reactions`, member.cookie, { emoji });
    expect((await vote(open.id, '1️⃣')).statusCode).toBe(200);
    expect((await vote(open.id, '3️⃣')).statusCode).toBe(400);
    expect((await vote(closed.id, '1️⃣')).statusCode).toBe(403);

    // Mark a whole direct chat read, also beyond the newest page and when it's empty.
    const dm = (await request('POST', '/api/conversations', owner.cookie, { userIds: [member.id] })).json();
    expect((await send(owner.cookie, 'conversation', dm.id, 'hi @everyone')).mentionsEveryone).toBe(true);
    for (let index = 0; index < 3; index++) await send(owner.cookie, 'conversation', dm.id, `dm ${index}`);
    const unread = () =>
      request('GET', '/api/bootstrap', member.cookie)
        .then((response) => response.json().conversations)
        .then((list: { id: string; unread: number }[]) => list.find((entry) => entry.id === dm.id)!.unread);
    expect(await unread()).toBe(4);
    const read = await request('POST', `/api/reads/conversation/${dm.id}`, member.cookie, {
      messageIds: [],
      all: true,
    });
    expect(read.json()).toMatchObject({ all: true, changed: 4 });
    expect(await unread()).toBe(0);
    await request('POST', `/api/conversations/${dm.id}/unread`, member.cookie, {});
    expect(await unread()).toBeGreaterThan(0);
    await request('POST', `/api/reads/conversation/${dm.id}`, member.cookie, { messageIds: [], all: true });
    expect(await unread()).toBe(0);
    // Old clients still need message ids.
    expect(
      (await request('POST', `/api/reads/conversation/${dm.id}`, member.cookie, { messageIds: [] }))
        .statusCode,
    ).toBe(400);

    // Live connections for typing and recording consent.
    const url = await host.start();
    const connect = async (cookie: string) => {
      const socket = io(url, { transports: ['websocket'], extraHeaders: { cookie } });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      return socket;
    };
    const ownerSocket = await connect(owner.cookie);
    const memberSocket = await connect(member.cookie);
    const typing = new Promise<{ userId: string; typing: boolean }>((resolve) =>
      memberSocket.once('typing', resolve),
    );
    ownerSocket.emit('typing', { type: 'conversation', id: dm.id, typing: true });
    expect(await typing).toMatchObject({ userId: owner.id, typing: true, type: 'conversation', id: dm.id });

    const joinCall = (socket: Socket) =>
      new Promise<{ error?: string }>((resolve) =>
        socket.emit('call:join', { type: 'conversation', id: dm.id }, resolve),
      );
    expect((await joinCall(ownerSocket)).error).toBeUndefined();
    expect((await joinCall(memberSocket)).error).toBeUndefined();
    const asked = new Promise<{ requestId: string; requesterId: string }>((resolve) =>
      memberSocket.once('recording:asked', resolve),
    );
    const decision = new Promise<{ approved: boolean }>((resolve) =>
      ownerSocket.once('recording:decision', resolve),
    );
    const requested = await new Promise<{ ok: boolean; requestId?: string; waiting?: number }>((resolve) =>
      ownerSocket.emit('recording:request', { type: 'conversation', id: dm.id }, resolve),
    );
    expect(requested).toMatchObject({ ok: true, waiting: 1 });
    const question = await asked;
    expect(question.requesterId).toBe(owner.id);
    memberSocket.emit('recording:answer', { requestId: question.requestId, allow: true });
    expect((await decision).approved).toBe(true);
    // A "no" cancels.
    const asked2 = new Promise<{ requestId: string }>((resolve) =>
      memberSocket.once('recording:asked', resolve),
    );
    const decision2 = new Promise<{ approved: boolean; declinedBy?: string }>((resolve) =>
      ownerSocket.once('recording:decision', resolve),
    );
    ownerSocket.emit('recording:request', { type: 'conversation', id: dm.id }, () => undefined);
    memberSocket.emit('recording:answer', { requestId: (await asked2).requestId, allow: false });
    expect(await decision2).toMatchObject({ approved: false, declinedBy: member.id });

    // Broadcasts: admins start them, everyone sees them, only staff choose speakers or end them.
    expect(
      (await request('POST', `/api/servers/${serverId}/broadcasts`, member.cookie, { name: 'Nope' }))
        .statusCode,
    ).toBe(403);
    const started = new Promise<{ name: string }>((resolve) =>
      memberSocket.once('broadcast:started', resolve),
    );
    const live = (
      await request('POST', `/api/servers/${serverId}/broadcasts`, owner.cookie, { name: 'Movie night!' })
    ).json();
    expect(live).toMatchObject({ serverId, name: 'Movie night!', hostId: owner.id, speakerIds: [] });
    expect((await started).name).toBe('Movie night!');
    const memberBootstrap = (await request('GET', '/api/bootstrap', member.cookie)).json();
    expect(memberBootstrap.broadcasts).toMatchObject([{ channelId: live.channelId }]);
    const liveChannel = memberBootstrap.servers[0].channels.find(
      (channel: { id: string }) => channel.id === live.channelId,
    );
    expect(liveChannel).toMatchObject({ type: 'voice', category: 'LIVE BROADCASTS', name: 'movie-night' });
    const speakers = `/api/broadcasts/${live.channelId}/speakers/${member.id}`;
    expect((await request('POST', speakers, member.cookie, { speak: true })).statusCode).toBe(403);
    expect((await request('POST', speakers, owner.cookie, { speak: true })).json().speakerIds).toEqual([
      member.id,
    ]);
    expect(
      (
        await request('POST', `/api/servers/${serverId}/channels`, owner.cookie, {
          name: 'sneaky',
          type: 'voice',
          category: 'live broadcasts',
        })
      ).statusCode,
    ).toBe(400);
    expect((await request('DELETE', `/api/broadcasts/${live.channelId}`, member.cookie)).statusCode).toBe(
      403,
    );
    expect((await request('DELETE', `/api/broadcasts/${live.channelId}`, owner.cookie)).statusCode).toBe(200);
    const afterBroadcast = (await request('GET', '/api/bootstrap', member.cookie)).json();
    expect(afterBroadcast.broadcasts).toEqual([]);
    expect(
      afterBroadcast.servers[0].channels.some((channel: { id: string }) => channel.id === live.channelId),
    ).toBe(false);

    // Deleting a server: owner only, with the right password.
    const remove = (cookie: string, password: string) =>
      request('DELETE', `/api/servers/${serverId}`, cookie, { password });
    expect((await remove(member.cookie, 'test-password-123')).statusCode).toBe(403);
    expect((await remove(owner.cookie, 'wrong-password')).statusCode).toBe(401);
    expect((await remove(owner.cookie, 'test-password-123')).statusCode).toBe(200);
    expect((await request('GET', '/api/bootstrap', member.cookie)).json().servers).toEqual([]);
    expect(
      (await request('GET', `/api/messages/channel/${channelId}`, owner.cookie)).statusCode,
    ).toBeGreaterThanOrEqual(403);
    expect(
      host.database.sqlite
        .prepare("SELECT COUNT(*) AS n FROM messages WHERE scope_type='channel' AND scope_id=?")
        .get(channelId)!.n,
    ).toBe(0);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 60_000);
