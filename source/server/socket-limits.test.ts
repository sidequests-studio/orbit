import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

// 0.81.1 (security): engine.io answers /socket.io/ before Fastify, so its rate limit never saw new connections, and
// nothing counted an account's live ones: one member could open thousands (each joining all its rooms) and run the
// host out of memory and file handles for everyone.
test('live connections and new connections a minute are capped per account', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-socket-limits-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  try {
    const register = async (username: string) => {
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
    };
    const flooder = await register('many_tabs');
    const other = await register('one_tab');
    const address = await server.start();
    const live = (userId: string) => server.io.sockets.adapter.rooms.get(`user:${userId}`)?.size ?? 0;
    /** One connection, never retried: the socket when the host took it, else null. */
    const open = (cookie: string) =>
      new Promise<Socket | null>((done) => {
        const socket = connect(address, {
          extraHeaders: { cookie },
          transports: ['websocket'],
          reconnection: false,
          forceNew: true,
        });
        sockets.push(socket);
        socket.once('connect', () => done(socket));
        socket.once('connect_error', () => done(null));
        socket.once('disconnect', () => done(null));
      });

    // Several devices and tabs fit; the 21st connection is refused (it used to be taken, and the next thousand too).
    const tabs: Socket[] = [];
    for (let index = 0; index < 20; index++) {
      const socket = await open(flooder.cookie);
      expect(socket, `connection ${index + 1}`).not.toBeNull();
      tabs.push(socket!);
    }
    expect(live(flooder.id)).toBe(20);
    expect(await open(flooder.cookie)).toBeNull();
    expect(live(flooder.id)).toBe(20);
    // Other accounts aren't held up, and a closed tab frees its place.
    const otherSocket = await open(other.cookie);
    expect(otherSocket).not.toBeNull();
    tabs.shift()!.disconnect();
    await vi.waitFor(() => expect(live(flooder.id)).toBe(19));
    expect(await open(flooder.cookie)).not.toBeNull();

    // Connections that arrive together all pass the count at the handshake; past the cap they're closed before
    // joining any room.
    for (const socket of tabs.splice(0, 3)) socket.disconnect();
    await vi.waitFor(() => expect(live(flooder.id)).toBe(17));
    await Promise.all(Array.from({ length: 10 }, () => open(flooder.cookie)));
    await new Promise((done) => setTimeout(done, 200));
    expect(live(flooder.id)).toBe(20);

    // New connections a minute are limited too (open, close, open again...): 60 are taken, the 61st isn't.
    otherSocket!.disconnect();
    await vi.waitFor(() => expect(live(other.id)).toBe(0));
    let accepted = 1;
    while (accepted <= 60) {
      const socket = await open(other.cookie);
      if (!socket) break;
      accepted++;
      socket.disconnect();
      await vi.waitFor(() => expect(live(other.id)).toBe(0));
    }
    expect(accepted).toBe(60);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 30_000);
