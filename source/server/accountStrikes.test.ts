// 0.81.1 (security): sign-in tries are counted per account from every address together.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { accountStrikes, SIGN_IN_TRIES, SIGN_IN_WINDOW_MS, TRUSTED_DEVICES } from './accountStrikes';
import { createNexusServer } from './index';

const PASSWORD = 'tester-password-1';

async function withServer(run: (send: Send) => Promise<void>) {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-sign-in-strikes-'));
  const host = await createNexusServer({ dataDir, registrationMode: 'open' });
  try {
    await run((url, payload, ip, device) =>
      host.app.inject({
        method: 'POST',
        url,
        payload,
        remoteAddress: ip,
        ...(device ? { headers: { 'x-orbit-device': device } } : {}),
      }),
    );
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
}
type Send = (
  url: string,
  payload: object,
  ip: string,
  device?: string,
) => Promise<{ statusCode: number; headers: Record<string, unknown> }>;
const register = async (send: Send, username: string) =>
  expect(
    (await send('/api/auth/register', { username, displayName: username, password: PASSWORD }, '10.0.0.1'))
      .statusCode,
  ).toBe(200);

test('a key is stopped after its wrong tries, until the window passes or a right try clears it', () => {
  const strikes = accountStrikes(3, 1000);
  for (let i = 0; i < 3; i++) {
    expect(strikes.waitFor('amy', 100)).toBe(0);
    strikes.fail('amy', 100);
  }
  expect(strikes.waitFor('amy', 100)).toBe(1000);
  expect(strikes.waitFor('ben', 100)).toBe(0);
  expect(strikes.waitFor('amy', 1100)).toBe(0);
  strikes.fail('amy', 1200);
  strikes.clear('amy');
  expect(strikes.waitFor('amy', 1200)).toBe(0);
});

test('a device is trusted only for the account it signed in to, and each account keeps its latest devices', () => {
  const strikes = accountStrikes();
  strikes.trust('amy-id', 'device-a');
  strikes.trust('amy-id', undefined);
  expect(strikes.trusted('amy-id', 'device-a')).toBe(true);
  expect(strikes.trusted('amy-id', undefined)).toBe(false);
  expect(strikes.trusted('ben-id', 'device-a')).toBe(false);
  for (let i = 0; i < TRUSTED_DEVICES; i++) strikes.trust('amy-id', `device-${i}`);
  expect(strikes.trusted('amy-id', 'device-a')).toBe(false);
  expect(strikes.trusted('amy-id', 'device-0')).toBe(true);
  expect(strikes.trusted('amy-id', `device-${TRUSTED_DEVICES - 1}`)).toBe(true);
});

test('the sign-in route refuses an account after its wrong tries, even with the right password', () =>
  withServer(async (send) => {
    for (const username of ['target', 'bystander']) await register(send, username);
    // Each wrong try from a different address: the per-address limit never sees more than one.
    for (let i = 0; i < SIGN_IN_TRIES; i++)
      expect(
        (await send('/api/auth/login', { username: 'Target', password: `wrong-${i}` }, `10.1.0.${i + 1}`))
          .statusCode,
      ).toBe(401);
    const locked = await send('/api/auth/login', { username: 'target', password: PASSWORD }, '10.2.0.1');
    expect(locked.statusCode).toBe(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(locked.headers['retry-after'])).toBeLessThanOrEqual(SIGN_IN_WINDOW_MS / 1000);
    expect(
      (await send('/api/auth/login', { username: 'bystander', password: PASSWORD }, '10.2.0.2')).statusCode,
    ).toBe(200);
  }));

test('wrong tries sent all at once are counted before any password check ends', () =>
  withServer(async (send) => {
    await register(send, 'target');
    const replies = await Promise.all(
      Array.from({ length: SIGN_IN_TRIES + 2 }, (_, i) =>
        send('/api/auth/login', { username: 'target', password: `wrong-${i}` }, `10.1.0.${i + 1}`),
      ),
    );
    const codes = replies.map((reply) => reply.statusCode);
    expect(codes.filter((code) => code === 401)).toHaveLength(SIGN_IN_TRIES);
    expect(codes.filter((code) => code === 429)).toHaveLength(2);
    expect(
      (await send('/api/auth/login', { username: 'target', password: PASSWORD }, '10.2.0.1')).statusCode,
    ).toBe(429);
  }));

test('a device that signed in to the account before still gets in while strangers keep it locked', () =>
  withServer(async (send) => {
    const known = 'owner-device-0123456789';
    const stranger = 'stranger-device-0123456789';
    for (const username of ['target', 'bystander']) await register(send, username);
    expect(
      (await send('/api/auth/login', { username: 'target', password: PASSWORD }, '10.3.0.1', known))
        .statusCode,
    ).toBe(200);
    // A device that only signed in to another account isn't trusted for this one.
    expect(
      (await send('/api/auth/login', { username: 'bystander', password: PASSWORD }, '10.4.0.1', stranger))
        .statusCode,
    ).toBe(200);
    for (let i = 0; i < SIGN_IN_TRIES; i++)
      expect(
        (
          await send(
            '/api/auth/login',
            { username: 'target', password: `wrong-${i}` },
            `10.1.0.${i + 1}`,
            stranger,
          )
        ).statusCode,
      ).toBe(401);
    const right = { username: 'target', password: PASSWORD };
    expect((await send('/api/auth/login', right, '10.2.0.1', stranger)).statusCode).toBe(429);
    expect((await send('/api/auth/login', right, '10.2.0.2')).statusCode).toBe(429);
    // The known device still needs the password, and its sign-in doesn't lift the lock for everyone else.
    expect(
      (await send('/api/auth/login', { username: 'target', password: 'wrong' }, '10.3.0.2', known))
        .statusCode,
    ).toBe(401);
    expect((await send('/api/auth/login', right, '10.3.0.3', known)).statusCode).toBe(200);
    expect((await send('/api/auth/login', right, '10.2.0.3')).statusCode).toBe(429);
  }));
