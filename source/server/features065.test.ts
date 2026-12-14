// 0.65 Day 1 features: badges next to names and server pictures (draw and send is an ordinary picture upload).
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Account = { id: string; cookie: string };
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlQ0ssAAAAASUVORK5CYII=',
  'base64',
);

async function host(prefix: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-f065-${prefix}-`));
  const server = await createNexusServer({ dataDir, port: 0 });
  const call = async (who: Account, method: string, url: string, payload?: unknown) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { host: 'localhost', cookie: who.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    const json = response.headers['content-type']?.toString().includes('json');
    return { status: response.statusCode, body: json && response.body ? response.json() : null };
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
  const upload = async (who: Account) => {
    const boundary = `nexus-${randomUUID()}`;
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { host: 'localhost', cookie: who.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="icon.png"\r\nContent-Type: image/png\r\n\r\n`,
        ),
        png,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(response.statusCode).toBe(200);
    return response.json().id as string;
  };
  const done = async () => {
    await server.stop();
    removeTestTempDirectory(dataDir);
  };
  return { call, register, upload, done };
}

async function club(ctx: Awaited<ReturnType<typeof host>>, owner: Account, members: Account[]) {
  const created = (await ctx.call(owner, 'POST', '/api/servers', { name: 'Club' })).body as { id: string };
  const code = (await ctx.call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body.code;
  for (const member of members) expect((await ctx.call(member, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
  return created.id;
}

test('badges: servers make and give them, holders choose where they show, titles are your own', async () => {
  const ctx = await host('badges');
  try {
    const [owner, amy, bo] = await Promise.all(['bd_owner', 'bd_amy', 'bd_bo'].map(ctx.register));
    const serverId = await club(ctx, owner, [amy]);
    const serverOf = async (who: Account) =>
      (await ctx.call(who, 'GET', '/api/bootstrap')).body.servers.find((s: { id: string }) => s.id === serverId);
    const profileOf = async (who: Account, id: string) =>
      (await ctx.call(who, 'GET', '/api/bootstrap')).body.users.find((u: { id: string }) => u.id === id);

    // Only owners and admins make badges; one emoji, a set colour and a short name.
    const founder = { name: 'Founder', emoji: '👑', color: '#F59F00' };
    expect((await ctx.call(amy, 'POST', `/api/servers/${serverId}/badges`, founder)).status).toBe(403);
    expect((await ctx.call(owner, 'POST', `/api/servers/${serverId}/badges`, { ...founder, emoji: 'VIP' })).status).toBe(400);
    expect((await ctx.call(owner, 'POST', `/api/servers/${serverId}/badges`, { ...founder, color: '#123456' })).status).toBe(400);
    const made = await ctx.call(owner, 'POST', `/api/servers/${serverId}/badges`, founder);
    expect(made.status).toBe(200);
    const badgeId = made.body.id as string;

    // Given to Amy: members see it with the server; it isn't on her profile for everyone yet.
    const holder = `/api/servers/${serverId}/badges/${badgeId}/holders`;
    expect((await ctx.call(owner, 'PUT', `${holder}/${bo.id}`, {})).status).toBe(400); // not a member
    expect((await ctx.call(amy, 'PUT', `${holder}/${amy.id}`, {})).status).toBe(403);
    expect((await ctx.call(owner, 'PUT', `${holder}/${amy.id}`, {})).status).toBe(200);
    expect((await serverOf(amy)).badges).toEqual([{ id: badgeId, ...founder, memberIds: [amy.id] }]);
    expect((await profileOf(bo, amy.id)).badges).toBeUndefined();

    // Amy shows it everywhere: now everyone sees it on her profile, with the server's name.
    expect((await ctx.call(bo, 'PATCH', `/api/me/badges/${badgeId}`, { everywhere: true })).status).toBe(404);
    expect((await ctx.call(amy, 'PATCH', `/api/me/badges/${badgeId}`, { everywhere: true })).status).toBe(200);
    expect((await profileOf(bo, amy.id)).badges).toEqual([{ id: badgeId, ...founder, serverId, server: 'Club' }]);

    // Titles: up to three from the list, shown to everyone.
    expect((await ctx.call(amy, 'PUT', '/api/me/titles', { titles: ['made-up'] })).status).toBe(400);
    expect(
      (await ctx.call(amy, 'PUT', '/api/me/titles', { titles: ['gamer', 'artist', 'coder', 'chill'] })).status,
    ).toBe(400);
    expect((await ctx.call(amy, 'PUT', '/api/me/titles', { titles: ['night-owl', 'gamer'] })).body.titles).toEqual([
      'night-owl',
      'gamer',
    ]);
    expect((await profileOf(bo, amy.id)).titles).toEqual(['night-owl', 'gamer']);

    // Leaving the server takes its badges away (here and everywhere).
    expect((await ctx.call(amy, 'DELETE', `/api/servers/${serverId}/members/${amy.id}`)).status).toBe(200);
    expect((await serverOf(owner)).badges[0].memberIds).toEqual([]);
    expect((await profileOf(bo, amy.id)).badges).toBeUndefined();

    // Deleting a badge removes it for everyone.
    expect((await ctx.call(owner, 'DELETE', `/api/servers/${serverId}/badges/${badgeId}`)).status).toBe(200);
    expect((await serverOf(owner)).badges).toEqual([]);
  } finally {
    await ctx.done();
  }
});

test('server pictures: owners and admins set them, members see them, others cannot load them', async () => {
  const ctx = await host('icon');
  try {
    const [owner, amy, bo] = await Promise.all(['ic_owner', 'ic_amy', 'ic_bo'].map(ctx.register));
    const serverId = await club(ctx, owner, [amy]);
    const iconId = await ctx.upload(owner);
    expect((await ctx.call(amy, 'PATCH', `/api/servers/${serverId}`, { iconId })).status).toBe(403);
    // Someone else's upload can't become the picture.
    expect((await ctx.call(owner, 'PATCH', `/api/servers/${serverId}`, { iconId: await ctx.upload(bo) })).status).toBe(400);
    expect((await ctx.call(owner, 'PATCH', `/api/servers/${serverId}`, { iconId })).status).toBe(200);
    const server = (await ctx.call(amy, 'GET', '/api/bootstrap')).body.servers.find(
      (s: { id: string }) => s.id === serverId,
    );
    expect(server.iconUrl).toBe(`/api/attachments/${iconId}`);
    expect((await ctx.call(amy, 'GET', server.iconUrl)).status).toBe(200);
    expect((await ctx.call(bo, 'GET', server.iconUrl)).status).toBe(403);
    // Renaming alone keeps the picture; null takes it away.
    expect((await ctx.call(owner, 'PATCH', `/api/servers/${serverId}`, { name: 'Club 2' })).status).toBe(200);
    expect((await ctx.call(owner, 'PATCH', `/api/servers/${serverId}`, { iconId: null })).status).toBe(200);
    expect(
      (await ctx.call(amy, 'GET', '/api/bootstrap')).body.servers.find((s: { id: string }) => s.id === serverId)
        .iconUrl,
    ).toBeNull();
  } finally {
    await ctx.done();
  }
});
