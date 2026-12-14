// 0.68.2: Settings → Server owner → Clear files — frees upload storage; files in bookmarked messages stay.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

test('Clear files takes files nobody bookmarked, keeps the messages, and only the owner can use it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-clear-files-'));
  const server = await createNexusServer({ dataDir, owners: ['boss'], registrationMode: 'open' });
  const send = (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string, payload?: object) =>
    server.app.inject({ method, url, headers: { cookie }, payload });
  const register = async (username: string) => {
    const reply = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username, displayName: username, password: 'tester-password-1' },
    });
    expect(reply.statusCode).toBe(200);
    return { id: reply.json().user.id as string, cookie: String(reply.headers['set-cookie']).split(';')[0] };
  };
  const upload = async (cookie: string, content: string) => {
    const boundary = `orbit-${randomUUID()}`;
    const reply = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="f.txt"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--${boundary}--\r\n`,
      ),
    });
    expect(reply.statusCode).toBe(200);
    return reply.json().id as string;
  };
  try {
    const boss = await register('boss');
    const sam = await register('sam');
    const chat = await send('POST', '/api/conversations', sam.cookie, { userIds: [boss.id] });
    const scope = `/api/messages/conversation/${chat.json().id}`;
    const message = async (cookie: string, payload: object) => {
      const reply = await send('POST', scope, cookie, { clientNonce: randomUUID(), ...payload });
      expect(reply.statusCode).toBe(200);
      return reply.json() as { id: string; attachments: { id: string }[] };
    };
    const a = await upload(sam.cookie, '1111');
    const b = await upload(sam.cookie, '22222');
    const c = await upload(sam.cookie, '333333');
    const one = await message(sam.cookie, { body: 'one', attachmentIds: [a] });
    const two = await message(sam.cookie, { body: 'two', attachmentIds: [b] });
    const onlyFile = await message(sam.cookie, { body: '', attachmentIds: [c] });
    // Boss forwards "one" and bookmarks the forward; Sam bookmarks "two".
    const forward = await message(boss.cookie, { body: 'fwd', forwardedFrom: one.id });
    const copy = forward.attachments[0].id;
    expect(
      (await send('PUT', `/api/saved/${forward.id}`, boss.cookie, { list: 'bookmark', saved: true }))
        .statusCode,
    ).toBe(200);
    expect(
      (await send('PUT', `/api/saved/${two.id}`, sam.cookie, { list: 'bookmark', saved: true })).statusCode,
    ).toBe(200);

    expect((await send('GET', '/api/owner/files?olderThanDays=0', sam.cookie)).statusCode).toBe(403);
    expect((await send('POST', '/api/owner/files/clear', sam.cookie, { olderThanDays: 0 })).statusCode).toBe(
      403,
    );
    // Nothing is a day old yet.
    expect((await send('GET', '/api/owner/files?olderThanDays=1', boss.cookie)).json()).toMatchObject({
      files: 0,
    });
    const preview = await send('GET', '/api/owner/files?olderThanDays=0', boss.cookie);
    expect(preview.json()).toMatchObject({ files: 2, kept: 2 });

    const cleared = await send('POST', '/api/owner/files/clear', boss.cookie, { olderThanDays: 0 });
    expect(cleared.statusCode).toBe(200);
    // "one"'s bytes stay for the bookmarked forward; only the attachment-only message's file is freed.
    expect(cleared.json()).toEqual({ files: 2, freedBytes: 6 });
    expect(existsSync(join(dataDir, 'uploads', c))).toBe(false);
    expect(existsSync(join(dataDir, 'uploads', a))).toBe(true);
    expect((await send('GET', `/api/attachments/${copy}`, boss.cookie)).statusCode).toBe(200);
    expect((await send('GET', `/api/attachments/${b}`, boss.cookie)).statusCode).toBe(200);
    const history = (await send('GET', scope, boss.cookie)).json().messages as {
      id: string;
      body: string;
      attachments: unknown[];
    }[];
    const byId = (id: string) => history.find((item) => item.id === id);
    expect(byId(one.id)).toMatchObject({ body: 'one', attachments: [] });
    expect(byId(onlyFile.id)).toMatchObject({ body: '', attachments: [] });
    expect(byId(two.id)?.attachments).toHaveLength(1);
    expect(byId(forward.id)?.attachments).toHaveLength(1);
    expect((await send('GET', '/api/owner/files?olderThanDays=0', boss.cookie)).json()).toMatchObject({
      files: 0,
    });
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
