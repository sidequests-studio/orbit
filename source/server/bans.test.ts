import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { io, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('server bans enforce moderation hierarchy, revoke active access, persist, and block unused invites until unbanned', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-bans-'));
  let host = await createNexusServer({ dataDir, port: 0 });
  let socket: Socket | undefined;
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
  try {
    const owner = await register('ban_owner');
    const admin = await register('ban_admin');
    const member = await register('ban_member');
    const created = await request('POST', '/api/servers', owner.cookie, { name: 'Moderation' });
    const id = created.json().id as string;
    const channelId = created.json().channelId as string;
    const invite = (await request('POST', `/api/servers/${id}/invites`, owner.cookie)).json();
    for (const person of [admin, member])
      expect((await request('POST', `/api/invites/${invite.code}/join`, person.cookie)).statusCode).toBe(200);
    expect(
      (
        await request('PATCH', `/api/servers/${id}/members/${admin.id}`, owner.cookie, {
          memberRole: 'admin',
        })
      ).statusCode,
    ).toBe(200);
    const bansUrl = `/api/servers/${id}/bans`;
    expect((await request('GET', bansUrl, member.cookie)).statusCode).toBe(403);
    expect((await request('PUT', `${bansUrl}/${owner.id}`, admin.cookie, {})).statusCode).toBe(403);
    expect((await request('PUT', `${bansUrl}/${admin.id}`, admin.cookie, {})).statusCode).toBe(403);
    expect((await request('PUT', `${bansUrl}/${admin.id}`, member.cookie, {})).statusCode).toBe(403);
    const roleId = (
      await request('POST', `/api/servers/${id}/roles`, owner.cookie, { name: 'Participants' })
    ).json().id as string;
    await request('PUT', `/api/servers/${id}/roles/${roleId}/members/${member.id}`, owner.cookie, {});
    await request('PUT', `/api/channels/${channelId}/permissions`, owner.cookie, {
      subjectType: 'member',
      subjectId: member.id,
      view: 'allow',
    });
    const voiceId = (
      await request('POST', `/api/servers/${id}/channels`, owner.cookie, {
        name: 'talk',
        type: 'voice',
        category: 'GENERAL',
      })
    ).json().id as string;
    await request('PUT', `/api/servers/${id}/category-permissions?category=GENERAL`, owner.cookie, {
      subjectType: 'member',
      subjectId: member.id,
      join: 'allow',
    });
    socket = io(await host.start(), { transports: ['websocket'], extraHeaders: { cookie: member.cookie } });
    await new Promise<void>((resolve, reject) => {
      socket!.once('connect', resolve);
      socket!.once('connect_error', reject);
    });
    expect(
      (
        await new Promise<{ error?: string }>((resolve) =>
          socket!.emit('call:join', { type: 'channel', id: voiceId }, resolve),
        )
      ).error,
    ).toBeUndefined();
    const removed = new Promise<{ id: string }>((resolve) => socket!.once('call:removed', resolve));
    expect(
      (await request('PUT', `${bansUrl}/${member.id}`, admin.cookie, { reason: 'Repeated disruption' }))
        .statusCode,
    ).toBe(200);
    expect((await removed).id).toBe(voiceId);
    expect((await request('GET', `/api/messages/channel/${channelId}`, member.cookie)).statusCode).toBe(403);
    expect((await request('GET', '/api/bootstrap', member.cookie)).json().servers).toHaveLength(0);
    const uses = host.database.sqlite
      .prepare('SELECT uses FROM server_invites WHERE code=?')
      .get(invite.code)!.uses;
    expect((await request('POST', `/api/invites/${invite.code}/join`, member.cookie)).statusCode).toBe(403);
    expect(
      host.database.sqlite.prepare('SELECT uses FROM server_invites WHERE code=?').get(invite.code)!.uses,
    ).toBe(uses);
    expect(
      (await request('PUT', `${bansUrl}/${member.id}`, owner.cookie, { reason: 'Duplicate request' }))
        .statusCode,
    ).toBe(200);
    expect((await request('GET', bansUrl, owner.cookie)).json()).toMatchObject([
      { user: { id: member.id }, reason: 'Repeated disruption', actorName: 'ban_admin' },
    ]);
    socket.disconnect();
    socket = undefined;
    await host.stop();
    host = await createNexusServer({ dataDir, port: 0 });
    expect((await request('POST', `/api/invites/${invite.code}/join`, member.cookie)).statusCode).toBe(403);
    expect((await request('DELETE', `${bansUrl}/${member.id}`, member.cookie)).statusCode).toBe(403);
    expect((await request('DELETE', `${bansUrl}/${member.id}`, owner.cookie)).statusCode).toBe(200);
    expect((await request('GET', '/api/bootstrap', member.cookie)).json().servers).toHaveLength(0);
    expect((await request('POST', `/api/invites/${invite.code}/join`, member.cookie)).statusCode).toBe(200);
    const after = (await request('GET', '/api/bootstrap', member.cookie)).json().servers[0];
    expect(after.role).toBe('member');
    expect(after.roles.find((role: { id: string }) => role.id === roleId).memberIds).toEqual([]);
    expect(
      host.database.sqlite
        .prepare("SELECT * FROM category_overrides WHERE subject_type='member' AND subject_id=?")
        .all(member.id),
    ).toEqual([]);
  } finally {
    socket?.disconnect();
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 20_000);
