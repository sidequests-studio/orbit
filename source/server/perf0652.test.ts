// 0.65.2: files answer with just the part a player asks for (jumping ahead in a video).
import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createNexusServer } from './index';

test('an attachment answers a byte range with 206, a suffix range, 416 past the end, and the whole file without one', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-range-'));
  const server = await createNexusServer({ dataDir });
  try {
    const registered = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'rangeamy', displayName: 'rangeamy', password: 'test-password-123' },
    });
    const cookie = registered.headers['set-cookie']!.toString().split(';')[0];
    const boundary = `nexus-${randomUUID()}`;
    const body = '0123456789abcdefghij';
    const uploaded = await server.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="range.txt"\r\nContent-Type: text/plain\r\n\r\n${body}\r\n--${boundary}--\r\n`,
    });
    expect(uploaded.statusCode).toBe(200);
    const get = (range?: string) =>
      server.app.inject({
        method: 'GET',
        url: `/api/attachments/${uploaded.json().id}`,
        headers: { cookie, ...(range ? { range } : {}) },
      });

    const part = await get('bytes=5-9');
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('56789');
    expect(part.headers['content-range']).toBe('bytes 5-9/20');
    expect(part.headers['content-length']).toBe('5');

    const open = await get('bytes=15-');
    expect(open.statusCode).toBe(206);
    expect(open.body).toBe('fghij');
    expect((await get('bytes=10-999')).body).toBe('abcdefghij');

    const tail = await get('bytes=-3');
    expect(tail.statusCode).toBe(206);
    expect(tail.body).toBe('hij');
    expect(tail.headers['content-range']).toBe('bytes 17-19/20');

    const past = await get('bytes=20-');
    expect(past.statusCode).toBe(416);
    expect(past.headers['content-range']).toBe('bytes */20');

    for (const whole of [await get(), await get('bytes=0-1,4-5')]) {
      expect(whole.statusCode).toBe(200);
      expect(whole.body).toBe(body);
      expect(whole.headers['accept-ranges']).toBe('bytes');
    }
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
