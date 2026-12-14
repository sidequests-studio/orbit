// 0.81 (Day 1, bot builder): no-code bots — who may make them, the three triggers, the two actions, and the guards
// against loops, floods and things that went away.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { botTriggers, cleanKeywords } from '../shared/bots';
import { fillText, localTime } from './bots';
import { createNexusServer } from './index';

type Account = { id: string; cookie: string };
type Posted = { id: string; body: string; bot?: { id: string; name: string }; mentions: { id: string }[] };

async function host(prefix: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-bots-${prefix}-`));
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
  const owner = await register(`${prefix}_owner`);
  const club = (await call(owner, 'POST', '/api/servers', { name: 'Club' })).body as {
    id: string;
    channelId: string;
  };
  const invite = async () =>
    (await call(owner, 'POST', `/api/servers/${club.id}/invites`, {})).body.code as string;
  const joinClub = async (who: Account) => call(who, 'POST', `/api/invites/${await invite()}/join`, {});
  const member = async (username: string) => {
    const who = await register(username);
    expect((await joinClub(who)).status).toBe(200);
    return who;
  };
  const bot = (payload: object) => call(owner, 'POST', `/api/servers/${club.id}/bots`, payload);
  const send = (who: Account, channelId: string, body: string, extra: object = {}) =>
    call(who, 'POST', `/api/messages/channel/${channelId}`, { body, clientNonce: randomUUID(), ...extra });
  const messages = async (channelId = club.channelId) =>
    (await call(owner, 'GET', `/api/messages/channel/${channelId}`)).body.messages as Posted[];
  const botPosts = async (botId: string, channelId = club.channelId) =>
    (await messages(channelId)).filter((message) => message.bot?.id === botId);
  const role = async (name: string) =>
    (await call(owner, 'POST', `/api/servers/${club.id}/roles`, { name })).body.id as string;
  const holds = async (roleId: string, userId: string) =>
    (await call(owner, 'GET', '/api/bootstrap')).body.servers
      .find((s: { id: string }) => s.id === club.id)
      .roles.find((r: { id: string }) => r.id === roleId)
      .memberIds.includes(userId) as boolean;
  const done = async () => {
    await server.stop();
    removeTestTempDirectory(dataDir);
  };
  return {
    server,
    call,
    register,
    owner,
    club,
    joinClub,
    member,
    bot,
    send,
    messages,
    botPosts,
    role,
    holds,
    done,
  };
}

test('the keyword matcher: whole words in any case, in the chosen channels, at most five bots', () => {
  const bots = [
    { id: 'help', keywords: ['help', 'need a hand'], channelIds: [] },
    { id: 'rules', keywords: ['rules'], channelIds: ['c1'] },
  ];
  expect(botTriggers('Can someone HELP me?', 'c2', bots)).toEqual(['help']);
  expect(botTriggers('I need   a hand', 'c2', bots)).toEqual(['help']);
  expect(botTriggers('helpful people', 'c2', bots)).toEqual([]);
  expect(botTriggers('the rules', 'c2', bots)).toEqual([]);
  expect(botTriggers('the rules, please help', 'c1', bots)).toEqual(['help', 'rules']);
  expect(botTriggers('anything', 'c1', undefined)).toEqual([]);
  const many = Array.from({ length: 8 }, (_, index) => ({
    id: `b${index}`,
    keywords: ['hi'],
    channelIds: [],
  }));
  expect(botTriggers('hi', 'c1', many)).toHaveLength(5);
  expect(cleanKeywords([' Help ', 'help', 'Need  A hand', '', '*'])).toEqual(['help', 'need a hand']);
});

test('the post text and the local clock', () => {
  const filled = fillText(
    'Hi {user}, welcome to {server}! {user}',
    { id: 'u1', username: 'amy' },
    'The *Club*',
  );
  expect(filled.body).toBe('Hi @amy, welcome to The \\*Club\\*! @amy');
  expect(filled.mentions.map(({ start, end }) => filled.body.slice(start, end))).toEqual(['@amy', '@amy']);
  expect(fillText('Good morning {user}', null, 'Club').body).toBe('Good morning everyone');
  // Monday 7 December 2026, 14:05 UTC: 09:05 in New York, 23:05 in Tokyo.
  const now = new Date('2026-12-07T14:05:00Z');
  expect(localTime(now, 'America/New_York')).toEqual({ date: '2026-12-07', weekday: 1, minute: 9 * 60 + 5 });
  expect(localTime(now, 'Asia/Tokyo')).toEqual({ date: '2026-12-07', weekday: 1, minute: 23 * 60 + 5 });
});

test('only owners and admins make bots, and what they save is checked', async () => {
  const ctx = await host('crud');
  try {
    const amy = await ctx.member('crud_amy');
    const voice = (
      await ctx.call(ctx.owner, 'POST', `/api/servers/${ctx.club.id}/channels`, {
        name: 'talk',
        type: 'voice',
      })
    ).body.id as string;
    const elsewhere = (await ctx.call(ctx.owner, 'POST', '/api/servers', { name: 'Other' })).body as {
      id: string;
      channelId: string;
    };
    const otherRole = (await ctx.call(ctx.owner, 'POST', `/api/servers/${elsewhere.id}/roles`, { name: 'X' }))
      .body.id;
    const welcome = {
      name: 'Greeter',
      enabled: true,
      trigger: 'join',
      postChannelId: ctx.club.channelId,
      postText: 'Hi {user}',
    };

    // Members never see or change bots.
    expect((await ctx.call(amy, 'GET', `/api/servers/${ctx.club.id}/bots`)).status).toBe(403);
    expect((await ctx.call(amy, 'POST', `/api/servers/${ctx.club.id}/bots`, welcome)).status).toBe(403);

    // What a bot must have, and what must belong to this server.
    for (const wrong of [
      { ...welcome, postChannelId: null, postText: null },
      { ...welcome, postText: null },
      { ...welcome, postChannelId: voice },
      { ...welcome, postChannelId: elsewhere.channelId },
      { ...welcome, roleId: otherRole },
      { ...welcome, trigger: 'keyword', keywords: [' ', ''] },
      { ...welcome, trigger: 'keyword', keywords: ['hi'], channelIds: [voice] },
      { ...welcome, trigger: 'schedule', scheduleTime: '09:00', scheduleDays: [1], timeZone: 'Mars/Olympus' },
      { ...welcome, trigger: 'schedule', scheduleTime: '9am', scheduleDays: [1], timeZone: 'UTC' },
      { ...welcome, trigger: 'schedule', scheduleTime: '09:00', scheduleDays: [], timeZone: 'UTC' },
      {
        ...welcome,
        trigger: 'schedule',
        scheduleTime: '09:00',
        scheduleDays: [1],
        timeZone: 'UTC',
        roleId: await ctx.role('Y'),
      },
      { ...welcome, trigger: 'keyword', keywords: ['x'.repeat(41)] },
      { ...welcome, postText: 'x'.repeat(1001) },
      { ...welcome, surprise: true },
    ])
      expect((await ctx.bot(wrong)).status, JSON.stringify(wrong)).toBe(400);

    const helper = await ctx.bot({
      name: 'Helper',
      enabled: true,
      trigger: 'keyword',
      keywords: ['Help', 'help', ' need a hand '],
      postChannelId: ctx.club.channelId,
      postText: '{user} asked for help',
    });
    expect(helper.status).toBe(200);
    expect(helper.body).toMatchObject({ name: 'Helper', keywords: ['help', 'need a hand'], channelIds: [] });
    expect((await ctx.call(ctx.owner, 'GET', `/api/servers/${ctx.club.id}/bots`)).body).toHaveLength(1);

    // Members' apps get only the keyword bots' words (to match before sealing), never the rest.
    const amyServer = (await ctx.call(amy, 'GET', '/api/bootstrap')).body.servers.find(
      (s: { id: string }) => s.id === ctx.club.id,
    );
    expect(amyServer.keywordBots).toEqual([
      { id: helper.body.id, keywords: ['help', 'need a hand'], channelIds: [] },
    ]);

    const changed = await ctx.call(ctx.owner, 'PUT', `/api/servers/${ctx.club.id}/bots/${helper.body.id}`, {
      ...welcome,
      name: 'Greeter now',
      enabled: false,
    });
    expect(changed.body).toMatchObject({
      name: 'Greeter now',
      trigger: 'join',
      keywords: [],
      enabled: false,
    });
    expect(
      (await ctx.call(amy, 'GET', '/api/bootstrap')).body.servers.find(
        (s: { id: string }) => s.id === ctx.club.id,
      ).keywordBots,
    ).toBeUndefined();
    expect(
      (await ctx.call(amy, 'PUT', `/api/servers/${ctx.club.id}/bots/${helper.body.id}`, welcome)).status,
    ).toBe(403);
    expect((await ctx.call(amy, 'DELETE', `/api/servers/${ctx.club.id}/bots/${helper.body.id}`)).status).toBe(
      403,
    );
    expect(
      (await ctx.call(ctx.owner, 'DELETE', `/api/servers/${ctx.club.id}/bots/${helper.body.id}`)).status,
    ).toBe(200);
    expect(
      (await ctx.call(ctx.owner, 'DELETE', `/api/servers/${ctx.club.id}/bots/${helper.body.id}`)).status,
    ).toBe(404);

    // Up to 25 a server.
    for (let index = 0; index < 25; index++)
      expect((await ctx.bot({ ...welcome, name: `B${index}` })).status).toBe(200);
    expect((await ctx.bot(welcome)).status).toBe(400);
  } finally {
    await ctx.done();
  }
});

test('a join bot greets newcomers (invite or approved request) and gives them a role, logged as the bot', async () => {
  const ctx = await host('join');
  try {
    const newbie = await ctx.role('Newbie');
    const greeter = (
      await ctx.bot({
        name: 'Greeter',
        enabled: true,
        trigger: 'join',
        postChannelId: ctx.club.channelId,
        postText: 'Welcome {user} to {server}!',
        roleId: newbie,
      })
    ).body.id as string;

    const bob = await ctx.member('join_bob');
    const [post] = await ctx.botPosts(greeter);
    expect(post).toMatchObject({ body: 'Welcome @join_bob to Club!', bot: { id: greeter, name: 'Greeter' } });
    expect(post.mentions.map((mention) => mention.id)).toEqual([bob.id]);
    expect(await ctx.holds(newbie, bob.id)).toBe(true);
    // A bot's post isn't something its maker can edit.
    expect((await ctx.call(ctx.owner, 'PATCH', `/api/messages/${post.id}`, { body: 'changed' })).status).toBe(
      400,
    );
    const log = (await ctx.call(ctx.owner, 'GET', `/api/servers/${ctx.club.id}/audit`)).body.items as {
      action: string;
      actorName: string;
      targetId: string;
    }[];
    expect(
      log.find((entry) => entry.action === 'role_assignment.added' && entry.targetId === bob.id)?.actorName,
    ).toBe('Greeter (bot)');

    // Someone let in by an admin is greeted the same way.
    await ctx.call(ctx.owner, 'PUT', `/api/servers/${ctx.club.id}/join-rules`, {
      approval: true,
      question: '',
      answer: '',
    });
    const carl = await ctx.register('join_carl');
    expect((await ctx.joinClub(carl)).status).toBe(202);
    expect(await ctx.botPosts(greeter)).toHaveLength(1);
    await ctx.call(ctx.owner, 'POST', `/api/servers/${ctx.club.id}/join-requests/${carl.id}`, {
      approve: true,
    });
    expect((await ctx.botPosts(greeter)).map((message) => message.body)).toContain(
      'Welcome @join_carl to Club!',
    );
    expect(await ctx.holds(newbie, carl.id)).toBe(true);
  } finally {
    await ctx.done();
  }
});

test('a keyword bot runs for the bots the sender’s app named, only where it may', async () => {
  const ctx = await host('word');
  try {
    const amy = await ctx.member('word_amy');
    const helpers = await ctx.role('Helpers');
    const side = (
      await ctx.call(ctx.owner, 'POST', `/api/servers/${ctx.club.id}/channels`, {
        name: 'side',
        type: 'text',
      })
    ).body.id as string;
    const keywordBot = async (name: string, keywords: string[], extra: object = {}) =>
      (
        await ctx.bot({
          name,
          enabled: true,
          trigger: 'keyword',
          keywords,
          channelIds: [ctx.club.channelId],
          postChannelId: ctx.club.channelId,
          postText: `${name}: {user} said it`,
          ...extra,
        })
      ).body.id as string;
    const helper = await keywordBot('Helper', ['help'], { roleId: helpers });

    expect((await ctx.send(amy, ctx.club.channelId, 'help please', { botTriggers: [helper] })).status).toBe(
      200,
    );
    expect((await ctx.botPosts(helper)).map((message) => message.body)).toEqual([
      'Helper: @word_amy said it',
    ]);
    expect(await ctx.holds(helpers, amy.id)).toBe(true);

    // Not in a channel it doesn't listen to, not for a join bot, a switched-off bot or another server's bot.
    const greeter = (
      await ctx.bot({
        name: 'G',
        enabled: true,
        trigger: 'join',
        postChannelId: ctx.club.channelId,
        postText: 'hi',
      })
    ).body.id;
    const off = await keywordBot('Off', ['help'], { enabled: false });
    const other = (await ctx.call(ctx.owner, 'POST', '/api/servers', { name: 'Other' })).body as {
      id: string;
    };
    const foreign = (
      await ctx.call(ctx.owner, 'POST', `/api/servers/${other.id}/bots`, {
        name: 'Foreign',
        enabled: true,
        trigger: 'keyword',
        keywords: ['help'],
        postChannelId: (await ctx.call(ctx.owner, 'GET', '/api/bootstrap')).body.servers.find(
          (s: { id: string }) => s.id === other.id,
        ).channels[0].id,
        postText: 'foreign',
      })
    ).body.id;
    await ctx.send(amy, side, 'help', { botTriggers: [helper] });
    await ctx.send(amy, ctx.club.channelId, 'help', { botTriggers: [greeter, off, foreign, randomUUID()] });
    expect(await ctx.botPosts(helper)).toHaveLength(1);
    expect((await ctx.messages()).filter((message) => message.bot)).toHaveLength(1);

    // Never from a thread reply or a direct chat; more than five named bots is refused.
    const root = (await ctx.send(amy, ctx.club.channelId, 'a thread')).body.id;
    await ctx.call(amy, 'POST', `/api/threads/${root}`, {
      body: 'help',
      clientNonce: randomUUID(),
      botTriggers: [helper],
    });
    const chat = (await ctx.call(ctx.owner, 'POST', '/api/conversations', { userIds: [amy.id] })).body.id;
    expect(
      (
        await ctx.call(amy, 'POST', `/api/messages/conversation/${chat}`, {
          body: 'help',
          clientNonce: randomUUID(),
          botTriggers: [helper],
        })
      ).status,
    ).toBe(200);
    expect(await ctx.botPosts(helper)).toHaveLength(1);
    const six = Array.from({ length: 6 }, () => helper);
    expect((await ctx.send(amy, ctx.club.channelId, 'help', { botTriggers: six })).status).toBe(400);
  } finally {
    await ctx.done();
  }
});

test('two bots can’t feed each other, and a bot runs at most five times a minute', async () => {
  const ctx = await host('loop');
  try {
    const amy = await ctx.member('loop_amy');
    const make = async (name: string, word: string, says: string) =>
      (
        await ctx.bot({
          name,
          enabled: true,
          trigger: 'keyword',
          keywords: [word],
          postChannelId: ctx.club.channelId,
          postText: says,
        })
      ).body.id as string;
    const ping = await make('Ping', 'ping', 'pong');
    const pong = await make('Pong', 'pong', 'ping');

    // Ping's post says "pong", but a bot's post never reaches the matcher or sendMessage: Pong stays quiet.
    await ctx.send(amy, ctx.club.channelId, 'ping', { botTriggers: [ping] });
    expect((await ctx.botPosts(ping)).map((message) => message.body)).toEqual(['pong']);
    expect(await ctx.botPosts(pong)).toHaveLength(0);

    for (let index = 0; index < 6; index++)
      await ctx.send(amy, ctx.club.channelId, 'ping', { botTriggers: [ping] });
    expect(await ctx.botPosts(ping)).toHaveLength(5);
  } finally {
    await ctx.done();
  }
});

test('a schedule bot posts once a local day, on its days, up to an hour late, in its time zone', async () => {
  const ctx = await host('time');
  try {
    const schedule = async (name: string, timeZone: string) =>
      (
        await ctx.bot({
          name,
          enabled: true,
          trigger: 'schedule',
          scheduleTime: '09:00',
          scheduleDays: [1, 3],
          timeZone,
          postChannelId: ctx.club.channelId,
          postText: 'Good morning {user}',
        })
      ).body.id as string;
    const newYork = await schedule('New York', 'America/New_York');
    const tokyo = await schedule('Tokyo', 'Asia/Tokyo');
    const at = (iso: string) => ctx.server.runBotSchedules(new Date(iso));
    const count = async (botId: string) => (await ctx.botPosts(botId)).length;

    // Monday 7 December 2026. 08:30 in New York: not yet. 09:05: posts. 09:30: not again that day.
    at('2026-12-07T13:30:00Z');
    expect(await count(newYork)).toBe(0);
    at('2026-12-07T14:05:00Z');
    at('2026-12-07T14:30:00Z');
    expect((await ctx.botPosts(newYork)).map((message) => message.body)).toEqual(['Good morning everyone']);
    // Tokyo's Monday 09:00 was 00:00 UTC; at 14:05 UTC it's 23:05 there — far too late.
    expect(await count(tokyo)).toBe(0);
    // Tuesday isn't one of its days; Wednesday 09:59 still is in time; a Monday at 11:30 is too late (a long downtime).
    at('2026-12-08T14:05:00Z');
    at('2026-12-09T14:59:00Z');
    at('2026-12-14T16:30:00Z');
    expect(await count(newYork)).toBe(2);
    // Tokyo: Wednesday 9 December, 09:10 there.
    at('2026-12-09T00:10:00Z');
    expect(await count(tokyo)).toBe(1);
  } finally {
    await ctx.done();
  }
});

test('a bot whose channel or role was deleted skips that part, and joining still works', async () => {
  const ctx = await host('gone');
  try {
    const extra = (
      await ctx.call(ctx.owner, 'POST', `/api/servers/${ctx.club.id}/channels`, {
        name: 'hello',
        type: 'text',
      })
    ).body.id as string;
    const roleId = await ctx.role('Temporary');
    const greeter = (
      await ctx.bot({
        name: 'G',
        enabled: true,
        trigger: 'join',
        postChannelId: extra,
        postText: 'Hi {user}',
        roleId,
      })
    ).body.id as string;
    expect((await ctx.call(ctx.owner, 'DELETE', `/api/channels/${extra}`)).status).toBe(200);
    expect((await ctx.call(ctx.owner, 'DELETE', `/api/servers/${ctx.club.id}/roles/${roleId}`)).status).toBe(
      200,
    );
    expect((await ctx.call(ctx.owner, 'GET', `/api/servers/${ctx.club.id}/bots`)).body).toMatchObject([
      { id: greeter, postChannelId: null, roleId: null },
    ]);
    const dan = await ctx.member('gone_dan');
    expect((await ctx.messages()).filter((message) => message.bot)).toHaveLength(0);
    expect((await ctx.call(dan, 'GET', '/api/bootstrap')).status).toBe(200);
  } finally {
    await ctx.done();
  }
});
