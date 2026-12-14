import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('admins can atomically organize and rename categories without changing other servers', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-categories-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  let memberSocket: Socket | undefined;
  const request = (method: 'GET' | 'POST' | 'PATCH', url: string, cookie?: string, payload?: object) =>
    server.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  const register = async (username: string) => {
    const response = await request('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(response.statusCode).toBe(200);
    return response.headers['set-cookie']!.toString().split(';')[0];
  };
  try {
    const owner = await register(`owner_${randomUUID().slice(0, 8)}`);
    const member = await register(`member_${randomUUID().slice(0, 8)}`);
    const created = await request('POST', '/api/servers', owner, { name: 'Project' });
    expect(created.statusCode).toBe(200);
    const serverId = created.json().id as string;
    const generalId = created.json().channelId as string;
    const other = await request('POST', '/api/servers', owner, { name: 'Other server' });
    expect(other.statusCode).toBe(200);
    const foreignId = other.json().channelId as string;
    const invite = await request('POST', `/api/servers/${serverId}/invites`, owner);
    expect(invite.statusCode).toBe(200);
    expect((await request('POST', `/api/invites/${invite.json().code}/join`, member)).statusCode).toBe(200);
    const createChannel = async (name: string, category: string) => {
      const response = await request('POST', `/api/servers/${serverId}/channels`, owner, {
        name,
        type: 'text',
        category,
      });
      expect(response.statusCode).toBe(200);
      return response.json().id as string;
    };
    const planId = await createChannel('plan', 'Planning');
    const reviewId = await createChannel('review', 'Planning');
    const loungeId = await createChannel('lounge', 'Social');
    const channelIds = [loungeId, generalId, reviewId, planId];
    const snapshot = () =>
      server.database.sqlite
        .prepare('SELECT id,category,position FROM channels WHERE server_id=? ORDER BY position,id')
        .all(serverId);
    const original = snapshot();

    const orderUrl = `/api/servers/${serverId}/channels/order`;
    expect((await request('POST', orderUrl, member, { channelIds, categoryUpdates: [] })).statusCode).toBe(
      403,
    );
    expect(
      (
        await request('PATCH', `/api/servers/${serverId}/categories`, member, {
          from: 'Planning',
          to: 'Projects',
        })
      ).statusCode,
    ).toBe(403);
    expect(snapshot()).toEqual(original);

    for (const categoryUpdates of [
      [
        { id: planId, category: 'Projects' },
        { id: planId, category: 'Social' },
      ],
      [{ id: foreignId, category: 'Projects' }],
      [{ id: planId, category: '   ' }],
    ]) {
      expect((await request('POST', orderUrl, owner, { channelIds, categoryUpdates })).statusCode).toBe(400);
      expect(snapshot()).toEqual(original);
    }
    expect((await request('POST', orderUrl, owner, { channelIds: [generalId] })).statusCode).toBe(400);
    expect(snapshot()).toEqual(original);

    const address = await server.start();
    memberSocket = connect(address, { extraHeaders: { cookie: member }, transports: ['websocket'] });
    await new Promise<void>((resolve, reject) => {
      memberSocket!.once('connect', () => resolve());
      memberSocket!.once('connect_error', reject);
    });
    const orderChanged = new Promise<void>((resolve) => memberSocket!.once('navigation:updated', resolve));
    expect(
      (
        await request('POST', orderUrl, owner, {
          channelIds,
          categoryUpdates: [
            { id: planId, category: 'Projects' },
            { id: reviewId, category: 'Projects' },
          ],
        })
      ).statusCode,
    ).toBe(200);
    await orderChanged;
    expect(snapshot()).toMatchObject([
      { id: loungeId, category: 'Social', position: 0 },
      { id: generalId, category: 'GENERAL', position: 1 },
      { id: reviewId, category: 'Projects', position: 2 },
      { id: planId, category: 'Projects', position: 3 },
    ]);
    expect(
      server.database.sqlite.prepare('SELECT category FROM channels WHERE id=?').get(foreignId),
    ).toMatchObject({ category: 'GENERAL' });

    const renameUrl = `/api/servers/${serverId}/categories`;
    const renameChanged = new Promise<void>((resolve) => memberSocket!.once('navigation:updated', resolve));
    const renamed = await request('PATCH', renameUrl, owner, { from: 'Projects', to: '  Team  ' });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ ok: true, changed: 2 });
    await renameChanged;
    expect(snapshot().filter((channel) => channel.id === planId || channel.id === reviewId)).toMatchObject([
      { category: 'Team' },
      { category: 'Team' },
    ]);
    expect((await request('PATCH', renameUrl, owner, { from: 'Team', to: 'GENERAL' })).statusCode).toBe(409);
    expect((await request('PATCH', renameUrl, owner, { from: 'Team', to: 'general' })).statusCode).toBe(409);
    expect((await request('PATCH', renameUrl, owner, { from: 'Missing', to: 'New' })).statusCode).toBe(404);
    expect(snapshot().filter((channel) => channel.id === planId || channel.id === reviewId)).toMatchObject([
      { category: 'Team' },
      { category: 'Team' },
    ]);
    expect((await request('PATCH', renameUrl, owner, { from: 'Team', to: 'TEAM' })).statusCode).toBe(200);
    expect(snapshot().filter((channel) => channel.id === planId || channel.id === reviewId)).toMatchObject([
      { category: 'TEAM' },
      { category: 'TEAM' },
    ]);
  } finally {
    memberSocket?.disconnect();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('category spelling reuses the existing name and channel ordering works past 200 channels', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-many-categories-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  try {
    const registered = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        username: `many_${randomUUID().slice(0, 8)}`,
        displayName: 'Many Channels',
        password: 'test-password-123',
      },
    });
    expect(registered.statusCode).toBe(200);
    const cookie = registered.headers['set-cookie']!.toString().split(';')[0];
    const request = (method: 'POST' | 'PATCH', url: string, payload: object) =>
      server.app.inject({ method, url, headers: { cookie }, payload });
    const created = await request('POST', '/api/servers', { name: 'Large server' });
    expect(created.statusCode).toBe(200);
    const serverId = created.json().id as string;
    const firstId = created.json().channelId as string;
    const channelIds = [firstId];
    for (let index = 0; index < 199; index++) {
      const response = await request('POST', `/api/servers/${serverId}/channels`, {
        name: `channel_${index}`,
        type: 'text',
        category: index === 0 ? 'Updates' : 'general',
      });
      expect(response.statusCode).toBe(200);
      channelIds.push(response.json().id as string);
    }
    // 0.81.1 (security): 200 is the most the API makes; a server from before that cap can hold more.
    for (let index = 199; index < 201; index++) {
      const id = randomUUID();
      server.database.sqlite
        .prepare(
          "INSERT INTO channels (id, server_id, name, type, category, position, created_at) VALUES (?, ?, ?, 'text', 'GENERAL', ?, 0)",
        )
        .run(id, serverId, `channel_${index}`, index + 1);
      channelIds.push(id);
    }
    const categoryOf = (channelId: string) =>
      server.database.sqlite.prepare('SELECT category FROM channels WHERE id=?').get(channelId) as {
        category: string;
      };
    expect(categoryOf(channelIds[1]).category).toBe('Updates');
    expect(categoryOf(channelIds[2]).category).toBe('GENERAL');

    const reversed = [...channelIds].reverse();
    const ordered = await request('POST', `/api/servers/${serverId}/channels/order`, {
      channelIds: reversed,
      categoryUpdates: [
        { id: firstId, category: 'updates' },
        { id: channelIds[2], category: 'UPDATES' },
      ],
    });
    expect(ordered.statusCode).toBe(200);
    expect(categoryOf(firstId).category).toBe('Updates');
    expect(categoryOf(channelIds[2]).category).toBe('Updates');
    const positions = server.database.sqlite
      .prepare('SELECT id FROM channels WHERE server_id=? ORDER BY position')
      .all(serverId) as { id: string }[];
    expect(positions.map((row) => row.id)).toEqual(reversed);

    const patched = await request('PATCH', `/api/channels/${channelIds[1]}`, {
      category: 'general',
    });
    expect(patched.statusCode).toBe(200);
    expect(categoryOf(channelIds[1]).category).toBe('GENERAL');
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
