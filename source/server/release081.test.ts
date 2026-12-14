// 0.81 (release): voice channel user limits, age-restricted channels, and bot posts that show the bot everywhere.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Account = { id: string; cookie: string };
type Channel = { id: string; ageRestricted?: boolean; userLimit?: number };
type Posted = {
  id: string;
  bot?: { id: string; name: string };
  quietReply?: boolean;
  replyPreview?: { bot?: { id: string; name: string } } | null;
};
const today = new Date();
const ADULT = { year: 1990, month: 6, day: 15 };
const TEEN = { year: today.getFullYear() - 16, month: 1, day: 1 };

async function host(prefix: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-081-${prefix}-`));
  const server = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  const call = async (who: Account, method: string, url: string, payload?: unknown) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { host: 'localhost', cookie: who.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  const register = async (username: string, birthDate?: object): Promise<Account> => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: 'localhost' },
      payload: {
        username,
        displayName: username,
        password: 'test-password-123',
        ...(birthDate ? { birthDate } : {}),
      },
    });
    expect(response.statusCode).toBe(200);
    return { id: response.json().user.id, cookie: response.headers['set-cookie']!.toString().split(';')[0] };
  };
  const owner = await register(`${prefix}_owner`, ADULT);
  const club = (await call(owner, 'POST', '/api/servers', { name: 'Club' })).body as {
    id: string;
    channelId: string;
  };
  const member = async (username: string, birthDate?: object) => {
    const who = await register(username, birthDate);
    const code = (await call(owner, 'POST', `/api/servers/${club.id}/invites`, {})).body.code as string;
    expect((await call(who, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
    return who;
  };
  const channel = async (name: string, type: 'text' | 'voice') =>
    (await call(owner, 'POST', `/api/servers/${club.id}/channels`, { name, type })).body.id as string;
  const boot = async (who: Account) => (await call(who, 'GET', '/api/bootstrap')).body;
  const channels = async (who: Account) =>
    (await boot(who)).servers.find((s: { id: string }) => s.id === club.id).channels as Channel[];
  const socket = async (who: Account) => {
    const address = await server.start();
    const next = connect(address, { extraHeaders: { cookie: who.cookie }, transports: ['websocket'] });
    sockets.push(next);
    await new Promise<void>((resolve, reject) => {
      next.once('connect', () => resolve());
      next.once('connect_error', reject);
    });
    return next;
  };
  const done = async () => {
    for (const open of sockets) open.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  };
  return { server, call, register, owner, club, member, channel, boot, channels, socket, done };
}

test('a voice channel’s user limit: full is refused (socket and call server), owners and admins still join', async () => {
  const ctx = await host('limit');
  try {
    const [amy, ben, cat, ada] = await Promise.all(
      ['limit_amy', 'limit_ben', 'limit_cat', 'limit_ada'].map((name) => ctx.member(name, ADULT)),
    );
    expect(
      (
        await ctx.call(ctx.owner, 'PATCH', `/api/servers/${ctx.club.id}/members/${ada.id}`, {
          memberRole: 'admin',
        })
      ).status,
    ).toBe(200);
    const voiceId = await ctx.channel('lounge', 'voice');
    const rules = `/api/channels/${voiceId}/rules`;
    // Members can't set it; a text channel has no limit; 2-99 or none.
    expect((await ctx.call(amy, 'PUT', rules, { userLimit: 2 })).status).toBe(403);
    expect(
      (await ctx.call(ctx.owner, 'PUT', `/api/channels/${ctx.club.channelId}/rules`, { userLimit: 2 }))
        .status,
    ).toBe(400);
    for (const userLimit of [1, 100, 2.5])
      expect((await ctx.call(ctx.owner, 'PUT', rules, { userLimit })).status).toBe(400);
    expect((await ctx.call(ctx.owner, 'PUT', rules, { userLimit: 2 })).body).toEqual({
      ageRestricted: false,
      userLimit: 2,
    });
    expect((await ctx.channels(amy)).find((channel) => channel.id === voiceId)).toMatchObject({
      userLimit: 2,
    });

    const [amySocket, benSocket, catSocket, adaSocket] = await Promise.all(
      [amy, ben, cat, ada].map(ctx.socket),
    );
    const join = (socket: Socket) => socket.emitWithAck('call:join', { type: 'channel', id: voiceId });
    expect(await join(amySocket)).toMatchObject({ peers: [] });
    expect(await join(benSocket)).toMatchObject({ peers: [amySocket.id] });
    expect(await join(catSocket)).toEqual({ error: 'This voice channel is full' });
    const ticket = (who: Account) => ctx.call(who, 'POST', `/api/calls/channel/${voiceId}/token`, {});
    expect(await ticket(cat)).toEqual({ status: 403, body: { error: 'This voice channel is full' } });
    // Someone already inside isn't counted against themselves (a reconnect).
    expect((await ticket(amy)).status).not.toBe(403);
    // Owners and admins: past the limit (this host has no call server, hence 503 after the checks).
    expect((await ticket(ctx.owner)).status).toBe(503);
    expect((await ticket(ada)).status).toBe(503);
    expect(await join(adaSocket)).toMatchObject({ peers: expect.any(Array) });

    // No limit again: everyone joins.
    expect((await ctx.call(ctx.owner, 'PUT', rules, { userLimit: null })).body).toEqual({
      ageRestricted: false,
      userLimit: null,
    });
    expect(await join(catSocket)).toMatchObject({ peers: expect.any(Array) });
    expect((await ctx.channels(amy)).find((channel) => channel.id === voiceId)).not.toHaveProperty(
      'userLimit',
    );
  } finally {
    await ctx.done();
  }
}, 30_000);

test('an age-restricted channel is hidden from under-18s and from accounts with no birth date, with its messages, voice and keys', async () => {
  const ctx = await host('age');
  try {
    const adult = await ctx.member('age_adult', ADULT);
    const teen = await ctx.member('age_teen', TEEN);
    const nodate = await ctx.member('age_nodate');
    const textId = await ctx.channel('after-dark', 'text');
    const voiceId = await ctx.channel('late-talk', 'voice');
    for (const id of [textId, voiceId])
      expect(
        (await ctx.call(ctx.owner, 'PUT', `/api/channels/${id}/rules`, { ageRestricted: true })).status,
      ).toBe(200);
    expect(
      (await ctx.call(adult, 'PUT', `/api/channels/${textId}/rules`, { ageRestricted: false })).status,
    ).toBe(403);
    expect(
      (
        await ctx.call(ctx.owner, 'POST', `/api/messages/channel/${textId}`, {
          body: 'hello',
          clientNonce: randomUUID(),
        })
      ).status,
    ).toBe(200);

    // 18+ and the owner see both (marked); under 18 and no birth date see neither.
    for (const who of [ctx.owner, adult]) {
      const ids = (await ctx.channels(who))
        .filter((channel) => channel.ageRestricted)
        .map((channel) => channel.id);
      expect(ids.sort()).toEqual([textId, voiceId].sort());
    }
    for (const who of [teen, nodate]) {
      const ids = (await ctx.channels(who)).map((channel) => channel.id);
      expect(ids).not.toContain(textId);
      expect(ids).not.toContain(voiceId);
      expect((await ctx.call(who, 'GET', `/api/messages/channel/${textId}`)).status).toBe(403);
      expect(
        (
          await ctx.call(who, 'POST', `/api/messages/channel/${textId}`, {
            body: 'hi',
            clientNonce: randomUUID(),
          })
        ).status,
      ).toBe(403);
      expect((await ctx.call(who, 'POST', `/api/calls/channel/${voiceId}/token`, {})).status).toBe(403);
      expect((await ctx.call(who, 'GET', `/api/e2ee/chats/${textId}`)).status).toBe(404);
      expect(
        (await ctx.call(who, 'POST', `/api/e2ee/chats/${textId}/epochs`, { epoch: 1, keys: {} })).status,
      ).toBe(404);
    }
    expect((await ctx.call(adult, 'GET', `/api/messages/channel/${textId}`)).status).toBe(200);
    // The channel's key holders are whoever can see it: never the under-18 or no-birth-date members.
    const holders = Object.keys((await ctx.call(adult, 'GET', `/api/e2ee/chats/${textId}`)).body.members);
    expect(holders).toEqual(expect.arrayContaining([ctx.owner.id, adult.id]));
    expect(holders).not.toContain(teen.id);
    expect(holders).not.toContain(nodate.id);

    // 0.81.1 (security): a full birth date is given once; an under-18 re-posting an adult one stays out.
    expect((await ctx.call(teen, 'POST', '/api/me/birthday', ADULT)).status).toBe(409);
    expect((await ctx.call(teen, 'GET', `/api/messages/channel/${textId}`)).status).toBe(403);
    expect((await ctx.channels(teen)).map((channel) => channel.id)).not.toContain(textId);

    // No birth date yet: asked, and once they're 18+ the channel opens.
    expect((await ctx.boot(nodate)).settings.needsBirthDate).toBe(true);
    expect((await ctx.call(nodate, 'POST', '/api/me/birthday', ADULT)).status).toBe(200);
    expect((await ctx.boot(nodate)).settings.needsBirthDate).toBe(false);
    expect((await ctx.channels(nodate)).map((channel) => channel.id)).toContain(textId);

    // Accounts from before 0.81 kept only the day and month: in a server like this they're asked again, once.
    ctx.server.database.sqlite.prepare('DELETE FROM adult_status WHERE user_id=?').run(adult.id);
    expect((await ctx.boot(adult)).settings.needsBirthDate).toBe(true);
    expect((await ctx.channels(adult)).map((channel) => channel.id)).not.toContain(textId);
    expect((await ctx.call(adult, 'POST', '/api/me/birthday', ADULT)).status).toBe(200);
    expect((await ctx.channels(adult)).map((channel) => channel.id)).toContain(textId);

    // Off again: everyone sees it.
    expect(
      (await ctx.call(ctx.owner, 'PUT', `/api/channels/${textId}/rules`, { ageRestricted: false })).status,
    ).toBe(200);
    expect((await ctx.channels(teen)).map((channel) => channel.id)).toContain(textId);
  } finally {
    await ctx.done();
  }
}, 30_000);

test('a bot’s post shows the bot in search, pins, reply previews and thread roots; replies never ping the owner', async () => {
  const ctx = await host('botlook');
  try {
    const created = await ctx.call(ctx.owner, 'POST', `/api/servers/${ctx.club.id}/bots`, {
      name: 'Greeter',
      enabled: true,
      trigger: 'join',
      postChannelId: ctx.club.channelId,
      postText: 'Welcome {user} to {server}!',
    });
    expect(created.status).toBe(200);
    const greeter = { id: created.body.id as string, name: 'Greeter' };
    const amy = await ctx.member('botlook_amy', ADULT);
    const channelId = ctx.club.channelId;
    const posts = (await ctx.call(amy, 'GET', `/api/messages/channel/${channelId}`)).body
      .messages as Posted[];
    const post = posts.find((message) => message.bot)!;
    expect(post.bot).toEqual(greeter);

    const found = (await ctx.call(amy, 'GET', `/api/messages/channel/${channelId}/search?q=Welcome`))
      .body as Posted[];
    expect(found.find((message) => message.id === post.id)?.bot).toEqual(greeter);
    // Stored under the owner, but not the owner's own words: searching by the owner leaves it out.
    const byOwner = (
      await ctx.call(amy, 'GET', `/api/messages/channel/${channelId}/search?authorId=${ctx.owner.id}`)
    ).body as Posted[];
    expect(byOwner.some((message) => message.id === post.id)).toBe(false);

    expect((await ctx.call(ctx.owner, 'POST', `/api/messages/${post.id}/pin`, {})).status).toBe(200);
    const pins = (await ctx.call(amy, 'GET', `/api/messages/channel/${channelId}/pins`)).body as Posted[];
    expect(pins.find((message) => message.id === post.id)?.bot).toEqual(greeter);

    // Members react to and reply to it; the reply's preview is the bot's, and the owner isn't pinged.
    expect((await ctx.call(amy, 'POST', `/api/messages/${post.id}/reactions`, { emoji: '👋' })).status).toBe(
      200,
    );
    const reply = await ctx.call(amy, 'POST', `/api/messages/channel/${channelId}`, {
      body: 'Thanks!',
      replyTo: post.id,
      clientNonce: randomUUID(),
    });
    expect(reply.status).toBe(200);
    expect((reply.body as Posted).replyPreview?.bot).toEqual(greeter);
    expect((reply.body as Posted).quietReply).toBe(true);
    expect((await ctx.channels(ctx.owner)).find((channel) => channel.id === channelId)).toMatchObject({
      mentions: 0,
    });

    // A thread on it: its root (the thread header) is the bot's post.
    expect(
      (
        await ctx.call(amy, 'POST', `/api/threads/${post.id}`, {
          body: 'In a thread',
          clientNonce: randomUUID(),
        })
      ).status,
    ).toBe(200);
    expect((await ctx.call(amy, 'GET', `/api/threads/${post.id}`)).body.root.bot).toEqual(greeter);
    // Editing it stays impossible, also for the owner it's stored under.
    expect((await ctx.call(ctx.owner, 'PATCH', `/api/messages/${post.id}`, { body: 'Changed' })).status).toBe(
      400,
    );
  } finally {
    await ctx.done();
  }
}, 30_000);
