import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('category permissions inherit, preserve channel decisions, revoke live rooms, and survive restart and rename', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-category-access-'));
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
      password: 'password-testing-123',
    });
    expect(response.statusCode).toBe(200);
    return {
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
      id: response.json().user.id as string,
    };
  };
  try {
    const owner = await register('category_owner');
    const member = await register('category_member');
    const outsider = await register('category_outsider');
    const created = await request('POST', '/api/servers', owner.cookie, { name: 'Category access' });
    const serverId = created.json().id as string;
    const invite = await request('POST', `/api/servers/${serverId}/invites`, owner.cookie);
    expect((await request('POST', `/api/invites/${invite.json().code}/join`, member.cookie)).statusCode).toBe(
      200,
    );
    const createChannel = async (name: string, type: 'text' | 'voice', category = 'Team') => {
      const response = await request('POST', `/api/servers/${serverId}/channels`, owner.cookie, {
        name,
        type,
        category,
      });
      expect(response.statusCode).toBe(200);
      return response.json().id as string;
    };
    const textId = await createChannel('team-text', 'text');
    const voiceId = await createChannel('team-voice', 'voice');
    const categoryUrl = `/api/servers/${serverId}/category-permissions?category=Team`;
    const change = async (payload: object) => {
      const response = await request('PUT', categoryUrl, owner.cookie, payload);
      expect(response.statusCode).toBe(200);
      return response.json();
    };
    expect((await request('GET', categoryUrl, member.cookie)).statusCode).toBe(403);
    expect(
      (await request('PUT', categoryUrl, outsider.cookie, { subjectType: 'everyone', view: 'deny' }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await request('PUT', categoryUrl, owner.cookie, {
          subjectType: 'role',
          subjectId: outsider.id,
          view: 'deny',
        })
      ).statusCode,
    ).toBe(400);
    await change({ subjectType: 'everyone', send: 'deny' });
    expect((await request('GET', `/api/messages/channel/${textId}`, member.cookie)).statusCode).toBe(200);
    expect(
      (
        await request('POST', `/api/messages/channel/${textId}`, member.cookie, {
          scopeType: 'channel',
          scopeId: textId,
          body: 'Denied',
          clientNonce: randomUUID(),
        })
      ).statusCode,
    ).toBe(403);
    await change({ subjectType: 'everyone', view: 'deny' });
    expect((await request('GET', `/api/messages/channel/${textId}`, member.cookie)).statusCode).toBe(403);
    const futureId = await createChannel('future', 'text');
    expect((await request('GET', `/api/messages/channel/${futureId}`, member.cookie)).statusCode).toBe(403);
    const roleResponse = await request('POST', `/api/servers/${serverId}/roles`, owner.cookie, {
      name: 'Team members',
    });
    const roleId = roleResponse.json().id as string;
    expect(
      (
        await request(
          'PUT',
          `/api/servers/${serverId}/roles/${roleId}/members/${member.id}`,
          owner.cookie,
          {},
        )
      ).statusCode,
    ).toBe(200);
    await change({ subjectType: 'role', subjectId: roleId, view: 'allow', send: 'allow' });
    expect((await request('GET', `/api/messages/channel/${textId}`, member.cookie)).statusCode).toBe(200);
    expect(
      (
        await request('PUT', `/api/channels/${futureId}/permissions`, owner.cookie, {
          subjectType: 'everyone',
          view: 'deny',
        })
      ).statusCode,
    ).toBe(200);
    expect((await request('GET', `/api/messages/channel/${futureId}`, member.cookie)).statusCode).toBe(403);

    socket = io(await host.start(), { transports: ['websocket'], extraHeaders: { cookie: member.cookie } });
    await new Promise<void>((resolve, reject) => {
      socket!.once('connect', resolve);
      socket!.once('connect_error', reject);
    });
    const joined = await new Promise<{ peers?: string[]; error?: string }>((resolve) =>
      socket!.emit('call:join', { type: 'channel', id: voiceId }, resolve),
    );
    expect(joined.error).toBeUndefined();
    expect(joined.peers).toEqual([]);
    const revoked = new Promise<unknown>((resolve) => socket!.once('call:removed', resolve));
    await change({ subjectType: 'everyone', join: 'deny' });
    await revoked;
    expect(
      (
        await new Promise<{ peers?: string[]; error?: string }>((resolve) =>
          socket!.emit('call:join', { type: 'channel', id: voiceId }, resolve),
        )
      ).error,
    ).toBe('Access denied');
    await change({ subjectType: 'member', subjectId: member.id, view: 'deny' });
    expect((await request('GET', `/api/messages/channel/${textId}`, member.cookie)).statusCode).toBe(403);
    await change({ subjectType: 'member', subjectId: member.id, view: 'inherit' });
    socket.disconnect();
    socket = undefined;
    await host.stop();
    host = await createNexusServer({ dataDir, port: 0 });
    expect((await request('GET', categoryUrl, owner.cookie)).json().overrides).toHaveLength(2);
    expect(
      (
        await request('PATCH', `/api/servers/${serverId}/categories`, owner.cookie, {
          from: 'Team',
          to: 'Renamed',
        })
      ).statusCode,
    ).toBe(200);
    expect((await request('GET', categoryUrl, owner.cookie)).statusCode).toBe(404);
    expect(
      (
        await request('GET', `/api/servers/${serverId}/category-permissions?category=Renamed`, owner.cookie)
      ).json().overrides,
    ).toHaveLength(2);
    expect((await request('GET', `/api/messages/channel/${textId}`, member.cookie)).statusCode).toBe(200);
    expect(
      (await request('DELETE', `/api/servers/${serverId}/roles/${roleId}`, owner.cookie)).statusCode,
    ).toBe(200);
    expect((await request('GET', `/api/messages/channel/${textId}`, member.cookie)).statusCode).toBe(403);
    expect(
      (await request('PATCH', `/api/channels/${textId}`, owner.cookie, { category: 'Open' })).statusCode,
    ).toBe(200);
    expect((await request('GET', `/api/messages/channel/${textId}`, member.cookie)).statusCode).toBe(200);
    await request('DELETE', `/api/channels/${voiceId}`, owner.cookie);
    await request('DELETE', `/api/channels/${futureId}`, owner.cookie);
    expect(
      host.database.sqlite.prepare('SELECT * FROM category_overrides WHERE server_id=?').all(serverId),
    ).toEqual([]);
  } finally {
    socket?.disconnect();
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 20_000);
