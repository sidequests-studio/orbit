// 0.81 (release): server stickers — owners and admins add them, the host checks each picture, 30 at most; members
// send and see them, nobody outside the server fetches them, and a removed one is gone for everyone.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { stickerIdOf, stickerToken, type ServerSticker } from '../shared/serverStickers';
import { createNexusServer } from './index';

type Account = { id: string; cookie: string };
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const png = PNG.toString('base64');

async function host(prefix: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-stickers-${prefix}-`));
  const server = await createNexusServer({ dataDir, port: 0 });
  const request = async (who: Account | null, method: string, url: string, payload?: unknown) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { host: 'localhost', ...(who ? { cookie: who.cookie } : {}) },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, response };
  };
  const call = async (who: Account, method: string, url: string, payload?: unknown) => {
    const { status, response } = await request(who, method, url, payload);
    return { status, body: response.body ? response.json() : null };
  };
  const register = async (username: string): Promise<Account> => {
    const { response } = await request(null, 'POST', '/api/auth/register', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(response.statusCode).toBe(200);
    return { id: response.json().user.id, cookie: response.headers['set-cookie']!.toString().split(';')[0] };
  };
  const owner = await register(`${prefix}_owner`);
  const club = (await call(owner, 'POST', '/api/servers', { name: 'Club' })).body as {
    id: string;
    channelId: string;
  };
  const member = async (username: string) => {
    const who = await register(username);
    const code = (await call(owner, 'POST', `/api/servers/${club.id}/invites`, {})).body.code as string;
    expect((await call(who, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
    return who;
  };
  const add = (who: Account, name: string, data = png, mime = 'image/png') =>
    call(who, 'POST', `/api/servers/${club.id}/stickers`, { name, mime, data });
  const list = (who: Account) => call(who, 'GET', `/api/servers/${club.id}/stickers`);
  const done = async () => {
    await server.stop();
    removeTestTempDirectory(dataDir);
  };
  return { server, request, call, register, owner, club, member, add, list, done };
}

test('owners and admins add stickers; the host checks each picture and keeps 30 at most', async () => {
  const ctx = await host('add');
  try {
    const amy = await ctx.member('add_amy');
    expect((await ctx.add(amy, 'wave')).status).toBe(403);
    // Made an admin, Amy may.
    await ctx.call(ctx.owner, 'PATCH', `/api/servers/${ctx.club.id}/members/${amy.id}`, {
      memberRole: 'admin',
    });
    const wave = await ctx.add(amy, '  wave  ');
    expect(wave.status).toBe(200);
    expect(wave.body).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{16}$/),
      name: 'wave',
      url: expect.any(String),
    });
    expect((await ctx.add(ctx.owner, 'dance', GIF.toString('base64'), 'image/gif')).status).toBe(200);

    // Checked on the host: the name, the type the bytes really are, the size, the picture's sides.
    const big = Buffer.alloc(512 * 1024 + 1, PNG);
    const huge = Buffer.from(PNG);
    huge.writeUInt32BE(2000, 16);
    for (const [name, data, mime] of [
      ['', png, 'image/png'],
      ['x'.repeat(31), png, 'image/png'],
      ['jpeg', png, 'image/jpeg'],
      ['fake', Buffer.from('not a picture at all').toString('base64'), 'image/png'],
      ['lying', GIF.toString('base64'), 'image/png'],
      ['big', big.toString('base64'), 'image/png'],
      ['huge', huge.toString('base64'), 'image/png'],
      ['empty', '', 'image/png'],
    ])
      expect((await ctx.add(ctx.owner, name, data, mime)).status).toBe(400);

    // 30 at most.
    for (let index = 2; index < 30; index += 1)
      expect((await ctx.add(ctx.owner, `s${index}`)).status).toBe(200);
    const full = await ctx.add(ctx.owner, 'one too many');
    expect(full.status).toBe(400);
    expect(full.body.error).toContain('30');
    expect(((await ctx.list(amy)).body as ServerSticker[]).length).toBe(30);
  } finally {
    await ctx.done();
  }
});

test('members send and see the server’s stickers; outsiders can’t fetch them; a removed one is gone', async () => {
  const ctx = await host('see');
  try {
    const amy = await ctx.member('see_amy');
    const outsider = await ctx.register('see_out');
    const sticker = (await ctx.add(ctx.owner, 'party')).body as ServerSticker;

    // In the bootstrap of everyone in the server (the picker and old messages use it), and in the list.
    const bootstrap = (await ctx.call(amy, 'GET', '/api/bootstrap')).body as {
      servers: { id: string; stickers?: ServerSticker[] }[];
    };
    expect(bootstrap.servers.find((server) => server.id === ctx.club.id)?.stickers).toEqual([sticker]);
    expect((await ctx.list(outsider)).status).toBe(403);

    // Amy sends it — a message whose text is the sticker's reference — and the owner, who never used it, sees it.
    const sent = await ctx.call(amy, 'POST', `/api/messages/channel/${ctx.club.channelId}`, {
      body: stickerToken(sticker.id),
      clientNonce: randomUUID(),
    });
    expect(sent.status).toBe(200);
    const read = (await ctx.call(ctx.owner, 'GET', `/api/messages/channel/${ctx.club.channelId}`)).body
      .messages as { body: string }[];
    expect(stickerIdOf(read.at(-1)!.body)).toBe(sticker.id);
    const picture = await ctx.request(ctx.owner, 'GET', sticker.url);
    expect(picture.status).toBe(200);
    expect(picture.response.headers['content-type']).toBe('image/png');
    expect(picture.response.rawPayload.equals(PNG)).toBe(true);

    // Nobody outside the server fetches it (nor without signing in).
    expect((await ctx.request(outsider, 'GET', sticker.url)).status).toBe(404);
    expect((await ctx.request(null, 'GET', sticker.url)).status).toBe(401);

    // Removing: owners and admins only; then it's gone from the server and can't be fetched.
    const url = `/api/servers/${ctx.club.id}/stickers/${sticker.id}`;
    expect((await ctx.call(amy, 'DELETE', url)).status).toBe(403);
    expect((await ctx.call(ctx.owner, 'DELETE', url)).status).toBe(200);
    expect((await ctx.call(ctx.owner, 'DELETE', url)).status).toBe(404);
    expect((await ctx.list(amy)).body).toEqual([]);
    expect((await ctx.request(amy, 'GET', sticker.url)).status).toBe(404);
    const after = (await ctx.call(amy, 'GET', '/api/bootstrap')).body as {
      servers: { id: string; stickers?: ServerSticker[] }[];
    };
    expect(after.servers.find((server) => server.id === ctx.club.id)?.stickers).toBeUndefined();
  } finally {
    await ctx.done();
  }
});
