import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';

test('group changes commit together and notify every member after commit', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-conversation-storage-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  const register = async (username: string) => {
    const response = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        username,
        displayName: username,
        password: 'conversation-testing-password',
      },
    });
    expect(response.statusCode).toBe(200);
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  try {
    const [owner, peer, third, outsider] = await Promise.all(
      ['groupowner', 'grouppeer', 'groupthird', 'groupoutsider'].map(register),
    );
    const created = await host.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: owner.cookie },
      payload: { name: 'Original group', userIds: [peer.id, third.id] },
    });
    expect(created.statusCode).toBe(200);
    const id = created.json().id as string;
    const address = await host.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolveSocket, reject) => {
        const socket = connect(address, { transports: ['websocket'], extraHeaders: { cookie } });
        sockets.push(socket);
        socket.once('connect', () => resolveSocket(socket));
        socket.once('connect_error', reject);
      });
    const [ownerSocket, peerSocket, thirdSocket, outsiderSocket] = await Promise.all(
      [owner, peer, third, outsider].map((actor) => connectUser(actor.cookie)),
    );
    const events = sockets.map(() => 0);
    sockets.forEach((socket, index) => socket.on('navigation:updated', () => events[index]++));
    host.database.sqlite.exec(
      `CREATE TRIGGER fail_group_settings BEFORE UPDATE OF muted ON conversation_members BEGIN SELECT RAISE(ABORT,'simulated settings failure'); END;`,
    );
    const update = (cookie: string, payload: object) =>
      host.app.inject({ method: 'PATCH', url: `/api/conversations/${id}`, headers: { cookie }, payload });
    const failed = await update(owner.cookie, { name: 'Must roll back', muted: true, hidden: true });
    expect(failed.statusCode).toBe(500);
    expect(host.database.sqlite.prepare('SELECT name FROM conversations WHERE id=?').get(id)).toEqual({
      name: 'Original group',
    });
    expect(
      host.database.sqlite
        .prepare('SELECT muted,hidden FROM conversation_members WHERE conversation_id=? AND user_id=?')
        .get(id, owner.id),
    ).toEqual({ muted: 0, hidden: 0 });
    expect(events).toEqual([0, 0, 0, 0]);
    host.database.sqlite.exec('DROP TRIGGER fail_group_settings');
    const notified = [ownerSocket, peerSocket, thirdSocket].map(
      (socket) =>
        new Promise<void>((resolveEvent, reject) => {
          const timer = setTimeout(() => reject(new Error('Group rename did not reach a member')), 3000);
          socket.once('navigation:updated', () => {
            clearTimeout(timer);
            resolveEvent();
          });
        }),
    );
    expect(
      (await update(owner.cookie, { name: 'Renamed group', muted: true, hidden: true })).statusCode,
    ).toBe(200);
    await Promise.all(notified);
    for (const actor of [owner, peer, third]) {
      const bootstrap = await host.app.inject({
        method: 'GET',
        url: '/api/bootstrap',
        headers: { cookie: actor.cookie },
      });
      expect(bootstrap.statusCode).toBe(200);
      expect(
        bootstrap.json().conversations.find((conversation: { id: string }) => conversation.id === id),
      ).toMatchObject({
        name: 'Renamed group',
        muted: actor === owner,
        hidden: actor === owner,
        members: expect.any(Array),
      });
    }
    expect(events).toEqual([1, 1, 1, 0]);
    expect(outsiderSocket.connected).toBe(true);
    expect((await update(outsider.cookie, { name: 'Unauthorized' })).statusCode).toBe(403);
    const leave = await host.app.inject({
      method: 'POST',
      url: `/api/conversations/${id}/leave`,
      headers: { cookie: peer.cookie },
    });
    expect(leave.statusCode).toBe(200);
    expect((await update(peer.cookie, { name: 'After leaving' })).statusCode).toBe(403);
  } finally {
    sockets.forEach((socket) => socket.disconnect());
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('reopening a hidden direct conversation retains its identity and privacy settings', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-dm-reopen-'));
  const host = await createNexusServer({ dataDir });
  try {
    const actors = [];
    for (const username of ['reopenowner', 'reopenpeer']) {
      const response = await host.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'reopen-testing-password' },
      });
      expect(response.statusCode).toBe(200);
      actors.push({
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      });
    }
    const [owner, peer] = actors;
    const create = () =>
      host.app.inject({
        method: 'POST',
        url: '/api/conversations',
        headers: { cookie: owner.cookie },
        payload: { userIds: [peer.id, peer.id, owner.id] },
      });
    const created = await create();
    expect(created.statusCode).toBe(200);
    const id = created.json().id as string;
    for (const actor of actors)
      expect(
        (
          await host.app.inject({
            method: 'PATCH',
            url: `/api/conversations/${id}`,
            headers: { cookie: actor.cookie },
            payload: { hidden: true, muted: true },
          })
        ).statusCode,
      ).toBe(200);
    expect((await create()).json().id).toBe(id);
    expect(host.database.sqlite.prepare('SELECT COUNT(*) AS n FROM conversations').get()).toEqual({ n: 1 });
    expect(
      host.database.sqlite
        .prepare(
          'SELECT user_id,hidden,muted FROM conversation_members WHERE conversation_id=? AND user_id=?',
        )
        .get(id, owner.id),
    ).toEqual({ user_id: owner.id, hidden: 0, muted: 1 });
    expect(
      host.database.sqlite
        .prepare('SELECT hidden FROM conversation_members WHERE conversation_id=? AND user_id=?')
        .get(id, peer.id),
    ).toEqual({ hidden: 1 });
    const invalidRename = await host.app.inject({
      method: 'PATCH',
      url: `/api/conversations/${id}`,
      headers: { cookie: owner.cookie },
      payload: { name: 'Invalid DM name', muted: false },
    });
    expect(invalidRename.statusCode).toBe(400);
    expect(
      host.database.sqlite
        .prepare('SELECT muted FROM conversation_members WHERE conversation_id=? AND user_id=?')
        .get(id, owner.id),
    ).toEqual({ muted: 1 });
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
