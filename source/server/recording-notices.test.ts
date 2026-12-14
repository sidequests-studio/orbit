import { test, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import Fastify from 'fastify';
import { createNexusServer } from './index';
import { registerRecordingNotices } from './recordingNotices';
import { removeTestTempDirectory } from '../tests/safeCleanup';

test('only authorized call participants can announce recordings; stale stops cannot clear another recording', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-recording-notices-'));
  const host = await createNexusServer({ dataDir: directory, port: 0 });
  const sockets: Socket[] = [];
  const send = (method: 'GET' | 'POST', url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, payload, headers: { cookie } });
  const register = async (username: string) => {
    const result = await send('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'recording-password',
    });
    return {
      id: result.json().user.id as string,
      cookie: String(result.headers['set-cookie']).split(';')[0],
    };
  };
  try {
    const [owner, member, stranger] = await Promise.all(
      ['recordowner', 'recordmember', 'recordstranger'].map(register),
    );
    const conversation = await send('POST', '/api/conversations', owner.cookie, { userIds: [member.id] });
    const id = conversation.json().id as string;
    const url = `/api/call-recordings/conversation/${id}`;
    const recordingId = randomUUID();
    expect((await send('GET', url, stranger.cookie)).statusCode).toBe(403);
    expect((await send('POST', url, owner.cookie, { active: true, recordingId })).statusCode).toBe(403);
    const address = await host.start();
    for (const actor of [owner, member]) {
      const socket = io(address, { transports: ['websocket'], extraHeaders: { cookie: actor.cookie } });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      expect(await socket.timeout(3000).emitWithAck('call:join', { type: 'conversation', id })).toMatchObject(
        { peers: expect.any(Array) },
      );
    }
    const changed = new Promise<void>((resolve) => sockets[1].once('call:recording-changed', resolve));
    expect((await send('POST', url, owner.cookie, { active: true, recordingId })).statusCode).toBe(200);
    await changed;
    const page = (await send('GET', url, member.cookie)).json();
    expect(page).toHaveLength(1);
    expect(page[0]).toMatchObject({ userId: owner.id, recordingId });
    expect(page[0].expiresAt - page[0].startedAt).toBe(30000);
    expect(
      (await send('POST', url, owner.cookie, { active: true, recordingId: randomUUID() })).statusCode,
    ).toBe(409);
    expect(
      (await send('POST', url, owner.cookie, { active: false, recordingId: randomUUID() })).statusCode,
    ).toBe(200);
    expect((await send('GET', url, member.cookie)).json()).toHaveLength(1);
    expect((await send('POST', url, member.cookie, { active: false, recordingId })).statusCode).toBe(200);
    expect((await send('GET', url, member.cookie)).json()).toHaveLength(1);
    expect((await send('POST', url, owner.cookie, { active: false, recordingId })).statusCode).toBe(200);
    expect((await send('GET', url, member.cookie)).json()).toHaveLength(0);
  } finally {
    sockets.forEach((socket) => socket.disconnect());
    await host.stop();
    removeTestTempDirectory(directory);
  }
});

test('abandoned notices expire instead of remaining permanently active', async () => {
  const app = Fastify();
  let changes = 0;
  registerRecordingNotices(app, {
    authorize: () => 'owner',
    participant: async () => true,
    changed: () => {
      changes++;
    },
    ttl: 60,
  });
  const id = randomUUID();
  try {
    await app.inject({
      method: 'POST',
      url: `/api/call-recordings/conversation/${id}`,
      payload: { active: true, recordingId: randomUUID() },
    });
    expect((await app.inject(`/api/call-recordings/conversation/${id}`)).json()).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await app.inject(`/api/call-recordings/conversation/${id}`)).json()).toHaveLength(0);
    expect(changes).toBe(2);
  } finally {
    await app.close();
  }
});

test('authorization is rechecked after asynchronous participant confirmation', async () => {
  const app = Fastify();
  let authorized = true;
  let confirm: (value: boolean) => void = () => {};
  let entered: () => void = () => {};
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  registerRecordingNotices(app, {
    authorize: () => {
      if (!authorized) throw Object.assign(new Error('Session revoked'), { statusCode: 401 });
      return 'owner';
    },
    participant: () =>
      new Promise<boolean>((resolve) => {
        confirm = resolve;
        entered();
      }),
    changed: () => {},
  });
  const id = randomUUID();
  try {
    const pending = app
      .inject({
        method: 'POST',
        url: `/api/call-recordings/conversation/${id}`,
        payload: { active: true, recordingId: randomUUID() },
      })
      .then((response) => response);
    await waiting;
    authorized = false;
    confirm(true);
    expect((await pending).statusCode).toBe(401);
    authorized = true;
    expect((await app.inject(`/api/call-recordings/conversation/${id}`)).json()).toHaveLength(0);
  } finally {
    await app.close();
  }
});
