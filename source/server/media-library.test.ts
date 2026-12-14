import { expect, test } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createNexusServer } from './index';

type Service = Awaited<ReturnType<typeof createNexusServer>>;
const gif = Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64');
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlQ0ssAAAAASUVORK5CYII=',
  'base64',
);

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

async function upload(server: Service, cookie: string, name: string, mime: string, bytes: Buffer) {
  const boundary = `nexus-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${mime}\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return server.app.inject({
    method: 'POST',
    url: '/api/uploads',
    headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload,
  });
}

test('saved media validates real image bytes, type, and account ownership', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-media-valid-'));
  const server = await createNexusServer({ dataDir });
  try {
    const alice = await register(server, 'mediaalice');
    const bob = await register(server, 'mediabob');
    const spoof = await upload(server, alice.cookie, 'fake.gif', 'image/gif', Buffer.from('not a GIF'));
    expect(spoof.statusCode).toBe(200);
    const spoofId = spoof.json().id as string;
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: '/api/media-library',
          headers: { cookie: alice.cookie },
          payload: { uploadId: spoofId, kind: 'gif' },
        })
      ).statusCode,
    ).toBe(400);
    const oversizedPng = Buffer.from(png);
    oversizedPng.writeUInt32BE(9000, 16);
    const oversized = await upload(server, alice.cookie, 'huge.png', 'image/png', oversizedPng);
    expect(oversized.statusCode).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: '/api/media-library',
          headers: { cookie: alice.cookie },
          payload: { uploadId: oversized.json().id, kind: 'sticker' },
        })
      ).statusCode,
    ).toBe(400);
    const actual = await upload(server, alice.cookie, 'real.gif', 'image/gif', gif);
    expect(actual.statusCode).toBe(200);
    const uploadId = actual.json().id as string;
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: '/api/media-library',
          headers: { cookie: bob.cookie },
          payload: { uploadId, kind: 'gif' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: '/api/media-library',
          headers: { cookie: alice.cookie },
          payload: { uploadId, kind: 'sticker' },
        })
      ).statusCode,
    ).toBe(400);
    const saved = await server.app.inject({
      method: 'POST',
      url: '/api/media-library',
      headers: { cookie: alice.cookie },
      payload: { uploadId, kind: 'gif' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      kind: 'gif',
      mime: 'image/gif',
      url: `/api/attachments/${uploadId}`,
    });
    const savedId = saved.json().id as string;
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: '/api/media-library',
          headers: { cookie: alice.cookie },
          payload: { uploadId, kind: 'gif' },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await server.app.inject({ method: 'GET', url: '/api/media-library', headers: { cookie: bob.cookie } })
      ).json(),
    ).toEqual([]);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: '/api/media-library',
          headers: { cookie: alice.cookie },
        })
      ).json(),
    ).toHaveLength(1);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: '/api/attachments/' + uploadId,
          headers: { cookie: bob.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await server.app.inject({
          method: 'DELETE',
          url: `/api/media-library/${savedId}`,
          headers: { cookie: bob.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await server.app.inject({
          method: 'DELETE',
          url: `/api/uploads/${uploadId}`,
          headers: { cookie: alice.cookie },
        })
      ).statusCode,
    ).toBe(409);
    const removed = await server.app.inject({
      method: 'DELETE',
      url: `/api/media-library/${savedId}`,
      headers: { cookie: alice.cookie },
    });
    expect(removed.json()).toEqual({ ok: true, fileRemoved: true });
    expect(existsSync(join(dataDir, 'uploads', uploadId))).toBe(false);
    const profileImage = await upload(server, alice.cookie, 'profile.png', 'image/png', png);
    const profileId = profileImage.json().id as string;
    const savedProfile = await server.app.inject({
      method: 'POST',
      url: '/api/media-library',
      headers: { cookie: alice.cookie },
      payload: { uploadId: profileId, kind: 'sticker' },
    });
    expect(savedProfile.statusCode).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'PATCH',
          url: '/api/me',
          headers: { cookie: alice.cookie },
          payload: { avatarId: profileId },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'DELETE',
          url: `/api/media-library/${savedProfile.json().id}`,
          headers: { cookie: alice.cookie },
        })
      ).json(),
    ).toEqual({ ok: true, fileRemoved: false });
    expect(existsSync(join(dataDir, 'uploads', profileId))).toBe(true);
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
    expect(existsSync(join(dataDir, 'uploads', profileId))).toBe(false);
    expect(
      (
        await server.app.inject({
          method: 'DELETE',
          url: `/api/uploads/${spoofId}`,
          headers: { cookie: alice.cookie },
        })
      ).statusCode,
    ).toBe(200);
    expect((await server.app.inject({ method: 'GET', url: '/api/media-library' })).statusCode).toBe(401);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('saved GIFs and stickers are cloned into messages without duplicating storage and outlive library removal', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-media-reuse-'));
  const server = await createNexusServer({ dataDir, uploadQuotas: { accountBytes: 110, hostBytes: 110 } });
  try {
    const alice = await register(server, 'reusealice');
    const bob = await register(server, 'reusebob');
    const conversation = await server.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: alice.cookie },
      payload: { userIds: [bob.id] },
    });
    expect(conversation.statusCode).toBe(200);
    const scopeId = conversation.json().id as string;
    const image = await upload(server, alice.cookie, 'sticker.png', 'image/png', png);
    expect(image.statusCode).toBe(200);
    const sourceId = image.json().id as string;
    const saved = await server.app.inject({
      method: 'POST',
      url: '/api/media-library',
      headers: { cookie: alice.cookie },
      payload: { uploadId: sourceId, kind: 'sticker' },
    });
    expect(saved.statusCode).toBe(200);
    const mediaId = saved.json().id as string;
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: `/api/messages/conversation/${scopeId}`,
          headers: { cookie: alice.cookie },
          payload: { body: '', attachmentIds: [sourceId], clientNonce: randomUUID() },
        })
      ).statusCode,
    ).toBe(400);
    const sentIds: string[] = [];
    const attachmentIds: string[] = [];
    for (let index = 0; index < 2; index++) {
      const nonce = randomUUID();
      const payload = { body: '', mediaLibraryIds: [mediaId], clientNonce: nonce };
      const sent = await server.app.inject({
        method: 'POST',
        url: `/api/messages/conversation/${scopeId}`,
        headers: { cookie: alice.cookie },
        payload,
      });
      expect(sent.statusCode).toBe(200);
      expect(sent.json().attachments).toHaveLength(1);
      expect(sent.json().attachments[0].mediaKind).toBe('sticker');
      sentIds.push(sent.json().id);
      attachmentIds.push(sent.json().attachments[0].id);
      const replay = await server.app.inject({
        method: 'POST',
        url: `/api/messages/conversation/${scopeId}`,
        headers: { cookie: alice.cookie },
        payload,
      });
      expect(replay.json().id).toBe(sent.json().id);
      expect(replay.json().attachments).toHaveLength(1);
    }
    expect(new Set(attachmentIds).size).toBe(2);
    for (const id of attachmentIds) {
      const received = await server.app.inject({
        method: 'GET',
        url: `/api/attachments/${id}`,
        headers: { cookie: bob.cookie },
      });
      expect(received.statusCode).toBe(200);
      expect(received.headers['content-type']).toBe('image/png');
    }
    const removed = await server.app.inject({
      method: 'DELETE',
      url: `/api/media-library/${mediaId}`,
      headers: { cookie: alice.cookie },
    });
    expect(removed.json()).toEqual({ ok: true, fileRemoved: false });
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(true);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: '/api/media-library',
          headers: { cookie: alice.cookie },
        })
      ).json(),
    ).toEqual([]);
    for (const id of sentIds) {
      expect(
        (
          await server.app.inject({
            method: 'DELETE',
            url: `/api/messages/${id}`,
            headers: { cookie: alice.cookie },
          })
        ).statusCode,
      ).toBe(200);
    }
    expect(existsSync(join(dataDir, 'uploads', sourceId))).toBe(false);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/attachments/${sourceId}`,
          headers: { cookie: alice.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: `/api/attachments/${attachmentIds[0]}`,
          headers: { cookie: bob.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect((await upload(server, alice.cookie, 'second.png', 'image/png', png)).statusCode).toBe(200);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('saved media and its ownership survive a server restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-media-restart-'));
  let server = await createNexusServer({ dataDir });
  try {
    const alice = await register(server, 'restartalice');
    const bob = await register(server, 'restartbob');
    const image = await upload(server, alice.cookie, 'persistent.gif', 'image/gif', gif);
    const uploadId = image.json().id as string;
    const saved = await server.app.inject({
      method: 'POST',
      url: '/api/media-library',
      headers: { cookie: alice.cookie },
      payload: { uploadId, kind: 'gif' },
    });
    expect(saved.statusCode).toBe(200);
    const savedId = saved.json().id as string;
    await server.stop();
    server = await createNexusServer({ dataDir });
    const list = await server.app.inject({
      method: 'GET',
      url: '/api/media-library',
      headers: { cookie: alice.cookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject([{ id: savedId, kind: 'gif', url: `/api/attachments/${uploadId}` }]);
    expect(
      (
        await server.app.inject({ method: 'GET', url: '/api/media-library', headers: { cookie: bob.cookie } })
      ).json(),
    ).toEqual([]);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
