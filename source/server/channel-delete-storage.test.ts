import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

test('deleting a channel removes its history while retaining files forwarded elsewhere', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-channel-delete-'));
  const server = await createNexusServer({ dataDir, uploadQuotas: { accountBytes: 8, hostBytes: 8 } });
  const request = async (method: 'POST' | 'GET' | 'DELETE', url: string, cookie?: string, payload?: object) =>
    server.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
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
  try {
    const alice = await register('channelowner');
    const bob = await register('channelmember');
    const created = await request('POST', '/api/servers', alice.cookie, { name: 'Archive' });
    expect(created.statusCode).toBe(200);
    const { id: serverId, channelId } = created.json() as { id: string; channelId: string };
    const invitation = await request('POST', `/api/servers/${serverId}/invites`, alice.cookie);
    expect(invitation.statusCode).toBe(200);
    expect(
      (await request('POST', `/api/invites/${invitation.json().code}/join`, bob.cookie)).statusCode,
    ).toBe(200);
    const boundary = `nexus-${randomUUID()}`;
    const upload = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: alice.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="proof.txt"\r\nContent-Type: text/plain\r\n\r\n12345678\r\n--${boundary}--\r\n`,
      ),
    });
    expect(upload.statusCode).toBe(200);
    const sourceId = upload.json().id as string;
    const channelMessage = await request('POST', `/api/messages/channel/${channelId}`, alice.cookie, {
      body: 'channel history',
      attachmentIds: [sourceId],
      clientNonce: randomUUID(),
    });
    expect(channelMessage.statusCode).toBe(200);
    const reply = await request('POST', `/api/threads/${channelMessage.json().id}`, bob.cookie, {
      body: 'thread history',
      replyTo: channelMessage.json().id,
      clientNonce: randomUUID(),
    });
    expect(reply.statusCode).toBe(200);
    const conversation = await request('POST', '/api/conversations', bob.cookie, {
      userIds: [alice.id],
    });
    expect(conversation.statusCode).toBe(200);
    const forwarded = await request(
      'POST',
      `/api/messages/conversation/${conversation.json().id}`,
      bob.cookie,
      {
        body: 'copy for later',
        forwardedFrom: channelMessage.json().id,
        clientNonce: randomUUID(),
      },
    );
    expect(forwarded.statusCode).toBe(200);
    const copyId = forwarded.json().attachments[0].id as string;
    expect((await request('DELETE', `/api/channels/${channelId}`, bob.cookie)).statusCode).toBe(403);

    expect((await request('DELETE', `/api/channels/${channelId}`, alice.cookie)).statusCode).toBe(200);
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(true);
    expect((await request('GET', `/api/messages/channel/${channelId}`, alice.cookie)).statusCode).toBe(403);
    expect((await request('GET', `/api/attachments/${sourceId}`, bob.cookie)).statusCode).toBe(403);
    expect((await request('GET', `/api/attachments/${copyId}`, alice.cookie)).statusCode).toBe(200);
    const remaining = await request(
      'GET',
      `/api/messages/conversation/${conversation.json().id}`,
      alice.cookie,
    );
    expect(remaining.statusCode).toBe(200);
    expect(remaining.json().messages).toMatchObject([
      { id: forwarded.json().id, forwardedFrom: null, attachments: [{ id: copyId }] },
    ]);
    expect(
      server.database.sqlite
        .prepare("SELECT COUNT(*) AS n FROM messages WHERE scope_type='channel' AND scope_id=?")
        .get(channelId),
    ).toMatchObject({ n: 0 });
    expect(
      server.database.sqlite.prepare('SELECT 1 FROM messages WHERE id=?').get(reply.json().id),
    ).toBeUndefined();
    expect((await request('DELETE', `/api/messages/${forwarded.json().id}`, bob.cookie)).statusCode).toBe(
      200,
    );
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(false);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
