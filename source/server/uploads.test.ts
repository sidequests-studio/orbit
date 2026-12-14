import { expect, test } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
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

function multipart(bytes: Buffer) {
  const boundary = `nexus-${randomUUID()}`;
  const start = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="proof.txt"\r\nContent-Type: text/plain\r\n\r\n`,
  );
  const end = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { boundary, start, end, payload: Buffer.concat([start, bytes, end]) };
}

async function upload(server: Service, cookie: string, bytes: string) {
  const part = multipart(Buffer.from(bytes));
  return server.app.inject({
    method: 'POST',
    url: '/api/uploads',
    headers: { cookie, 'content-type': `multipart/form-data; boundary=${part.boundary}` },
    payload: part.payload,
  });
}

test('account and host quotas count physical uploads and owner deletion reclaims storage', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-upload-quota-'));
  const server = await createNexusServer({ dataDir, uploadQuotas: { accountBytes: 10, hostBytes: 15 } });
  try {
    const alice = await register(server, 'quotaalice');
    const bob = await register(server, 'quotabob');
    const first = await upload(server, alice.cookie, '12345678');
    expect(first.statusCode).toBe(200);
    const id = first.json().id as string;
    const accountShort = await upload(server, alice.cookie, 'abc');
    expect(accountShort.statusCode).toBe(413);
    // 0.68.2: the message says which space ran out and who can free it.
    expect(accountShort.json().error).toContain('of your upload storage is left');
    const hostShort = await upload(server, bob.cookie, '12345678');
    expect(hostShort.statusCode).toBe(413);
    expect(hostShort.json().error).toContain('This server has only');
    expect(hostShort.json().error).toContain('Server owner → Clear files');
    expect((await upload(server, bob.cookie, '12345')).statusCode).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'DELETE',
          url: `/api/uploads/${id}`,
          headers: { cookie: bob.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/attachments/${id}`,
          headers: { cookie: alice.cookie },
        })
      ).statusCode,
    ).toBe(200);
    const deleted = await server.app.inject({
      method: 'DELETE',
      url: `/api/uploads/${id}`,
      headers: { cookie: alice.cookie },
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({ ok: true, fileRemoved: true });
    expect(existsSync(join(dataDir, 'uploads', id))).toBe(false);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/attachments/${id}`,
          headers: { cookie: alice.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect((await upload(server, alice.cookie, '123456')).statusCode).toBe(200);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('linked message and profile uploads cannot be deleted through the unattached endpoint', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-upload-delete-'));
  const server = await createNexusServer({ dataDir });
  try {
    const alice = await register(server, 'deletealice');
    const bob = await register(server, 'deletebob');
    const file = await upload(server, alice.cookie, 'Attached content');
    const fileId = file.json().id as string;
    const conversation = await server.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: alice.cookie },
      payload: { userIds: [bob.id] },
    });
    const sent = await server.app.inject({
      method: 'POST',
      url: `/api/messages/conversation/${conversation.json().id}`,
      headers: { cookie: alice.cookie },
      payload: { body: 'Proof', attachmentIds: [fileId], clientNonce: randomUUID() },
    });
    expect(sent.statusCode).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'DELETE',
          url: `/api/uploads/${fileId}`,
          headers: { cookie: alice.cookie },
        })
      ).statusCode,
    ).toBe(409);
    expect(existsSync(join(dataDir, 'uploads', fileId))).toBe(true);
    const image = multipart(Buffer.from('image bytes'));
    const avatar = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: alice.cookie, 'content-type': `multipart/form-data; boundary=${image.boundary}` },
      payload: Buffer.from(image.payload.toString().replace('text/plain', 'image/png')),
    });
    const avatarId = avatar.json().id as string;
    expect(
      (
        await server.app.inject({
          method: 'PATCH',
          url: '/api/me',
          headers: { cookie: alice.cookie },
          payload: { avatarId },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'DELETE',
          url: `/api/uploads/${avatarId}`,
          headers: { cookie: alice.cookie },
        })
      ).statusCode,
    ).toBe(409);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('an in-flight upload reserves its available bytes against a concurrent upload', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-upload-concurrency-'));
  const server = await createNexusServer({
    dataDir,
    host: '127.0.0.1',
    port: 0,
    uploadQuotas: { accountBytes: 25 * 1024 * 1024, hostBytes: 4 * 1024 * 1024 * 1024 },
  });
  let pendingRequest: ReturnType<typeof httpRequest> | undefined;
  try {
    const alice = await register(server, 'concurrentalice');
    const address = await server.start();
    const part = multipart(Buffer.from('one'));
    const response = new Promise<number>((resolve, reject) => {
      pendingRequest = httpRequest(
        `${address}/api/uploads`,
        {
          method: 'POST',
          headers: { cookie: alice.cookie, 'content-type': `multipart/form-data; boundary=${part.boundary}` },
        },
        (result) => {
          result.resume();
          result.once('end', () => resolve(result.statusCode ?? 0));
        },
      );
      pendingRequest.once('error', reject);
      pendingRequest.write(Buffer.concat([part.start, Buffer.from('o')]));
    });
    void response.catch(() => {});
    let opened = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (readdirSync(join(dataDir, 'uploads')).length > 0) {
        opened = true;
        break;
      }
      await delay(10);
    }
    expect(opened).toBe(true);
    expect((await upload(server, alice.cookie, 'two')).statusCode).toBe(413);
    pendingRequest!.end(Buffer.concat([Buffer.from('ne'), part.end]));
    expect(await response).toBe(200);
    expect((await upload(server, alice.cookie, 'three')).statusCode).toBe(200);
  } finally {
    pendingRequest?.destroy();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('0.81.1 (security): an upload is its one file, so padding fields sent with it are refused', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-upload-fields-'));
  const server = await createNexusServer({ dataDir });
  try {
    const alice = await register(server, 'fieldsalice');
    const part = multipart(Buffer.from('proof'));
    const padding = Buffer.from(
      `--${part.boundary}\r\nContent-Disposition: form-data; name="pad"\r\n\r\n${'x'.repeat(64 * 1024)}\r\n`,
    );
    const padded = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: alice.cookie, 'content-type': `multipart/form-data; boundary=${part.boundary}` },
      payload: Buffer.concat([padding, part.payload]),
    });
    expect(padded.statusCode).toBe(413);
    // The app's own upload (one file part, nothing else) still works.
    expect((await upload(server, alice.cookie, 'proof')).statusCode).toBe(200);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('upload rate limits are account-specific for users on the same proxy address', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-upload-rate-'));
  const server = await createNexusServer({ dataDir });
  try {
    const alice = await register(server, 'ratealice');
    const bob = await register(server, 'ratebob');
    for (let attempt = 0; attempt < 12; attempt++)
      expect((await upload(server, alice.cookie, 'x')).statusCode).toBe(200);
    expect((await upload(server, alice.cookie, 'x')).statusCode).toBe(429);
    expect((await upload(server, bob.cookie, 'x')).statusCode).toBe(200);
    expect((await upload(server, 'nexus_session=invalid', 'x')).statusCode).toBe(401);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('0.81.1 (security): an upload that stops sending is closed and gives its reserved space back', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-upload-stall-'));
  const server = await createNexusServer({
    dataDir,
    host: '127.0.0.1',
    port: 0,
    uploadIdleMs: 600,
    uploadQuotas: { accountBytes: 25 * 1024 * 1024, hostBytes: 25 * 1024 * 1024 },
  });
  const opened: ReturnType<typeof httpRequest>[] = [];
  // Starts an upload over a real connection and sends its part header and `first`; the caller sends the rest.
  const start = (address: string, cookie: string, part: ReturnType<typeof multipart>, first: string) => {
    const pending = httpRequest(`${address}/api/uploads`, {
      method: 'POST',
      headers: { cookie, 'content-type': `multipart/form-data; boundary=${part.boundary}` },
    });
    opened.push(pending);
    const status = new Promise<number | string>((resolve) => {
      pending.once('response', (result) => {
        result.resume();
        result.once('end', () => resolve(result.statusCode ?? 0));
      });
      pending.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
    });
    pending.write(Buffer.concat([part.start, Buffer.from(first)]));
    return { pending, status };
  };
  const uploadsHeld = () => readdirSync(join(dataDir, 'uploads')).length;
  const waitFor = async (done: () => boolean) => {
    for (let attempt = 0; attempt < 200 && !done(); attempt++) await delay(20);
    return done();
  };
  try {
    const mallory = await register(server, 'stallmallory');
    const bob = await register(server, 'stallbob');
    const address = await server.start();
    // Mallory's upload reserves the whole host quota, sends one byte and then nothing.
    const stalled = start(address, mallory.cookie, multipart(Buffer.alloc(0)), 'o');
    expect(await waitFor(() => uploadsHeld() > 0)).toBe(true);
    expect((await upload(server, bob.cookie, 'blocked')).statusCode).toBe(507);
    // The quiet connection is closed, the half-written file goes and the space comes back.
    const outcome = await Promise.race([stalled.status, delay(4_000).then(() => 'still open')]);
    expect(outcome).not.toBe('still open');
    expect(await waitFor(() => uploadsHeld() === 0)).toBe(true);
    expect((await upload(server, bob.cookie, 'after')).statusCode).toBe(200);
    // A slow upload that keeps sending outlasts the idle time and still arrives.
    const part = multipart(Buffer.alloc(0));
    const steady = start(address, mallory.cookie, part, 's');
    for (let chunk = 0; chunk < 10; chunk++) {
      await delay(100);
      steady.pending.write('s');
    }
    steady.pending.end(part.end);
    expect(await steady.status).toBe(200);
  } finally {
    for (const pending of opened) pending.destroy();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);
