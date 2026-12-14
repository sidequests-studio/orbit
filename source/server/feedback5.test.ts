import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { createNexusServer, HOST_PRIVACY } from './index';
import { isPrivateAddress } from './linkPreview';

function nextEvent<T>(socket: Socket, name: string) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} was not delivered`)), 3_000);
    socket.once(name, (event: T) => {
      clearTimeout(timer);
      resolve(event);
    });
  });
}

// #27 away → idle for others, #39 ringing one person into a running call and hearing how it ended.
test('0.53: away shows as idle to others; ringing someone into a call and how it ends', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-f5-sockets-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  try {
    const register = async (username: string) => {
      const response = await host.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const [ana, ben, cal] = await Promise.all(['f5s_ana', 'f5s_ben', 'f5s_cal'].map(register));
    const group = await host.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: ana.cookie },
      payload: { userIds: [ben.id, cal.id] },
    });
    const groupId = group.json().id as string;
    const address = await host.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const [anaSocket, benSocket, calSocket] = await Promise.all(
      [ana, ben, cal].map((p) => connectUser(p.cookie)),
    );

    // Away: the others hear it, and the people list says so; back again.
    const benAway = nextEvent<{ userId: string; away: boolean }>(anaSocket, 'presence:away');
    benSocket.emit('presence:away', { away: true });
    expect(await benAway).toEqual({ userId: ben.id, away: true });
    const seen = (
      await host.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie: ana.cookie } })
    ).json();
    expect(seen.users.find((user: { id: string }) => user.id === ben.id)).toMatchObject({ away: true });
    const benBack = nextEvent<{ userId: string; away: boolean }>(anaSocket, 'presence:away');
    benSocket.emit('presence:away', { away: false });
    expect(await benBack).toEqual({ userId: ben.id, away: false });

    // Ringing only Cal into Ana's running call: Ben isn't rung; Cal declines and Ana hears about it.
    expect(await anaSocket.emitWithAck('call:join', { type: 'conversation', id: groupId })).toMatchObject({
      peers: expect.any(Array),
    });
    let benRang = false;
    benSocket.on('call:incoming', () => (benRang = true));
    const calRinging = nextEvent<{ invitationId: string }>(calSocket, 'call:incoming');
    const ack = (await anaSocket.emitWithAck('call:invite', {
      conversationId: groupId,
      video: false,
      userIds: [cal.id],
    })) as { ok: boolean; invitationId: string; recipientIds: string[]; expiresAt: number };
    expect(ack).toMatchObject({ ok: true, recipientIds: [cal.id], expiresAt: expect.any(Number) });
    expect((await calRinging).invitationId).toBe(ack.invitationId);
    const ended = nextEvent<{ userId: string; reason: string; invitationId: string }>(
      anaSocket,
      'call:ring-ended',
    );
    expect(
      await calSocket.emitWithAck('call:resolve', { invitationId: ack.invitationId, decision: 'decline' }),
    ).toEqual({ ok: true });
    expect(await ended).toMatchObject({ userId: cal.id, reason: 'declined', invitationId: ack.invitationId });
    expect(benRang).toBe(false);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);

// 0.53 (feedback list 5): link previews reach ordinary websites, groups (adding friends, what members may
// do, anyone renames), server mutes, username changes, scheduled messages, clearing Notes to self.

test('0.53: only private and local addresses are refused by the link previewer', () => {
  // 0.50–0.52 refused every IPv4 address (a mapped-IPv6 rule matched them all), so no preview ever showed.
  for (const address of ['140.82.112.3', '142.250.74.46', '::ffff:140.82.112.3', '2606:4700::1111'])
    expect(isPrivateAddress(address), address).toBe(false);
  for (const address of [
    '10.0.0.1',
    '127.0.0.1',
    '192.168.1.5',
    '172.16.4.2',
    '169.254.1.1',
    '100.64.0.1',
    '::1',
    'fe80::1',
    'fd00::1',
    '::ffff:10.0.0.1',
    '::ffff:a00:1',
    '::ffff:127.0.0.1',
  ])
    expect(isPrivateAddress(address), address).toBe(true);
});

test('0.53: groups, server mutes, usernames, scheduled messages, clearing notes', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-f5-'));
  const host = await createNexusServer({ dataDir, port: 0, privacy: HOST_PRIVACY });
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
      username,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  type Person = Awaited<ReturnType<typeof register>>;
  const befriend = async (a: Person, b: Person) => {
    await request('POST', '/api/friends/requests', a.cookie, { username: b.username });
    await request('POST', `/api/friends/${a.id}/accept`, b.cookie);
  };
  const bootstrap = async (person: Person) => (await request('GET', '/api/bootstrap', person.cookie)).json();
  const messages = async (person: Person, type: string, id: string) =>
    (await request('GET', `/api/messages/${type}/${id}`, person.cookie)).json().messages as {
      id: string;
      body: string;
      deletedAt: number | null;
      event?: { type: string; actorId: string; targetIds?: string[] };
    }[];
  try {
    const ana = await register('f5_ana');
    const ben = await register('f5_ben');
    const cal = await register('f5_cal');
    const dee = await register('f5_dee');
    expect((await bootstrap(ana)).features).toEqual(
      expect.arrayContaining(['group-members', 'server-mute', 'username-change', 'scheduled-messages']),
    );
    await befriend(ana, ben);
    await befriend(ana, cal);
    await befriend(ben, cal);

    // #9: a group is only for friends.
    const notFriends = await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id, dee.id] });
    expect(notFriends.statusCode).toBe(403);
    expect(notFriends.json().error).toMatch(/only start a chat with your friends/i);
    const created = await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id] });
    expect(created.statusCode).toBe(200);
    const group = await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id, cal.id] });
    const groupId = group.json().id as string;
    const groupOf = async (person: Person) =>
      (await bootstrap(person)).conversations.find((entry: { id: string }) => entry.id === groupId);
    expect(await groupOf(ana)).toMatchObject({ kind: 'group', membersCanAdd: true, membersCanEdit: true });

    // #23: anyone in the group may rename it while the owner allows it.
    expect(
      (await request('PATCH', `/api/conversations/${groupId}`, ben.cookie, { name: 'Ben named it' }))
        .statusCode,
    ).toBe(200);
    // #8: adding people. Only friends; nobody twice.
    const deeFriendOfBen = await request('POST', `/api/conversations/${groupId}/members`, ben.cookie, {
      userIds: [dee.id],
    });
    expect(deeFriendOfBen.statusCode).toBe(403);
    await befriend(ben, dee);
    const added = await request('POST', `/api/conversations/${groupId}/members`, ben.cookie, {
      userIds: [dee.id],
    });
    expect(added.statusCode).toBe(200);
    expect((await groupOf(dee))?.members.map((member: { id: string }) => member.id).sort()).toEqual(
      [ana.id, ben.id, cal.id, dee.id].sort(),
    );
    const again = await request('POST', `/api/conversations/${groupId}/members`, ben.cookie, {
      userIds: [dee.id],
    });
    expect(again.statusCode).toBe(400);
    expect((await messages(ana, 'conversation', groupId)).map((message) => message.event?.type)).toContain(
      'added',
    );

    // The owner decides: only the owner adds people and changes the name and picture.
    expect(
      (
        await request('PATCH', `/api/conversations/${groupId}`, ben.cookie, {
          membersCanAdd: false,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await request('PATCH', `/api/conversations/${groupId}`, ana.cookie, {
          membersCanAdd: false,
          membersCanEdit: false,
        })
      ).statusCode,
    ).toBe(200);
    expect(await groupOf(ben)).toMatchObject({ membersCanAdd: false, membersCanEdit: false });
    const events = (await messages(ben, 'conversation', groupId)).map((message) => message.event?.type);
    expect(events).toContain('settings');
    expect(
      (await request('PATCH', `/api/conversations/${groupId}`, ben.cookie, { name: 'Nope' })).statusCode,
    ).toBe(403);
    await request('POST', `/api/conversations/${groupId}/members/${dee.id}/remove`, ana.cookie);
    expect(
      (await request('POST', `/api/conversations/${groupId}/members`, ben.cookie, { userIds: [dee.id] }))
        .statusCode,
    ).toBe(403);
    expect(
      (await request('PATCH', `/api/conversations/${groupId}`, ana.cookie, { name: 'Owner named it' }))
        .statusCode,
    ).toBe(200);

    // #20: muting a server, for a while or until unmuted; an end time in the past is refused.
    const server = (await request('POST', '/api/servers', ana.cookie, { name: 'Mute test' })).json();
    const serverId = server.id as string;
    const muteFor = async (until: number | null) =>
      request('PUT', `/api/servers/${serverId}/mute`, ana.cookie, { muted: true, until });
    expect((await muteFor(Date.now() - 1000)).statusCode).toBe(400);
    expect((await muteFor(null)).statusCode).toBe(200);
    const muted = (await bootstrap(ana)).servers.find((entry: { id: string }) => entry.id === serverId);
    expect(muted).toMatchObject({ muted: true, mutedUntil: null });
    const until = Date.now() + 60 * 60_000;
    await muteFor(until);
    expect(
      (await bootstrap(ana)).servers.find((entry: { id: string }) => entry.id === serverId),
    ).toMatchObject({
      muted: true,
      mutedUntil: until,
    });
    await request('PUT', `/api/servers/${serverId}/mute`, ana.cookie, { muted: false });
    expect(
      (await bootstrap(ana)).servers.find((entry: { id: string }) => entry.id === serverId).muted,
    ).toBeUndefined();
    expect(
      (await request('PUT', `/api/servers/${serverId}/mute`, dee.cookie, { muted: true })).statusCode,
    ).toBe(403);

    // #46: a new username once every 7 days; taken names refused; you sign in with the new one.
    expect((await request('PUT', '/api/me/username', cal.cookie, { username: 'f5_ana' })).statusCode).toBe(
      409,
    );
    const renamed = await request('PUT', '/api/me/username', cal.cookie, { username: 'f5_cally' });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().user.username).toBe('f5_cally');
    expect((await bootstrap(cal)).settings.usernameChangedAt).toBeGreaterThan(0);
    const tooSoon = await request('PUT', '/api/me/username', cal.cookie, { username: 'f5_cal2' });
    expect(tooSoon.statusCode).toBe(429);
    expect(tooSoon.json().error).toMatch(/again on/);
    const login = await request('POST', '/api/auth/login', '', {
      username: 'f5_cally',
      password: 'test-password-123',
    });
    expect(login.statusCode).toBe(200);

    // #37: scheduled messages — up to 7 days ahead, listed, cancelled, sent when due (once).
    const dm = created.json().id as string;
    const schedule = (sendAt: number, body = 'Later!') =>
      request('POST', '/api/scheduled', ana.cookie, { scopeType: 'conversation', scopeId: dm, body, sendAt });
    expect((await schedule(Date.now() + 8 * 24 * 60 * 60_000)).statusCode).toBe(400);
    expect((await schedule(Date.now() + 5_000)).statusCode).toBe(400);
    const first = (await schedule(Date.now() + 60 * 60_000, 'Cancel me')).json();
    const second = (await schedule(Date.now() + 2 * 60 * 60_000, 'Send me')).json();
    expect(
      (
        await request('POST', '/api/scheduled', dee.cookie, {
          scopeType: 'conversation',
          scopeId: dm,
          body: 'Not my chat',
          sendAt: Date.now() + 60 * 60_000,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await request('GET', '/api/scheduled', ana.cookie)).json().map((entry: { id: string }) => entry.id),
    ).toEqual([first.id, second.id]);
    expect((await request('DELETE', `/api/scheduled/${first.id}`, ana.cookie)).statusCode).toBe(200);
    expect((await request('DELETE', `/api/scheduled/${first.id}`, ben.cookie)).statusCode).toBe(404);
    host.database.sqlite
      .prepare('UPDATE scheduled_messages SET send_at=? WHERE id=?')
      .run(Date.now() - 1, second.id);
    host.sendDueScheduled();
    host.sendDueScheduled();
    const sent = (await messages(ben, 'conversation', dm)).filter((message) => message.body === 'Send me');
    expect(sent).toHaveLength(1);
    expect((await request('GET', '/api/scheduled', ana.cookie)).json()).toEqual([]);

    // #30: saving an edit without changing anything isn't an edit.
    const note = (
      await request('POST', `/api/messages/conversation/${dm}`, ana.cookie, {
        body: 'Same words',
        mentionRefs: [],
        clientNonce: crypto.randomUUID(),
      })
    ).json();
    const unchanged = await request('PATCH', `/api/messages/${note.id}`, ana.cookie, {
      body: 'Same words',
      mentionRefs: [],
    });
    expect(unchanged.json().editedAt).toBeNull();
    const changed = await request('PATCH', `/api/messages/${note.id}`, ana.cookie, {
      body: 'Other words',
      mentionRefs: [],
    });
    expect(changed.json().editedAt).toEqual(expect.any(Number));

    // #36: the details panel's Activity can ask for pings, calls and polls only.
    await request('POST', `/api/messages/conversation/${dm}`, ana.cookie, {
      body: `Hey @${ben.username}`,
      mentionRefs: [{ kind: 'user', id: ben.id, start: 4, end: 5 + ben.username.length }],
      clientNonce: crypto.randomUUID(),
    });
    const important = await request(
      'GET',
      `/api/messages/conversation/${dm}/activity?important=1`,
      ben.cookie,
    );
    expect(important.statusCode).toBe(200);
    const kinds = (important.json().items as { body: string; mentions: unknown[] }[]).map(
      (item) => item.body,
    );
    expect(kinds).toEqual([`Hey @${ben.username}`]);
    const everything = await request('GET', `/api/messages/conversation/${dm}/activity`, ben.cookie);
    expect(everything.json().items.length).toBeGreaterThan(1);

    // #26: clearing Notes to self deletes every note (and only your own notes chat).
    const self = (await request('POST', '/api/conversations/self', ana.cookie)).json().id as string;
    for (const body of ['one', 'two', 'three'])
      await request('POST', `/api/messages/conversation/${self}`, ana.cookie, {
        body,
        mentionRefs: [],
        clientNonce: crypto.randomUUID(),
      });
    const cleared = await request('POST', '/api/conversations/self/clear', ana.cookie);
    expect(cleared.json().removed).toBe(3);
    expect((await messages(ana, 'conversation', self)).every((message) => message.deletedAt !== null)).toBe(
      true,
    );
    expect((await messages(ben, 'conversation', dm)).some((message) => message.deletedAt === null)).toBe(
      true,
    );
  } finally {
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);
