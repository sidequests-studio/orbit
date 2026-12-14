import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';
import { createLinkPreviewer } from './linkPreview';

// The smallest valid GIF (1×1), so the GIF route has a real picture to pass through.
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

// 0.51 (plan Day 5): timed bans, GIF links shown as GIFs.
test('0.51: timed bans end by themselves; length can change; ended bans leave the list', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-d5-'));
  const host = await createNexusServer({ dataDir, port: 0 });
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
    const owner = await register('d5_owner');
    const guest = await register('d5_guest');
    const other = await register('d5_other');
    expect((await request('GET', '/api/bootstrap', owner.cookie)).json().features).toContain('ban-length');
    const created = await request('POST', '/api/servers', owner.cookie, { name: 'Timed bans' });
    const id = created.json().id as string;
    const bansUrl = `/api/servers/${id}/bans`;
    const newInvite = async () =>
      (await request('POST', `/api/servers/${id}/invites`, owner.cookie)).json().code as string;
    const join = async (cookie: string) => request('POST', `/api/invites/${await newInvite()}/join`, cookie);
    expect((await join(guest.cookie)).statusCode).toBe(200);
    expect((await join(other.cookie)).statusCode).toBe(200);

    // Out-of-range lengths are refused.
    expect((await request('PUT', `${bansUrl}/${guest.id}`, owner.cookie, { minutes: 0 })).statusCode).toBe(
      400,
    );
    expect(
      (await request('PUT', `${bansUrl}/${guest.id}`, owner.cookie, { minutes: 6 * 365 * 24 * 60 }))
        .statusCode,
    ).toBe(400);

    // A 90-minute ban: refused with how long is left, listed with its end.
    const before = Date.now();
    expect(
      (await request('PUT', `${bansUrl}/${guest.id}`, owner.cookie, { minutes: 90, reason: 'cool off' }))
        .statusCode,
    ).toBe(200);
    const refused = await join(guest.cookie);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toMatch(/for another 2 hours/);
    let list = (await request('GET', bansUrl, owner.cookie)).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ reason: 'cool off', user: { id: guest.id } });
    expect(list[0].expiresAt).toBeGreaterThanOrEqual(before + 90 * 60_000);
    expect(list[0].expiresAt).toBeLessThan(Date.now() + 91 * 60_000);

    // A repeat request without a length changes nothing; with one it changes the length (here: forever),
    // keeping who banned them and why.
    expect((await request('PUT', `${bansUrl}/${guest.id}`, owner.cookie, {})).statusCode).toBe(200);
    expect((await request('GET', bansUrl, owner.cookie)).json()[0].expiresAt).toBe(list[0].expiresAt);
    expect((await request('PUT', `${bansUrl}/${guest.id}`, owner.cookie, { minutes: null })).statusCode).toBe(
      200,
    );
    list = (await request('GET', bansUrl, owner.cookie)).json();
    expect(list[0]).toMatchObject({ expiresAt: null, reason: 'cool off' });
    expect((await join(guest.cookie)).json().error).toBe('You are banned from this server');

    // A short ban that has ended: gone from the list, the invite works, and they can be banned again.
    expect((await request('PUT', `${bansUrl}/${other.id}`, owner.cookie, { minutes: 5 })).statusCode).toBe(
      200,
    );
    host.database.sqlite
      .prepare('UPDATE server_bans SET expires_at=? WHERE server_id=? AND user_id=?')
      .run(Date.now() - 1000, id, other.id);
    list = (await request('GET', bansUrl, owner.cookie)).json();
    expect(list.map((entry: { user: { id: string } }) => entry.user.id)).toEqual([guest.id]);
    expect((await join(other.cookie)).statusCode).toBe(200);
    expect((await request('PUT', `${bansUrl}/${other.id}`, owner.cookie, { minutes: 60 })).statusCode).toBe(
      200,
    );
    expect((await join(other.cookie)).statusCode).toBe(403);

    // Unbanning still works for timed bans.
    expect((await request('DELETE', `${bansUrl}/${other.id}`, owner.cookie)).statusCode).toBe(200);
    expect((await join(other.cookie)).statusCode).toBe(200);
  } finally {
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 60_000);

test('0.51: GIF files, GIF pages and GIF-site links preview as GIFs', async () => {
  const site = createServer((request, response) => {
    if (request.url === '/anim.gif') {
      response.writeHead(200, { 'Content-Type': 'image/gif' });
      return response.end(GIF);
    }
    if (request.url === '/still.png') {
      response.writeHead(200, { 'Content-Type': 'image/png' });
      return response.end(GIF);
    }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(
      '<html><head><meta property="og:title" content="Dancing cat"><meta property="og:image" content="/anim.gif"></head></html>',
    );
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  try {
    const previews = createLinkPreviewer({ allowPrivate: true });
    const file = await previews.preview(`${base}/anim.gif`);
    expect(file).toMatchObject({ kind: 'gif' });
    expect((await previews.preview(`${base}/still.png`))?.kind).toBe('image');
    const page = await previews.preview(`${base}/cat-page`);
    expect(page).toMatchObject({ kind: 'gif', title: 'Dancing cat' });
    // The GIF itself comes through the signed picture route.
    const picture = new URL(page!.image!, base);
    const answer = await previews.image(picture.searchParams.get('u')!, picture.searchParams.get('s')!);
    expect(answer?.type).toBe('image/gif');
    expect(answer?.body.equals(GIF)).toBe(true);

    // Giphy and Imgur links map straight to their GIF file (no page fetch needed).
    const offline = createLinkPreviewer();
    const giphy = await offline.preview('https://giphy.com/gifs/cat-dance-AbC123xyz');
    expect(giphy?.kind).toBe('gif');
    expect(decodeURIComponent(giphy!.image!)).toContain('https://media.giphy.com/media/AbC123xyz/giphy.webp');
    const imgur = await offline.preview('https://i.imgur.com/abcdEF1.gifv');
    expect(imgur?.kind).toBe('gif');
    expect(decodeURIComponent(imgur!.image!)).toContain('https://i.imgur.com/abcdEF1.gif');
  } finally {
    site.close();
  }
});
