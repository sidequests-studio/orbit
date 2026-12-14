import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

test('deleting messages reclaims file storage after the last forwarded reference', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-message-file-delete-'));
  const server = await createNexusServer({ dataDir, uploadQuotas: { accountBytes: 8, hostBytes: 8 } });
  const request = async (method: 'POST' | 'GET' | 'DELETE', url: string, cookie?: string, payload?: object) =>
    server.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  const register = async (username: string) => {
    const result = await request('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.statusCode).toBe(200);
    return {
      id: result.json().user.id as string,
      cookie: result.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  const upload = async (cookie: string) => {
    const boundary = `nexus-${randomUUID()}`;
    const result = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="proof.txt"\r\nContent-Type: text/plain\r\n\r\n12345678\r\n--${boundary}--\r\n`,
      ),
    });
    return result;
  };
  try {
    const alice = await register('filealice');
    const bob = await register('filebob');
    const conversation = await request('POST', '/api/conversations', alice.cookie, {
      userIds: [bob.id],
    });
    expect(conversation.statusCode).toBe(200);
    const scope = `/api/messages/conversation/${conversation.json().id}`;
    const originalUpload = await upload(alice.cookie);
    expect(originalUpload.statusCode).toBe(200);
    const sourceId = originalUpload.json().id as string;
    const original = await request('POST', scope, alice.cookie, {
      body: 'original',
      attachmentIds: [sourceId],
      clientNonce: randomUUID(),
    });
    expect(original.statusCode).toBe(200);
    const originalId = original.json().id as string;
    const forwarded = await request('POST', scope, bob.cookie, {
      body: 'forwarded',
      forwardedFrom: originalId,
      clientNonce: randomUUID(),
    });
    expect(forwarded.statusCode).toBe(200);
    expect(forwarded.json().attachments).toHaveLength(1);
    const copyId = forwarded.json().attachments[0].id as string;
    expect(copyId).not.toBe(sourceId);

    expect((await request('DELETE', `/api/messages/${originalId}`, alice.cookie)).statusCode).toBe(200);
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(true);
    expect((await upload(alice.cookie)).statusCode).toBe(413);
    expect((await request('GET', `/api/attachments/${copyId}`, bob.cookie)).statusCode).toBe(200);
    expect((await request('GET', `/api/attachments/${sourceId}`, bob.cookie)).statusCode).toBe(403);
    const history = await request('GET', scope, alice.cookie);
    expect(history.json().messages.find((item: { id: string }) => item.id === originalId)).toMatchObject({
      body: '',
      attachments: [],
    });

    expect((await request('DELETE', `/api/messages/${forwarded.json().id}`, bob.cookie)).statusCode).toBe(
      200,
    );
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(false);
    expect((await request('GET', `/api/attachments/${sourceId}`, alice.cookie)).statusCode).toBe(404);
    expect((await request('GET', `/api/attachments/${copyId}`, bob.cookie)).statusCode).toBe(404);

    const replacement = await upload(alice.cookie);
    expect(replacement.statusCode).toBe(200);
    const replacementId = replacement.json().id as string;
    const solo = await request('POST', scope, alice.cookie, {
      attachmentIds: [replacementId],
      clientNonce: randomUUID(),
    });
    expect(solo.statusCode).toBe(200);
    expect((await request('DELETE', `/api/messages/${solo.json().id}`, alice.cookie)).statusCode).toBe(200);
    expect(existsSync(join(dataDir, 'uploads', replacementId))).toBe(false);
    expect((await upload(alice.cookie)).statusCode).toBe(200);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('deleting an attached profile image preserves it until the profile stops using it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-profile-file-delete-'));
  const server = await createNexusServer({ dataDir, uploadQuotas: { accountBytes: 8, hostBytes: 8 } });
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      expect(response.statusCode).toBe(200);
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const alice = await register('profilefilealice');
    const bob = await register('profilefilebob');
    const conversation = await server.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: alice.cookie },
      payload: { userIds: [bob.id] },
    });
    expect(conversation.statusCode).toBe(200);
    const boundary = `nexus-${randomUUID()}`;
    const upload = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: alice.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="avatar.png"\r\nContent-Type: image/png\r\n\r\n12345678\r\n--${boundary}--\r\n`,
      ),
    });
    expect(upload.statusCode).toBe(200);
    const sourceId = upload.json().id as string;
    const sent = await server.app.inject({
      method: 'POST',
      url: `/api/messages/conversation/${conversation.json().id}`,
      headers: { cookie: alice.cookie },
      payload: { body: 'shared image', attachmentIds: [sourceId], clientNonce: randomUUID() },
    });
    expect(sent.statusCode).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'PATCH',
          url: '/api/me',
          headers: { cookie: alice.cookie },
          payload: { avatarId: sourceId },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'DELETE',
          url: `/api/messages/${sent.json().id}`,
          headers: { cookie: alice.cookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(true);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/attachments/${sourceId}`,
          headers: { cookie: bob.cookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'PATCH',
          url: '/api/me',
          headers: { cookie: alice.cookie },
          payload: { avatarId: null },
        })
      ).statusCode,
    ).toBe(200);
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(false);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
