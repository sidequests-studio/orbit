import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { io, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('day 4: friends, read-receipt privacy, blocks hide you, notes to self', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-day4-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  const request = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    cookie: string,
    payload?: object,
  ) => host.app.inject({ method, url, headers: { cookie }, payload });
  const register = async (username: string) => {
    const response = await request('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  const friends = async (cookie: string) => (await request('GET', '/api/friends', cookie)).json();
  try {
    const ana = await register('d4_ana');
    const ben = await register('d4_ben');
    const cal = await register('d4_cal');

    // Friend requests by username; asking back accepts.
    expect(
      (await request('POST', '/api/friends/requests', ana.cookie, { username: 'nobody' })).statusCode,
    ).toBe(404);
    expect(
      (await request('POST', '/api/friends/requests', ana.cookie, { username: 'D4_ANA' })).statusCode,
    ).toBe(400);
    const sent = await request('POST', '/api/friends/requests', ana.cookie, { username: '@D4_Ben' });
    expect(sent.json()).toEqual({ status: 'sent', userId: ben.id });
    expect(
      (await request('POST', '/api/friends/requests', ana.cookie, { username: 'd4_ben' })).statusCode,
    ).toBe(409);
    expect(await friends(ana.cookie)).toMatchObject({
      friends: [],
      outgoing: [{ userId: ben.id }],
      incoming: [],
    });
    expect(await friends(ben.cookie)).toMatchObject({ friends: [], incoming: [{ userId: ana.id }] });
    expect((await request('POST', `/api/friends/${ana.id}/accept`, ana.cookie)).statusCode).toBe(404);
    expect((await request('POST', `/api/friends/${ana.id}/accept`, ben.cookie)).statusCode).toBe(200);
    expect((await friends(ana.cookie)).friends).toMatchObject([{ userId: ben.id }]);
    await request('POST', '/api/friends/requests', cal.cookie, { username: 'd4_ana' });
    expect(
      (await request('POST', '/api/friends/requests', ana.cookie, { username: 'd4_cal' })).json().status,
    ).toBe('accepted');
    expect((await friends(ana.cookie)).friends).toHaveLength(2);
    expect((await request('DELETE', `/api/friends/${cal.id}`, ana.cookie)).statusCode).toBe(200);
    expect((await friends(cal.cookie)).friends).toEqual([]);

    // Read receipts: off for everyone, or hidden from one person.
    const dm = (await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id] })).json();
    const sendFrom = async (cookie: string, conversationId: string, body: string) =>
      request('POST', `/api/messages/conversation/${conversationId}`, cookie, {
        body,
        mentionRefs: [],
        clientNonce: crypto.randomUUID(),
      });
    const message = (await sendFrom(ana.cookie, dm.id, 'did you read this?')).json();
    await request('POST', `/api/reads/conversation/${dm.id}`, ben.cookie, { messageIds: [message.id] });
    const deliveryFor = async () =>
      (await request('GET', `/api/messages/conversation/${dm.id}`, ana.cookie))
        .json()
        .messages.find((entry: { id: string }) => entry.id === message.id).delivery;
    expect((await deliveryFor()).state).toBe('read');
    await request('PATCH', '/api/settings', ben.cookie, { readReceipts: false });
    expect(await deliveryFor()).toMatchObject({ state: 'delivered', readCount: 0 });
    expect((await request('GET', '/api/bootstrap', ben.cookie)).json().settings).toMatchObject({
      readReceipts: false,
      receiptsHiddenFrom: [],
    });
    await request('PATCH', '/api/settings', ben.cookie, { readReceipts: true });
    expect((await deliveryFor()).state).toBe('read');
    const hidden = await request('PUT', `/api/privacy/read-receipts/${ana.id}`, ben.cookie, { hidden: true });
    expect(hidden.json()).toEqual({ receiptsHiddenFrom: [ana.id] });
    expect((await deliveryFor()).state).toBe('delivered');
    await request('PUT', `/api/privacy/read-receipts/${ana.id}`, ben.cookie, { hidden: false });
    expect((await deliveryFor()).state).toBe('read');

    // Notes to self: one conversation with only you, created once.
    const notes = (await request('POST', '/api/conversations/self', ana.cookie)).json();
    expect((await request('POST', '/api/conversations/self', ana.cookie)).json().id).toBe(notes.id);
    expect((await sendFrom(ana.cookie, notes.id, 'remember the milk')).statusCode).toBe(200);
    const anaBootstrap = (await request('GET', '/api/bootstrap', ana.cookie)).json();
    expect(anaBootstrap.conversations.find((entry: { id: string }) => entry.id === notes.id)).toMatchObject({
      kind: 'dm',
      members: [{ id: ana.id }],
    });
    expect(anaBootstrap.social).toEqual({ friends: true, notesToSelf: true });

    // Status and activity hidden from people you blocked; their messages just fail.
    await request('PATCH', '/api/me', ana.cookie, { activityText: 'Playing chess' });
    const url = await host.start();
    const benSocket = io(url, { transports: ['websocket'], extraHeaders: { cookie: ben.cookie } });
    sockets.push(benSocket);
    await new Promise<void>((resolve, reject) => {
      benSocket.once('connect', resolve);
      benSocket.once('connect_error', reject);
    });
    const anaSocket = io(url, { transports: ['websocket'], extraHeaders: { cookie: ana.cookie } });
    sockets.push(anaSocket);
    const anaOnline = new Promise<{ userId: string; online: boolean }>((resolve) =>
      benSocket.on('presence:changed', (event) => event.userId === ana.id && event.online && resolve(event)),
    );
    await new Promise<void>((resolve, reject) => {
      anaSocket.once('connect', resolve);
      anaSocket.once('connect_error', reject);
    });
    await anaOnline;
    const anaOffline = new Promise<{ online: boolean }>((resolve) =>
      benSocket.on('presence:changed', (event) => event.userId === ana.id && !event.online && resolve(event)),
    );
    expect((await request('POST', `/api/blocks/${ben.id}`, ana.cookie)).statusCode).toBe(200);
    expect((await anaOffline).online).toBe(false);
    expect((await friends(ben.cookie)).friends).toEqual([]);
    const seen = (await request('GET', '/api/bootstrap', ben.cookie))
      .json()
      .users.find((entry: { id: string }) => entry.id === ana.id);
    expect(seen).toMatchObject({ status: 'invisible', activityText: '' });
    const ownView = (await request('GET', '/api/bootstrap', ana.cookie))
      .json()
      .users.find((entry: { id: string }) => entry.id === ana.id);
    expect(ownView.activityText).toBe('Playing chess');
    const failed = await sendFrom(ben.cookie, dm.id, 'hello?');
    expect(failed.statusCode).toBe(403);
    expect(failed.json().error).toBe('Message failed to send.');
    expect((await sendFrom(ana.cookie, dm.id, 'hi')).json().error).toBe(
      'You blocked this person. Unblock them to send messages.',
    );
    expect(
      (await request('POST', '/api/friends/requests', ben.cookie, { username: 'd4_ana' })).json().error,
    ).toBe("Couldn't send a friend request to that person.");
    expect(
      (await request('POST', '/api/conversations', ben.cookie, { userIds: [ana.id] })).json().error,
    ).toBe("Couldn't start a conversation with that person.");
    expect(
      (await request('POST', '/api/conversations', ana.cookie, { userIds: [ben.id] })).json().error,
    ).toBe('You blocked this person. Unblock them to message them.');
    const anaBack = new Promise<{ online: boolean }>((resolve) =>
      benSocket.on('presence:changed', (event) => event.userId === ana.id && event.online && resolve(event)),
    );
    await request('DELETE', `/api/blocks/${ben.id}`, ana.cookie);
    expect((await anaBack).online).toBe(true);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 60_000);
