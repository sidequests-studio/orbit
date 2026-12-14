import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Service = Awaited<ReturnType<typeof createNexusServer>>;

async function register(server: Service, username: string) {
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
}

async function upload(server: Service, cookie: string) {
  const boundary = `nexus-${randomUUID()}`;
  const response = await server.app.inject({
    method: 'POST',
    url: '/api/uploads',
    headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="proof.txt"\r\nContent-Type: text/plain\r\n\r\n12345678\r\n--${boundary}--\r\n`,
    ),
  });
  return response;
}

test('upgrade cleans legacy deleted files and restart safely drains pending files', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-legacy-file-gc-'));
  const options = { dataDir, uploadQuotas: { accountBytes: 8, hostBytes: 8 } };
  let server = await createNexusServer(options);
  let active = true;
  const restart = async () => {
    await server.stop();
    active = false;
    server = await createNexusServer(options);
    active = true;
  };
  try {
    const alice = await register(server, 'legacyalice');
    const bob = await register(server, 'legacybob');
    const conversation = await server.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: alice.cookie },
      payload: { userIds: [bob.id] },
    });
    const scope = `/api/messages/conversation/${conversation.json().id}`;
    const originalUpload = await upload(server, alice.cookie);
    expect(originalUpload.statusCode).toBe(200);
    const sourceId = originalUpload.json().id as string;
    const original = await server.app.inject({
      method: 'POST',
      url: scope,
      headers: { cookie: alice.cookie },
      payload: { body: 'old message', attachmentIds: [sourceId], clientNonce: randomUUID() },
    });
    expect(original.statusCode).toBe(200);
    const forwarded = await server.app.inject({
      method: 'POST',
      url: scope,
      headers: { cookie: bob.cookie },
      payload: { body: 'forward', forwardedFrom: original.json().id, clientNonce: randomUUID() },
    });
    expect(forwarded.statusCode).toBe(200);
    const copyId = forwarded.json().attachments[0].id as string;

    // Simulate a 0.8 database: the message tombstone still owns the upload.
    server.database.sqlite
      .prepare("UPDATE messages SET body='',deleted_at=? WHERE id=?")
      .run(Date.now(), original.json().id);
    server.database.sqlite.exec(
      'DROP TABLE attachment_gc_queue; DROP TABLE maintenance_state; DELETE FROM schema_migrations WHERE version=12;',
    );
    await restart();
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(true);
    expect((await upload(server, alice.cookie)).statusCode).toBe(413);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/attachments/${copyId}`,
          headers: { cookie: bob.cookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      server.database.sqlite.prepare('SELECT message_id FROM attachments WHERE id=?').get(sourceId),
    ).toMatchObject({ message_id: null });

    const deleteForward = await server.app.inject({
      method: 'DELETE',
      url: `/api/messages/${forwarded.json().id}`,
      headers: { cookie: bob.cookie },
    });
    expect(deleteForward.statusCode).toBe(200);
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(false);

    // Simulate a crash after committing the DB cleanup and before unlink.
    const pending = await upload(server, alice.cookie);
    expect(pending.statusCode).toBe(200);
    const pendingId = pending.json().id as string;
    server.database.sqlite.prepare('DELETE FROM attachments WHERE id=?').run(pendingId);
    server.database.sqlite
      .prepare('INSERT INTO attachment_gc_queue (source_id,owner_id,size,queued_at) VALUES (?,?,?,?)')
      .run(pendingId, alice.id, 8, Date.now());
    expect((await upload(server, alice.cookie)).statusCode).toBe(413);
    await restart();
    expect(existsSync(join(dataDir, 'uploads', pendingId))).toBe(false);
    expect(
      server.database.sqlite.prepare('SELECT 1 FROM attachment_gc_queue WHERE source_id=?').get(pendingId),
    ).toBeUndefined();

    // A queued path must never be unlinked after a new reference appears.
    const referenced = await upload(server, alice.cookie);
    expect(referenced.statusCode).toBe(200);
    const referencedId = referenced.json().id as string;
    const sent = await server.app.inject({
      method: 'POST',
      url: scope,
      headers: { cookie: alice.cookie },
      payload: { body: 'keep for now', attachmentIds: [referencedId], clientNonce: randomUUID() },
    });
    expect(sent.statusCode).toBe(200);
    server.database.sqlite
      .prepare('INSERT INTO attachment_gc_queue (source_id,owner_id,size,queued_at) VALUES (?,?,?,?)')
      .run(referencedId, alice.id, 8, Date.now());
    await restart();
    expect(existsSync(join(dataDir, 'uploads', referencedId))).toBe(true);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/attachments/${referencedId}`,
          headers: { cookie: bob.cookie },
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
    expect(existsSync(join(dataDir, 'uploads', referencedId))).toBe(false);
  } finally {
    if (active) await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
