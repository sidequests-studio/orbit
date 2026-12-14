import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

test('avatar and banner copied from messages stay accessible until their final profile reference is cleared', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-profile-copy-'));
  const server = await createNexusServer({ dataDir, uploadQuotas: { accountBytes: 8, hostBytes: 8 } });
  const request = async (
    method: 'POST' | 'PATCH' | 'DELETE' | 'GET',
    url: string,
    cookie?: string,
    payload?: object,
  ) => server.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  const register = async (username: string) => {
    const response = await request('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(response.statusCode).toBe(200);
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  const upload = async (cookie: string) => {
    const boundary = `nexus-${randomUUID()}`;
    return server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="portrait.png"\r\nContent-Type: image/png\r\n\r\n12345678\r\n--${boundary}--\r\n`,
      ),
    });
  };
  try {
    const alice = await register('copyalice');
    const bob = await register('copybob');
    const outsider = await register('copyoutsider');
    const conversation = await request('POST', '/api/conversations', alice.cookie, { userIds: [bob.id] });
    expect(conversation.statusCode).toBe(200);
    const scope = `/api/messages/conversation/${conversation.json().id}`;
    const uploaded = await upload(alice.cookie);
    expect(uploaded.statusCode).toBe(200);
    const sourceId = uploaded.json().id as string;
    const original = await request('POST', scope, alice.cookie, {
      body: 'original image',
      attachmentIds: [sourceId],
      clientNonce: randomUUID(),
    });
    expect(original.statusCode).toBe(200);
    const copies = [];
    for (let index = 0; index < 2; index++) {
      const sent = await request('POST', scope, bob.cookie, {
        forwardedFrom: original.json().id,
        clientNonce: randomUUID(),
      });
      expect(sent.statusCode).toBe(200);
      copies.push({
        messageId: sent.json().id as string,
        attachmentId: sent.json().attachments[0].id as string,
      });
    }
    expect(copies[0].attachmentId).not.toBe(sourceId);
    expect(copies[1].attachmentId).not.toBe(sourceId);
    const profile = await request('PATCH', '/api/me', bob.cookie, {
      avatarId: copies[0].attachmentId,
      bannerId: copies[1].attachmentId,
    });
    expect(profile.statusCode).toBe(200);
    expect(profile.json().avatarUrl).toBe(`/api/attachments/${copies[0].attachmentId}`);
    expect(profile.json().bannerUrl).toBe(`/api/attachments/${copies[1].attachmentId}`);

    for (const copy of copies)
      expect((await request('DELETE', `/api/messages/${copy.messageId}`, bob.cookie)).statusCode).toBe(200);
    expect((await request('DELETE', `/api/messages/${original.json().id}`, alice.cookie)).statusCode).toBe(
      200,
    );
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(true);
    expect((await upload(alice.cookie)).statusCode).toBe(413);
    for (const copy of copies)
      expect(
        (await request('GET', `/api/attachments/${copy.attachmentId}`, outsider.cookie)).statusCode,
      ).toBe(200);
    expect((await request('GET', `/api/attachments/${sourceId}`, outsider.cookie)).statusCode).toBe(403);

    expect((await request('PATCH', '/api/me', bob.cookie, { avatarId: null })).statusCode).toBe(200);
    expect(
      (await request('GET', `/api/attachments/${copies[0].attachmentId}`, outsider.cookie)).statusCode,
    ).toBe(404);
    expect(
      (await request('GET', `/api/attachments/${copies[1].attachmentId}`, outsider.cookie)).statusCode,
    ).toBe(200);
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(true);

    expect((await request('PATCH', '/api/me', bob.cookie, { bannerId: null })).statusCode).toBe(200);
    expect(
      (await request('GET', `/api/attachments/${copies[1].attachmentId}`, outsider.cookie)).statusCode,
    ).toBe(404);
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(false);
    expect((await upload(alice.cookie)).statusCode).toBe(200);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
