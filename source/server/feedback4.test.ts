import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';
import { createLinkPreviewer } from './linkPreview';

// A 1×1 PNG, so the preview picture has something real to pass through.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// 0.50 (feedback list 4): link previews, group events (rename, remove, owner hand-over, owner leaving,
// leaving quietly), blocking only between the two people, the spam cooldown and resetting a forgotten PIN.
test('0.50: link previews, group events, blocking, spam cooldown, PIN reset', async () => {
  const site = createServer((request, response) => {
    if (request.url === '/pixel.png') {
      response.writeHead(200, { 'Content-Type': 'image/png' });
      return response.end(PIXEL);
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(
      '<html><head><title>Fallback</title><meta property="og:title" content="Orbit test page">' +
        '<meta property="og:description" content="A page for the preview test">' +
        '<meta property="og:site_name" content="Test site"><meta property="og:image" content="/pixel.png"></head></html>',
    );
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const pageUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/page`;
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-f4-'));
  const host = await createNexusServer({
    dataDir,
    port: 0,
    spamCooldown: true,
    linkPreviewAllowPrivate: true,
  });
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
  const send = (cookie: string, type: string, id: string, body: string) =>
    request('POST', `/api/messages/${type}/${id}`, cookie, {
      body,
      mentionRefs: [],
      clientNonce: crypto.randomUUID(),
    });
  const bootstrap = async (cookie: string) => (await request('GET', '/api/bootstrap', cookie)).json();
  const messages = async (cookie: string, id: string) =>
    (await request('GET', `/api/messages/conversation/${id}`, cookie)).json().messages as {
      id: string;
      body: string;
      event?: { type: string; actorId: string; targetId?: string; newOwnerId?: string; name?: string };
    }[];
  const events = async (cookie: string, id: string) =>
    (await messages(cookie, id)).filter((message) => message.event).map((message) => message.event!);
  try {
    const ana = await register('f4_ana');
    const ben = await register('f4_ben');
    const cal = await register('f4_cal');
    const dee = await register('f4_dee');
    expect((await bootstrap(ana.cookie)).features).toEqual(expect.arrayContaining(['link-previews']));

    // Link previews: title, description and site name from the page, the picture through the host.
    const preview = await request('GET', `/api/link-preview?url=${encodeURIComponent(pageUrl)}`, ana.cookie);
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      url: pageUrl,
      kind: 'page',
      title: 'Orbit test page',
      description: 'A page for the preview test',
      siteName: 'Test site',
    });
    const picture = await request('GET', preview.json().image, ana.cookie);
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
    expect(picture.rawPayload.equals(PIXEL)).toBe(true);
    // A tampered signature gets nothing; signed-out people get nothing.
    const forged = (preview.json().image as string).replace(/s=[^&]+/, 's=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect((await request('GET', forged, ana.cookie)).statusCode).toBe(404);
    expect(
      (await request('GET', `/api/link-preview?url=${encodeURIComponent(pageUrl)}`, '')).statusCode,
    ).toBe(401);
    // Hosts in real use never fetch private or loopback addresses.
    expect(await createLinkPreviewer().preview(pageUrl)).toBeNull();

    // Group events: renaming shows who did it.
    const group = (
      await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id, cal.id, dee.id] })
    ).json();
    expect(
      (await bootstrap(ana.cookie)).conversations.find((item: { id: string }) => item.id === group.id),
    ).toMatchObject({ kind: 'group', ownerId: ana.id });
    await request('PATCH', `/api/conversations/${group.id}`, ana.cookie, { name: 'Weekend plans' });
    expect(await events(ben.cookie, group.id)).toEqual([
      { type: 'renamed', actorId: ana.id, name: 'Weekend plans' },
    ]);
    const renameLine = (await messages(ben.cookie, group.id)).find((message) => message.event)!;
    expect(renameLine.body).toMatch(/Weekend plans/);
    expect(
      (await request('PATCH', `/api/messages/${renameLine.id}`, ana.cookie, { body: 'edited' })).statusCode,
    ).toBeGreaterThanOrEqual(400);

    // Only the owner removes people; the removed person loses the chat.
    expect(
      (await request('POST', `/api/conversations/${group.id}/members/${cal.id}/remove`, ben.cookie))
        .statusCode,
    ).toBe(403);
    expect(
      (await request('POST', `/api/conversations/${group.id}/members/${cal.id}/remove`, ana.cookie))
        .statusCode,
    ).toBe(200);
    expect((await events(ben.cookie, group.id)).at(-1)).toEqual({
      type: 'removed',
      actorId: ana.id,
      targetId: cal.id,
    });
    expect((await request('GET', `/api/messages/conversation/${group.id}`, cal.cookie)).statusCode).toBe(403);

    // Blocking is only between the two people: groups, and calls in them, still work.
    await request('POST', `/api/blocks/${dee.id}`, ana.cookie);
    expect((await send(dee.cookie, 'conversation', group.id, 'hi everyone')).statusCode).toBe(200);
    expect((await send(ana.cookie, 'conversation', group.id, 'hi all')).statusCode).toBe(200);
    expect(
      (await request('POST', `/api/calls/conversation/${group.id}/token`, ana.cookie)).statusCode,
    ).not.toBe(403);
    expect((await request('POST', '/api/conversations', dee.cookie, { userIds: [ana.id] })).statusCode).toBe(
      403,
    );
    expect(
      (await bootstrap(ana.cookie)).conversations.some((item: { id: string }) => item.id === group.id),
    ).toBe(true);

    // Owner hand-over.
    expect(
      (await request('POST', `/api/conversations/${group.id}/owner`, ben.cookie, { userId: ben.id }))
        .statusCode,
    ).toBe(403);
    await request('POST', `/api/conversations/${group.id}/owner`, ana.cookie, { userId: ben.id });
    expect((await events(dee.cookie, group.id)).at(-1)).toEqual({
      type: 'owner',
      actorId: ana.id,
      targetId: ben.id,
    });
    expect(
      (await bootstrap(dee.cookie)).conversations.find((item: { id: string }) => item.id === group.id)
        .ownerId,
    ).toBe(ben.id);

    // The owner leaving hands the group to the earliest member left (Ana joined first), and says so.
    const left = await request('POST', `/api/conversations/${group.id}/leave`, ben.cookie, {});
    expect(left.json()).toMatchObject({ ok: true, newOwnerId: ana.id });
    expect((await events(ana.cookie, group.id)).at(-1)).toEqual({
      type: 'left',
      actorId: ben.id,
      newOwnerId: ana.id,
    });

    // Leaving quietly posts nothing.
    const before = (await messages(ana.cookie, group.id)).length;
    await request('POST', `/api/conversations/${group.id}/leave`, dee.cookie, { silent: true });
    expect((await messages(ana.cookie, group.id)).length).toBe(before);

    // Spam cooldown: the 7th message within 5 s is held back.
    const dm = (await request('POST', '/api/conversations', ben.cookie, { userIds: [cal.id] })).json();
    const statuses: number[] = [];
    for (let index = 0; index < 7; index++)
      statuses.push((await send(ben.cookie, 'conversation', dm.id, `message ${index}`)).statusCode);
    expect(statuses.slice(0, 6)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(statuses[6]).toBe(429);
    const cooled = await send(ben.cookie, 'conversation', dm.id, 'one more');
    expect(cooled.statusCode).toBe(429);
    expect(cooled.json().error).toMatch(/Cooling down/);
    // Someone else isn't affected.
    expect((await send(cal.cookie, 'conversation', dm.id, 'calm reply')).statusCode).toBe(200);

    // Forgot the PIN: the account password sets a new one.
    expect((await request('PUT', '/api/hidden-chats/pin', ana.cookie, { pin: '1234' })).statusCode).toBe(200);
    expect(
      (
        await request('POST', '/api/hidden-chats/pin/reset', ana.cookie, {
          password: 'wrong-password',
          pin: '5678',
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await request('POST', '/api/hidden-chats/pin/reset', ana.cookie, {
          password: 'test-password-123',
          pin: '5678',
        })
      ).statusCode,
    ).toBe(200);
    expect((await request('POST', '/api/hidden-chats/open', ana.cookie, { pin: '1234' })).statusCode).toBe(
      403,
    );
    expect((await request('POST', '/api/hidden-chats/open', ana.cookie, { pin: '5678' })).statusCode).toBe(
      200,
    );
  } finally {
    await host.stop();
    site.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 60_000);
