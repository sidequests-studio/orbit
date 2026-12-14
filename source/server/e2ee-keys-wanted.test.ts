// 0.80 (found by the Mac tour): someone who joins a server after its channel's first message asks for the key, and the
// members holding it are told at once — before, their apps passed it on only at their next message.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import {
  generateAccountKeys,
  lockBackup,
  newChatKey,
  newRecoveryKey,
  publicAccountKeys,
  wrapChatKey,
  chatKeyCommit,
} from '../shared/e2ee';

const livekit = {
  httpUrl: 'http://127.0.0.1:7880',
  wsUrl: 'ws://127.0.0.1:7880',
  apiKey: 'devkey',
  apiSecret: 'devsecret-devsecret-devsecret-123',
};

test('0.80: a new member asks for a channel key; the members who hold it hear, nobody else', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-keys-wanted-'));
  const host = await createNexusServer({ dataDir, port: 0, livekit });
  const sockets: Socket[] = [];
  const request = (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { host: 'localhost', cookie }, payload });
  const register = async (username: string) => {
    const response = await request('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    const id = response.json().user.id as string;
    const keys = await generateAccountKeys();
    const cookie = response.headers['set-cookie']!.toString().split(';')[0];
    await request('PUT', '/api/e2ee/me', cookie, {
      keys: await publicAccountKeys(id, keys),
      backup: await lockBackup(id, await newRecoveryKey(), keys),
    });
    return { id, cookie, keys };
  };
  try {
    const amy = await register('kw_amy');
    const bo = await register('kw_bo');
    const out = await register('kw_out');
    const serverId = (await request('POST', '/api/servers', amy.cookie, { name: 'Sealed' })).json()
      .id as string;
    const channelId = (
      await request('POST', `/api/servers/${serverId}/channels`, amy.cookie, { name: 'plans', type: 'text' })
    ).json().id as string;
    // The channel's first key, before Bo joins: only Amy holds it.
    const chatKey = newChatKey();
    const wrapped = await wrapChatKey(
      chatKey,
      { chatId: channelId, epoch: 1 },
      { userId: amy.id, dh: (await publicAccountKeys(amy.id, amy.keys)).dh },
      { userId: amy.id, keys: amy.keys },
    );
    const epoch = await request('POST', `/api/e2ee/chats/${channelId}/epochs`, amy.cookie, {
      epoch: 1,
      keys: { [amy.id]: wrapped },
      commit: await chatKeyCommit(chatKey, channelId, 1),
    });
    expect(epoch.statusCode, epoch.body).toBe(200);
    const code = (await request('POST', `/api/servers/${serverId}/invites`, amy.cookie, {})).json().code;
    expect((await request('POST', `/api/invites/${code}/join`, bo.cookie)).statusCode).toBe(200);

    const address = await host.start();
    const listen = (cookie: string) =>
      new Promise<{ socket: Socket; heard: string[] }>((done, fail) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        const heard: string[] = [];
        socket.on('e2ee:keys-wanted', ({ chatId }: { chatId: string }) => heard.push(chatId));
        socket.once('connect', () => done({ socket, heard }));
        socket.once('connect_error', fail);
      });
    const [amySide, boSide] = await Promise.all([listen(amy.cookie), listen(bo.cookie)]);

    const asked = await request('POST', `/api/e2ee/chats/${channelId}/wanted`, bo.cookie, {});
    expect(asked.statusCode, asked.body).toBe(200);
    await expect.poll(() => amySide.heard).toEqual([channelId]);
    // Not someone outside the channel, and the asker isn't told its own question.
    expect((await request('POST', `/api/e2ee/chats/${channelId}/wanted`, out.cookie, {})).statusCode).toBe(
      404,
    );
    await new Promise((done) => setTimeout(done, 200));
    expect(amySide.heard).toEqual([channelId]);
    expect(boSide.heard).toEqual([]);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
