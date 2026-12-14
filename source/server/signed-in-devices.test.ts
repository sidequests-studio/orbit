// Day 2 #7: Settings → Signed-in devices — the list, signing one device out, and everywhere else.
import { test, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deviceLabel } from './auth';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';

const WINDOWS_APP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) nexus-local/0.63.3 Chrome/152.0.0.0 Electron/44.0.0 Safari/537.36';
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36';
const MAC_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';

test('device names come from the browser, and only its name is kept', () => {
  expect(deviceLabel(WINDOWS_APP)).toBe('Orbit app on Windows');
  expect(deviceLabel(ANDROID_CHROME)).toBe('Chrome on Android');
  expect(deviceLabel(MAC_SAFARI)).toBe('Safari on Mac');
  expect(
    deviceLabel(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36 Edg/152.0.0.0',
    ),
  ).toBe('Edge on Windows');
  expect(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe(
    'Firefox on Linux',
  );
  expect(deviceLabel(undefined)).toBe('A browser');
});

test('people see their signed-in devices and sign one or all the others out', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-devices-'));
  const host = await createNexusServer({ dataDir });
  const send = (method: 'GET' | 'POST' | 'DELETE', url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, payload, headers: { cookie } });
  const signIn = async (userAgent: string) => {
    const reply = await host.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'deviceowner', password: 'device-password-1' },
      headers: { 'user-agent': userAgent },
    });
    expect(reply.statusCode).toBe(200);
    return String(reply.headers['set-cookie']).split(';')[0];
  };
  try {
    const registered = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'deviceowner', displayName: 'Device Owner', password: 'device-password-1' },
      headers: { 'user-agent': WINDOWS_APP },
    });
    const pc = String(registered.headers['set-cookie']).split(';')[0];
    const phone = await signIn(ANDROID_CHROME);
    const mac = await signIn(MAC_SAFARI);
    const stranger = String(
      (
        await host.app.inject({
          method: 'POST',
          url: '/api/auth/register',
          payload: { username: 'devicestranger', displayName: 'Stranger', password: 'device-password-2' },
        })
      ).headers['set-cookie'],
    ).split(';')[0];

    const list = (await send('GET', '/api/account/sessions', pc)).json() as {
      sessions: { id: string; device: string; current: boolean; lastSeenAt: number | null }[];
    };
    expect(list.sessions.map((session) => session.device).sort()).toEqual([
      'Chrome on Android',
      'Orbit app on Windows',
      'Safari on Mac',
    ]);
    expect(list.sessions.filter((session) => session.current).map((session) => session.device)).toEqual([
      'Orbit app on Windows',
    ]);
    // Never the token hash: an id of its own (32 hex characters).
    for (const session of list.sessions) expect(session.id).toMatch(/^[a-f0-9]{32}$/);
    expect(list.sessions.find((session) => session.current)?.lastSeenAt).toBeTypeOf('number');

    const phoneId = list.sessions.find((session) => session.device === 'Chrome on Android')!.id;
    // Someone else can't sign your devices out.
    expect((await send('DELETE', `/api/account/sessions/${phoneId}`, stranger)).statusCode).toBe(404);
    expect((await send('GET', '/api/bootstrap', phone)).statusCode).toBe(200);

    expect((await send('DELETE', `/api/account/sessions/${phoneId}`, pc)).statusCode).toBe(200);
    expect((await send('GET', '/api/bootstrap', phone)).statusCode).toBe(401);
    expect((await send('GET', '/api/bootstrap', mac)).statusCode).toBe(200);
    expect((await send('DELETE', `/api/account/sessions/${phoneId}`, pc)).statusCode).toBe(404);

    await signIn(ANDROID_CHROME);
    const everywhere = await send('POST', '/api/account/sessions/sign-out-others', pc, {});
    expect(everywhere.json()).toEqual({ ok: true, signedOut: 2 });
    expect((await send('GET', '/api/bootstrap', mac)).statusCode).toBe(401);
    expect((await send('GET', '/api/bootstrap', pc)).statusCode).toBe(200);
    expect((await send('GET', '/api/bootstrap', stranger)).statusCode).toBe(200);
    const left = (await send('GET', '/api/account/sessions', pc)).json() as {
      sessions: { current: boolean }[];
    };
    expect(left.sessions).toEqual([expect.objectContaining({ current: true })]);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
