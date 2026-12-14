import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';

test('orphan maintenance previews by default and preserves attached/profile files', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-orphan-maintenance-'));
  const server = await createNexusServer({ dataDir });
  const script = join(process.cwd(), 'scripts', 'prune-orphan-uploads.mjs');
  const old = Date.now() - 100 * 86_400_000;
  try {
    const account = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'pruneowner', displayName: 'Owner', password: 'test-password-123' },
    });
    const cookie = account.headers['set-cookie']!.toString().split(';')[0];
    const upload = async (name: string, mime: string, contents = Buffer.from('content')) => {
      const boundary = `nexus-${randomUUID()}`;
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/uploads',
        headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${mime}\r\n\r\n`,
          ),
          contents,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
      });
      expect(response.statusCode).toBe(200);
      const id = response.json().id as string;
      server.database.sqlite.prepare('UPDATE attachments SET created_at=? WHERE id=?').run(old, id);
      return id;
    };
    const orphanId = await upload('orphan.txt', 'text/plain');
    const attachedId = await upload('attached.txt', 'text/plain');
    const profileId = await upload('profile.png', 'image/png');
    const savedId = await upload(
      'saved.gif',
      'image/gif',
      Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64'),
    );
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: '/api/media-library',
          headers: { cookie },
          payload: { uploadId: savedId, kind: 'gif' },
        })
      ).statusCode,
    ).toBe(200);
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/servers',
      headers: { cookie },
      payload: { name: 'Archive' },
    });
    const sent = await server.app.inject({
      method: 'POST',
      url: `/api/messages/channel/${created.json().channelId}`,
      headers: { cookie },
      payload: { body: 'kept', attachmentIds: [attachedId], clientNonce: randomUUID() },
    });
    expect(sent.statusCode).toBe(200);
    expect(
      (
        await server.app.inject({
          method: 'PATCH',
          url: '/api/me',
          headers: { cookie },
          payload: { avatarId: profileId },
        })
      ).statusCode,
    ).toBe(200);
    const looseId = randomUUID();
    const loosePath = join(dataDir, 'uploads', looseId);
    writeFileSync(loosePath, 'loose');
    utimesSync(loosePath, new Date(old), new Date(old));
    await server.stop();

    const preview = execFileSync(process.execPath, [script, dataDir], { encoding: 'utf8' });
    expect(JSON.parse(preview.split(/\r?\n/)[0])).toMatchObject({
      mode: 'dry-run',
      unattachedRecords: 1,
      untrackedFiles: 1,
    });
    expect(existsSync(join(dataDir, 'uploads', orphanId))).toBe(true);
    const applied = execFileSync(process.execPath, [script, dataDir, '--apply'], { encoding: 'utf8' });
    expect(JSON.parse(applied.split(/\r?\n/)[1])).toEqual({ removed: 2, errors: [] });
    expect(existsSync(join(dataDir, 'uploads', orphanId))).toBe(false);
    expect(existsSync(loosePath)).toBe(false);
    expect(existsSync(join(dataDir, 'uploads', attachedId))).toBe(true);
    expect(existsSync(join(dataDir, 'uploads', profileId))).toBe(true);
    expect(existsSync(join(dataDir, 'uploads', savedId))).toBe(true);
  } finally {
    try {
      await server.stop();
    } catch {
      // The setup above closes the server before running the maintenance CLI.
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
});
