import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import { randomUUID } from 'node:crypto';

test('a queued send is bound to its author account even when a browser session changes', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-queue-account-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const first = await register('queue_first');
    const second = await register('queue_second');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: first.cookie },
      payload: { userIds: [second.id] },
    });
    const url = `/api/messages/conversation/${created.json().id}`;
    const clientNonce = randomUUID();
    const payload = { body: 'Queued by first account', clientNonce };
    const denied = await server.app.inject({
      method: 'POST',
      url,
      headers: { cookie: second.cookie, 'x-nexus-account': first.id },
      payload,
    });
    expect(denied.statusCode).toBe(401);
    expect(
      server.database.sqlite.prepare('SELECT id FROM messages WHERE client_nonce=?').all(clientNonce),
    ).toHaveLength(0);
    const sent = await server.app.inject({
      method: 'POST',
      url,
      headers: { cookie: first.cookie, 'x-nexus-account': first.id },
      payload,
    });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().author.id).toBe(first.id);
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url,
          headers: { cookie: first.cookie, 'x-nexus-account': first.id },
          payload,
        })
      ).json().id,
    ).toBe(sent.json().id);
    // Uploads must fail before consuming or storing a staged file under another account.
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: '/api/uploads',
          headers: { cookie: second.cookie, 'x-nexus-account': first.id },
        })
      ).statusCode,
    ).toBe(401);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('logging out revokes only that session and disconnects its live socket', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-session-test-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const address = await server.start();
  const sockets: Socket[] = [];
  try {
    const register = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'sessionuser', displayName: 'Session User', password: 'test-password-123' },
    });
    expect(register.statusCode).toBe(200);
    const firstCookie = register.headers['set-cookie']!.toString().split(';')[0];
    const login = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'sessionuser', password: 'test-password-123' },
    });
    const secondCookie = login.headers['set-cookie']!.toString().split(';')[0];
    const open = (cookie: string) =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const [first, second] = await Promise.all([open(firstCookie), open(secondCookie)]);
    const disconnected = new Promise<void>((resolve) => first.once('disconnect', () => resolve()));
    const logout = await server.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: firstCookie },
    });
    expect(logout.statusCode).toBe(200);
    await disconnected;
    expect(first.connected).toBe(false);
    expect(second.connected).toBe(true);
    expect(
      (await server.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie: firstCookie } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await server.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie: secondCookie } }))
        .statusCode,
    ).toBe(200);
    const rejected = connect(address, {
      extraHeaders: { cookie: firstCookie },
      transports: ['websocket'],
      reconnection: false,
    });
    sockets.push(rejected);
    const error = await new Promise<Error>((resolve) => rejected.once('connect_error', resolve));
    expect(error.message).toBe('websocket error');
    expect(rejected.connected).toBe(false);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
