// 0.81 (Day 1, gap day): role colours, "show members separately", @Role and @here, and replies without a ping —
// what the host accepts, and who gets a mention badge.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import {
  generateAccountKeys,
  lockBackup,
  newChatKey,
  newRecoveryKey,
  publicAccountKeys,
  sealMessage,
  wrapChatKey,
  chatKeyCommit,
  type AccountKeys,
} from '../shared/e2ee';
import type { Bootstrap, E2eeChatState, MentionRef, Message } from '../shared/types';
import { createNexusServer } from './index';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Person = { id: string; cookie: string; keys?: AccountKeys };

async function setUp(host: Host, names: string[], withKeys = false) {
  const call = (method: Method, url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { host: 'localhost', cookie }, payload });
  const people: Person[] = [];
  for (const username of names) {
    const response = await call('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    const person: Person = {
      id: response.json().user.id,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
    if (withKeys) {
      person.keys = await generateAccountKeys();
      await call('PUT', '/api/e2ee/me', person.cookie, {
        keys: await publicAccountKeys(person.id, person.keys),
        backup: await lockBackup(person.id, await newRecoveryKey(), person.keys),
      });
    }
    people.push(person);
  }
  const [owner, ...others] = people;
  const serverId = (await call('POST', '/api/servers', owner.cookie, { name: 'Gap day' })).json()
    .id as string;
  const code = (await call('POST', `/api/servers/${serverId}/invites`, owner.cookie, {})).json()
    .code as string;
  for (const person of others)
    expect((await call('POST', `/api/invites/${code}/join`, person.cookie)).statusCode).toBe(200);
  const channelId = (
    await call('POST', `/api/servers/${serverId}/channels`, owner.cookie, { name: 'talk', type: 'text' })
  ).json().id as string;
  const roleId = (await call('POST', `/api/servers/${serverId}/roles`, owner.cookie, { name: 'Mods' })).json()
    .id as string;
  const editRole = (person: Person, payload: object) =>
    call('PATCH', `/api/servers/${serverId}/roles/${roleId}`, person.cookie, payload);
  const giveRole = (person: Person) =>
    call('PUT', `/api/servers/${serverId}/roles/${roleId}/members/${person.id}`, owner.cookie, {});
  /** The "for you" badge of the channel, as this person's app gets it at start-up. */
  const badge = async (person: Person) =>
    (await call('GET', '/api/bootstrap', person.cookie))
      .json<Bootstrap>()
      .servers[0].channels.find((channel) => channel.id === channelId)!.mentions;
  const post = async (person: Person, payload: object) => {
    const response = await call('POST', `/api/messages/channel/${channelId}`, person.cookie, {
      clientNonce: randomUUID(),
      ...payload,
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<Message>();
  };
  return { call, people, serverId, channelId, roleId, editRole, giveRole, badge, post };
}

test('role colour, hoist and mentionable: checked by the host, owners and admins only', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-roles-081-'));
  const host = await createNexusServer({ dataDir });
  try {
    const { call, people, serverId, roleId, editRole } = await setUp(host, ['r_amy', 'r_bo']);
    const [amy, bo] = people;
    const features = (await call('GET', '/api/bootstrap', amy.cookie)).json<Bootstrap>().features;
    expect(features).toEqual(expect.arrayContaining(['role-colors', 'role-mentions', 'quiet-replies']));

    const set = await editRole(amy, { color: 'red', hoist: true, mentionable: true });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({ color: 'red', hoist: true, mentionable: true });
    // Only names from the palette; a member can't change a role.
    expect((await editRole(amy, { color: '#ff0000' })).statusCode).toBe(400);
    expect((await editRole(amy, { color: 'chartreuse' })).statusCode).toBe(400);
    expect((await editRole(amy, { hoist: 'yes' })).statusCode).toBe(400);
    expect((await editRole(bo, { color: 'blue' })).statusCode).toBe(403);
    expect((await editRole(amy, { color: null, hoist: false })).json()).toMatchObject({
      color: null,
      hoist: false,
      mentionable: true,
    });
    // Every member's app gets them with the server's roles.
    const seen = (await call('GET', '/api/bootstrap', bo.cookie))
      .json<Bootstrap>()
      .servers.find((server) => server.id === serverId)!
      .roles.find((entry) => entry.id === roleId);
    expect(seen).toMatchObject({ color: null, hoist: false, mentionable: true });
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('@Role pings the role: owners and admins always, members only when anyone can mention it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-role-mentions-'));
  const host = await createNexusServer({ dataDir });
  try {
    const { call, people, serverId, roleId, editRole, giveRole, badge, post } = await setUp(host, [
      'm_amy',
      'm_bo',
      'm_cy',
      'm_dee',
    ]);
    const [amy, bo, cy, dee] = people;
    expect((await giveRole(cy)).statusCode).toBe(200);
    const roleRef: MentionRef = { kind: 'role', id: roleId, start: 0, end: 5 };

    // A member and a role nobody marked "anyone can mention": no chip, nobody pinged.
    const refused = await post(bo, { body: '@Mods help', mentionRefs: [roleRef] });
    expect(refused.mentions).toEqual([]);
    expect(await badge(cy)).toBe(0);

    // The owner may: the role's members are pinged (only them), and the chip shows with the role's name.
    const sent = await post(amy, { body: '@mods help', mentionRefs: [roleRef] });
    expect(sent.mentions).toEqual([{ ...roleRef, label: '@Mods' }]);
    expect(await badge(cy)).toBe(1);
    expect(await badge(dee)).toBe(0);
    expect(await badge(bo)).toBe(0);
    // The same for an admin.
    await call('PATCH', `/api/servers/${serverId}/members/${dee.id}`, amy.cookie, { memberRole: 'admin' });
    await post(dee, { body: '@Mods again', mentionRefs: [roleRef] });
    expect(await badge(cy)).toBe(2);

    // Once anyone can mention it, members can too; the inbox lists it as a mention of you.
    await editRole(amy, { mentionable: true });
    await post(bo, { body: 'hey @Mods', mentionRefs: [{ ...roleRef, start: 4, end: 9 }] });
    expect(await badge(cy)).toBe(3);
    const inbox = (await call('GET', '/api/notifications?forYou=1', cy.cookie)).json();
    expect(inbox.items).toHaveLength(3);

    // A reference must name the role as written, and roles from elsewhere are ignored.
    const wrongName = await post(amy, { body: '@Admins hi', mentionRefs: [{ ...roleRef, end: 7 }] });
    expect(wrongName.mentions).toEqual([]);
    expect(await badge(cy)).toBe(3);

    // Someone in the role and named too is pinged once per message; the author never pings themselves.
    await giveRole(bo);
    await post(bo, {
      body: '@Mods @m_cy',
      mentionRefs: [roleRef, { kind: 'user', id: cy.id, start: 6, end: 11 }],
    });
    expect(await badge(cy)).toBe(4);
    expect(await badge(bo)).toBe(0);

    // An edit that adds @Mods pings like a new message.
    const later = await post(amy, { body: 'later' });
    const edited = await call('PATCH', `/api/messages/${later.id}`, amy.cookie, {
      body: '@Mods later',
      mentionRefs: [roleRef],
    });
    expect(edited.json<Message>().mentions).toEqual([{ ...roleRef, label: '@Mods' }]);
    expect(await badge(cy)).toBe(5);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('@here pings only people online, for whoever may use @everyone', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-here-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  let online: Socket | undefined;
  try {
    const { call, people, badge, post } = await setUp(host, ['h_amy', 'h_bo', 'h_cy', 'h_dee']);
    const [amy, bo, cy, dee] = people;
    const address = await host.start();
    online = connect(address, { extraHeaders: { cookie: cy.cookie }, transports: ['websocket'] });
    await new Promise<void>((resolve, reject) => {
      online!.once('connect', () => resolve());
      online!.once('connect_error', reject);
    });

    // A member may not (like @everyone): no ping, no pill.
    const refused = await post(bo, { body: '@here anyone?' });
    expect(refused.mentionsHere).toBeUndefined();
    expect(await badge(cy)).toBe(0);

    const sent = await post(amy, { body: '@here meeting now' });
    expect(sent.mentionsHere).toBe(true);
    expect(await badge(cy)).toBe(1); // online
    expect(await badge(dee)).toBe(0); // offline
    expect(await badge(bo)).toBe(0); // offline

    // Fixing a typo after cy went offline doesn't take cy's ping back.
    online.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const edited = await call('PATCH', `/api/messages/${sent.id}`, amy.cookie, {
      body: '@here meeting now!',
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json<Message>().mentionsHere).toBe(true);
    expect(await badge(cy)).toBe(1);
  } finally {
    online?.disconnect();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('a reply sent with "@ Off" does not ping the author it replies to', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-quiet-reply-'));
  const host = await createNexusServer({ dataDir });
  try {
    const { call, people, badge, post } = await setUp(host, ['q_amy', 'q_bo']);
    const [amy, bo] = people;
    const original = await post(amy, { body: 'a question' });

    const quiet = await post(bo, { body: 'an answer', replyTo: original.id, replyPing: false });
    expect(quiet.quietReply).toBe(true);
    expect(await badge(amy)).toBe(0);
    expect((await call('GET', '/api/notifications?forYou=1', amy.cookie)).json().items).toHaveLength(0);

    const pinging = await post(bo, { body: 'and another', replyTo: original.id });
    expect(pinging.quietReply).toBeUndefined();
    expect(await badge(amy)).toBe(1);
    expect((await call('GET', '/api/notifications?forYou=1', amy.cookie)).json().items).toHaveLength(1);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('sealed messages: the @Roles and @here beside the envelope are checked the same way', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-sealed-pings-'));
  const host = await createNexusServer({ dataDir });
  try {
    const { call, people, channelId, roleId, editRole, giveRole, badge } = await setUp(
      host,
      ['s_amy', 's_bo', 's_cy'],
      true,
    );
    const [amy, bo, cy] = people;
    await giveRole(cy);
    // What an app does first in a channel: make its key and lock a copy for every reader.
    const chatKey = newChatKey();
    const chat = (await call('GET', `/api/e2ee/chats/${channelId}`, amy.cookie)).json<E2eeChatState>();
    const keys: Record<string, unknown> = {};
    for (const [userId, published] of Object.entries(chat.members))
      keys[userId] = await wrapChatKey(
        chatKey,
        { chatId: channelId, epoch: 1 },
        { userId, dh: published!.dh },
        { userId: amy.id, keys: amy.keys! },
      );
    expect(
      (
        await call('POST', `/api/e2ee/chats/${channelId}/epochs`, amy.cookie, {
          epoch: 1,
          keys,
          commit: await chatKeyCommit(chatKey, channelId, 1),
        })
      ).statusCode,
    ).toBe(200);
    const sendSealed = async (person: Person, text: string, outside: object) => {
      const clientNonce = randomUUID();
      const e2ee = await sealMessage(
        { text, mentions: [{ kind: 'role', id: roleId, start: 0, end: 5 }] },
        { chatId: channelId, epoch: 1, chatKey, nonce: clientNonce },
        { userId: person.id, keys: person.keys! },
      );
      const response = await call('POST', `/api/messages/channel/${channelId}`, person.cookie, {
        clientNonce,
        e2ee,
        ...outside,
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<Message>();
    };

    // A member: neither a role nobody may mention nor @here pings anyone.
    await sendSealed(bo, '@Mods @here', { mentionRoleIds: [roleId], here: true });
    expect(await badge(cy)).toBe(0);
    // The owner's does (the mentions themselves stay inside the envelope).
    const sent = await sendSealed(amy, '@Mods look', { mentionRoleIds: [roleId] });
    expect(sent.mentions).toEqual([]);
    expect(await badge(cy)).toBe(1);
    // Once anyone can mention it, a member's sealed @Mods pings too.
    await editRole(amy, { mentionable: true });
    await sendSealed(bo, '@Mods again', { mentionRoleIds: [roleId] });
    expect(await badge(cy)).toBe(2);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
