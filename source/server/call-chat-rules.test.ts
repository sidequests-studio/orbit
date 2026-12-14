// 0.81.1 (security): a voice channel call keeps the server's timeout and rules gate, like messages. A direct (mesh)
// call can't keep someone to listening, so a timed-out member is dropped from it and can't join it again.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

const nextEvent = <T>(socket: Socket, name: string) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} was not delivered`)), 3_000);
    socket.once(name, (value: T) => {
      clearTimeout(timer);
      resolve(value);
    });
  });

test('a timed-out member is dropped from a voice channel’s direct call and can’t rejoin it or write in its chat', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-chat-rules-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { host: 'localhost', cookie }, payload });
  const register = async (username: string) => {
    const response = await call('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'tester-password-1',
    });
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  try {
    const owner = await register('ccr_owner');
    const amy = await register('ccr_amy');
    const serverId = (await call('POST', '/api/servers', owner.cookie, { name: 'Club' })).json().id as string;
    const code = (await call('POST', `/api/servers/${serverId}/invites`, owner.cookie, {})).json()
      .code as string;
    expect((await call('POST', `/api/invites/${code}/join`, amy.cookie, {})).statusCode).toBe(200);
    const voiceId = (
      await call('POST', `/api/servers/${serverId}/channels`, owner.cookie, { name: 'lounge', type: 'voice' })
    ).json().id as string;

    const address = await host.start();
    const connectAs = async (cookie: string) => {
      const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
      });
      return socket;
    };
    const ownerSocket = await connectAs(owner.cookie);
    const amySocket = await connectAs(amy.cookie);
    const join = (socket: Socket) => socket.emitWithAck('call:join', { type: 'channel', id: voiceId });
    expect(await join(ownerSocket)).toMatchObject({ peers: [] });
    expect(await join(amySocket)).toMatchObject({ peers: [ownerSocket.id] });
    const line = (body: string) => call('POST', `/api/call-chat/channel/${voiceId}`, amy.cookie, { body });
    expect((await line('hello')).statusCode).toBe(200);

    const removed = nextEvent<{ type: string; id: string }>(amySocket, 'call:removed');
    const left = nextEvent<{ peerId: string }>(ownerSocket, 'call:peer-left');
    expect(
      (await call('PUT', `/api/servers/${serverId}/timeouts/${amy.id}`, owner.cookie, { minutes: 10 }))
        .statusCode,
    ).toBe(200);
    expect(await removed).toEqual({ type: 'channel', id: voiceId });
    expect(await left).toEqual({ peerId: amySocket.id });
    expect((await line('spam https://evil.example')).statusCode).toBe(403);
    // She can't come back in (and so can't reach the others' connections) while timed out.
    let rejoined = false;
    ownerSocket.on('call:peer-joined', () => (rejoined = true));
    expect(await join(amySocket)).toEqual({ error: expect.stringMatching(/timed out/) });
    expect(rejoined).toBe(false);

    await call('DELETE', `/api/servers/${serverId}/timeouts/${amy.id}`, owner.cookie);
    expect(await join(amySocket)).toMatchObject({ peers: [ownerSocket.id] });
    expect((await line('sorry')).statusCode).toBe(200);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

// 0.81.1 (security): the soundboard follows the same rules as speaking — a broadcast listener plays nothing.
test('a broadcast listener can’t play soundboard sounds into the call until they may speak', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-sounds-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  const call = (url: string, cookie: string, payload?: object) =>
    host.app.inject({ method: 'POST', url, headers: { host: 'localhost', cookie }, payload });
  const register = async (username: string) => {
    const response = await call('/api/auth/register', '', {
      username,
      displayName: username,
      password: 'tester-password-1',
    });
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  try {
    const owner = await register('cbs_owner');
    const amy = await register('cbs_amy');
    const serverId = (await call('/api/servers', owner.cookie, { name: 'Club' })).json().id as string;
    const code = (await call(`/api/servers/${serverId}/invites`, owner.cookie, {})).json().code as string;
    expect((await call(`/api/invites/${code}/join`, amy.cookie, {})).statusCode).toBe(200);
    const channelId = (await call(`/api/servers/${serverId}/broadcasts`, owner.cookie, { name: 'Talk' })).json()
      .channelId as string;
    const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(40)]);
    const soundId = (
      await call('/api/sounds', owner.cookie, { serverId, name: 'Horn', mime: 'audio/wav', data: wav.toString('base64') })
    ).json().id as string;

    const address = await host.start();
    const connectAs = async (cookie: string) => {
      const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
      });
      return socket;
    };
    const ownerSocket = await connectAs(owner.cookie);
    const amySocket = await connectAs(amy.cookie);
    const room = { type: 'channel', id: channelId };
    for (const socket of [ownerSocket, amySocket])
      expect(await socket.emitWithAck('call:join', room)).toHaveProperty('peers');
    let heard = false;
    ownerSocket.on('soundboard:played', () => (heard = true));
    expect(await amySocket.emitWithAck('soundboard:play', { ...room, soundId })).toMatchObject({ ok: false });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(heard).toBe(false);
    // Made a speaker, she can.
    expect(
      (await call(`/api/broadcasts/${channelId}/speakers/${amy.id}`, owner.cookie, { speak: true })).statusCode,
    ).toBe(200);
    const played = nextEvent<{ from: string }>(ownerSocket, 'soundboard:played');
    expect(await amySocket.emitWithAck('soundboard:play', { ...room, soundId })).toEqual({ ok: true });
    expect(await played).toMatchObject({ from: amy.id });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
