import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

const gif = Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64');

for (const mode of ['upload', 'saved-media'] as const) {
  test(`${mode} deletion retries failed unlink without releasing quota early`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), `nexus-${mode}-gc-retry-`));
    const bytes = mode === 'upload' ? Buffer.from('12345678') : gif;
    const options = { dataDir, uploadQuotas: { accountBytes: bytes.length, hostBytes: bytes.length } };
    let server = await createNexusServer(options);
    let active = true;
    const upload = async (cookie: string) => {
      const boundary = `nexus-${randomUUID()}`;
      const mime = mode === 'upload' ? 'text/plain' : 'image/gif';
      return server.app.inject({
        method: 'POST',
        url: '/api/uploads',
        headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="image.gif"\r\nContent-Type: ${mime}\r\n\r\n`,
          ),
          bytes,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
      });
    };
    try {
      const registered = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          username: `gcretry${mode.replace('-', '')}`,
          displayName: mode,
          password: 'test-password-123',
        },
      });
      expect(registered.statusCode).toBe(200);
      const userId = registered.json().user.id as string;
      const cookie = registered.headers['set-cookie']!.toString().split(';')[0];
      const uploaded = await upload(cookie);
      expect(uploaded.statusCode).toBe(200);
      const sourceId = uploaded.json().id as string;
      let savedId: string | null = null;
      if (mode === 'saved-media') {
        const saved = await server.app.inject({
          method: 'POST',
          url: '/api/media-library',
          headers: { cookie },
          payload: { uploadId: sourceId, kind: 'gif' },
        });
        expect(saved.statusCode).toBe(200);
        savedId = saved.json().id as string;
      }

      // Replacing the file path with a directory makes unlink fail reliably.
      const filePath = join(dataDir, 'uploads', sourceId);
      const backupPath = join(dataDir, 'uploads', `${sourceId}.backup`);
      renameSync(filePath, backupPath);
      mkdirSync(filePath);
      const removed = await server.app.inject({
        method: 'DELETE',
        url: mode === 'upload' ? `/api/uploads/${sourceId}` : `/api/media-library/${savedId}`,
        headers: { cookie },
      });
      expect(removed.statusCode).toBe(200);
      expect(removed.json()).toEqual({ ok: true, fileRemoved: false });
      expect(
        server.database.sqlite
          .prepare('SELECT owner_id,size FROM attachment_gc_queue WHERE source_id=?')
          .get(sourceId),
      ).toMatchObject({ owner_id: userId, size: bytes.length });
      expect((await upload(cookie)).statusCode).toBe(413);

      rmdirSync(filePath);
      renameSync(backupPath, filePath);
      await server.stop();
      active = false;
      server = await createNexusServer(options);
      active = true;
      expect(existsSync(filePath)).toBe(false);
      expect(
        server.database.sqlite.prepare('SELECT 1 FROM attachment_gc_queue WHERE source_id=?').get(sourceId),
      ).toBeUndefined();
      expect((await upload(cookie)).statusCode).toBe(200);
    } finally {
      if (active) await server.stop();
      removeTestTempDirectory(dataDir);
    }
  });
}
