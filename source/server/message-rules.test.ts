import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { buildPollBody } from '../shared/pollFormat';
import { createNexusServer } from './index';

// 0.81.1 (security): edits, reactions, pins, polls, broadcasts and temporary rooms keep the same rules as posting.

type Person = { id: string; cookie: string };

async function setup(prefix: string, names: string[]) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-rules-${prefix}-`));
  const host = await createNexusServer({ dataDir, port: 0 });
  const call = async (who: Person | null, method: string, url: string, payload?: unknown) => {
    const response = await host.app.inject({
      method: method as 'GET',
      url,
      headers: who ? { cookie: who.cookie } : {},
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  const people: Person[] = [];
  for (const name of names) {
    const response = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: `${prefix}_${name}`, displayName: name, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    people.push({
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    });
  }
  const send = async (who: Person, type: 'channel' | 'conversation', id: string, body: string) =>
    (await call(who, 'POST', `/api/messages/${type}/${id}`, { body, clientNonce: randomUUID(), mentionRefs: [] }))
      .body as { id: string };
  const react = async (who: Person, messageId: string, emoji: string) =>
    call(who, 'POST', `/api/messages/${messageId}/reactions`, { emoji });
  const edit = async (who: Person, messageId: string, body: string) =>
    call(who, 'PATCH', `/api/messages/${messageId}`, { body, mentionRefs: [] });
  /** A server owned by the first person; everyone else joins through an invite. */
  const club = async () => {
    const [owner, ...others] = people;
    const created = (await call(owner, 'POST', '/api/servers', { name: 'Club' })).body as {
      id: string;
      channelId: string;
    };
    const code = (await call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body.code as string;
    for (const person of others)
      expect((await call(person, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
    return created;
  };
  const done = async () => {
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { people, call, send, react, edit, club, done };
}

test('a block stops edits, reactions and pins in the direct chat, not only new messages', async () => {
  const ctx = await setup('blk', ['ana', 'ben']);
  const [ana, ben] = ctx.people;
  try {
    await ctx.call(ana, 'POST', '/api/friends/requests', { username: 'blk_ben' });
    expect((await ctx.call(ben, 'POST', `/api/friends/${ana.id}/accept`)).status).toBe(200);
    const dm = (await ctx.call(ana, 'POST', '/api/conversations', { userIds: [ben.id] })).body as { id: string };
    const fromAna = await ctx.send(ana, 'conversation', dm.id, 'hi');
    const fromBen = await ctx.send(ben, 'conversation', dm.id, 'hey');
    expect((await ctx.call(ana, 'POST', `/api/blocks/${ben.id}`)).status).toBe(200);

    // The blocked side gets the same generic refusal as for a new message.
    const edited = await ctx.edit(ben, fromBen.id, 'harass edit');
    expect(edited.status).toBe(403);
    expect(edited.body.error).toBe('Message failed to send.');
    expect((await ctx.react(ben, fromAna.id, '👍')).status).toBe(403);
    expect((await ctx.call(ben, 'POST', `/api/messages/${fromAna.id}/pin`)).status).toBe(403);
    // The blocker is told why.
    const reacted = await ctx.react(ana, fromBen.id, '👍');
    expect(reacted.status).toBe(403);
    expect(reacted.body.error).toBe('You blocked this person. Unblock them to send messages.');
    const history = (await ctx.call(ana, 'GET', `/api/messages/conversation/${dm.id}`)).body.messages as {
      id: string;
      body: string;
      reactions: unknown[];
      pinned?: unknown;
    }[];
    expect(history.find((message) => message.id === fromBen.id)?.body).toBe('hey');
    expect(history.find((message) => message.id === fromAna.id)?.reactions).toEqual([]);

    // Unblocked, everything works again.
    expect((await ctx.call(ana, 'DELETE', `/api/blocks/${ben.id}`)).status).toBe(200);
    expect((await ctx.edit(ben, fromBen.id, 'hey there')).status).toBe(200);
    expect((await ctx.react(ben, fromAna.id, '👍')).status).toBe(200);
    expect((await ctx.call(ben, 'POST', `/api/messages/${fromAna.id}/pin`)).status).toBe(200);
  } finally {
    await ctx.done();
  }
});

test('a timeout, the rules gate and read-only channels hold for edits and reactions', async () => {
  const ctx = await setup('mod', ['own', 'amy']);
  const [owner, amy] = ctx.people;
  try {
    const { id: serverId, channelId } = await ctx.club();
    const fromAmy = await ctx.send(amy, 'channel', channelId, 'hello');
    const fromOwner = await ctx.send(owner, 'channel', channelId, 'welcome');

    // Timed out: no edits, no reactions.
    expect((await ctx.call(owner, 'PUT', `/api/servers/${serverId}/timeouts/${amy.id}`, { minutes: 10 })).status).toBe(
      200,
    );
    const edited = await ctx.edit(amy, fromAmy.id, 'spam https://evil.example');
    expect(edited.status).toBe(403);
    expect(edited.body.error).toMatch(/timed out/);
    expect((await ctx.react(amy, fromOwner.id, '👍')).status).toBe(403);
    expect((await ctx.react(amy, fromAmy.id, '👍')).status).toBe(403);
    await ctx.call(owner, 'DELETE', `/api/servers/${serverId}/timeouts/${amy.id}`);
    expect((await ctx.react(amy, fromOwner.id, '👍')).status).toBe(200);
    expect((await ctx.edit(amy, fromAmy.id, 'hello all')).status).toBe(200);

    // New rules: Amy accepts them before she edits or reacts again.
    await ctx.call(owner, 'PUT', `/api/servers/${serverId}/rules`, { welcome: 'Hi!', rules: 'Be kind' });
    expect((await ctx.edit(amy, fromAmy.id, 'hello everyone')).body.error).toBe('Accept the server rules first');
    expect((await ctx.react(amy, fromOwner.id, '🎉')).status).toBe(403);
    await ctx.call(amy, 'POST', `/api/servers/${serverId}/rules/accept`);
    expect((await ctx.react(amy, fromOwner.id, '🎉')).status).toBe(200);
    expect((await ctx.edit(amy, fromAmy.id, 'hello everyone')).status).toBe(200);

    // Read-only: members can't rewrite what they posted before, but they still react.
    expect((await ctx.call(owner, 'PUT', `/api/channels/${channelId}/mode`, { readOnly: true })).status).toBe(200);
    expect((await ctx.edit(amy, fromAmy.id, 'sneaky')).status).toBe(403);
    expect((await ctx.react(amy, fromOwner.id, '❤️')).status).toBe(200);
    expect((await ctx.edit(owner, fromOwner.id, 'welcome, all')).status).toBe(200);
  } finally {
    await ctx.done();
  }
});

test('a message takes at most 20 different reactions; joining one is always allowed', async () => {
  const ctx = await setup('cap', ['own', 'amy']);
  const [owner, amy] = ctx.people;
  try {
    const { channelId } = await ctx.club();
    const target = await ctx.send(owner, 'channel', channelId, 'react to me');
    for (let n = 1; n <= 20; n++) expect((await ctx.react(owner, target.id, `x${n}`)).status).toBe(200);
    const refused = await ctx.react(owner, target.id, 'x21');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('A message can have up to 20 different reactions.');
    expect((await ctx.react(amy, target.id, 'x21')).status).toBe(409);
    // Joining and taking back still work.
    expect((await ctx.react(amy, target.id, 'x1')).status).toBe(200);
    expect((await ctx.react(owner, target.id, 'x1')).status).toBe(200);
    expect((await ctx.react(owner, target.id, 'x2')).status).toBe(200);
    // x2 is gone, so there is room for one new emoji.
    const added = await ctx.react(amy, target.id, 'x21');
    expect(added.status).toBe(200);
    expect(added.body.reactions).toHaveLength(20);
  } finally {
    await ctx.done();
  }
});

test('a single-choice poll takes one answer; a vote changes by taking the old one back', async () => {
  const ctx = await setup('poll', ['own', 'amy']);
  const [owner, amy] = ctx.people;
  try {
    const { channelId } = await ctx.club();
    const single = await ctx.send(
      owner,
      'channel',
      channelId,
      buildPollBody({ title: 'Pizza?', choices: ['Yes', 'No', 'Maybe'], multiple: false }),
    );
    expect((await ctx.react(amy, single.id, '1️⃣')).status).toBe(200);
    const second = await ctx.react(amy, single.id, '2️⃣');
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('This poll takes one answer. Take your vote back first.');
    expect((await ctx.react(amy, single.id, '1️⃣')).status).toBe(200);
    const changed = await ctx.react(amy, single.id, '2️⃣');
    expect(changed.status).toBe(200);
    expect(changed.body.reactions).toEqual([expect.objectContaining({ emoji: '2️⃣', count: 1, mine: true })]);

    const multiple = await ctx.send(
      owner,
      'channel',
      channelId,
      buildPollBody({ title: 'Toppings?', choices: ['Cheese', 'Ham'], multiple: true }),
    );
    expect((await ctx.react(amy, multiple.id, '1️⃣')).status).toBe(200);
    expect((await ctx.react(amy, multiple.id, '2️⃣')).status).toBe(200);
  } finally {
    await ctx.done();
  }
});

test('a broadcast host who was banned mid-broadcast loses the controls', async () => {
  const ctx = await setup('cast', ['own', 'adm', 'mem']);
  const [owner, admin, member] = ctx.people;
  try {
    const { id: serverId } = await ctx.club();
    await ctx.call(owner, 'PATCH', `/api/servers/${serverId}/members/${admin.id}`, { memberRole: 'admin' });
    const live = (await ctx.call(admin, 'POST', `/api/servers/${serverId}/broadcasts`, { name: 'Talk' })).body as {
      channelId: string;
    };
    expect((await ctx.call(member, 'POST', `/api/broadcasts/${live.channelId}/hand`, { raised: true })).status).toBe(
      200,
    );
    expect((await ctx.call(owner, 'PUT', `/api/servers/${serverId}/bans/${admin.id}`, { reason: 'Test' })).status).toBe(
      200,
    );
    const speakers = `/api/broadcasts/${live.channelId}/speakers/${member.id}`;
    expect((await ctx.call(admin, 'POST', speakers, { speak: true })).status).toBe(403);
    expect(
      (await ctx.call(admin, 'POST', `/api/broadcasts/${live.channelId}/hand`, { raised: false, userId: member.id }))
        .status,
    ).toBe(403);
    expect((await ctx.call(admin, 'DELETE', `/api/broadcasts/${live.channelId}`)).status).toBe(403);
    // Only people in the server can be made speakers.
    expect(
      (await ctx.call(owner, 'POST', `/api/broadcasts/${live.channelId}/speakers/${randomUUID()}`, { speak: true }))
        .status,
    ).toBe(404);
    expect((await ctx.call(owner, 'POST', speakers, { speak: true })).body).toMatchObject({
      speakerIds: [member.id],
    });
    expect((await ctx.call(owner, 'DELETE', `/api/broadcasts/${live.channelId}`)).status).toBe(200);
  } finally {
    await ctx.done();
  }
});

test('a broadcast host who was made a plain member again loses the controls', async () => {
  const ctx = await setup('demo', ['own', 'adm', 'mem']);
  const [owner, admin, member] = ctx.people;
  try {
    const { id: serverId } = await ctx.club();
    const roleOf = (memberRole: string) =>
      ctx.call(owner, 'PATCH', `/api/servers/${serverId}/members/${admin.id}`, { memberRole });
    expect((await roleOf('admin')).status).toBe(200);
    const live = (await ctx.call(admin, 'POST', `/api/servers/${serverId}/broadcasts`, { name: 'Talk' })).body as {
      channelId: string;
    };
    expect((await ctx.call(member, 'POST', `/api/broadcasts/${live.channelId}/hand`, { raised: true })).status).toBe(
      200,
    );
    expect((await roleOf('member')).status).toBe(200);
    const speakers = `/api/broadcasts/${live.channelId}/speakers/${member.id}`;
    expect((await ctx.call(admin, 'POST', speakers, { speak: true })).status).toBe(403);
    expect(
      (await ctx.call(admin, 'POST', `/api/broadcasts/${live.channelId}/hand`, { raised: false, userId: member.id }))
        .status,
    ).toBe(403);
    expect((await ctx.call(admin, 'DELETE', `/api/broadcasts/${live.channelId}`)).status).toBe(403);
    expect((await ctx.call(owner, 'DELETE', `/api/broadcasts/${live.channelId}`)).status).toBe(200);
  } finally {
    await ctx.done();
  }
});

test("a temporary room's maker can't invite people after leaving the server", async () => {
  const ctx = await setup('room', ['own', 'amy', 'bob']);
  const [owner, amy, bob] = ctx.people;
  try {
    const { id: serverId } = await ctx.club();
    const crew = (await ctx.call(owner, 'POST', `/api/servers/${serverId}/roles`, { name: 'Crew' })).body as {
      id: string;
    };
    await ctx.call(owner, 'PATCH', `/api/servers/${serverId}/roles/${crew.id}`, { tempRooms: true });
    await ctx.call(owner, 'PUT', `/api/servers/${serverId}/roles/${crew.id}/members/${amy.id}`, {});
    const room = await ctx.call(amy, 'POST', `/api/servers/${serverId}/temp-rooms`, { name: 'Quiet', private: true });
    expect(room.status).toBe(200);
    expect((await ctx.call(owner, 'DELETE', `/api/servers/${serverId}/members/${amy.id}`)).status).toBe(200);
    const invited = await ctx.call(amy, 'POST', `/api/temp-rooms/${room.body.id}/invite`, { userIds: [bob.id] });
    expect(invited.status).toBe(403);
  } finally {
    await ctx.done();
  }
});
