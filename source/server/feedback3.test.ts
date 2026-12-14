import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { createNexusServer, HOST_PRIVACY } from './index';

// 0.40 (feedback list 3): receipts list and two-way receipts, the "for you" inbox and Clear all,
// mention badges, friends-only presence, DM rules, hidden chats behind a PIN, group owners,
// profile picture shapes.
test('0.40: receipts, inbox, badges, privacy rules, hidden chats, group owners, shapes', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-f3-'));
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
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  const send = (cookie: string, type: string, id: string, body: string, extra: object = {}) =>
    request('POST', `/api/messages/${type}/${id}`, cookie, {
      body,
      mentionRefs: [],
      clientNonce: crypto.randomUUID(),
      ...extra,
    });
  const bootstrap = async (cookie: string) => (await request('GET', '/api/bootstrap', cookie)).json();
  const befriend = async (a: { cookie: string }, bUsername: string, b: { cookie: string }, aId: string) => {
    await request('POST', '/api/friends/requests', a.cookie, { username: bUsername });
    await request('POST', `/api/friends/${aId}/accept`, b.cookie);
  };
  try {
    const ana = await register('f3_ana');
    const ben = await register('f3_ben');
    const cal = await register('f3_cal');
    const dee = await register('f3_dee');
    expect((await bootstrap(ana.cookie)).features).toEqual(
      expect.arrayContaining([
        'inbox-for-you',
        'receipts-list',
        'hidden-pin',
        'dm-rules',
        'friends-only-presence',
      ]),
    );

    // DM rules: strangers can't start a chat; friends can (1.0.2: server-mates only once they're friends).
    const stranger = await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id] });
    expect(stranger.statusCode).toBe(403);
    expect(stranger.json().error).toMatch(/only start a chat with your friends/);
    await befriend(ana, 'f3_ben', ben, ana.id);
    const dm = (await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id] })).json();
    const created = await request('POST', '/api/servers', ana.cookie, { name: 'Feedback Three' });
    const serverId = created.json().id as string;
    const channelId = created.json().channelId as string;
    const invite = (await request('POST', `/api/servers/${serverId}/invites`, ana.cookie)).json();
    await request('POST', `/api/invites/${invite.code}/join`, cal.cookie);
    expect((await request('POST', '/api/conversations', ana.cookie, { userIds: [cal.id] })).statusCode).toBe(
      403,
    );

    // Friends-only presence: Cal shares a server but isn't a friend, so sees no activity or status.
    await request('PATCH', '/api/me', ana.cookie, { activityText: 'Testing 0.40' });
    const seenByCal = (await bootstrap(cal.cookie)).users.find((user: { id: string }) => user.id === ana.id);
    expect(seenByCal).toMatchObject({ status: 'invisible', activityText: '' });
    const seenByBen = (await bootstrap(ben.cookie)).users.find((user: { id: string }) => user.id === ana.id);
    expect(seenByBen).toMatchObject({ status: 'online', activityText: 'Testing 0.40' });

    // Receipts list: only the sender may look; two-way receipts.
    const hello = (await send(ana.cookie, 'conversation', dm.id, 'hello ben')).json();
    await request('POST', `/api/reads/conversation/${dm.id}`, ben.cookie, { messageIds: [hello.id] });
    expect((await request('GET', `/api/messages/${hello.id}/receipts`, ben.cookie)).statusCode).toBe(403);
    const receipts = (await request('GET', `/api/messages/${hello.id}/receipts`, ana.cookie)).json();
    expect(receipts.readHidden).toBe(false);
    expect(receipts.receipts).toMatchObject([{ userId: ben.id }]);
    expect(receipts.receipts[0].readAt).toEqual(expect.any(Number));
    await request('PATCH', '/api/settings', ana.cookie, { readReceipts: false });
    const own = (await request('GET', `/api/messages/conversation/${dm.id}`, ana.cookie))
      .json()
      .messages.find((message: { id: string }) => message.id === hello.id);
    expect(own.delivery).toMatchObject({ state: 'delivered', readCount: 0, readHidden: true });
    expect((await request('GET', `/api/messages/${hello.id}/receipts`, ana.cookie)).json()).toMatchObject({
      readHidden: true,
      receipts: [{ userId: ben.id, readAt: null }],
    });
    await request('PATCH', '/api/settings', ana.cookie, { readReceipts: true });

    // "For you" inbox: a plain message isn't in it; a reply to you and a mention are; Clear all empties it.
    const plain = (await send(ben.cookie, 'conversation', dm.id, 'just chatting')).json();
    const reply = (
      await send(ben.cookie, 'conversation', dm.id, 'answering you', { replyTo: hello.id })
    ).json();
    const inbox = async () =>
      (await request('GET', '/api/notifications?forYou=1', ana.cookie))
        .json()
        .items.map((item: { message: { id: string } }) => item.message.id);
    expect(await inbox()).toEqual([reply.id]);
    expect((await request('GET', '/api/notifications', ana.cookie)).json().items.length).toBeGreaterThan(1);
    expect(plain.id).not.toBe(reply.id);
    // Badges: the reply counts as a mention-like unread; the plain message doesn't.
    const anaDm = (await bootstrap(ana.cookie)).conversations.find(
      (item: { id: string }) => item.id === dm.id,
    );
    expect(anaDm).toMatchObject({ mentions: 1 });
    expect(anaDm.unread).toBeGreaterThanOrEqual(2);
    expect((await request('POST', '/api/notifications/clear', ana.cookie)).statusCode).toBe(200);
    expect(await inbox()).toEqual([]);
    const text = 'hey @f3_ana look';
    const start = text.indexOf('@f3_ana');
    await send(cal.cookie, 'channel', channelId, text, {
      mentionRefs: [{ kind: 'user', id: ana.id, start, end: start + '@f3_ana'.length }],
    });
    expect(await inbox()).toHaveLength(1);
    const channel = (await bootstrap(ana.cookie)).servers[0].channels.find(
      (item: { id: string }) => item.id === channelId,
    );
    expect(channel).toMatchObject({ mentions: 1 });

    // Hidden chats behind a PIN.
    expect((await request('PUT', '/api/hidden-chats/pin', ana.cookie, { pin: '12' })).statusCode).toBe(400);
    expect((await request('PUT', '/api/hidden-chats/pin', ana.cookie, { pin: '4321' })).statusCode).toBe(200);
    expect((await request('PUT', '/api/hidden-chats/pin', ana.cookie, { pin: '9999' })).statusCode).toBe(403);
    await request('PATCH', `/api/conversations/${dm.id}`, ana.cookie, { hidden: true });
    await send(ben.cookie, 'conversation', dm.id, 'are you hiding me?');
    let mine = await bootstrap(ana.cookie);
    expect(mine.conversations.some((item: { id: string }) => item.id === dm.id)).toBe(false);
    expect(mine.settings.hiddenChats).toEqual({ pinSet: true, ids: [dm.id] });
    expect((await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id] })).statusCode).toBe(
      423,
    );
    expect((await request('POST', '/api/hidden-chats/open', ana.cookie, { pin: '0000' })).statusCode).toBe(
      403,
    );
    const opened = await request('POST', '/api/hidden-chats/open', ana.cookie, { pin: '4321' });
    expect(opened.json().map((item: { id: string }) => item.id)).toEqual([dm.id]);
    expect(
      (await request('POST', '/api/hidden-chats/pin/remove', ana.cookie, { pin: '4321' })).statusCode,
    ).toBe(200);
    mine = await bootstrap(ana.cookie);
    expect(mine.settings.hiddenChats).toEqual({ pinSet: false, ids: [] });

    // Group owners: whoever starts the group owns it. 0.53: everyone may rename it unless the owner
    // turns that off (then only they rename it).
    await befriend(ana, 'f3_dee', dee, ana.id);
    const group = (
      await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id, dee.id], name: 'Trio' })
    ).json();
    const groupRow = (await bootstrap(ben.cookie)).conversations.find(
      (item: { id: string }) => item.id === group.id,
    );
    expect(groupRow).toMatchObject({ kind: 'group', ownerId: ana.id, iconUrl: null });
    expect(
      (await request('PATCH', `/api/conversations/${group.id}`, ben.cookie, { name: 'Ben was here' }))
        .statusCode,
    ).toBe(200);
    expect(
      (await request('PATCH', `/api/conversations/${group.id}`, ana.cookie, { membersCanEdit: false }))
        .statusCode,
    ).toBe(200);
    expect(
      (await request('PATCH', `/api/conversations/${group.id}`, ben.cookie, { name: 'Taken over' }))
        .statusCode,
    ).toBe(403);
    expect(
      (await request('PATCH', `/api/conversations/${group.id}`, ana.cookie, { name: 'Renamed' })).statusCode,
    ).toBe(200);
    expect(
      (await bootstrap(dee.cookie)).conversations.find((item: { id: string }) => item.id === group.id).name,
    ).toBe('Renamed');

    // Profile picture shapes.
    expect((await request('PATCH', '/api/me', ana.cookie, { avatarShape: 'pyramid' })).statusCode).toBe(400);
    expect((await request('PATCH', '/api/me', ana.cookie, { avatarShape: 'star' })).statusCode).toBe(200);
    expect((await bootstrap(ana.cookie)).me.avatarShape).toBe('star');
    expect(
      (await bootstrap(ben.cookie)).users.find((user: { id: string }) => user.id === ana.id).avatarShape,
    ).toBe('star');

    // Unfriended and no shared server: the old chat refuses new messages.
    await request('DELETE', `/api/friends/${ben.id}`, ana.cookie);
    const refused = await send(ana.cookie, 'conversation', dm.id, 'still there?');
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toMatch(/not friends/);
  } finally {
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 60_000);
