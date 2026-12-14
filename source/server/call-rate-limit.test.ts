import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('call signaling has a shared per-account limit across sockets', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-rate-'));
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
    const alice = await register('signaler');
    const bob = await register('recipient');
    const conversation = await server.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: alice.cookie },
      payload: { userIds: [bob.id] },
    });
    expect(conversation.statusCode).toBe(200);
    const id = conversation.json().id as string;
    const address = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolve, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        socket.once('connect', () => {
          sockets.push(socket);
          resolve(socket);
        });
        socket.once('connect_error', reject);
      });
    const [aliceFirst, aliceSecond, bobSocket] = await Promise.all([
      connectUser(alice.cookie),
      connectUser(alice.cookie),
      connectUser(bob.cookie),
    ]);
    const joinCall = (socket: Socket) =>
      new Promise<{ peers?: string[]; error?: string }>((resolve) =>
        socket.emit('call:join', { type: 'conversation', id }, resolve),
      );
    // 0.81.1 (security): an account has one seat in a direct call, so only her first socket joins; the second still
    // spends the same signaling budget.
    expect((await joinCall(aliceFirst)).error).toBeUndefined();
    expect((await joinCall(bobSocket)).error).toBeUndefined();
    let received = 0;
    const firstBatch = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Normal signaling batch was not relayed')), 3000);
      bobSocket.on('call:signal', () => {
        received++;
        if (received === 120) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    for (let index = 0; index < 120; index++)
      aliceFirst.emit('call:signal', {
        type: 'conversation',
        id,
        target: bobSocket.id,
        signal: { candidate: `candidate-${index}`, nonce: randomUUID() },
      });
    await firstBatch;
    expect(aliceFirst.connected).toBe(true);
    const limited = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Shared call limit did not disconnect sender')), 3000);
      aliceSecond.once('disconnect', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    for (let index = 0; index < 9; index++)
      aliceSecond.emit('call:signal', {
        type: 'conversation',
        id,
        target: bobSocket.id,
        signal: { candidate: `extra-${index}` },
      });
    await limited;
    expect(received).toBeLessThanOrEqual(128);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    if (resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`))
      rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);
