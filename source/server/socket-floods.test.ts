import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

// 0.81.1 (security): typing, presence and whiteboard events had no per-account limit, so one member could
// flood everyone in a chat (or everyone online) and stall the host. Extras are dropped; the socket stays.
test('typing, away and whiteboard floods are capped per account without dropping the socket', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-socket-floods-'));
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
    const directChat = async (cookie: string, otherId: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/conversations',
        headers: { cookie },
        payload: { userIds: [otherId] },
      });
      expect(response.statusCode).toBe(200);
      return response.json().id as string;
    };
    const alice = await register('flooder');
    const carol = await register('drawer');
    const bob = await register('watcher');
    const typingChat = await directChat(alice.cookie, bob.id);
    const boardChat = await directChat(carol.cookie, bob.id);
    const address = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((done, fail) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        socket.once('connect', () => {
          sockets.push(socket);
          done(socket);
        });
        socket.once('connect_error', fail);
      });
    const [aliceSocket, carolSocket, bobSocket] = await Promise.all([
      connectUser(alice.cookie),
      connectUser(carol.cookie),
      connectUser(bob.cookie),
    ]);
    const settle = () => new Promise((done) => setTimeout(done, 750));
    let typing = 0;
    let away = 0;
    let points = 0;
    bobSocket.on('typing', (event: { userId: string }) => event.userId === alice.id && typing++);
    bobSocket.on('presence:away', (event: { userId: string }) => event.userId === alice.id && away++);
    bobSocket.on('board:points', () => points++);
    await new Promise((done) => bobSocket.emit('board:join', { type: 'conversation', id: boardChat }, done));

    // typing:false (or true/false in turn) used to skip the 1.5 s throttle and reached the whole room.
    for (let index = 0; index < 100; index++)
      aliceSocket.emit('typing', { type: 'conversation', id: typingChat, typing: index % 2 === 0 });
    // Flipping away/back used to be announced to everyone who sees you online, every time.
    for (let index = 0; index < 100; index++) aliceSocket.emit('presence:away', { away: index % 2 === 0 });
    // A pen sends about 20 chunks a second; 600 at once is a flood.
    for (let index = 0; index < 600; index++)
      carolSocket.emit('board:points', {
        type: 'conversation',
        id: boardChat,
        stroke: { id: `stroke-${index}`, color: '#112233', size: 3, tool: 'pen', points: [[0.5, 0.5]] },
      });
    await settle();

    expect(typing).toBeGreaterThan(0);
    expect(typing).toBeLessThanOrEqual(30);
    expect(away).toBeGreaterThan(0);
    expect(away).toBeLessThanOrEqual(20);
    // Honest drawing (200 chunks in 10 s) still gets through in full.
    expect(points).toBeGreaterThanOrEqual(200);
    expect(points).toBeLessThanOrEqual(400);
    expect(aliceSocket.connected).toBe(true);
    expect(carolSocket.connected).toBe(true);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    if (resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`))
      rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);
