import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { io as connect, type Socket } from 'socket.io-client';
import { TokenVerifier } from 'livekit-server-sdk';
import { createNexusServer } from './index';
import { migrations } from './migrations';

const dataDir = mkdtempSync(join(tmpdir(), 'nexus-integration-'));
let server: Awaited<ReturnType<typeof createNexusServer>>;
let aliceCookie = '',
  bobCookie = '',
  charlieCookie = '';
let bobId = '';
let charlieId = '';
let socketAddress = '';
const request = async (method: string, url: string, payload?: unknown, cookie?: string) => {
  const response = await server.app.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: cookie ? { cookie } : {},
  });
  return {
    status: response.statusCode,
    body: response.json() as any,
    cookie: response.headers['set-cookie']?.toString().split(';')[0],
  };
};

beforeAll(async () => {
  server = await createNexusServer({ dataDir, port: 0 });
  for (const [username, displayName] of [
    ['alice', 'Alice'],
    ['bob', 'Bob'],
    ['charlie', 'Charlie'],
  ] as const) {
    const response = await request('POST', '/api/auth/register', {
      username,
      displayName,
      password: 'test-password-123',
    });
    expect(response.status).toBe(200);
    if (username === 'alice') aliceCookie = response.cookie!;
    if (username === 'bob') {
      bobCookie = response.cookie!;
      bobId = response.body.user.id;
    }
    if (username === 'charlie') charlieCookie = response.cookie!;
    if (username === 'charlie') charlieId = response.body.user.id;
  }
});
afterAll(async () => {
  await server.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('real messaging and access control', () => {
  it('persists one message for repeated offline sends and limits access to members', async () => {
    const conversation = await request('POST', '/api/conversations', { userIds: [bobId] }, aliceCookie);
    expect(conversation.status).toBe(200);
    const id = conversation.body.id as string;
    const nonce = randomUUID();
    const first = await request(
      'POST',
      `/api/messages/conversation/${id}`,
      { body: 'hello Bob', clientNonce: nonce },
      aliceCookie,
    );
    const retry = await request(
      'POST',
      `/api/messages/conversation/${id}`,
      { body: 'hello Bob', clientNonce: nonce },
      aliceCookie,
    );
    expect(first.status).toBe(200);
    expect(retry.body.id).toBe(first.body.id);
    const history = await request('GET', `/api/messages/conversation/${id}`, undefined, bobCookie);
    expect(history.body.messages).toHaveLength(1);
    expect(history.body.messages[0].body).toBe('hello Bob');
    expect((await request('GET', `/api/messages/conversation/${id}`, undefined, charlieCookie)).status).toBe(
      403,
    );
    expect(
      (await request('PATCH', `/api/messages/${first.body.id}`, { body: 'tampered' }, bobCookie)).status,
    ).toBe(403);
    expect(
      (await request('PATCH', `/api/messages/${first.body.id}`, { body: 'edited' }, aliceCookie)).body
        .editedAt,
    ).toBeTypeOf('number');
    const literalSearch = await request(
      'GET',
      `/api/messages/conversation/${id}/search?q=${encodeURIComponent('ed%')}`,
      undefined,
      aliceCookie,
    );
    expect(literalSearch.status).toBe(200);
    expect(literalSearch.body).toHaveLength(0);
    const matchingSearch = await request(
      'GET',
      `/api/messages/conversation/${id}/search?q=${encodeURIComponent('edit')}`,
      undefined,
      aliceCookie,
    );
    expect(matchingSearch.body.map((item: { id: string }) => item.id)).toContain(first.body.id);
    const reacted = await request(
      'POST',
      `/api/messages/${first.body.id}/reactions`,
      { emoji: '🔥' },
      bobCookie,
    );
    expect(reacted.body.reactions[0].count).toBe(1);
    expect((await request('POST', `/api/messages/${first.body.id}/pin`, {}, bobCookie)).body.pinned).toBe(
      true,
    );
  });

  it('enforces server roles and accepts bounded invite codes', async () => {
    const created = await request('POST', '/api/servers', { name: 'Test Server' }, aliceCookie);
    expect(created.status).toBe(200);
    const serverId = created.body.id as string;
    expect(
      (await request('POST', `/api/servers/${serverId}/channels`, { name: 'staff', type: 'text' }, bobCookie))
        .status,
    ).toBe(403);
    const invite = await request('POST', `/api/servers/${serverId}/invites`, {}, aliceCookie);
    expect(invite.body.code).toMatch(/^[A-F0-9]{32}$/);
    const joined = await request('POST', `/api/invites/${invite.body.code}/join`, {}, bobCookie);
    expect(joined.body.serverId).toBe(serverId);
    expect(
      (await request('POST', `/api/servers/${serverId}/channels`, { name: 'staff', type: 'text' }, bobCookie))
        .status,
    ).toBe(403);
    expect(
      (
        await request(
          'PATCH',
          `/api/servers/${serverId}/members/${bobId}`,
          { memberRole: 'admin' },
          aliceCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (await request('POST', `/api/servers/${serverId}/channels`, { name: 'staff', type: 'text' }, bobCookie))
        .status,
    ).toBe(200);
  });

  it('delivers message change events to another connected client', async () => {
    const result = await request('POST', '/api/conversations', { userIds: [bobId] }, aliceCookie);
    socketAddress = await server.start();
    const socket: Socket = connect(socketAddress, {
      extraHeaders: { cookie: bobCookie },
      transports: ['websocket'],
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });
    const changed = new Promise<{ messageId: string; kind: string; authorId: string }>((resolve) =>
      socket.once('message:changed', resolve),
    );
    const sent = await request(
      'POST',
      `/api/messages/conversation/${result.body.id}`,
      { body: 'live', clientNonce: randomUUID() },
      aliceCookie,
    );
    expect(await changed).toMatchObject({
      messageId: sent.body.id,
      kind: 'created',
      authorId: sent.body.author.id,
    });
    socket.disconnect();
  });

  it('removes a departing group member from a live call', async () => {
    const group = await request(
      'POST',
      '/api/conversations',
      { userIds: [bobId, charlieId], name: 'Call group' },
      aliceCookie,
    );
    expect(group.status).toBe(200);
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect(socketAddress, {
          extraHeaders: { cookie },
          transports: ['websocket'],
        });
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const [alice, bob] = await Promise.all([connectUser(aliceCookie), connectUser(bobCookie)]);
    try {
      const join = (socket: Socket) =>
        new Promise<{ peers?: string[]; error?: string }>((resolve) =>
          socket.emit('call:join', { type: 'conversation', id: group.body.id }, resolve),
        );
      expect((await join(alice)).error).toBeUndefined();
      expect((await join(bob)).peers).toContain(alice.id);
      const peerLeft = new Promise<{ peerId: string }>((resolve) => alice.once('call:peer-left', resolve));
      const removed = new Promise<{ id: string }>((resolve) => bob.once('call:removed', resolve));
      expect((await request('POST', `/api/conversations/${group.body.id}/leave`, {}, bobCookie)).status).toBe(
        200,
      );
      expect((await peerLeft).peerId).toBe(bob.id);
      expect((await removed).id).toBe(group.body.id);
      expect(server.io.sockets.sockets.get(bob.id!)?.rooms.has(`call:conversation:${group.body.id}`)).toBe(
        false,
      );
    } finally {
      alice.disconnect();
      bob.disconnect();
    }
  });

  it('ends active private calls and rejects future joins when either peer blocks the other', async () => {
    const conversation = await request('POST', '/api/conversations', { userIds: [bobId] }, aliceCookie);
    const id = conversation.body.id as string;
    if (!socketAddress) socketAddress = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect(socketAddress, {
          extraHeaders: { cookie },
          transports: ['websocket'],
        });
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const [alice, bob] = await Promise.all([connectUser(aliceCookie), connectUser(bobCookie)]);
    const joinCall = (socket: Socket) =>
      new Promise<{ peers?: string[]; error?: string }>((resolve) =>
        socket.emit('call:join', { type: 'conversation', id }, resolve),
      );
    try {
      expect((await joinCall(alice)).error).toBeUndefined();
      expect((await joinCall(bob)).peers).toContain(alice.id);
      const aliceRemoved = new Promise<{ id: string }>((resolve) => alice.once('call:removed', resolve));
      const bobRemoved = new Promise<{ id: string }>((resolve) => bob.once('call:removed', resolve));
      expect((await request('POST', `/api/blocks/${bobId}`, {}, aliceCookie)).status).toBe(200);
      expect((await aliceRemoved).id).toBe(id);
      expect((await bobRemoved).id).toBe(id);
      expect(server.io.sockets.sockets.get(alice.id!)?.rooms.has(`call:conversation:${id}`)).toBe(false);
      expect(server.io.sockets.sockets.get(bob.id!)?.rooms.has(`call:conversation:${id}`)).toBe(false);
      expect((await joinCall(alice)).error).toBe('You blocked this person. Unblock them to call.');
      expect((await joinCall(bob)).error).toBe('Call failed.');
    } finally {
      await request('DELETE', `/api/blocks/${bobId}`, undefined, aliceCookie);
      alice.disconnect();
      bob.disconnect();
    }
  });

  it('forwards across authorized scopes and updates unread counts', async () => {
    const conversation = await request('POST', '/api/conversations', { userIds: [bobId] }, aliceCookie);
    const original = await request(
      'POST',
      `/api/messages/conversation/${conversation.body.id}`,
      { body: 'Please review this', clientNonce: randomUUID() },
      aliceCookie,
    );
    const created = await request('POST', '/api/servers', { name: 'Another Server' }, aliceCookie);
    const channelId = created.body.channelId as string;
    const forwarded = await request(
      'POST',
      `/api/messages/channel/${channelId}`,
      { body: original.body.body, forwardedFrom: original.body.id, clientNonce: randomUUID() },
      aliceCookie,
    );
    expect(forwarded.body.forwardedFrom).toBe(original.body.id);
    const blocked = await request(
      'POST',
      `/api/messages/channel/${channelId}`,
      { body: 'stolen', forwardedFrom: original.body.id, clientNonce: randomUUID() },
      charlieCookie,
    );
    expect(blocked.status).toBe(403);
    const invite = await request('POST', `/api/servers/${created.body.id}/invites`, {}, aliceCookie);
    await request('POST', `/api/invites/${invite.body.code}/join`, {}, bobCookie);
    await request(
      'POST',
      `/api/messages/channel/${channelId}`,
      { body: 'Unread for Bob', clientNonce: randomUUID() },
      aliceCookie,
    );
    const before = await request('GET', '/api/bootstrap', undefined, bobCookie);
    expect(before.body.servers.find((s: any) => s.id === created.body.id).channels[0].unread).toBeGreaterThan(
      0,
    );
    await request('POST', `/api/reads/channel/${channelId}`, {}, bobCookie);
    const after = await request('GET', '/api/bootstrap', undefined, bobCookie);
    expect(after.body.servers.find((s: any) => s.id === created.body.id).channels[0].unread).toBe(0);
  });

  it('keeps thread replies out of main history and enforces access and idempotency', async () => {
    const conversation = await request('POST', '/api/conversations', { userIds: [bobId] }, aliceCookie);
    const scopeId = conversation.body.id as string;
    const root = await request(
      'POST',
      `/api/messages/conversation/${scopeId}`,
      { body: 'Main discussion', clientNonce: randomUUID() },
      aliceCookie,
    );
    const nonce = randomUUID();
    const first = await request(
      'POST',
      `/api/threads/${root.body.id}`,
      { body: 'Thread reply', replyTo: root.body.id, clientNonce: nonce },
      bobCookie,
    );
    const retry = await request(
      'POST',
      `/api/threads/${root.body.id}`,
      { body: 'Thread reply', replyTo: root.body.id, clientNonce: nonce },
      bobCookie,
    );
    expect(first.status).toBe(200);
    expect(retry.body.id).toBe(first.body.id);
    expect(first.body.threadRootId).toBe(root.body.id);
    expect(first.body.threadReplyCount).toBe(0);
    const history = await request('GET', `/api/messages/conversation/${scopeId}`, undefined, aliceCookie);
    expect(history.body.messages.map((m: { id: string }) => m.id)).toContain(root.body.id);
    expect(history.body.messages.map((m: { id: string }) => m.id)).not.toContain(first.body.id);
    expect(history.body.messages.find((m: { id: string }) => m.id === root.body.id).threadReplyCount).toBe(1);
    expect(
      (
        await request(
          'GET',
          `/api/messages/conversation/${scopeId}?before=${first.body.id}`,
          undefined,
          bobCookie,
        )
      ).status,
    ).toBe(400);
    const thread = await request('GET', `/api/threads/${root.body.id}`, undefined, aliceCookie);
    expect(thread.body.root.id).toBe(root.body.id);
    expect(thread.body.messages.map((m: { id: string }) => m.id)).toEqual([first.body.id]);
    expect(thread.body.hasMore).toBe(false);
    expect((await request('GET', `/api/threads/${root.body.id}`, undefined, charlieCookie)).status).toBe(403);
    expect(
      (
        await request(
          'POST',
          `/api/threads/${root.body.id}`,
          { body: 'No access', clientNonce: randomUUID() },
          charlieCookie,
        )
      ).status,
    ).toBe(403);
    expect((await request('GET', `/api/threads/${first.body.id}`, undefined, bobCookie)).status).toBe(400);
    expect(
      (
        await request(
          'POST',
          `/api/messages/conversation/${scopeId}`,
          { body: 'Wrong context', clientNonce: nonce },
          bobCookie,
        )
      ).status,
    ).toBe(409);
    const second = await request(
      'POST',
      `/api/threads/${root.body.id}`,
      { body: 'Nested reply', replyTo: first.body.id, clientNonce: randomUUID() },
      aliceCookie,
    );
    expect(second.status).toBe(200);
    expect(
      (await request('GET', `/api/threads/${root.body.id}`, undefined, bobCookie)).body.messages,
    ).toHaveLength(2);
    const anotherRoot = await request(
      'POST',
      `/api/messages/conversation/${scopeId}`,
      { body: 'Other discussion', clientNonce: randomUUID() },
      aliceCookie,
    );
    expect(
      (
        await request(
          'POST',
          `/api/threads/${anotherRoot.body.id}`,
          { body: 'Wrong thread', replyTo: first.body.id, clientNonce: randomUUID() },
          bobCookie,
        )
      ).status,
    ).toBe(400);
  });

  it('broadcasts root updates when a thread reply is created, edited, or deleted', async () => {
    const conversation = await request('POST', '/api/conversations', { userIds: [bobId] }, aliceCookie);
    const root = await request(
      'POST',
      `/api/messages/conversation/${conversation.body.id}`,
      { body: 'Live root', clientNonce: randomUUID() },
      aliceCookie,
    );
    if (!socketAddress) socketAddress = await server.start();
    const socket: Socket = connect(socketAddress, {
      extraHeaders: { cookie: bobCookie },
      transports: ['websocket'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
      });
      const assertEvents = async (kind: 'created' | 'updated', action: () => Promise<unknown>) => {
        const changed = new Promise<{ messageId: string; kind: string; threadRootId: string }>((resolve) =>
          socket.once('message:changed', resolve),
        );
        const threadChanged = new Promise<{ rootId: string; type: string; id: string }>((resolve) =>
          socket.once('thread:changed', resolve),
        );
        await action();
        expect(await changed).toMatchObject({ messageId: root.body.id, threadRootId: root.body.id, kind });
        expect(await threadChanged).toEqual({
          rootId: root.body.id,
          type: 'conversation',
          id: conversation.body.id,
        });
      };
      let replyId = '';
      await assertEvents('created', async () => {
        const sent = await request(
          'POST',
          `/api/threads/${root.body.id}`,
          { body: 'Live reply', clientNonce: randomUUID() },
          aliceCookie,
        );
        expect(sent.status).toBe(200);
        replyId = sent.body.id;
      });
      await assertEvents('updated', async () => {
        expect(
          (await request('PATCH', `/api/messages/${replyId}`, { body: 'Edited reply' }, aliceCookie)).status,
        ).toBe(200);
      });
      await assertEvents('updated', async () => {
        expect((await request('DELETE', `/api/messages/${replyId}`, undefined, aliceCookie)).status).toBe(
          200,
        );
      });
      expect(
        (await request('GET', `/api/threads/${root.body.id}`, undefined, bobCookie)).body.root
          .threadReplyCount,
      ).toBe(0);
    } finally {
      socket.disconnect();
    }
  });

  it('paginates thread replies without duplicates and rejects a cursor from another thread', async () => {
    const conversation = await request('POST', '/api/conversations', { userIds: [bobId] }, aliceCookie);
    const scopeId = conversation.body.id as string;
    const root = await request(
      'POST',
      `/api/messages/conversation/${scopeId}`,
      { body: 'Long thread', clientNonce: randomUUID() },
      aliceCookie,
    );
    const otherRoot = await request(
      'POST',
      `/api/messages/conversation/${scopeId}`,
      { body: 'Other thread', clientNonce: randomUUID() },
      aliceCookie,
    );
    const otherReply = await request(
      'POST',
      `/api/threads/${otherRoot.body.id}`,
      { body: 'Not in the long thread', clientNonce: randomUUID() },
      bobCookie,
    );
    const createdIds = new Set<string>();
    for (let index = 0; index < 51; index++) {
      const sent = await request(
        'POST',
        `/api/threads/${root.body.id}`,
        { body: `Reply ${index}`, clientNonce: randomUUID() },
        bobCookie,
      );
      expect(sent.status).toBe(200);
      createdIds.add(sent.body.id);
    }
    const recent = await request('GET', `/api/threads/${root.body.id}`, undefined, aliceCookie);
    expect(recent.body.messages).toHaveLength(50);
    expect(recent.body.hasMore).toBe(true);
    expect(recent.body.root.threadReplyCount).toBe(51);
    const older = await request(
      'GET',
      `/api/threads/${root.body.id}?before=${recent.body.messages[0].id}`,
      undefined,
      aliceCookie,
    );
    expect(older.body.messages).toHaveLength(1);
    expect(older.body.hasMore).toBe(false);
    expect(
      new Set([...recent.body.messages, ...older.body.messages].map((m: { id: string }) => m.id)),
    ).toEqual(createdIds);
    expect(
      (
        await request(
          'GET',
          `/api/threads/${root.body.id}?before=${otherReply.body.id}`,
          undefined,
          aliceCookie,
        )
      ).status,
    ).toBe(400);
  });

  it('revokes both owner and recipient access to a deleted message attachment', async () => {
    const conversation = await request('POST', '/api/conversations', { userIds: [bobId] }, aliceCookie);
    const boundary = `nexus-${randomUUID()}`;
    const filePayload = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="memo.txt"\r\nContent-Type: text/plain\r\n\r\nPrivate attachment\r\n--${boundary}--\r\n`,
    );
    const uploaded = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: aliceCookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: filePayload,
    });
    expect(uploaded.statusCode).toBe(200);
    const attachmentId = uploaded.json().id as string;
    const getAttachment = (cookie: string) =>
      server.app.inject({ method: 'GET', url: `/api/attachments/${attachmentId}`, headers: { cookie } });
    const ownerPreview = await getAttachment(aliceCookie);
    expect(ownerPreview.statusCode).toBe(200);
    // 0.55: a file's content never changes, so the viewer's own PC may keep it (private, never a shared cache);
    // access is still checked on every request that reaches the host, and refusals are never stored.
    expect(ownerPreview.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    const refused = await getAttachment(bobCookie);
    expect(refused.statusCode).toBe(403);
    expect(refused.headers['cache-control']).toBe('no-store');
    const sent = await request(
      'POST',
      `/api/messages/conversation/${conversation.body.id}`,
      { body: 'Read this', attachmentIds: [attachmentId], clientNonce: randomUUID() },
      aliceCookie,
    );
    expect(sent.status).toBe(200);
    expect((await getAttachment(aliceCookie)).statusCode).toBe(200);
    expect((await getAttachment(bobCookie)).statusCode).toBe(200);
    expect((await getAttachment(charlieCookie)).statusCode).toBe(403);
    expect((await request('DELETE', `/api/messages/${sent.body.id}`, undefined, aliceCookie)).status).toBe(
      200,
    );
    const gone = await getAttachment(aliceCookie);
    expect(gone.statusCode).toBe(404);
    expect(gone.headers['cache-control']).toBe('no-store');
    expect((await getAttachment(bobCookie)).statusCode).toBe(404);
  });

  it('revokes uploader access when they leave the attachment conversation', async () => {
    const conversation = await request(
      'POST',
      '/api/conversations',
      { userIds: [bobId, charlieId], name: 'Attachment access' },
      aliceCookie,
    );
    const boundary = `nexus-${randomUUID()}`;
    const uploaded = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: aliceCookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="group.txt"\r\nContent-Type: text/plain\r\n\r\nGroup data\r\n--${boundary}--\r\n`,
      ),
    });
    expect(uploaded.statusCode).toBe(200);
    const attachmentId = uploaded.json().id as string;
    const sent = await request(
      'POST',
      `/api/messages/conversation/${conversation.body.id}`,
      { body: 'Group attachment', attachmentIds: [attachmentId], clientNonce: randomUUID() },
      aliceCookie,
    );
    expect(sent.status).toBe(200);
    const getAttachment = (cookie: string) =>
      server.app.inject({ method: 'GET', url: `/api/attachments/${attachmentId}`, headers: { cookie } });
    expect((await getAttachment(aliceCookie)).statusCode).toBe(200);
    expect((await getAttachment(bobCookie)).statusCode).toBe(200);
    expect(
      (await request('POST', `/api/conversations/${conversation.body.id}/leave`, {}, aliceCookie)).status,
    ).toBe(200);
    expect((await getAttachment(aliceCookie)).statusCode).toBe(403);
    expect((await getAttachment(bobCookie)).statusCode).toBe(200);
  });

  it('hides private channels across bootstrap, REST, attachments, and socket rooms', async () => {
    const created = await request('POST', '/api/servers', { name: 'Private channels' }, aliceCookie);
    const serverId = created.body.id as string;
    const invite = await request('POST', `/api/servers/${serverId}/invites`, {}, aliceCookie);
    await request('POST', `/api/invites/${invite.body.code}/join`, {}, bobCookie);
    await request('POST', `/api/invites/${invite.body.code}/join`, {}, charlieCookie);
    const channel = await request(
      'POST',
      `/api/servers/${serverId}/channels`,
      { name: 'private-notes', type: 'text', private: true },
      aliceCookie,
    );
    const channelId = channel.body.id as string;
    const roleCreated = await request(
      'POST',
      `/api/servers/${serverId}/roles`,
      { name: 'Readers' },
      aliceCookie,
    );
    const roleId = roleCreated.body.id as string;
    expect(
      (await request('POST', `/api/servers/${serverId}/roles`, { name: 'Forbidden' }, bobCookie)).status,
    ).toBe(403);
    expect(
      (await request('GET', `/api/channels/${channelId}/permissions`, undefined, aliceCookie)).body.overrides,
    ).toContainEqual({
      subjectType: 'everyone',
      subjectId: '',
      view: 'deny',
      send: 'inherit',
      join: 'inherit',
    });
    expect(
      (
        await request(
          'PUT',
          `/api/channels/${channelId}/permissions`,
          { subjectType: 'role', subjectId: roleId, view: 'allow' },
          aliceCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (await request('GET', `/api/channels/${channelId}/permissions`, undefined, bobCookie)).status,
    ).toBe(403);
    if (!socketAddress) socketAddress = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect(socketAddress, { extraHeaders: { cookie }, transports: ['websocket'] });
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const [bob, charlie] = await Promise.all([connectUser(bobCookie), connectUser(charlieCookie)]);
    const inRoom = (socket: Socket) =>
      !!server.io.sockets.sockets.get(socket.id!)?.rooms.has(`channel:${channelId}`);
    try {
      expect(inRoom(bob)).toBe(false);
      expect(inRoom(charlie)).toBe(false);
      const bobBefore = await request('GET', '/api/bootstrap', undefined, bobCookie);
      expect(
        bobBefore.body.servers
          .find((s: { id: string }) => s.id === serverId)
          .channels.some((c: { id: string }) => c.id === channelId),
      ).toBe(false);
      expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
        403,
      );
      expect(
        (await request('PUT', `/api/servers/${serverId}/roles/${roleId}/members/${bobId}`, {}, aliceCookie))
          .status,
      ).toBe(200);
      expect(inRoom(bob)).toBe(true);
      expect(inRoom(charlie)).toBe(false);
      const bobAfter = await request('GET', '/api/bootstrap', undefined, bobCookie);
      const bobServer = bobAfter.body.servers.find((s: { id: string }) => s.id === serverId);
      expect(bobServer.roles.find((r: { id: string }) => r.id === roleId).memberIds).toContain(bobId);
      expect(bobServer.channels.find((c: { id: string }) => c.id === channelId)).toMatchObject({
        canView: true,
        canSend: true,
      });
      const charlieAfter = await request('GET', '/api/bootstrap', undefined, charlieCookie);
      expect(
        charlieAfter.body.servers
          .find((s: { id: string }) => s.id === serverId)
          .channels.some((c: { id: string }) => c.id === channelId),
      ).toBe(false);
      const boundary = `nexus-${randomUUID()}`;
      const uploaded = await server.app.inject({
        method: 'POST',
        url: '/api/uploads',
        headers: { cookie: aliceCookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="secret.txt"\r\nContent-Type: text/plain\r\n\r\nPrivate\r\n--${boundary}--\r\n`,
        ),
      });
      expect(uploaded.statusCode).toBe(200);
      const attachmentId = uploaded.json().id as string;
      const sent = await request(
        'POST',
        `/api/messages/channel/${channelId}`,
        { body: 'Restricted', attachmentIds: [attachmentId], clientNonce: randomUUID() },
        aliceCookie,
      );
      expect(sent.status).toBe(200);
      const getAttachment = (cookie: string) =>
        server.app.inject({ method: 'GET', url: `/api/attachments/${attachmentId}`, headers: { cookie } });
      expect((await getAttachment(bobCookie)).statusCode).toBe(200);
      expect((await getAttachment(charlieCookie)).statusCode).toBe(403);
      expect(
        (
          await request(
            'DELETE',
            `/api/servers/${serverId}/roles/${roleId}/members/${bobId}`,
            undefined,
            aliceCookie,
          )
        ).status,
      ).toBe(200);
      expect(inRoom(bob)).toBe(false);
      expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
        403,
      );
      expect((await getAttachment(bobCookie)).statusCode).toBe(403);
      expect(
        (
          await request(
            'PUT',
            `/api/channels/${channelId}/permissions`,
            { subjectType: 'member', subjectId: bobId, view: 'allow' },
            aliceCookie,
          )
        ).status,
      ).toBe(200);
      expect(inRoom(bob)).toBe(true);
      expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
        200,
      );
    } finally {
      bob.disconnect();
      charlie.disconnect();
    }
  });

  it('creates a private channel without joining already-connected member sockets', async () => {
    const created = await request('POST', '/api/servers', { name: 'Atomic privacy' }, aliceCookie);
    const serverId = created.body.id as string;
    const invite = await request('POST', `/api/servers/${serverId}/invites`, {}, aliceCookie);
    await request('POST', `/api/invites/${invite.body.code}/join`, {}, bobCookie);
    if (!socketAddress) socketAddress = await server.start();
    const bob = await new Promise<Socket>((resolve, reject) => {
      const socket = connect(socketAddress, {
        extraHeaders: { cookie: bobCookie },
        transports: ['websocket'],
      });
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });
    try {
      const privateChannel = await request(
        'POST',
        `/api/servers/${serverId}/channels`,
        { name: 'private-from-start', type: 'text', private: true },
        aliceCookie,
      );
      const privateId = privateChannel.body.id as string;
      expect(server.io.sockets.sockets.get(bob.id!)?.rooms.has(`channel:${privateId}`)).toBe(false);
      expect((await request('GET', `/api/messages/channel/${privateId}`, undefined, bobCookie)).status).toBe(
        403,
      );
      const publicChannel = await request(
        'POST',
        `/api/servers/${serverId}/channels`,
        { name: 'public-from-start', type: 'text' },
        aliceCookie,
      );
      expect(server.io.sockets.sockets.get(bob.id!)?.rooms.has(`channel:${publicChannel.body.id}`)).toBe(
        true,
      );
    } finally {
      bob.disconnect();
    }
  });

  it('enforces text send and voice join overrides and evicts a revoked caller', async () => {
    const created = await request('POST', '/api/servers', { name: 'Role permissions' }, aliceCookie);
    const serverId = created.body.id as string;
    const invite = await request('POST', `/api/servers/${serverId}/invites`, {}, aliceCookie);
    await request('POST', `/api/invites/${invite.body.code}/join`, {}, bobCookie);
    await request('POST', `/api/invites/${invite.body.code}/join`, {}, charlieCookie);
    const roleCreated = await request(
      'POST',
      `/api/servers/${serverId}/roles`,
      { name: 'Speakers' },
      aliceCookie,
    );
    const roleId = roleCreated.body.id as string;
    await request('PUT', `/api/servers/${serverId}/roles/${roleId}/members/${bobId}`, {}, aliceCookie);
    const textChannel = await request(
      'POST',
      `/api/servers/${serverId}/channels`,
      { name: 'announcements', type: 'text' },
      aliceCookie,
    );
    const textId = textChannel.body.id as string;
    await request(
      'PUT',
      `/api/channels/${textId}/permissions`,
      { subjectType: 'everyone', send: 'deny' },
      aliceCookie,
    );
    await request(
      'PUT',
      `/api/channels/${textId}/permissions`,
      { subjectType: 'role', subjectId: roleId, send: 'allow' },
      aliceCookie,
    );
    const bobSent = await request(
      'POST',
      `/api/messages/channel/${textId}`,
      { body: 'Authorized text', clientNonce: randomUUID() },
      bobCookie,
    );
    expect(bobSent.status).toBe(200);
    expect(
      (
        await request(
          'POST',
          `/api/messages/channel/${textId}`,
          { body: 'Denied', clientNonce: randomUUID() },
          charlieCookie,
        )
      ).status,
    ).toBe(403);
    expect((await request('GET', `/api/messages/channel/${textId}`, undefined, charlieCookie)).status).toBe(
      200,
    );
    expect(
      (
        await request(
          'DELETE',
          `/api/servers/${serverId}/roles/${roleId}/members/${bobId}`,
          undefined,
          aliceCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await request(
          'PATCH',
          `/api/messages/${bobSent.body.id}`,
          { body: 'Edited despite revoke' },
          bobCookie,
        )
      ).status,
    ).toBe(403);
    expect(
      (await request('POST', `/api/messages/${bobSent.body.id}/reactions`, { emoji: '✅' }, bobCookie))
        .status,
    ).toBe(403);
    expect(
      (
        await request(
          'POST',
          `/api/messages/channel/${textId}`,
          { body: 'Denied now', clientNonce: randomUUID() },
          bobCookie,
        )
      ).status,
    ).toBe(403);
    const voiceChannel = await request(
      'POST',
      `/api/servers/${serverId}/channels`,
      { name: 'meeting', type: 'voice' },
      aliceCookie,
    );
    const voiceId = voiceChannel.body.id as string;
    await request(
      'PUT',
      `/api/channels/${voiceId}/permissions`,
      { subjectType: 'everyone', join: 'deny' },
      aliceCookie,
    );
    await request(
      'PUT',
      `/api/channels/${voiceId}/permissions`,
      { subjectType: 'role', subjectId: roleId, join: 'allow' },
      aliceCookie,
    );
    expect(
      (
        await request(
          'PUT',
          `/api/channels/${voiceId}/permissions`,
          { subjectType: 'role', subjectId: roleId, send: 'allow' },
          aliceCookie,
        )
      ).status,
    ).toBe(400);
    await request('PUT', `/api/servers/${serverId}/roles/${roleId}/members/${bobId}`, {}, aliceCookie);
    if (!socketAddress) socketAddress = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect(socketAddress, { extraHeaders: { cookie }, transports: ['websocket'] });
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const [bob, charlie] = await Promise.all([connectUser(bobCookie), connectUser(charlieCookie)]);
    const joinCall = (socket: Socket) =>
      new Promise<{ peers?: string[]; error?: string }>((resolve) =>
        socket.emit('call:join', { type: 'channel', id: voiceId }, resolve),
      );
    try {
      expect((await joinCall(charlie)).error).toBe('Access denied');
      expect((await joinCall(bob)).error).toBeUndefined();
      const removed = new Promise<{ id: string }>((resolve) => bob.once('call:removed', resolve));
      expect(
        (
          await request(
            'DELETE',
            `/api/servers/${serverId}/roles/${roleId}/members/${bobId}`,
            undefined,
            aliceCookie,
          )
        ).status,
      ).toBe(200);
      expect((await removed).id).toBe(voiceId);
      expect(server.io.sockets.sockets.get(bob.id!)?.rooms.has(`call:channel:${voiceId}`)).toBe(false);
      expect((await joinCall(bob)).error).toBe('Access denied');
      const bobBootstrap = await request('GET', '/api/bootstrap', undefined, bobCookie);
      expect(
        bobBootstrap.body.servers
          .find((s: { id: string }) => s.id === serverId)
          .channels.find((c: { id: string }) => c.id === voiceId),
      ).toMatchObject({ canView: true, canJoin: false });
      expect(
        (
          await request(
            'PUT',
            `/api/channels/${voiceId}/permissions`,
            { subjectType: 'member', subjectId: bobId, join: 'allow' },
            aliceCookie,
          )
        ).status,
      ).toBe(200);
      expect((await joinCall(bob)).error).toBeUndefined();
      const removedForView = new Promise<{ id: string }>((resolve) => bob.once('call:removed', resolve));
      expect(
        (
          await request(
            'PUT',
            `/api/channels/${voiceId}/permissions`,
            { subjectType: 'member', subjectId: bobId, view: 'deny' },
            aliceCookie,
          )
        ).status,
      ).toBe(200);
      expect((await removedForView).id).toBe(voiceId);
      expect(server.io.sockets.sockets.get(bob.id!)?.rooms.has(`channel:${voiceId}`)).toBe(false);
      expect(
        (await request('GET', '/api/bootstrap', undefined, bobCookie)).body.servers
          .find((s: { id: string }) => s.id === serverId)
          .channels.some((c: { id: string }) => c.id === voiceId),
      ).toBe(false);
      expect(
        (await request('DELETE', `/api/servers/${serverId}/roles/${roleId}`, undefined, aliceCookie)).status,
      ).toBe(200);
      const permissions = await request(
        'GET',
        `/api/channels/${voiceId}/permissions`,
        undefined,
        aliceCookie,
      );
      expect(
        permissions.body.overrides.some(
          (item: { subjectType: string; subjectId: string }) =>
            item.subjectType === 'role' && item.subjectId === roleId,
        ),
      ).toBe(false);
    } finally {
      bob.disconnect();
      charlie.disconnect();
    }
  });

  it('resolves role denies, member allows, and administrator bypass in a defined order', async () => {
    const created = await request('POST', '/api/servers', { name: 'Precedence' }, aliceCookie);
    const serverId = created.body.id as string;
    const invite = await request('POST', `/api/servers/${serverId}/invites`, {}, aliceCookie);
    await request('POST', `/api/invites/${invite.body.code}/join`, {}, bobCookie);
    const channel = await request(
      'POST',
      `/api/servers/${serverId}/channels`,
      { name: 'role-only', type: 'text', private: true },
      aliceCookie,
    );
    const channelId = channel.body.id as string;
    const allowRole = await request(
      'POST',
      `/api/servers/${serverId}/roles`,
      { name: 'Allow View' },
      aliceCookie,
    );
    const denyRole = await request(
      'POST',
      `/api/servers/${serverId}/roles`,
      { name: 'Deny View' },
      aliceCookie,
    );
    const foreignServer = await request('POST', '/api/servers', { name: 'Foreign Roles' }, aliceCookie);
    const foreignRole = await request(
      'POST',
      `/api/servers/${foreignServer.body.id}/roles`,
      { name: 'Foreign' },
      aliceCookie,
    );
    expect(
      (
        await request(
          'PUT',
          `/api/channels/${channelId}/permissions`,
          { subjectType: 'role', subjectId: foreignRole.body.id, view: 'allow' },
          aliceCookie,
        )
      ).status,
    ).toBe(400);
    expect(
      (await request('POST', `/api/servers/${serverId}/roles`, { name: 'allow view' }, aliceCookie)).status,
    ).toBe(409);
    await request(
      'PUT',
      `/api/channels/${channelId}/permissions`,
      { subjectType: 'role', subjectId: allowRole.body.id, view: 'allow' },
      aliceCookie,
    );
    await request(
      'PUT',
      `/api/channels/${channelId}/permissions`,
      { subjectType: 'role', subjectId: denyRole.body.id, view: 'deny' },
      aliceCookie,
    );
    expect(
      (
        await request(
          'PUT',
          `/api/servers/${serverId}/roles/${allowRole.body.id}/members/${charlieId}`,
          {},
          aliceCookie,
        )
      ).status,
    ).toBe(404);
    await request(
      'PUT',
      `/api/servers/${serverId}/roles/${allowRole.body.id}/members/${bobId}`,
      {},
      aliceCookie,
    );
    expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
      200,
    );
    await request(
      'PUT',
      `/api/servers/${serverId}/roles/${denyRole.body.id}/members/${bobId}`,
      {},
      aliceCookie,
    );
    expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
      403,
    );
    await request(
      'PUT',
      `/api/channels/${channelId}/permissions`,
      { subjectType: 'member', subjectId: bobId, view: 'allow' },
      aliceCookie,
    );
    expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
      200,
    );
    await request(
      'PUT',
      `/api/channels/${channelId}/permissions`,
      { subjectType: 'member', subjectId: bobId, view: 'inherit' },
      aliceCookie,
    );
    expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
      403,
    );
    expect(
      (
        await request(
          'PATCH',
          `/api/servers/${serverId}/members/${bobId}`,
          { memberRole: 'admin' },
          aliceCookie,
        )
      ).status,
    ).toBe(200);
    expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
      200,
    );
    expect(
      (
        await request(
          'PATCH',
          `/api/servers/${serverId}/members/${bobId}`,
          { memberRole: 'member' },
          aliceCookie,
        )
      ).status,
    ).toBe(200);
    expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
      403,
    );
    await request(
      'PUT',
      `/api/channels/${channelId}/permissions`,
      { subjectType: 'member', subjectId: bobId, view: 'allow' },
      aliceCookie,
    );
    expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
      200,
    );
    expect(
      (await request('DELETE', `/api/servers/${serverId}/members/${bobId}`, undefined, aliceCookie)).status,
    ).toBe(200);
    await request('POST', `/api/invites/${invite.body.code}/join`, {}, bobCookie);
    expect((await request('GET', `/api/messages/channel/${channelId}`, undefined, bobCookie)).status).toBe(
      403,
    );
    expect(
      (
        await request('GET', `/api/channels/${channelId}/permissions`, undefined, aliceCookie)
      ).body.overrides.some(
        (item: { subjectType: string; subjectId: string }) =>
          item.subjectType === 'member' && item.subjectId === bobId,
      ),
    ).toBe(false);
  });
});

describe('server invitation management', () => {
  it('lists expiry and remaining uses for admins and revokes codes immediately', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexus-invites-'));
    const server = await createNexusServer({ dataDir: folder });
    const request = async (method: string, url: string, payload?: unknown, cookie?: string) => {
      const response = await server.app.inject({
        method: method as 'GET',
        url,
        payload: payload as object,
        headers: cookie ? { cookie } : {},
      });
      return {
        status: response.statusCode,
        body: response.json() as any,
        cookie: response.headers['set-cookie']?.toString().split(';')[0],
      };
    };
    try {
      const alice = await request('POST', '/api/auth/register', {
        username: 'invite_alice',
        displayName: 'Alice',
        password: 'test-password-123',
      });
      const bob = await request('POST', '/api/auth/register', {
        username: 'invite_bob',
        displayName: 'Bob',
        password: 'test-password-123',
      });
      const charlie = await request('POST', '/api/auth/register', {
        username: 'invite_charlie',
        displayName: 'Charlie',
        password: 'test-password-123',
      });
      const aliceCookie = alice.cookie!;
      const bobCookie = bob.cookie!;
      const charlieCookie = charlie.cookie!;
      const bobId = bob.body.user.id as string;
      const created = await request('POST', '/api/servers', { name: 'Invite controls' }, aliceCookie);
      const serverId = created.body.id as string;
      const invite = await request('POST', `/api/servers/${serverId}/invites`, {}, aliceCookie);
      expect(invite.status).toBe(200);
      expect(invite.body).toMatchObject({
        createdBy: expect.any(String),
        maxUses: 20,
        uses: 0,
        remainingUses: 20,
        active: true,
      });
      const firstList = await request('GET', `/api/servers/${serverId}/invites`, undefined, aliceCookie);
      expect(firstList.body).toHaveLength(1);
      expect(firstList.body[0]).toEqual(invite.body);
      expect((await request('GET', `/api/servers/${serverId}/invites`, undefined, bobCookie)).status).toBe(
        403,
      );
      expect(
        (await request('GET', `/api/servers/${serverId}/invites`, undefined, charlieCookie)).status,
      ).toBe(403);
      await request('POST', `/api/invites/${invite.body.code}/join`, {}, bobCookie);
      expect(
        (await request('GET', `/api/servers/${serverId}/invites`, undefined, aliceCookie)).body[0],
      ).toMatchObject({ uses: 1, remainingUses: 19, active: true });
      expect((await request('GET', `/api/servers/${serverId}/invites`, undefined, bobCookie)).status).toBe(
        403,
      );
      expect((await request('POST', `/api/servers/${serverId}/invites`, {}, bobCookie)).status).toBe(403);
      expect(
        (
          await request(
            'DELETE',
            `/api/servers/${serverId}/invites/${invite.body.code}`,
            undefined,
            bobCookie,
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await request(
            'PATCH',
            `/api/servers/${serverId}/members/${bobId}`,
            { memberRole: 'admin' },
            aliceCookie,
          )
        ).status,
      ).toBe(200);
      expect((await request('GET', `/api/servers/${serverId}/invites`, undefined, bobCookie)).status).toBe(
        200,
      );
      const adminInvite = await request('POST', `/api/servers/${serverId}/invites`, {}, bobCookie);
      expect(adminInvite.status).toBe(200);
      expect(adminInvite.body.createdBy).toBe(bobId);
      expect(
        (
          await request(
            'DELETE',
            `/api/servers/${serverId}/invites/${invite.body.code}`,
            undefined,
            bobCookie,
          )
        ).status,
      ).toBe(200);
      expect((await request('POST', `/api/invites/${invite.body.code}/join`, {}, charlieCookie)).status).toBe(
        404,
      );
      expect(
        (
          await request(
            'DELETE',
            `/api/servers/${serverId}/invites/${invite.body.code}`,
            undefined,
            aliceCookie,
          )
        ).status,
      ).toBe(404);
      server.database.sqlite
        .prepare('UPDATE server_invites SET expires_at=? WHERE code=?')
        .run(Date.now() - 1, adminInvite.body.code);
      const expired = (
        await request('GET', `/api/servers/${serverId}/invites`, undefined, aliceCookie)
      ).body.find((item: { code: string }) => item.code === adminInvite.body.code);
      expect(expired).toMatchObject({ active: false, uses: 0, remainingUses: 20 });
      expect(
        (await request('POST', `/api/invites/${adminInvite.body.code}/join`, {}, charlieCookie)).status,
      ).toBe(404);
      const exhaustedInvite = await request('POST', `/api/servers/${serverId}/invites`, {}, aliceCookie);
      server.database.sqlite
        .prepare('UPDATE server_invites SET uses=max_uses WHERE code=?')
        .run(exhaustedInvite.body.code);
      const exhausted = (
        await request('GET', `/api/servers/${serverId}/invites`, undefined, bobCookie)
      ).body.find((item: { code: string }) => item.code === exhaustedInvite.body.code);
      expect(exhausted).toMatchObject({ active: false, uses: 20, remainingUses: 0 });
      expect(
        (await request('POST', `/api/invites/${exhaustedInvite.body.code}/join`, {}, charlieCookie)).status,
      ).toBe(404);
      await request(
        'PATCH',
        `/api/servers/${serverId}/members/${bobId}`,
        { memberRole: 'member' },
        aliceCookie,
      );
      expect((await request('GET', `/api/servers/${serverId}/invites`, undefined, bobCookie)).status).toBe(
        403,
      );
      expect(
        (
          await request(
            'DELETE',
            `/api/servers/${serverId}/invites/${adminInvite.body.code}`,
            undefined,
            bobCookie,
          )
        ).status,
      ).toBe(403);
      const legacyCode = 'ABCDEF12';
      server.database.sqlite
        .prepare(
          'INSERT INTO server_invites (code,server_id,created_by,expires_at,max_uses,uses) VALUES (?,?,?,?,?,0)',
        )
        .run(legacyCode, serverId, invite.body.createdBy, Date.now() + 60_000, 1);
      expect((await request('POST', `/api/invites/${legacyCode}/join`, {}, charlieCookie)).status).toBe(200);
      expect(
        (await request('DELETE', `/api/servers/${serverId}/invites/${legacyCode}`, undefined, aliceCookie))
          .status,
      ).toBe(200);
    } finally {
      await server.stop();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('message delivery and read receipts', () => {
  it('preserves acknowledged receipts and idempotency after reopening storage', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexus-receipt-persist-'));
    const first = await createNexusServer({ dataDir: folder });
    let firstClosed = false;
    let reopened: Awaited<ReturnType<typeof createNexusServer>> | undefined;
    try {
      const register = async (username: string) => {
        const response = await first.app.inject({
          method: 'POST',
          url: '/api/auth/register',
          payload: { username, displayName: username, password: 'test-password-123' },
        });
        return {
          id: response.json().user.id as string,
          cookie: response.headers['set-cookie']!.toString().split(';')[0],
        };
      };
      const sender = await register('persist_sender');
      const receiver = await register('persist_receiver');
      const conversation = await first.app.inject({
        method: 'POST',
        url: '/api/conversations',
        headers: { cookie: sender.cookie },
        payload: { userIds: [receiver.id] },
      });
      const conversationId = conversation.json().id as string;
      const sent = await first.app.inject({
        method: 'POST',
        url: `/api/messages/conversation/${conversationId}`,
        headers: { cookie: sender.cookie },
        payload: { body: 'Persistent receipt', clientNonce: randomUUID() },
      });
      const messageId = sent.json().id as string;
      const read = await first.app.inject({
        method: 'POST',
        url: `/api/reads/conversation/${conversationId}`,
        headers: { cookie: receiver.cookie },
        payload: { messageIds: [messageId] },
      });
      expect(read.json().changed).toBe(1);
      await first.stop();
      firstClosed = true;
      reopened = await createNexusServer({ dataDir: folder });
      const history = await reopened.app.inject({
        method: 'GET',
        url: `/api/messages/conversation/${conversationId}`,
        headers: { cookie: sender.cookie },
      });
      expect(history.json().messages[0].delivery).toEqual({
        state: 'read',
        recipientCount: 1,
        deliveredCount: 1,
        readCount: 1,
      });
      const retry = await reopened.app.inject({
        method: 'POST',
        url: `/api/reads/conversation/${conversationId}`,
        headers: { cookie: receiver.cookie },
        payload: { messageIds: [messageId] },
      });
      expect(retry.json()).toEqual({ acknowledged: 1, changed: 0 });
    } finally {
      if (reopened) await reopened.stop();
      else if (!firstClosed) await first.stop();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps offline recipients sent until acknowledgment and aggregates group progress', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexus-receipts-'));
    const service = await createNexusServer({ dataDir: folder, port: 0 });
    const sockets: Socket[] = [];
    const send = async (method: 'GET' | 'POST', url: string, cookie?: string, payload?: object) => {
      const response = await service.app.inject({
        method,
        url,
        payload,
        headers: cookie ? { cookie } : {},
      });
      return {
        status: response.statusCode,
        body: response.json() as any,
        cookie: response.headers['set-cookie']?.toString().split(';')[0],
      };
    };
    try {
      const accounts: { id: string; cookie: string }[] = [];
      for (const username of ['sender', 'receiver', 'member', 'outsider']) {
        const response = await send('POST', '/api/auth/register', undefined, {
          username,
          displayName: username,
          password: 'test-password-123',
        });
        accounts.push({ id: response.body.user.id, cookie: response.cookie! });
      }
      const [alice, bob, charlie, outsider] = accounts;
      const dm = await send('POST', '/api/conversations', alice.cookie, { userIds: [bob.id] });
      const dmId = dm.body.id as string;
      const sent = await send('POST', `/api/messages/conversation/${dmId}`, alice.cookie, {
        body: 'Offline delivery',
        clientNonce: randomUUID(),
      });
      const messageId = sent.body.id as string;
      expect(sent.body.delivery).toEqual({
        state: 'sent',
        recipientCount: 1,
        deliveredCount: 0,
        readCount: 0,
      });
      expect(
        service.database.sqlite
          .prepare('SELECT delivered_at,read_at FROM message_receipts WHERE message_id=? AND user_id=?')
          .get(messageId, bob.id),
      ).toEqual({ delivered_at: null, read_at: null });
      const fetched = await send('GET', `/api/messages/conversation/${dmId}`, bob.cookie);
      expect(fetched.body.messages.find((item: { id: string }) => item.id === messageId).delivery.state).toBe(
        'sent',
      );
      expect(
        (await send('GET', '/api/bootstrap', bob.cookie)).body.conversations.find(
          (item: { id: string }) => item.id === dmId,
        ).unread,
      ).toBe(1);
      const address = await service.start();
      const connectUser = (cookie: string) =>
        new Promise<Socket>((resolve, reject) => {
          const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
          socket.once('connect', () => resolve(socket));
          socket.once('connect_error', reject);
          sockets.push(socket);
        });
      const senderSocket = await connectUser(alice.cookie);
      const receiverSocket = await connectUser(bob.cookie);
      expect(
        (await send('GET', `/api/messages/conversation/${dmId}`, alice.cookie)).body.messages.at(-1).delivery
          .state,
      ).toBe('sent');
      const receiptEvent = new Promise<{ type: string; id: string }>((resolve) =>
        senderSocket.once('receipts:changed', resolve),
      );
      const delivered = await send('POST', `/api/receipts/conversation/${dmId}/delivered`, bob.cookie, {
        messageIds: [messageId],
      });
      expect(delivered).toMatchObject({ status: 200, body: { acknowledged: 1, changed: 1 } });
      expect(await receiptEvent).toEqual({ type: 'conversation', id: dmId });
      expect(
        (await send('GET', `/api/messages/conversation/${dmId}`, alice.cookie)).body.messages.at(-1).delivery,
      ).toMatchObject({ state: 'delivered', deliveredCount: 1, readCount: 0 });
      receiverSocket.disconnect();
      await connectUser(bob.cookie);
      expect(
        (
          await send('POST', `/api/receipts/conversation/${dmId}/delivered`, bob.cookie, {
            messageIds: [messageId, messageId],
          })
        ).body,
      ).toEqual({ acknowledged: 1, changed: 0 });
      expect(
        (
          await send('POST', `/api/receipts/conversation/${dmId}/delivered`, outsider.cookie, {
            messageIds: [messageId],
          })
        ).status,
      ).toBe(403);
      expect((await send('POST', `/api/reads/conversation/${dmId}`, bob.cookie, {})).status).toBe(400);
      expect(
        (await send('POST', `/api/reads/conversation/${dmId}`, bob.cookie, { messageIds: [messageId] })).body
          .changed,
      ).toBe(1);
      expect(
        (await send('POST', `/api/reads/conversation/${dmId}`, bob.cookie, { messageIds: [messageId] })).body
          .changed,
      ).toBe(0);
      expect(
        (await send('GET', `/api/messages/conversation/${dmId}`, alice.cookie)).body.messages.at(-1).delivery
          .state,
      ).toBe('read');
      expect(
        (await send('GET', '/api/bootstrap', bob.cookie)).body.conversations.find(
          (item: { id: string }) => item.id === dmId,
        ).unread,
      ).toBe(0);
      const group = await send('POST', '/api/conversations', alice.cookie, { userIds: [bob.id, charlie.id] });
      const groupId = group.body.id as string;
      const groupMessage = await send('POST', `/api/messages/conversation/${groupId}`, alice.cookie, {
        body: 'Group delivery',
        clientNonce: randomUUID(),
      });
      const groupMessageId = groupMessage.body.id as string;
      expect(groupMessage.body.delivery).toEqual({
        state: 'sent',
        recipientCount: 2,
        deliveredCount: 0,
        readCount: 0,
      });
      expect(
        (
          await send('POST', `/api/receipts/conversation/${groupId}/delivered`, bob.cookie, {
            messageIds: [groupMessageId],
          })
        ).body.changed,
      ).toBe(1);
      expect(
        (await send('GET', `/api/messages/conversation/${groupId}`, alice.cookie)).body.messages.at(-1)
          .delivery,
      ).toEqual({ state: 'sent', recipientCount: 2, deliveredCount: 1, readCount: 0 });
      expect(
        (
          await send('POST', `/api/receipts/conversation/${groupId}/delivered`, charlie.cookie, {
            messageIds: [groupMessageId],
          })
        ).body.changed,
      ).toBe(1);
      expect(
        (await send('GET', `/api/messages/conversation/${groupId}`, alice.cookie)).body.messages.at(-1)
          .delivery.state,
      ).toBe('delivered');
      await send('POST', `/api/reads/conversation/${groupId}`, bob.cookie, { messageIds: [groupMessageId] });
      expect(
        (await send('GET', `/api/messages/conversation/${groupId}`, alice.cookie)).body.messages.at(-1)
          .delivery,
      ).toEqual({ state: 'delivered', recipientCount: 2, deliveredCount: 2, readCount: 1 });
      await send('POST', `/api/reads/conversation/${groupId}`, charlie.cookie, {
        messageIds: [groupMessageId],
      });
      expect(
        (await send('GET', `/api/messages/conversation/${groupId}`, alice.cookie)).body.messages.at(-1)
          .delivery.state,
      ).toBe('read');
      expect(
        (
          await send('POST', `/api/receipts/conversation/${groupId}/delivered`, bob.cookie, {
            messageIds: [messageId],
          })
        ).status,
      ).toBe(400);
      await send('POST', `/api/conversations/${groupId}/unread`, bob.cookie, {});
      expect(
        (await send('GET', '/api/bootstrap', bob.cookie)).body.conversations.find(
          (item: { id: string }) => item.id === groupId,
        ).unread,
      ).toBe(1);
      expect(
        (await send('GET', `/api/messages/conversation/${groupId}`, alice.cookie)).body.messages.at(-1)
          .delivery.state,
      ).toBe('read');
    } finally {
      sockets.forEach((socket) => socket.disconnect());
      await service.stop();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('optional LiveKit voice tokens', () => {
  it('reports voice server unavailable when no SFU is configured', async () => {
    const created = await request('POST', '/api/servers', { name: 'Mesh only' }, aliceCookie);
    const voice = await request(
      'POST',
      `/api/servers/${created.body.id}/channels`,
      { name: 'voice', type: 'voice' },
      aliceCookie,
    );
    expect((await request('GET', '/api/bootstrap', undefined, aliceCookie)).body.calling).toEqual({
      sfuAvailable: false,
      callMessages: true,
      voicePresence: true,
      recordingConsent: true,
      broadcasts: true,
    });
    const token = await request('POST', `/api/calls/channel/${voice.body.id}/token`, {}, aliceCookie);
    expect(token.status).toBe(503);
    expect(token.body.error).toBe('Voice server is unavailable');
  });

  it('scopes signed tokens to permitted voice rooms and keeps loopback URLs local', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexus-livekit-'));
    const config = {
      httpUrl: 'http://127.0.0.1:7880',
      wsUrl: 'ws://127.0.0.1:7880',
      apiKey: 'devkey',
      apiSecret: 'test-secret-long-enough-for-jwt-signing',
    };
    const service = await createNexusServer({
      dataDir: folder,
      livekit: config,
      publicOrigin: 'https://nexus.example.test',
      registrationMode: 'open',
    });
    const send = async (
      method: 'GET' | 'POST' | 'PUT',
      url: string,
      cookie?: string,
      payload?: object,
      host = 'localhost',
    ) =>
      service.app.inject({
        method,
        url,
        payload,
        headers: {
          host,
          ...(host === 'nexus.example.test' && method !== 'GET'
            ? { origin: 'https://nexus.example.test' }
            : {}),
          ...(cookie ? { cookie } : {}),
        },
      });
    try {
      const owner = await send('POST', '/api/auth/register', undefined, {
        username: 'sfuowner',
        displayName: 'Owner',
        password: 'test-password-123',
      });
      const guest = await send('POST', '/api/auth/register', undefined, {
        username: 'sfuguest',
        displayName: 'Guest',
        password: 'test-password-123',
      });
      const outsider = await send('POST', '/api/auth/register', undefined, {
        username: 'sfuoutsider',
        displayName: 'Outsider',
        password: 'test-password-123',
      });
      const ownerCookie = owner.headers['set-cookie']!.toString().split(';')[0];
      const guestCookie = guest.headers['set-cookie']!.toString().split(';')[0];
      const outsiderCookie = outsider.headers['set-cookie']!.toString().split(';')[0];
      const guestId = guest.json().user.id as string;
      const created = await send('POST', '/api/servers', ownerCookie, { name: 'Voice server' });
      const serverId = created.json().id as string;
      const textId = created.json().channelId as string;
      const voice = await send('POST', `/api/servers/${serverId}/channels`, ownerCookie, {
        name: 'Meeting',
        type: 'voice',
      });
      const voiceId = voice.json().id as string;
      const invite = await send('POST', `/api/servers/${serverId}/invites`, ownerCookie, {});
      await send('POST', `/api/invites/${invite.json().code}/join`, guestCookie, {});
      expect((await send('GET', '/api/bootstrap', guestCookie)).json().calling).toEqual({
        sfuAvailable: true,
        callMessages: true,
        voicePresence: true,
        recordingConsent: true,
        broadcasts: true,
      });
      expect((await send('POST', `/api/calls/channel/${textId}/token`, ownerCookie, {})).statusCode).toBe(
        400,
      );
      expect((await send('POST', `/api/calls/channel/${voiceId}/token`, outsiderCookie, {})).statusCode).toBe(
        403,
      );
      await send('PUT', `/api/channels/${voiceId}/permissions`, ownerCookie, {
        subjectType: 'everyone',
        join: 'deny',
      });
      expect((await send('POST', `/api/calls/channel/${voiceId}/token`, guestCookie, {})).statusCode).toBe(
        403,
      );
      await send('PUT', `/api/channels/${voiceId}/permissions`, ownerCookie, {
        subjectType: 'member',
        subjectId: guestId,
        join: 'allow',
      });
      const permitted = await send('POST', `/api/calls/channel/${voiceId}/token`, guestCookie, {});
      expect(permitted.statusCode).toBe(200);
      expect(permitted.json().url).toBe(config.wsUrl);
      const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(permitted.json().token);
      expect(claims.video).toMatchObject({
        room: `nexus-channel-${voiceId}`,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
        canUpdateOwnMetadata: false,
      });
      expect(claims.sub).toBe(`nexus-user-${guestId}`);
      const metadata = JSON.parse(claims.metadata!);
      expect(metadata).toMatchObject({
        nexusUserId: guestId,
        sessionNonce: expect.stringMatching(/^[a-f0-9-]{36}$/),
        sessionProof: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(metadata).not.toHaveProperty('sessionHash');
      const secondToken = await send('POST', `/api/calls/channel/${voiceId}/token`, guestCookie, {});
      const secondClaims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(
        secondToken.json().token,
      );
      expect(secondClaims.sub).toBe(claims.sub);
      expect(JSON.parse(secondClaims.metadata!).sessionProof).not.toBe(metadata.sessionProof);
      const payload = JSON.parse(Buffer.from(permitted.json().token.split('.')[1], 'base64url').toString());
      expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
      expect(payload.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 60);
      const remoteBootstrap = await send(
        'GET',
        '/api/bootstrap',
        guestCookie,
        undefined,
        'nexus.example.test',
      );
      expect(remoteBootstrap.json().calling).toEqual({
        sfuAvailable: false,
        callMessages: true,
        voicePresence: true,
        recordingConsent: true,
        broadcasts: true,
      });
      const remoteToken = await send(
        'POST',
        `/api/calls/channel/${voiceId}/token`,
        guestCookie,
        {},
        'nexus.example.test',
      );
      expect(remoteToken.statusCode).toBe(503);
      expect(remoteToken.json().error).toMatch(/public WSS URL/);
    } finally {
      await service.stop();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('offers a configured WSS media URL to remote callers', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexus-livekit-wss-'));
    const service = await createNexusServer({
      dataDir: folder,
      publicOrigin: 'https://nexus.example.test',
      registrationMode: 'open',
      livekit: {
        httpUrl: 'https://voice.example.test',
        wsUrl: 'wss://voice.example.test',
        apiKey: 'remote-key',
        apiSecret: 'test-secret-long-enough-for-jwt-signing',
      },
    });
    try {
      const account = await service.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { host: 'nexus.example.test', origin: 'https://nexus.example.test' },
        payload: { username: 'remote', displayName: 'Remote', password: 'test-password-123' },
      });
      const cookie = account.headers['set-cookie']!.toString().split(';')[0];
      const created = await service.app.inject({
        method: 'POST',
        url: '/api/servers',
        headers: { host: 'nexus.example.test', origin: 'https://nexus.example.test', cookie },
        payload: { name: 'Remote voice' },
      });
      const voice = await service.app.inject({
        method: 'POST',
        url: `/api/servers/${created.json().id}/channels`,
        headers: { host: 'nexus.example.test', origin: 'https://nexus.example.test', cookie },
        payload: { name: 'voice', type: 'voice' },
      });
      const bootstrap = await service.app.inject({
        method: 'GET',
        url: '/api/bootstrap',
        headers: { host: 'nexus.example.test', cookie },
      });
      expect(bootstrap.json().calling).toEqual({
        sfuAvailable: true,
        callMessages: true,
        voicePresence: true,
        recordingConsent: true,
        broadcasts: true,
      });
      const token = await service.app.inject({
        method: 'POST',
        url: `/api/calls/channel/${voice.json().id}/token`,
        headers: { host: 'nexus.example.test', origin: 'https://nexus.example.test', cookie },
        payload: {},
      });
      expect(token.statusCode).toBe(200);
      expect(token.json().url).toBe('wss://voice.example.test');
    } finally {
      await service.stop();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('database migrations', () => {
  it('backfills legacy conversation receipts from explicit read bookmarks', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexus-receipt-upgrade-'));
    const legacy = new DatabaseSync(join(folder, 'nexus.db'));
    legacy.exec(
      'PRAGMA foreign_keys = ON; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    for (let index = 0; index < 4; index++) {
      legacy.exec(migrations[index]);
      legacy
        .prepare('INSERT INTO schema_migrations (version,applied_at) VALUES (?,?)')
        .run(index + 1, Date.now());
    }
    const senderId = randomUUID();
    const receiverId = randomUUID();
    const conversationId = randomUUID();
    const oldReadId = randomUUID();
    const unreadId = randomUUID();
    for (const [id, username] of [
      [senderId, 'legacy_sender'],
      [receiverId, 'legacy_receiver'],
    ])
      legacy
        .prepare('INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
        .run(id, username, username, 'hash', 100);
    legacy
      .prepare("INSERT INTO conversations (id,kind,created_at) VALUES (?,'dm',?)")
      .run(conversationId, 200);
    legacy
      .prepare('INSERT INTO conversation_members (conversation_id,user_id,last_read) VALUES (?,?,?)')
      .run(conversationId, senderId, 0);
    legacy
      .prepare('INSERT INTO conversation_members (conversation_id,user_id,last_read) VALUES (?,?,?)')
      .run(conversationId, receiverId, 1500);
    for (const [id, createdAt] of [
      [oldReadId, 1000],
      [unreadId, 2000],
    ])
      legacy
        .prepare(
          "INSERT INTO messages (id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'conversation',?,?,?,?)",
        )
        .run(id, conversationId, senderId, 'Legacy message', createdAt);
    legacy.close();
    const upgraded = await createNexusServer({ dataDir: folder });
    try {
      const rows = upgraded.database.sqlite
        .prepare(
          'SELECT message_id,delivered_at,read_at FROM message_receipts WHERE user_id=? ORDER BY message_id',
        )
        .all(receiverId) as { message_id: string; delivered_at: number | null; read_at: number | null }[];
      expect(rows).toHaveLength(2);
      expect(rows.find((item) => item.message_id === oldReadId)).toMatchObject({
        delivered_at: 1500,
        read_at: 1500,
      });
      expect(rows.find((item) => item.message_id === unreadId)).toMatchObject({
        delivered_at: null,
        read_at: null,
      });
      expect(
        upgraded.database.sqlite
          .prepare('SELECT manual_unread FROM conversation_members WHERE conversation_id=? AND user_id=?')
          .get(conversationId, receiverId),
      ).toEqual({ manual_unread: 0 });
    } finally {
      await upgraded.stop();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps accounts and the schema after reopening the same local folder', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexus-reopen-'));
    const first = await createNexusServer({ dataDir: folder });
    const account = await first.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'persisted', displayName: 'Persisted', password: 'test-password-123' },
    });
    const cookie = account.headers['set-cookie']?.toString().split(';')[0];
    const created = await first.app.inject({
      method: 'POST',
      url: '/api/servers',
      headers: { cookie },
      payload: { name: 'Archive' },
    });
    const channelId = created.json().channelId as string;
    const root = await first.app.inject({
      method: 'POST',
      url: `/api/messages/channel/${channelId}`,
      headers: { cookie },
      payload: { body: 'Persistent root', clientNonce: randomUUID() },
    });
    const rootId = root.json().id as string;
    const reply = await first.app.inject({
      method: 'POST',
      url: `/api/threads/${rootId}`,
      headers: { cookie },
      payload: { body: 'Persistent reply', clientNonce: randomUUID() },
    });
    expect(reply.statusCode).toBe(200);
    await first.stop();
    const second = await createNexusServer({ dataDir: folder });
    const bootstrap = await second.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie } });
    expect(bootstrap.json().me.username).toBe('persisted');
    const thread = await second.app.inject({
      method: 'GET',
      url: `/api/threads/${rootId}`,
      headers: { cookie },
    });
    expect(thread.json().messages[0].body).toBe('Persistent reply');
    expect(thread.json().root.threadReplyCount).toBe(1);
    expect(second.database.sqlite.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual({
      n: migrations.length,
    });
    await second.stop();
    rmSync(folder, { recursive: true, force: true });
  });

  it('upgrades an existing version 2 database without losing its schema', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexus-upgrade-'));
    const old = new DatabaseSync(join(folder, 'nexus.db'));
    old.exec(
      'PRAGMA foreign_keys = ON; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    for (let index = 0; index < 2; index++) {
      old.exec(migrations[index]);
      old
        .prepare('INSERT INTO schema_migrations (version,applied_at) VALUES (?,?)')
        .run(index + 1, Date.now());
    }
    old.close();
    const upgraded = await createNexusServer({ dataDir: folder });
    expect(upgraded.database.sqlite.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual({
      n: migrations.length,
    });
    expect(
      upgraded.database.sqlite
        .prepare("SELECT name FROM pragma_table_info('messages') WHERE name='thread_root_id'")
        .get(),
    ).toEqual({ name: 'thread_root_id' });
    await upgraded.stop();
    rmSync(folder, { recursive: true, force: true });
  });
});
