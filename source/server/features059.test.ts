import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

type Person = { id: string; cookie: string };

/** A host with people and helpers to call it as each of them. */
async function setup(prefix: string, names: string[]) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-059-${prefix}-`));
  const host = await createNexusServer({ dataDir, port: 0 });
  const register = async (username: string): Promise<Person> => {
    const response = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username, displayName: username, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  const people: Person[] = [];
  for (const name of names) people.push(await register(`${prefix}_${name}`));
  const call = async (who: Person, method: string, url: string, payload?: unknown) => {
    const response = await host.app.inject({
      method: method as 'GET',
      url,
      headers: { cookie: who.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  const done = async () => {
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { host, people, call, done, register };
}

/** A server owned by the first person, with everyone else joined through an invite. */
async function serverWith(ctx: Awaited<ReturnType<typeof setup>>) {
  const [owner, ...others] = ctx.people;
  const created = (await ctx.call(owner, 'POST', '/api/servers', { name: 'Test server' })).body as {
    id: string;
    channelId: string;
  };
  const invite = (await ctx.call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body as {
    code: string;
  };
  for (const person of others)
    expect((await ctx.call(person, 'POST', `/api/invites/${invite.code}/join`, {})).status).toBe(200);
  return created;
}

const send = (ctx: Awaited<ReturnType<typeof setup>>, who: Person, path: string, body: object) =>
  ctx.call(who, 'POST', path, { clientNonce: randomUUID(), mentionRefs: [], ...body });

test('0.59 #1 #2 #6 #21: forums, threads list, read-only, announcements and slow mode', async () => {
  const ctx = await setup('chan', ['own', 'mem']);
  const [owner, member] = ctx.people;
  try {
    const server = await serverWith(ctx);
    const channelId = server.channelId;
    // Only admins change the rules; a channel can't be a forum and announcements at once.
    expect((await ctx.call(member, 'PUT', `/api/channels/${channelId}/mode`, { forum: true })).status).toBe(
      403,
    );
    expect(
      (await ctx.call(owner, 'PUT', `/api/channels/${channelId}/mode`, { forum: true, announcement: true }))
        .status,
    ).toBe(400);
    expect((await ctx.call(owner, 'PUT', `/api/channels/${channelId}/mode`, { slowMode: 7 })).status).toBe(
      400,
    );

    // Forum: posts with titles, newest activity first.
    expect(
      (await ctx.call(owner, 'PUT', `/api/channels/${channelId}/mode`, { forum: true })).body,
    ).toMatchObject({
      forum: true,
      announcement: false,
    });
    const first = (
      await send(ctx, member, `/api/messages/channel/${channelId}`, { body: 'Body one', title: 'First' })
    ).body as { id: string; title: string };
    expect(first.title).toBe('First');
    const second = (
      await send(ctx, owner, `/api/messages/channel/${channelId}`, { body: 'Body two', title: 'Second' })
    ).body as { id: string };
    let posts = (await ctx.call(member, 'GET', `/api/channels/${channelId}/posts`)).body as {
      items: { message: { id: string; title: string }; replyCount: number }[];
    };
    expect(posts.items.map((item) => item.message.id)).toEqual([second.id, first.id]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await send(ctx, owner, `/api/threads/${first.id}`, { body: 'A reply' })).status).toBe(200);
    posts = (await ctx.call(member, 'GET', `/api/channels/${channelId}/posts`)).body;
    expect(posts.items[0]).toMatchObject({ message: { id: first.id, title: 'First' }, replyCount: 1 });
    const threads = (await ctx.call(member, 'GET', `/api/messages/channel/${channelId}/threads`)).body as {
      root: { id: string };
      replyCount: number;
    }[];
    expect(threads).toMatchObject([{ root: { id: first.id }, replyCount: 1 }]);

    // Read-only: members read and react, only admins post.
    await ctx.call(owner, 'PUT', `/api/channels/${channelId}/mode`, { forum: false, readOnly: true });
    const boot = (await ctx.call(member, 'GET', '/api/bootstrap')).body;
    const seen = boot.servers[0].channels.find((channel: { id: string }) => channel.id === channelId);
    expect(seen).toMatchObject({ readOnly: true, canSend: false, canReact: true, forum: false });
    expect((await send(ctx, member, `/api/messages/channel/${channelId}`, { body: 'no' })).status).toBe(403);
    expect((await send(ctx, owner, `/api/messages/channel/${channelId}`, { body: 'yes' })).status).toBe(200);
    expect(
      (await ctx.call(member, 'POST', `/api/messages/${second.id}/reactions`, { emoji: '👍' })).status,
    ).toBe(200);

    // Announcements: "Got it" from members (not the author), and who did.
    await ctx.call(owner, 'PUT', `/api/channels/${channelId}/mode`, { readOnly: false, announcement: true });
    const news = (await send(ctx, owner, `/api/messages/channel/${channelId}`, { body: 'Exam on Friday' }))
      .body as {
      id: string;
      acks: { count: number };
    };
    expect(news.acks).toEqual({ count: 0, mine: false, userIds: [] });
    expect((await ctx.call(owner, 'POST', `/api/messages/${news.id}/ack`, { done: true })).status).toBe(400);
    const acked = (await ctx.call(member, 'POST', `/api/messages/${news.id}/ack`, { done: true })).body;
    expect(acked.acks).toEqual({ count: 1, mine: true, userIds: [member.id] });
    const ownerView = (await ctx.call(owner, 'GET', `/api/messages/channel/${channelId}`)).body as {
      messages: { id: string; acks?: { count: number; mine: boolean } }[];
    };
    expect(ownerView.messages.find((m) => m.id === news.id)?.acks).toMatchObject({ count: 1, mine: false });
    expect(
      (await ctx.call(member, 'POST', `/api/messages/${news.id}/ack`, { done: false })).body.acks.count,
    ).toBe(0);
    expect((await send(ctx, member, `/api/messages/channel/${channelId}`, { body: 'hi' })).status).toBe(403);

    // Slow mode: members wait, owners and admins don't.
    await ctx.call(owner, 'PUT', `/api/channels/${channelId}/mode`, { announcement: false, slowMode: 30 });
    expect((await send(ctx, member, `/api/messages/channel/${channelId}`, { body: 'one' })).status).toBe(200);
    const again = await send(ctx, member, `/api/messages/channel/${channelId}`, { body: 'two' });
    expect(again.status).toBe(429);
    expect(again.body.error).toMatch(/Slow mode/);
    expect((await send(ctx, owner, `/api/messages/channel/${channelId}`, { body: 'a' })).status).toBe(200);
    expect((await send(ctx, owner, `/api/messages/channel/${channelId}`, { body: 'b' })).status).toBe(200);
  } finally {
    await ctx.done();
  }
}, 30_000);

test('0.59 #22: dice and coins are rolled by the host', async () => {
  const { rollDice } = await import('./messageExtras');
  const sixes = () => 6;
  expect(rollDice('/roll', (_min, max) => max - 1)).toBe('🎲 rolled **1d6**: **6**');
  expect(rollDice('/roll 20', sixes)).toBe('🎲 rolled **1d20**: **6**');
  expect(rollDice('/roll 2d6+3', sixes)).toBe('🎲 rolled **2d6+3**: 6 + 6 + 3 = **15**');
  expect(rollDice('/roll d20-2', sixes)).toBe('🎲 rolled **1d20-2**: 6 − 2 = **4**');
  expect(rollDice('/coin', () => 1)).toBe('🪙 flipped a coin: **Heads**');
  expect(rollDice('/coin', () => 0)).toBe('🪙 flipped a coin: **Tails**');
  expect(rollDice('/roll 21d6')).toBeNull();
  expect(rollDice('/roll 1d1')).toBeNull();
  expect(rollDice('/roller')).toBeNull();
  expect(rollDice('hello /roll')).toBeNull();
  for (let index = 0; index < 50; index++) {
    const total = Number(/\*\*(\d+)\*\*$/.exec(rollDice('/roll 3d6')!)![1]);
    expect(total).toBeGreaterThanOrEqual(3);
    expect(total).toBeLessThanOrEqual(18);
  }
});

test('0.59 #4 #5 #12 #20 #22 #24: saved lists, personal emoji, anonymous polls, dice, reminders, countdowns', async () => {
  const ctx = await setup('msg', ['own', 'mem', 'out']);
  const [owner, member, outsider] = ctx.people;
  try {
    const server = await serverWith({ ...ctx, people: [owner, member] });
    const channelId = server.channelId;
    const hello = (await send(ctx, owner, `/api/messages/channel/${channelId}`, { body: 'hello' })).body as {
      id: string;
    };

    // Bookmarks and read later: only yours, and gone when you can't see the message any more.
    expect(
      (await ctx.call(member, 'PUT', `/api/saved/${hello.id}`, { list: 'bookmark', saved: true })).status,
    ).toBe(200);
    expect(
      (await ctx.call(member, 'PUT', `/api/saved/${hello.id}`, { list: 'later', saved: true })).status,
    ).toBe(200);
    expect(
      (await ctx.call(outsider, 'PUT', `/api/saved/${hello.id}`, { list: 'later', saved: true })).status,
    ).toBe(404);
    let saved = (await ctx.call(member, 'GET', '/api/saved')).body as {
      list: string;
      message: { id: string };
      where: string;
    }[];
    expect(saved.map((item) => item.list).sort()).toEqual(['bookmark', 'later']);
    expect(saved[0].where).toBe('#general · Test server');
    expect((await ctx.call(owner, 'GET', '/api/saved')).body).toEqual([]);
    await ctx.call(member, 'PUT', `/api/saved/${hello.id}`, { list: 'later', saved: false });
    saved = (await ctx.call(member, 'GET', '/api/saved')).body;
    expect(saved.map((item) => item.list)).toEqual(['bookmark']);
    await ctx.call(member, 'DELETE', `/api/servers/${server.id}/members/${member.id}`);
    expect((await ctx.call(member, 'GET', '/api/saved')).body).toEqual([]);
    const invite = (await ctx.call(owner, 'POST', `/api/servers/${server.id}/invites`, {})).body as {
      code: string;
    };
    await ctx.call(member, 'POST', `/api/invites/${invite.code}/join`, {});

    // Personal emoji: a real picture, a unique name; anyone signed in sees it; it reacts too.
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    expect(
      (await ctx.call(member, 'POST', '/api/emoji', { name: 'Bad Name', mime: 'image/png', data: png }))
        .status,
    ).toBe(400);
    expect(
      (await ctx.call(member, 'POST', '/api/emoji', { name: 'fake', mime: 'image/png', data: 'aGVsbG8=' }))
        .status,
    ).toBe(400);
    const party = (
      await ctx.call(member, 'POST', '/api/emoji', { name: 'party', mime: 'image/png', data: png })
    ).body as { id: string; url: string };
    expect(party.id).toMatch(/^[0-9a-f]{16}$/);
    expect(
      (await ctx.call(member, 'POST', '/api/emoji', { name: 'party', mime: 'image/png', data: png })).status,
    ).toBe(409);
    const picture = await ctx.host.app.inject({
      method: 'GET',
      url: party.url,
      headers: { cookie: outsider.cookie },
    });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
    const token = `<:party:${party.id}>`;
    expect(
      (await ctx.call(owner, 'POST', `/api/messages/${hello.id}/reactions`, { emoji: token })).body.reactions,
    ).toMatchObject([{ emoji: token, count: 1 }]);
    expect(
      (
        await ctx.call(owner, 'POST', `/api/messages/${hello.id}/reactions`, {
          emoji: `<:party:${'z'.repeat(16)}>`,
        })
      ).status,
    ).toBe(400);
    const copied = (await ctx.call(owner, 'POST', `/api/emoji/${party.id}/copy`, { name: 'party' })).body;
    expect(copied).toMatchObject({ name: 'party', ownerId: owner.id });
    expect((await ctx.call(member, 'GET', '/api/emoji')).body).toHaveLength(1);
    expect((await ctx.call(owner, 'DELETE', `/api/emoji/${party.id}`)).status).toBe(404);
    expect((await ctx.call(member, 'DELETE', `/api/emoji/${party.id}`)).status).toBe(200);

    // Anonymous polls: counts, never who.
    const { buildPollBody } = await import('../shared/pollFormat');
    const pollBody = buildPollBody({
      title: 'Pizza?',
      choices: ['Yes', 'No'],
      multiple: false,
      anonymous: true,
    });
    const poll = (await send(ctx, owner, `/api/messages/channel/${channelId}`, { body: pollBody })).body as {
      id: string;
    };
    const voted = (await ctx.call(member, 'POST', `/api/messages/${poll.id}/reactions`, { emoji: '1️⃣' }))
      .body;
    expect(voted.reactions).toEqual([{ emoji: '1️⃣', count: 1, mine: true, userIds: [] }]);
    const seenByOwner = (
      await ctx.call(owner, 'GET', `/api/messages/channel/${channelId}`)
    ).body.messages.find((m: { id: string }) => m.id === poll.id);
    expect(seenByOwner.reactions).toEqual([{ emoji: '1️⃣', count: 1, mine: false, userIds: [] }]);
    const open = buildPollBody({ title: 'Pizza?', choices: ['Yes', 'No'], multiple: false });
    expect(
      (await ctx.call(owner, 'PATCH', `/api/messages/${poll.id}`, { body: open, mentionRefs: [] })).status,
    ).toBe(400);

    // Dice: the host writes the result.
    const rolled = (await send(ctx, member, `/api/messages/channel/${channelId}`, { body: '/roll 2d6' }))
      .body;
    expect(rolled.body).toMatch(/^🎲 rolled \*\*2d6\*\*: \d \+ \d = \*\*\d{1,2}\*\*$/);

    // Reminders: yours only, in the future, cancellable.
    const remind = (who: typeof owner, dueAt: number) =>
      ctx.call(who, 'POST', '/api/reminders', {
        scopeType: 'channel',
        scopeId: channelId,
        text: 'stretch',
        dueAt,
      });
    expect((await remind(member, Date.now())).status).toBe(400);
    expect((await remind(outsider, Date.now() + 120_000)).status).toBe(403);
    const reminder = (await remind(member, Date.now() + 120_000)).body as { id: string };
    expect((await ctx.call(member, 'GET', '/api/reminders')).body).toMatchObject([
      { id: reminder.id, text: 'stretch' },
    ]);
    expect((await ctx.call(owner, 'DELETE', `/api/reminders/${reminder.id}`)).status).toBe(404);
    expect((await ctx.call(member, 'DELETE', `/api/reminders/${reminder.id}`)).status).toBe(200);

    // Countdowns: owners and admins in channels; at most 5 at once.
    const endsAt = Date.now() + 3_600_000;
    const add = (who: typeof owner, title: string) =>
      ctx.call(who, 'POST', `/api/countdowns/channel/${channelId}`, { title, endsAt });
    expect((await add(member, 'Exam')).status).toBe(403);
    const countdown = (await add(owner, 'Exam')).body as { id: string };
    expect((await ctx.call(member, 'GET', `/api/countdowns/channel/${channelId}`)).body).toMatchObject([
      { id: countdown.id, title: 'Exam', endsAt },
    ]);
    expect((await ctx.call(outsider, 'GET', `/api/countdowns/channel/${channelId}`)).status).toBe(403);
    for (let index = 0; index < 4; index++) await add(owner, `C${index}`);
    expect((await add(owner, 'Six')).status).toBe(413);
    expect((await ctx.call(member, 'DELETE', `/api/countdowns/${countdown.id}`)).status).toBe(403);
    expect((await ctx.call(owner, 'DELETE', `/api/countdowns/${countdown.id}`)).status).toBe(200);
  } finally {
    await ctx.done();
  }
}, 30_000);

test('0.59 #9: sign-up needs 13+, keeps only day and month, and a refused device stays refused', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-059-age-'));
  const host = await createNexusServer({ dataDir, port: 0, owners: ['age_owner'] });
  try {
    const today = new Date();
    const signUp = (username: string, device: string, birthDate?: object) =>
      host.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { 'x-orbit-device': device },
        payload: {
          username,
          displayName: username,
          password: 'test-password-123',
          ...(birthDate ? { birthDate } : {}),
        },
      });
    const kidDevice = 'kid-device-0123456789';
    const young = await signUp('age_kid', kidDevice, { year: today.getFullYear() - 10, month: 1, day: 1 });
    expect(young.statusCode).toBe(403);
    expect(young.json().error).toMatch(/at least 13/);
    // The same device can't just pick an older date.
    expect((await signUp('age_kid2', kidDevice, { year: 1990, month: 1, day: 1 })).statusCode).toBe(403);
    expect((await signUp('age_kid3', kidDevice)).statusCode).toBe(403);
    // Not a real date.
    expect(
      (await signUp('age_bad', 'other-device-0123456789', { year: 1990, month: 2, day: 30 })).statusCode,
    ).toBe(400);
    // Turning 13 today is fine.
    const thirteen = await signUp('age_teen', 'teen-device-0123456789', {
      year: today.getFullYear() - 13,
      month: today.getMonth() + 1,
      day: today.getDate(),
    });
    expect(thirteen.statusCode).toBe(200);
    const adult = await signUp('age_adult', 'adult-device-0123456789', { year: 1995, month: 3, day: 14 });
    expect(adult.statusCode).toBe(200);
    const adultCookie = adult.headers['set-cookie']!.toString().split(';')[0];
    const boot = (
      await host.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie: adultCookie } })
    ).json();
    expect(boot.settings.birthday).toEqual({ day: 14, month: 3, announce: true, show: false });
    expect(boot.settings.needsBirthDate).toBe(false);
    // Only day and month are stored.
    const columns = (
      host.database.sqlite.prepare('PRAGMA table_info(birthdays)').all() as { name: string }[]
    ).map((column) => column.name);
    expect(columns).not.toContain('year');
    // The device block lasts a fixed year: a date worked out from the birthday would keep the birth year.
    const yearAhead = Date.now() + 365 * 24 * 60 * 60_000;
    for (const row of host.database.sqlite.prepare('SELECT until FROM age_blocks').all() as {
      until: number;
    }[])
      expect(Math.abs(row.until - yearAhead)).toBeLessThan(60_000);

    // Accounts from before 0.59 are asked once; under 13 locks the account until the owner unlocks it.
    const old = await signUp('age_old', 'old-device-0123456789');
    const oldCookie = old.headers['set-cookie']!.toString().split(';')[0];
    const oldBoot = (
      await host.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie: oldCookie } })
    ).json();
    expect(oldBoot.settings.needsBirthDate).toBe(true);
    const lock = await host.app.inject({
      method: 'POST',
      url: '/api/me/birthday',
      headers: { cookie: oldCookie, 'x-orbit-device': 'old-device-0123456789' },
      payload: { year: today.getFullYear() - 12, month: 6, day: 1 },
    });
    expect(lock.statusCode).toBe(403);
    expect(lock.json()).toMatchObject({ locked: true });
    expect(
      (await host.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie: oldCookie } }))
        .statusCode,
    ).toBe(401);
    const login = () =>
      host.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'age_old', password: 'test-password-123' },
      });
    expect((await login()).statusCode).toBe(403);
    const owner = await signUp('age_owner', 'owner-device-0123456789', { year: 1980, month: 5, day: 5 });
    const ownerCookie = owner.headers['set-cookie']!.toString().split(';')[0];
    const lockedList = (
      await host.app.inject({ method: 'GET', url: '/api/locked-accounts', headers: { cookie: ownerCookie } })
    ).json();
    expect(lockedList).toMatchObject([{ user: { username: 'age_old' }, reason: 'age' }]);
    expect(
      (
        await host.app.inject({
          method: 'GET',
          url: '/api/locked-accounts',
          headers: { cookie: adultCookie },
        })
      ).statusCode,
    ).toBe(403);
    const oldId = lockedList[0].user.id as string;
    expect(
      (
        await host.app.inject({
          method: 'POST',
          url: `/api/locked-accounts/${oldId}/unlock`,
          headers: { cookie: ownerCookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(200);
    expect((await login()).statusCode).toBe(200);
  } finally {
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);

test('0.59 #7 #9 #11: nicknames, birthday announcements and privacy, statuses that go back', async () => {
  const ctx = await setup('ppl', ['own', 'mem', 'adm']);
  const [owner, member, admin] = ctx.people;
  try {
    const server = await serverWith(ctx);
    await ctx.call(owner, 'PATCH', `/api/servers/${server.id}/members/${admin.id}`, { memberRole: 'admin' });
    // Nicknames in a server: only your own (0.59 bug list: not even admins change other people's).
    const nick = (who: typeof owner, target: string, nickname: string) =>
      ctx.call(who, 'PUT', `/api/nicknames/server/${server.id}/${target}`, { nickname });
    expect((await nick(member, member.id, 'Memo')).status).toBe(200);
    expect((await nick(member, admin.id, 'Boss')).status).toBe(403);
    expect((await nick(admin, member.id, 'Memo2')).status).toBe(403);
    expect((await nick(admin, owner.id, 'Chief')).status).toBe(403);
    expect((await nick(owner, owner.id, 'Chief')).status).toBe(200);
    let boot = (await ctx.call(member, 'GET', '/api/bootstrap')).body;
    expect(boot.servers[0].nicknames).toEqual({ [member.id]: 'Memo', [owner.id]: 'Chief' });
    expect((await nick(member, member.id, '')).status).toBe(200);
    boot = (await ctx.call(member, 'GET', '/api/bootstrap')).body;
    expect(boot.servers[0].nicknames).toEqual({ [owner.id]: 'Chief' });
    // A group: everyone sets only their own (the owner too).
    const group = (await ctx.call(owner, 'POST', '/api/conversations', { userIds: [member.id, admin.id] }))
      .body as {
      id: string;
    };
    expect(
      (
        await ctx.call(member, 'PUT', `/api/nicknames/conversation/${group.id}/${admin.id}`, {
          nickname: 'x',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await ctx.call(owner, 'PUT', `/api/nicknames/conversation/${group.id}/${admin.id}`, {
          nickname: 'x',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await ctx.call(admin, 'PUT', `/api/nicknames/conversation/${group.id}/${admin.id}`, {
          nickname: 'Ad',
        })
      ).status,
    ).toBe(200);
    boot = (await ctx.call(admin, 'GET', '/api/bootstrap')).body;
    expect(boot.conversations.find((c: { id: string }) => c.id === group.id).nicknames).toEqual({
      [admin.id]: 'Ad',
    });

    // Birthdays: announced in the channel admins pick, never with the year; off when the person says so.
    expect(
      (
        await ctx.call(member, 'PUT', `/api/servers/${server.id}/birthday-channel`, {
          channelId: server.channelId,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await ctx.call(owner, 'PUT', `/api/servers/${server.id}/birthday-channel`, {
          channelId: server.channelId,
        })
      ).status,
    ).toBe(200);
    const today = new Date();
    expect(
      (
        await ctx.call(member, 'POST', '/api/me/birthday', {
          year: 2000,
          month: today.getMonth() + 1,
          day: today.getDate(),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await ctx.call(admin, 'POST', '/api/me/birthday', {
          year: 2000,
          month: today.getMonth() + 1,
          day: today.getDate(),
        })
      ).status,
    ).toBe(200);
    expect((await ctx.call(admin, 'PATCH', '/api/me/birthday', { announce: false })).status).toBe(200);
    const morning = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 9, 0);
    ctx.host.announceBirthdays(morning);
    ctx.host.announceBirthdays(morning);
    const messages = (await ctx.call(owner, 'GET', `/api/messages/channel/${server.channelId}`)).body
      .messages as {
      body: string;
      birthday?: { userId: string };
    }[];
    const birthdayLines = messages.filter((m) => m.birthday);
    expect(birthdayLines).toHaveLength(1);
    expect(birthdayLines[0].birthday).toEqual({ userId: member.id });
    expect(birthdayLines[0].body).not.toMatch(/2000|\d{2} years/);
    // The day shows on the profile only when they say so.
    let seen = (await ctx.call(owner, 'GET', '/api/bootstrap')).body.users.find(
      (u: { id: string }) => u.id === member.id,
    );
    expect(seen.birthday).toBeUndefined();
    await ctx.call(member, 'PATCH', '/api/me/birthday', { show: true });
    seen = (await ctx.call(owner, 'GET', '/api/bootstrap')).body.users.find(
      (u: { id: string }) => u.id === member.id,
    );
    expect(seen.birthday).toEqual({ day: today.getDate(), month: today.getMonth() + 1 });

    // A status that goes back by itself.
    const until = Date.now() + 60_000;
    expect((await ctx.call(member, 'PATCH', '/api/me', { status: 'dnd', statusUntil: until })).status).toBe(
      200,
    );
    expect((await ctx.call(member, 'GET', '/api/bootstrap')).body.me).toMatchObject({
      status: 'dnd',
      statusUntil: until,
    });
    expect(
      (await ctx.call(member, 'PATCH', '/api/me', { status: 'dnd', statusUntil: Date.now() - 1 })).status,
    ).toBe(400);
    ctx.host.restoreStatuses(until + 1);
    expect((await ctx.call(member, 'GET', '/api/bootstrap')).body.me).toMatchObject({
      status: 'online',
      statusUntil: null,
    });
  } finally {
    await ctx.done();
  }
}, 30_000);

test('0.59 #9: ages and birthdays by the calendar', async () => {
  const { ageOn, birthdayIsToday, realBirthDate } = await import('./people');
  const today = new Date(2026, 9, 26);
  expect(ageOn({ year: 2013, month: 10, day: 26 }, today)).toBe(13);
  expect(ageOn({ year: 2013, month: 10, day: 27 }, today)).toBe(12);
  expect(realBirthDate({ year: 2001, month: 2, day: 29 })).toBe(false);
  expect(realBirthDate({ year: 2030, month: 1, day: 1 }, today)).toBe(false);
  expect(birthdayIsToday(29, 2, new Date(2027, 1, 28))).toBe(true);
  expect(birthdayIsToday(29, 2, new Date(2028, 1, 28))).toBe(false);
  expect(birthdayIsToday(29, 2, new Date(2028, 1, 29))).toBe(true);
});

test('0.59 #13 #15 #25: soundboard, raised hands in broadcasts, drawing on a share (with permission)', async () => {
  const { io: connect } = await import('socket.io-client');
  const ctx = await setup('call', ['own', 'mem', 'out']);
  const [owner, member, outsider] = ctx.people;
  const sockets: import('socket.io-client').Socket[] = [];
  try {
    const server = await serverWith({ ...ctx, people: [owner, member] });
    const voice = (
      await ctx.call(owner, 'POST', `/api/servers/${server.id}/channels`, { name: 'voice', type: 'voice' })
    ).body as { id: string };
    // Sounds: a real sound file, yours or the server's.
    const wav = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.alloc(4),
      Buffer.from('WAVEfmt '),
      Buffer.alloc(40),
    ]).toString('base64');
    expect(
      (
        await ctx.call(member, 'POST', '/api/sounds', {
          serverId: null,
          name: 'x',
          mime: 'audio/wav',
          data: 'aGVsbG8=',
        })
      ).status,
    ).toBe(400);
    const mine = (
      await ctx.call(member, 'POST', '/api/sounds', {
        serverId: null,
        name: 'Boop',
        mime: 'audio/wav',
        data: wav,
      })
    ).body as { id: string; owner: string };
    expect(mine.owner).toBe('user');
    const shared = (
      await ctx.call(member, 'POST', '/api/sounds', {
        serverId: server.id,
        name: 'Horn',
        mime: 'audio/wav',
        data: wav,
      })
    ).body as { id: string; owner: string };
    expect(shared.owner).toBe('server');
    expect(
      (
        await ctx.call(outsider, 'POST', '/api/sounds', {
          serverId: server.id,
          name: 'No',
          mime: 'audio/wav',
          data: wav,
        })
      ).status,
    ).toBe(403);
    expect(
      (await ctx.call(owner, 'GET', `/api/sounds?serverId=${server.id}`)).body.map(
        (s: { id: string }) => s.id,
      ),
    ).toEqual([shared.id]);
    expect((await ctx.call(owner, 'DELETE', `/api/sounds/${mine.id}`)).status).toBe(403);

    // In the voice channel: playing a sound reaches everyone in the call.
    const address = await ctx.host.start();
    const join = (cookie: string) =>
      new Promise<import('socket.io-client').Socket>((resolve, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const [ownerSocket, memberSocket] = await Promise.all([join(owner.cookie), join(member.cookie)]);
    const room = { type: 'channel', id: voice.id };
    for (const socket of [ownerSocket, memberSocket]) {
      const joined = (await socket.emitWithAck('call:join', room)) as { peers?: unknown };
      expect(joined).toHaveProperty('peers');
    }
    const heard = new Promise<{ soundId: string; from: string }>((resolve) =>
      ownerSocket.once('soundboard:played', resolve),
    );
    expect(await memberSocket.emitWithAck('soundboard:play', { ...room, soundId: shared.id })).toEqual({
      ok: true,
    });
    expect(await heard).toMatchObject({ soundId: shared.id, from: member.id });
    expect(await memberSocket.emitWithAck('soundboard:play', { ...room, soundId: mine.id })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/moment/),
    });
    // Someone else's personal sound can't be played.
    await new Promise((resolve) => setTimeout(resolve, 1600));
    expect(await ownerSocket.emitWithAck('soundboard:play', { ...room, soundId: mine.id })).toMatchObject({
      ok: false,
    });

    // Drawing: only on a real share, only after the sharer allows.
    memberSocket.emit('voice:self', {
      ...room,
      muted: false,
      deafened: false,
      cameraOn: false,
      screenSharing: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const points = {
      ...room,
      sharerId: member.id,
      stroke: 'abcd1',
      tool: 'pen',
      color: '#ff0000',
      points: [[0.1, 0.2]],
    };
    let leaked = false;
    memberSocket.on('draw:points', () => (leaked = true));
    ownerSocket.emit('draw:points', points);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(leaked).toBe(false);
    const asked = new Promise<{ from: string }>((resolve) => memberSocket.once('draw:requested', resolve));
    ownerSocket.emit('draw:request', { ...room, sharerId: member.id });
    expect(await asked).toMatchObject({ from: owner.id });
    const state = new Promise<{ allowed: string[] }>((resolve) => ownerSocket.once('draw:state', resolve));
    memberSocket.emit('draw:allow', { ...room, userId: owner.id, allow: true });
    expect((await state).allowed).toEqual([owner.id]);
    const drawn = new Promise<{ from: string; points: number[][] }>((resolve) =>
      memberSocket.once('draw:points', resolve),
    );
    ownerSocket.emit('draw:points', points);
    expect(await drawn).toMatchObject({ from: owner.id, points: [[0.1, 0.2]] });

    // Broadcasts: a listener raises a hand; the host lets them speak (the hand goes down).
    const live = (await ctx.call(owner, 'POST', `/api/servers/${server.id}/broadcasts`, { name: 'Lecture' }))
      .body as {
      channelId: string;
    };
    const raised = (
      await ctx.call(member, 'POST', `/api/broadcasts/${live.channelId}/hand`, { raised: true })
    ).body;
    expect(raised.hands).toEqual([member.id]);
    expect(
      (await ctx.call(owner, 'POST', `/api/broadcasts/${live.channelId}/hand`, { raised: true })).status,
    ).toBe(400);
    expect(
      (await ctx.call(outsider, 'POST', `/api/broadcasts/${live.channelId}/hand`, { raised: true })).status,
    ).toBe(403);
    const speaking = (
      await ctx.call(owner, 'POST', `/api/broadcasts/${live.channelId}/speakers/${member.id}`, {
        speak: true,
      })
    ).body;
    expect(speaking).toMatchObject({ speakerIds: [member.id], hands: [] });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await ctx.done();
  }
}, 30_000);

test('0.59 #8: tic-tac-toe, chess and drawing guess, with every move checked by the host', async () => {
  const { io: connect } = await import('socket.io-client');
  const { squareIndex } = await import('../shared/chess');
  const ctx = await setup('game', ['ann', 'ben', 'cat', 'out']);
  const [ann, ben, cat, outsider] = ctx.people;
  const sockets: import('socket.io-client').Socket[] = [];
  try {
    const server = await serverWith({ ...ctx, people: [ann, ben, cat] });
    const scope = { scopeType: 'channel', scopeId: server.channelId };
    // Tic-tac-toe against "anyone": the first to join plays O.
    const ttt = (await ctx.call(ann, 'POST', '/api/games', { ...scope, kind: 'tictactoe' })).body as {
      messageId: string;
      game: { status: string };
    };
    expect(ttt.game.status).toBe('waiting');
    expect((await ctx.call(outsider, 'POST', `/api/games/${ttt.messageId}/join`, {})).status).toBe(403);
    expect((await ctx.call(ben, 'POST', `/api/games/${ttt.messageId}/join`, {})).body.status).toBe('playing');
    expect((await ctx.call(cat, 'POST', `/api/games/${ttt.messageId}/join`, {})).status).toBe(409);
    const play = (who: typeof ann, cell: number) =>
      ctx.call(who, 'POST', `/api/games/${ttt.messageId}/move`, { cell });
    expect((await play(ben, 0)).status).toBe(409); // not Ben's turn
    await play(ann, 0);
    expect((await play(ben, 0)).status).toBe(409); // taken
    await play(ben, 3);
    await play(ann, 1);
    await play(ben, 4);
    const won = (await play(ann, 2)).body;
    expect(won).toMatchObject({ status: 'won', winner: ann.id, line: [0, 1, 2] });
    expect((await play(ben, 5)).status).toBe(409);
    // The game travels with its message.
    const listed = (
      await ctx.call(cat, 'GET', `/api/messages/channel/${server.channelId}`)
    ).body.messages.find((m: { id: string }) => m.id === ttt.messageId);
    expect(listed.game).toMatchObject({ kind: 'tictactoe', status: 'won' });

    // Chess against Ben: only legal moves, in turn; checkmate ends it.
    const chess = (await ctx.call(ann, 'POST', '/api/games', { ...scope, kind: 'chess', opponentId: ben.id }))
      .body as {
      messageId: string;
    };
    const move = (who: typeof ann, from: string, to: string) =>
      ctx.call(who, 'POST', `/api/games/${chess.messageId}/move`, {
        from: squareIndex(from),
        to: squareIndex(to),
      });
    expect((await move(ann, 'e2', 'e5')).status).toBe(409);
    expect((await move(ben, 'e7', 'e5')).status).toBe(409);
    await move(ann, 'f2', 'f3');
    await move(ben, 'e7', 'e5');
    await move(ann, 'g2', 'g4');
    const mated = (await move(ben, 'd8', 'h4')).body;
    expect(mated).toMatchObject({ status: 'checkmate', winner: ben.id, check: true });
    expect(mated.moves).toEqual(['f2f3', 'e7e5', 'g2g4', 'd8h4']);

    // Drawing guess: the drawer alone gets the word; a right guess scores; everyone draws once.
    const draw = (await ctx.call(ann, 'POST', '/api/games', { ...scope, kind: 'draw' })).body as {
      messageId: string;
    };
    expect((await ctx.call(ann, 'POST', `/api/games/${draw.messageId}/start`, {})).status).toBe(409);
    await ctx.call(ben, 'POST', `/api/games/${draw.messageId}/join`, {});
    const address = await ctx.host.start();
    const join = (cookie: string) =>
      new Promise<import('socket.io-client').Socket>((resolve, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const [annSocket, benSocket] = await Promise.all([join(ann.cookie), join(ben.cookie)]);
    let benSawWord = false;
    benSocket.on('game:word', () => (benSawWord = true));
    const annWord = new Promise<{ word: string }>((resolve) => annSocket.once('game:word', resolve));
    expect((await ctx.call(ben, 'POST', `/api/games/${draw.messageId}/start`, {})).status).toBe(403);
    const started = (await ctx.call(ann, 'POST', `/api/games/${draw.messageId}/start`, {})).body;
    expect(started).toMatchObject({ status: 'playing', round: 1, rounds: 2, drawer: ann.id });
    const { word } = await annWord;
    expect(started.hint).toBe(word.replace(/[a-z]/g, '_'));
    expect(JSON.stringify(started)).not.toContain(`"${word}"`);
    const stroke = new Promise<{ stroke: { points: number[][] } }>((resolve) =>
      benSocket.once('game:stroke', resolve),
    );
    annSocket.emit('game:stroke', {
      messageId: draw.messageId,
      stroke: { id: 'abcd1', color: '#111111', size: 4, points: [[0.5, 0.5]] },
    });
    expect((await stroke).stroke.points).toEqual([[0.5, 0.5]]);
    benSocket.emit('game:stroke', {
      messageId: draw.messageId,
      stroke: { id: 'abcd2', color: '#111111', size: 4, points: [[0.1, 0.1]] },
    });
    expect(
      await annSocket.emitWithAck('game:guess', { messageId: draw.messageId, text: word }),
    ).toMatchObject({
      ok: false,
    });
    expect(await benSocket.emitWithAck('game:guess', { messageId: draw.messageId, text: 'zzzzzz' })).toEqual({
      ok: true,
    });
    const nextWord = new Promise<{ word: string }>((resolve) => benSocket.once('game:word', resolve));
    expect(
      await benSocket.emitWithAck('game:guess', { messageId: draw.messageId, text: word.toUpperCase() }),
    ).toEqual({
      ok: true,
      correct: true,
    });
    await nextWord;
    expect(benSawWord).toBe(true);
    const round2 = (
      await ctx.call(ann, 'GET', `/api/messages/channel/${server.channelId}`)
    ).body.messages.find((m: { id: string }) => m.id === draw.messageId).game;
    expect(round2).toMatchObject({
      round: 2,
      drawer: ben.id,
      lastWord: word,
      scores: { [ben.id]: 100, [ann.id]: 25 },
    });
    const sync = (await benSocket.emitWithAck('game:sync', { messageId: draw.messageId })) as {
      word?: string;
    };
    expect(typeof sync.word).toBe('string');
    expect(
      ((await annSocket.emitWithAck('game:sync', { messageId: draw.messageId })) as { word?: string }).word,
    ).toBe(undefined);
    const ended = (await ctx.call(ann, 'POST', `/api/games/${draw.messageId}/resign`, {})).body;
    expect(ended).toMatchObject({ status: 'ended', drawer: null });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await ctx.done();
  }
}, 30_000);

test('0.59 #18 #26 #27: invite links with limits, joining with a question and approval, the decoy PIN', async () => {
  const ctx = await setup('acc', ['own', 'ann', 'ben', 'cat', 'dan']);
  const [owner, ann, ben, cat, dan] = ctx.people;
  try {
    const server = (await ctx.call(owner, 'POST', '/api/servers', { name: 'Club' })).body as { id: string };
    // #18: a link for one person that never expires; options are checked.
    const once = (
      await ctx.call(owner, 'POST', `/api/servers/${server.id}/invites`, { minutes: null, maxUses: 1 })
    ).body as { code: string; expiresAt: number | null; maxUses: number | null };
    expect(once).toMatchObject({ expiresAt: null, maxUses: 1, remainingUses: 1, active: true });
    expect((await ctx.call(owner, 'POST', `/api/servers/${server.id}/invites`, { minutes: 7 })).status).toBe(
      400,
    );
    const open = (
      await ctx.call(owner, 'POST', `/api/servers/${server.id}/invites`, { minutes: 60, maxUses: null })
    ).body as { code: string; expiresAt: number; remainingUses: number | null };
    expect(open.remainingUses).toBeNull();
    expect(open.expiresAt - Date.now()).toBeGreaterThan(59 * 60_000);
    expect((await ctx.call(ann, 'POST', `/api/invites/${once.code}/join`, {})).status).toBe(200);
    expect((await ctx.call(ben, 'POST', `/api/invites/${once.code}/join`, {})).status).toBe(404);

    // #27: a question with an answer Orbit checks.
    expect(
      (
        await ctx.call(ann, 'PUT', `/api/servers/${server.id}/join-rules`, {
          approval: false,
          question: 'Q',
          answer: 'a',
        })
      ).status,
    ).toBe(403);
    await ctx.call(owner, 'PUT', `/api/servers/${server.id}/join-rules`, {
      approval: false,
      question: 'Which room?',
      answer: 'Room 12',
    });
    const asked = await ctx.call(ben, 'POST', `/api/invites/${open.code}/join`, {});
    expect(asked.status).toBe(428);
    expect(asked.body).toMatchObject({ question: 'Which room?', serverName: 'Club' });
    expect(
      (await ctx.call(ben, 'POST', `/api/invites/${open.code}/join`, { answer: 'room 13' })).status,
    ).toBe(403);
    expect(
      (await ctx.call(ben, 'POST', `/api/invites/${open.code}/join`, { answer: '  ROOM 12 ' })).body,
    ).toEqual({
      serverId: server.id,
    });
    // After five wrong answers even the right one waits (no trying every answer).
    for (let attempt = 0; attempt < 5; attempt++)
      expect(
        (await ctx.call(dan, 'POST', `/api/invites/${open.code}/join`, { answer: `room ${attempt}` })).status,
      ).toBe(403);
    expect(
      (await ctx.call(dan, 'POST', `/api/invites/${open.code}/join`, { answer: 'Room 12' })).status,
    ).toBe(429);
    // Approval: Cat waits; the answer shows to admins; letting her in makes her a member.
    await ctx.call(owner, 'PUT', `/api/servers/${server.id}/join-rules`, {
      approval: true,
      question: 'Who invited you?',
      answer: '',
    });
    const waiting = await ctx.call(cat, 'POST', `/api/invites/${open.code}/join`, { answer: 'Ann' });
    expect(waiting.status).toBe(202);
    expect(waiting.body).toMatchObject({ pending: true, serverId: server.id });
    expect((await ctx.call(cat, 'GET', '/api/bootstrap')).body.servers).toEqual([]);
    expect((await ctx.call(ann, 'GET', `/api/servers/${server.id}/join-requests`)).status).toBe(403);
    const boot = (await ctx.call(owner, 'GET', '/api/bootstrap')).body;
    expect(boot.servers[0]).toMatchObject({
      joinRequests: 1,
      joinRules: { approval: true, question: 'Who invited you?' },
    });
    expect((await ctx.call(owner, 'GET', `/api/servers/${server.id}/join-requests`)).body).toMatchObject([
      { user: { id: cat.id }, answer: 'Ann' },
    ]);
    expect(
      (await ctx.call(owner, 'POST', `/api/servers/${server.id}/join-requests/${cat.id}`, { approve: true }))
        .status,
    ).toBe(200);
    expect(
      (await ctx.call(cat, 'GET', '/api/bootstrap')).body.servers.map((s: { id: string }) => s.id),
    ).toEqual([server.id]);

    // #26: the decoy PIN opens no real hidden chats (new apps make up their own).
    expect((await ctx.call(ann, 'PUT', '/api/hidden-chats/pin', { pin: '1234' })).status).toBe(200);
    expect(
      (await ctx.call(ann, 'PUT', '/api/hidden-chats/decoy', { pin: '1234', realPin: '1234' })).status,
    ).toBe(400);
    expect(
      (await ctx.call(ann, 'PUT', '/api/hidden-chats/decoy', { pin: '9999', realPin: '0000' })).status,
    ).toBe(403);
    expect(
      (await ctx.call(ann, 'PUT', '/api/hidden-chats/decoy', { pin: '9999', realPin: '1234' })).status,
    ).toBe(200);
    // The real PIN can't become the decoy (the decoy would open the real chats).
    expect(
      (await ctx.call(ann, 'PUT', '/api/hidden-chats/pin', { pin: '9999', currentPin: '1234' })).status,
    ).toBe(400);
    const dm = (await ctx.call(ann, 'POST', '/api/conversations', { userIds: [ben.id] })).body as {
      id: string;
    };
    await ctx.call(ann, 'PATCH', `/api/conversations/${dm.id}`, { hidden: true });
    expect((await ctx.call(ann, 'GET', '/api/bootstrap')).body.settings.decoyPin).toBe(true);
    const real = (await ctx.call(ann, 'POST', '/api/hidden-chats/unlock', { pin: '1234' })).body;
    expect(real.decoy).toBe(false);
    expect(real.conversations.map((c: { id: string }) => c.id)).toEqual([dm.id]);
    expect((await ctx.call(ann, 'POST', '/api/hidden-chats/unlock', { pin: '9999' })).body).toEqual({
      conversations: [],
      decoy: true,
    });
    expect((await ctx.call(ann, 'POST', '/api/hidden-chats/open', { pin: '9999' })).body).toEqual([]);
    expect((await ctx.call(ann, 'POST', '/api/hidden-chats/unlock', { pin: '5555' })).status).toBe(403);
    await ctx.call(ann, 'POST', '/api/hidden-chats/pin/remove', { pin: '1234' });
    expect((await ctx.call(ann, 'GET', '/api/bootstrap')).body.settings.decoyPin).toBe(false);
  } finally {
    await ctx.done();
  }
}, 30_000);

test('0.59: someone blocked in a one-to-one chat can’t rename you, pin countdowns or play there', async () => {
  const ctx = await setup('blk', ['ann', 'ben']);
  const [ann, ben] = ctx.people;
  try {
    const dm = (await ctx.call(ann, 'POST', '/api/conversations', { userIds: [ben.id] })).body as {
      id: string;
    };
    const game = (
      await ctx.call(ann, 'POST', '/api/games', {
        scopeType: 'conversation',
        scopeId: dm.id,
        kind: 'tictactoe',
        opponentId: ben.id,
      })
    ).body as { messageId: string };
    expect((await ctx.call(ann, 'POST', `/api/games/${game.messageId}/move`, { cell: 0 })).status).toBe(200);
    expect((await ctx.call(ann, 'POST', `/api/blocks/${ben.id}`, {})).status).toBe(200);
    expect(
      (await ctx.call(ben, 'PUT', `/api/nicknames/conversation/${dm.id}/${ann.id}`, { nickname: 'x' }))
        .status,
    ).toBe(403);
    expect(
      (await ctx.call(ben, 'PUT', `/api/nicknames/conversation/${dm.id}/${ben.id}`, { nickname: 'Benny' }))
        .status,
    ).toBe(200);
    expect(
      (
        await ctx.call(ben, 'POST', `/api/countdowns/conversation/${dm.id}`, {
          title: 'x',
          endsAt: Date.now() + 3_600_000,
        })
      ).status,
    ).toBe(403);
    expect((await ctx.call(ben, 'POST', `/api/games/${game.messageId}/move`, { cell: 4 })).status).toBe(403);
    // Giving up still works, so the game doesn't stay stuck.
    expect((await ctx.call(ben, 'POST', `/api/games/${game.messageId}/resign`, {})).status).toBe(200);
  } finally {
    await ctx.done();
  }
}, 30_000);
