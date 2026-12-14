// 0.62.1: the 0.62 bug list. Item numbers are the report numbers.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Account = { id: string; cookie: string };

async function host(prefix: string, owners: string[] = []) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-b062-${prefix}-`));
  const server = await createNexusServer({ dataDir, port: 0, owners });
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
  const friends = async (a: Account, b: Account, bName: string) => {
    expect((await call(a, 'POST', '/api/friends/requests', { username: bName })).status).toBe(200);
    expect((await call(b, 'POST', `/api/friends/${a.id}/accept`)).status).toBe(200);
  };
  const done = async () => {
    await server.stop();
    removeTestTempDirectory(dataDir);
  };
  return { call, register, friends, done };
}

test('report 6: a direct-chat message can be reported, and only whoever runs the server sees it', async () => {
  const ctx = await host('report', ['b6_boss']);
  try {
    const [boss, amy, bob, cy] = await Promise.all(['b6_boss', 'b6_amy', 'b6_bob', 'b6_cy'].map(ctx.register));
    await ctx.friends(amy, bob, 'b6_bob');
    const dm = (await ctx.call(amy, 'POST', '/api/conversations', { userIds: [bob.id] })).body;
    const sent = await ctx.call(bob, 'POST', `/api/messages/conversation/${dm.id}`, {
      body: 'mean words',
      clientNonce: randomUUID(),
      mentionRefs: [],
    });
    expect(sent.status).toBe(200);
    const report = (who: Account) => ctx.call(who, 'POST', `/api/messages/${sent.body.id}/report`, { reason: 'Mean' });
    expect((await report(bob)).status).toBe(400); // your own message
    expect((await report(cy)).status).toBe(404); // not in that chat
    expect((await report(amy)).status).toBe(200);
    expect((await ctx.call(boss, 'GET', '/api/bootstrap')).body.chatReports).toBe(1);
    expect((await ctx.call(amy, 'GET', '/api/bootstrap')).body.chatReports).toBeUndefined();
    expect((await ctx.call(amy, 'GET', '/api/chat-reports')).status).toBe(403);
    const list = (await ctx.call(boss, 'GET', '/api/chat-reports')).body;
    expect(list).toMatchObject([
      { messageId: sent.body.id, body: 'mean words', authorName: 'b6_bob', reporterName: 'b6_amy', reason: 'Mean' },
    ]);
    expect(list[0].chatName).toContain('b6_amy');
    expect((await ctx.call(boss, 'DELETE', `/api/chat-reports/${list[0].id}`)).status).toBe(200);
    expect((await ctx.call(boss, 'GET', '/api/bootstrap')).body.chatReports).toBe(0);
  } finally {
    await ctx.done();
  }
});

test('report 2: a private temporary room is seen and joined only by the people its maker lets in', async () => {
  const ctx = await host('room');
  try {
    const [owner, amy, bob] = await Promise.all(['b2_owner', 'b2_amy', 'b2_bob'].map(ctx.register));
    const created = (await ctx.call(owner, 'POST', '/api/servers', { name: 'Club' })).body;
    const code = (await ctx.call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body.code;
    for (const who of [amy, bob]) expect((await ctx.call(who, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
    // 0.63.2: amy gets a role that may make temporary rooms.
    const crew = (await ctx.call(owner, 'POST', `/api/servers/${created.id}/roles`, { name: 'Crew' })).body;
    await ctx.call(owner, 'PATCH', `/api/servers/${created.id}/roles/${crew.id}`, { tempRooms: true });
    await ctx.call(owner, 'PUT', `/api/servers/${created.id}/roles/${crew.id}/members/${amy.id}`, {});
    const room = await ctx.call(amy, 'POST', `/api/servers/${created.id}/temp-rooms`, { name: 'Quiet', private: true });
    expect(room.status).toBe(200);
    const roomOf = async (who: Account) =>
      (await ctx.call(who, 'GET', '/api/bootstrap')).body.servers
        .find((server: { id: string }) => server.id === created.id)
        .channels.find((channel: { id: string }) => channel.id === room.body.id);
    expect(await roomOf(amy)).toMatchObject({ temporary: true, privateRoom: true, tempMine: true, canJoin: true });
    expect(await roomOf(bob)).toBeUndefined();
    expect(await roomOf(owner)).toMatchObject({ privateRoom: true, canJoin: true }); // owners see every room
    expect((await ctx.call(bob, 'POST', `/api/temp-rooms/${room.body.id}/invite`, { userIds: [bob.id] })).status).toBe(403);
    expect((await ctx.call(amy, 'POST', `/api/temp-rooms/${room.body.id}/invite`, { userIds: [bob.id] })).status).toBe(200);
    expect(await roomOf(bob)).toMatchObject({ canJoin: true });
    expect((await roomOf(bob)).tempMine).toBeUndefined();
    // 0.63.2: bob has no such role; the owner needs none.
    expect((await ctx.call(bob, 'POST', `/api/servers/${created.id}/temp-rooms`, { name: 'Bobs' })).status).toBe(403);
    expect((await ctx.call(owner, 'POST', `/api/servers/${created.id}/temp-rooms`, { name: 'Boss' })).status).toBe(200);
  } finally {
    await ctx.done();
  }
});

test('0.67.2: "Rainbow name" is gone — not offered, not kept, not sent to anyone', async () => {
  const ctx = await host('rainbow');
  try {
    const [amy, bob] = await Promise.all(['b7_amy', 'b7_bob'].map(ctx.register));
    await ctx.friends(amy, bob, 'b7_bob');
    const amyAsSeenBy = async (who: Account) =>
      (await ctx.call(who, 'GET', '/api/bootstrap')).body.users.find((user: { id: string }) => user.id === amy.id);
    expect((await ctx.call(amy, 'GET', '/api/bootstrap')).body.features).not.toContain('name-styles');
    // An app from before 0.67.2 that still sends it is not refused; nothing changes.
    const answer = await ctx.call(amy, 'PATCH', '/api/me', { nameStyle: 'rainbow' });
    expect(answer.status).toBe(200);
    expect(answer.body.nameStyle).toBeUndefined();
    expect((await amyAsSeenBy(bob)).nameStyle).toBeUndefined();
  } finally {
    await ctx.done();
  }
});
