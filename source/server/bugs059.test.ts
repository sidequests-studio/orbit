// The 0.59.0 bug list. Item numbers are the reports' numbers.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import { createLinkPreviewer } from './linkPreview';

type Account = { id: string; cookie: string };

async function host(prefix: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-bugs059-${prefix}-`));
  const server = await createNexusServer({ dataDir, port: 0 });
  const call = async (who: Account, method: string, url: string, payload?: unknown) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { host: 'localhost', cookie: who.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  const register = async (username: string): Promise<Account> => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: 'localhost' },
      payload: { username, displayName: username, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    return { id: response.json().user.id, cookie: response.headers['set-cookie']!.toString().split(';')[0] };
  };
  const sockets: Socket[] = [];
  const done = async () => {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  };
  return { server, call, register, sockets, done };
}

async function friends(ctx: Awaited<ReturnType<typeof host>>, a: Account, b: Account, bName: string) {
  expect((await ctx.call(a, 'POST', '/api/friends/requests', { username: bName })).status).toBe(200);
  expect((await ctx.call(b, 'POST', `/api/friends/${a.id}/accept`)).status).toBe(200);
}

function live(address: string, who: Account, sockets: Socket[]) {
  const socket = connect(address, { extraHeaders: { cookie: who.cookie }, transports: ['websocket'] });
  sockets.push(socket);
  const events: { name: string; value: any }[] = [];
  socket.onAny((name, value) => events.push({ name, value }));
  const ready = new Promise<void>((resolve, reject) => {
    socket.once('voice:snapshot', () => resolve());
    socket.once('connect_error', reject);
  });
  return { socket, events, ready };
}

test('#2.3: everyone who sees a call sees who is talking in it (muted people never count)', async () => {
  const ctx = await host('speak');
  try {
    const [owner, member, hidden] = await Promise.all(['spk_own', 'spk_mem', 'spk_hid'].map(ctx.register));
    const created = (await ctx.call(owner, 'POST', '/api/servers', { name: 'Speak' })).body;
    const invite = (await ctx.call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body;
    for (const person of [member, hidden])
      expect((await ctx.call(person, 'POST', `/api/invites/${invite.code}/join`, {})).status).toBe(200);
    const voiceId = (
      await ctx.call(owner, 'POST', `/api/servers/${created.id}/channels`, { name: 'lounge', type: 'voice' })
    ).body.id as string;
    await ctx.call(owner, 'PUT', `/api/channels/${voiceId}/permissions`, {
      subjectType: 'member',
      subjectId: hidden.id,
      view: 'deny',
    });
    expect((await ctx.call(owner, 'GET', '/api/bootstrap')).body.features).toContain('voice-speaking');
    const address = await ctx.server.start();
    const [ownerSide, memberSide, hiddenSide] = [owner, member, hidden].map((who) =>
      live(address, who, ctx.sockets),
    );
    await Promise.all([ownerSide.ready, memberSide.ready, hiddenSide.ready]);
    await ownerSide.socket.emitWithAck('call:join', { type: 'channel', id: voiceId });
    const talking = (side: typeof memberSide) =>
      side.events.filter((event) => event.name === 'voice:speaking').map((event) => event.value);

    // The member (not in the call) hears that the owner talks, and stops; the hidden person hears nothing.
    ownerSide.socket.emit('voice:speaking', { type: 'channel', id: voiceId, speaking: true });
    await vi.waitFor(() =>
      expect(talking(memberSide)).toEqual([
        { type: 'channel', id: voiceId, userId: owner.id, speaking: true },
      ]),
    );
    // Someone who joins later learns it from the snapshot.
    const late = live(address, member, ctx.sockets);
    const snapshot = await new Promise<any[]>((resolve) => late.socket.once('voice:snapshot', resolve));
    expect(snapshot[0].members[0]).toMatchObject({ userId: owner.id, speaking: true });
    // Repeats change nothing; muting ends talking (and a muted person can't start).
    ownerSide.socket.emit('voice:speaking', { type: 'channel', id: voiceId, speaking: true });
    ownerSide.socket.emit('voice:self', {
      type: 'channel',
      id: voiceId,
      muted: true,
      deafened: false,
      cameraOn: false,
      screenSharing: false,
    });
    await vi.waitFor(() =>
      expect(
        memberSide.events.some(
          (event) =>
            event.name === 'voice:state' &&
            event.value.members[0]?.muted &&
            !('speaking' in event.value.members[0]),
        ),
      ).toBe(true),
    );
    ownerSide.socket.emit('voice:speaking', { type: 'channel', id: voiceId, speaking: true });
    // Not in the call, or a wrong shape: ignored.
    memberSide.socket.emit('voice:speaking', { type: 'channel', id: voiceId, speaking: true });
    ownerSide.socket.emit('voice:speaking', { type: 'channel', id: voiceId, speaking: 'yes' });
    await ownerSide.socket.emitWithAck('call:join', { type: 'channel', id: 'not-a-room' });
    await memberSide.socket.emitWithAck('call:join', { type: 'channel', id: 'not-a-room' });
    await hiddenSide.socket.emitWithAck('call:join', { type: 'channel', id: 'not-a-room' });
    expect(talking(memberSide)).toHaveLength(1);
    expect(talking(hiddenSide)).toEqual([]);
  } finally {
    await ctx.done();
  }
});

test('#5: while you are invisible nobody sees the game you play (you still do)', async () => {
  const ctx = await host('invis');
  try {
    const [amy, bob] = await Promise.all(['inv_amy', 'inv_bob'].map(ctx.register));
    await friends(ctx, amy, bob, 'inv_bob');
    const game = {
      key: 'exe:valorant-win64-shipping.exe',
      name: 'VALORANT',
      storeUrl: 'https://playvalorant.com',
    };
    expect((await ctx.call(bob, 'PUT', '/api/games/playing', { game })).status).toBe(200);
    const seen = async () =>
      (await ctx.call(amy, 'GET', '/api/bootstrap')).body.users.find((user: any) => user.id === bob.id);
    expect((await seen()).playing).toMatchObject({ name: 'VALORANT' });
    const listed = async (who: Account) =>
      ((await ctx.call(who, 'GET', `/api/users/${bob.id}/games`)).body.games as { name: string }[]).map(
        (entry) => entry.name,
      );
    expect(await listed(amy)).toEqual(['VALORANT']);
    expect((await ctx.call(bob, 'PATCH', '/api/me', { status: 'invisible' })).status).toBe(200);
    expect((await seen()).playing).toBeNull();
    // Not in their games list either (its "last played" and time would give it away); they still see it.
    expect(await listed(amy)).toEqual([]);
    expect(await listed(bob)).toEqual(['VALORANT']);
    expect((await ctx.call(bob, 'PATCH', '/api/me', { status: 'online' })).status).toBe(200);
    expect((await seen()).playing).toMatchObject({ name: 'VALORANT' });
    expect(await listed(amy)).toEqual(['VALORANT']);
  } finally {
    await ctx.done();
  }
});

test('#11: you change only your own nickname; servers can stop members; friends get nicknames only you see', async () => {
  const ctx = await host('nick');
  try {
    const [owner, member, admin, stranger] = await Promise.all(
      ['nk_own', 'nk_mem', 'nk_adm', 'nk_str'].map(ctx.register),
    );
    const created = (await ctx.call(owner, 'POST', '/api/servers', { name: 'Names' })).body;
    const invite = (await ctx.call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body;
    for (const person of [member, admin])
      expect((await ctx.call(person, 'POST', `/api/invites/${invite.code}/join`, {})).status).toBe(200);
    await ctx.call(owner, 'PATCH', `/api/servers/${created.id}/members/${admin.id}`, { memberRole: 'admin' });
    const nick = (who: Account, nickname: string) =>
      ctx.call(who, 'PUT', `/api/nicknames/server/${created.id}/${who.id}`, { nickname });
    const shown = async () => (await ctx.call(owner, 'GET', '/api/bootstrap')).body.servers[0];
    expect((await nick(member, 'Memo')).status).toBe(200);
    expect((await nick(admin, 'Addy')).status).toBe(200);
    expect((await shown()).nicknamesLocked).toBe(false);

    // The server stops members: their nicknames stop showing and they can't set one; admins still can.
    const rule = (who: Account, membersMayChange: boolean) =>
      ctx.call(who, 'PUT', `/api/servers/${created.id}/nickname-rule`, { membersMayChange });
    expect((await rule(member, false)).status).toBe(403);
    expect((await rule(admin, false)).status).toBe(200);
    expect(await shown()).toMatchObject({ nicknamesLocked: true, nicknames: { [admin.id]: 'Addy' } });
    expect((await nick(member, 'Memo2')).status).toBe(403);
    expect((await nick(admin, 'Ad')).status).toBe(200);
    expect((await rule(owner, true)).status).toBe(200);
    expect((await shown()).nicknames).toEqual({ [member.id]: 'Memo', [admin.id]: 'Ad' });

    // A friend's nickname: friends only, only you see it, empty takes it away.
    const friendNick = (who: Account, target: string, nickname: string) =>
      ctx.call(who, 'PUT', `/api/friend-nicknames/${target}`, { nickname });
    expect((await friendNick(owner, stranger.id, 'Stranger')).status).toBe(403);
    expect((await friendNick(owner, owner.id, 'Me')).status).toBe(400);
    await friends(ctx, owner, member, 'nk_mem');
    expect((await friendNick(owner, member.id, '  Best   friend ')).status).toBe(200);
    expect((await ctx.call(owner, 'GET', '/api/bootstrap')).body.settings.friendNicknames).toEqual({
      [member.id]: 'Best friend',
    });
    expect((await ctx.call(member, 'GET', '/api/bootstrap')).body.settings.friendNicknames).toEqual({});
    expect((await friendNick(owner, member.id, '')).status).toBe(200);
    expect((await ctx.call(owner, 'GET', '/api/bootstrap')).body.settings.friendNicknames).toEqual({});
  } finally {
    await ctx.done();
  }
});

test('#9: a reminder that went off stays in its chat for you (and only you) until you dismiss it', async () => {
  const ctx = await host('remind');
  try {
    const [amy, bob] = await Promise.all(['rm_amy', 'rm_bob'].map(ctx.register));
    const dm = (await ctx.call(amy, 'POST', '/api/conversations', { userIds: [bob.id] })).body;
    const created = (
      await ctx.call(amy, 'POST', '/api/reminders', {
        scopeType: 'conversation',
        scopeId: dm.id,
        text: 'Call the dentist',
        dueAt: Date.now() + 60_000,
      })
    ).body;
    const delivered = (who: Account) =>
      ctx.call(who, 'GET', `/api/reminders/delivered/conversation/${dm.id}`);
    expect((await delivered(amy)).body).toEqual([]);
    // It comes due; amy's app connects and gets it.
    ctx.server.database.sqlite
      .prepare('UPDATE reminders SET due_at=? WHERE id=?')
      .run(Date.now() - 1, created.id);
    const address = await ctx.server.start();
    const amySide = live(address, amy, ctx.sockets);
    await vi.waitFor(() => expect(amySide.events.some((event) => event.name === 'reminder:due')).toBe(true));
    const shown = (await delivered(amy)).body;
    expect(shown).toMatchObject([
      { id: created.id, text: 'Call the dentist', deliveredAt: expect.any(Number) },
    ]);
    expect((await delivered(bob)).body).toEqual([]);
    expect((await ctx.call(bob, 'DELETE', `/api/reminders/${created.id}`)).status).toBe(404);
    expect((await ctx.call(amy, 'DELETE', `/api/reminders/${created.id}`)).status).toBe(200);
    expect((await delivered(amy)).body).toEqual([]);
  } finally {
    await ctx.done();
  }
});

test('#2.5: a picture a chat shows is fetched once for everyone, not once per viewer', async () => {
  let fetched = 0;
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
  const site = createServer((_request, response) => {
    fetched++;
    response.writeHead(200, { 'content-type': 'image/png' });
    response.end(PNG);
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  try {
    const previews = createLinkPreviewer({ allowPrivate: true });
    const preview = await previews.preview(
      `http://127.0.0.1:${(site.address() as AddressInfo).port}/cat.png`,
    );
    const picture = new URL(preview!.image!, 'http://x');
    const [u, s] = [picture.searchParams.get('u')!, picture.searchParams.get('s')!];
    const before = fetched;
    // Three people at once, then three more later: one fetch.
    const together = await Promise.all([0, 1, 2].map(() => previews.image(u, s)));
    expect(together.every((answer) => answer?.body.equals(PNG))).toBe(true);
    for (let viewer = 0; viewer < 3; viewer++)
      expect((await previews.image(u, s))?.body.equals(PNG)).toBe(true);
    expect(fetched - before).toBe(1);
    expect(await previews.image(u, 'not-the-signature')).toBeNull();
  } finally {
    site.close();
  }
});
