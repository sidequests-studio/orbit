// 0.81.1 (security): transport hardening headers on every reply; HSTS only where the request came over HTTPS.
import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';

test('replies say nosniff and keep the camera to Orbit; public HTTPS replies say HSTS, local HTTP ones do not', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-headers-'));
  const host = await createNexusServer({ dataDir, publicOrigin: 'https://chat.example.com' });
  const get = (url: string, hostHeader: string) =>
    host.app.inject({ method: 'GET', url, headers: { host: hostHeader } });
  try {
    for (const url of ['/api/health', '/']) {
      const reply = await get(url, 'chat.example.com');
      expect(reply.headers['strict-transport-security']).toBe('max-age=31536000');
      expect(reply.headers['x-content-type-options']).toBe('nosniff');
      expect(reply.headers['permissions-policy']).toBe(
        'camera=(self), microphone=(self), display-capture=(self), geolocation=()',
      );
    }
    const local = await get('/api/health', 'localhost');
    expect(local.statusCode).toBe(200);
    expect(local.headers['strict-transport-security']).toBeUndefined();
    expect(local.headers['x-content-type-options']).toBe('nosniff');
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

// 0.81.1 (security): Socket.IO answers /socket.io/ itself, before Fastify's hooks; its replies get the same headers.
test('Socket.IO transport replies say nosniff and may not be framed', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-socket-headers-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  try {
    const registered = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: 'localhost' },
      payload: { username: 'sockethead', displayName: 'sockethead', password: 'tester-password-1' },
    });
    const cookie = String(registered.headers['set-cookie']).split(';')[0];
    const address = await host.start();
    const reply = await fetch(`${address}/socket.io/?EIO=4&transport=polling`, { headers: { cookie } });
    expect(reply.status).toBe(200);
    expect(reply.headers.get('x-content-type-options')).toBe('nosniff');
    expect(reply.headers.get('x-frame-options')).toBe('DENY');
    expect(reply.headers.get('referrer-policy')).toBe('no-referrer');
    expect(reply.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
