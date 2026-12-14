import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

const gif = Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64');

// 0.55: what the viewer's PC may keep. Files and avatars: forever, only that PC ("private" — they need a login).
// Link-preview pictures: a day. Built interface files: forever. Everything else, and every refusal: never.
test('0.55: cache rules for files, preview pictures, interface files and the API', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-cache-'));
  const staticDir = mkdtempSync(join(tmpdir(), 'nexus-cache-static-'));
  mkdirSync(join(staticDir, 'assets'));
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>Orbit</title>');
  writeFileSync(join(staticDir, 'sw.js'), 'self.addEventListener("fetch", () => {});');
  writeFileSync(join(staticDir, 'assets', 'index-AbC123.js'), 'console.log(1);');
  const site = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'image/gif' });
    response.end(gif);
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const pictureUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/cat.gif`;
  const host = await createNexusServer({ dataDir, port: 0, staticDir, linkPreviewAllowPrivate: true });
  const register = async (username: string) => {
    const response = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username, displayName: username, password: 'test-password-123' },
    });
    return response.headers['set-cookie']!.toString().split(';')[0];
  };
  const get = (url: string, cookie = '') => host.app.inject({ method: 'GET', url, headers: { cookie } });
  try {
    const ana = await register('cache_ana');
    const ben = await register('cache_ben');
    const boundary = `nexus-${randomUUID()}`;
    const uploaded = await host.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: ana, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="dot.gif"\r\nContent-Type: image/gif\r\n\r\n`,
        ),
        gif,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(uploaded.statusCode).toBe(200);
    const fileUrl = `/api/attachments/${uploaded.json().id}`;

    const file = await get(fileUrl, ana);
    expect(file.statusCode).toBe(200);
    expect(file.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    // Someone who may not see it: refused, and the refusal is never stored.
    const refused = await get(fileUrl, ben);
    expect(refused.statusCode).toBe(403);
    expect(refused.headers['cache-control']).toBe('no-store');
    expect((await get(fileUrl)).headers['cache-control']).toBe('no-store');

    expect((await get('/api/bootstrap', ana)).headers['cache-control']).toBe('no-store');

    const preview = await get(`/api/link-preview?url=${encodeURIComponent(pictureUrl)}`, ana);
    expect(preview.headers['cache-control']).toBe('no-store');
    const picture = await get(preview.json().image, ana);
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['cache-control']).toBe('private, max-age=86400');

    expect((await get('/assets/index-AbC123.js')).headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    expect((await get('/')).headers['cache-control']).toBe('no-cache');
    expect((await get('/sw.js')).headers['cache-control']).toBe('no-cache');
  } finally {
    await host.stop();
    site.close();
    removeTestTempDirectory(dataDir);
    removeTestTempDirectory(staticDir);
  }
}, 60_000);
