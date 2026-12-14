import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import type { CallHistoryPage } from '../shared/types';
import { createNexusServer } from './index';
import { openDatabase } from './db';
import { migrations } from './migrations';

type NexusServer = Awaited<ReturnType<typeof createNexusServer>>;
type Account = { id: string; cookie: string };

async function request(
  server: NexusServer,
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  cookie?: string,
  payload?: object,
) {
  const response = await server.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  return {
    status: response.statusCode,
    body: response.json() as any,
    cookie: response.headers['set-cookie']?.toString().split(';')[0],
  };
}

async function register(server: NexusServer, username: string): Promise<Account> {
  const response = await request(server, 'POST', '/api/auth/register', undefined, {
    username,
    displayName: username,
    password: 'test-password-123',
  });
  expect(response.status).toBe(200);
  return { id: response.body.user.id as string, cookie: response.cookie! };
}

function nextEvent<T>(socket: Socket, name: string): Promise<T> {
  return new Promise((resolveEvent, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, onEvent);
      reject(new Error(`${name} was not delivered`));
    }, 3_000);
    const onEvent = (event: T) => {
      clearTimeout(timer);
      resolveEvent(event);
    };
    socket.once(name, onEvent);
  });
}

async function joinConversationCall(socket: Socket, conversationId: string) {
  expect(await socket.emitWithAck('call:join', { type: 'conversation', id: conversationId })).toMatchObject({
    peers: expect.any(Array),
  });
}

test('missed call history is scoped to recipients, excludes answered calls, and survives restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-history-'));
  let server = await createNexusServer({ dataDir, port: 0, callInviteTtlMs: 500 });
  let stopped = false;
  const sockets: Socket[] = [];
  try {
    const [caller, recipient, third, outsider] = await Promise.all(
      ['historycaller', 'historyrecipient', 'historythird', 'historyoutsider'].map((name) =>
        register(server, name),
      ),
    );
    const createConversation = async (userIds: string[]) => {
      const response = await request(server, 'POST', '/api/conversations', caller.cookie, { userIds });
      expect(response.status).toBe(200);
      return response.body.id as string;
    };
    const groupId = await createConversation([recipient.id, third.id]);
    const acceptedId = await createConversation([recipient.id]);
    const cancelledId = await createConversation([third.id]);
    const address = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolveSocket, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolveSocket(socket));
        socket.once('connect_error', reject);
      });
    const [callerSocket, recipientSocket, thirdSocket] = await Promise.all([
      connectUser(caller.cookie),
      connectUser(recipient.cookie),
      connectUser(third.cookie),
    ]);

    expect((await request(server, 'GET', '/api/call-history')).status).toBe(401);
    expect((await request(server, 'GET', '/api/call-history', third.cookie)).body).toEqual({
      items: [],
      hasMore: false,
      nextCursor: null,
    });

    await joinConversationCall(callerSocket, groupId);
    const changed = nextEvent<void>(thirdSocket, 'call:history-changed');
    const expired = nextEvent<{ invitationId: string; reason: string }>(thirdSocket, 'call:cancelled');
    const group = await callerSocket.emitWithAck('call:invite', { conversationId: groupId, video: true });
    expect(group).toMatchObject({ ok: true, recipients: 2, invitationId: expect.any(String) });
    expect(
      await recipientSocket.emitWithAck('call:resolve', {
        invitationId: group.invitationId,
        decision: 'decline',
      }),
    ).toEqual({ ok: true });
    await changed;
    expect(await expired).toMatchObject({ invitationId: group.invitationId, reason: 'expired' });

    const missed = await request(server, 'GET', '/api/call-history', third.cookie);
    expect(missed.status).toBe(200);
    expect(missed.body as CallHistoryPage).toEqual({
      items: [
        {
          invitationId: group.invitationId,
          conversationId: groupId,
          conversationName: 'Group conversation',
          callerId: caller.id,
          callerName: 'historycaller',
          video: true,
          sentAt: expect.any(Number),
          reason: 'unanswered',
        },
      ],
      hasMore: false,
      nextCursor: null,
      rangeEnd: { time: expect.any(Number), ids: [group.invitationId] },
    });
    expect((await request(server, 'GET', '/api/call-history', recipient.cookie)).body.items).toEqual([]);
    expect((await request(server, 'GET', '/api/call-history', caller.cookie)).body.items).toEqual([]);
    expect((await request(server, 'GET', '/api/call-history', outsider.cookie)).body.items).toEqual([]);
    expect(
      (await request(server, 'GET', `/api/call-history?before=${group.invitationId}`, outsider.cookie))
        .status,
    ).toBe(400);
    expect(
      (await request(server, 'GET', `/api/call-history?before=${randomUUID()}`, third.cookie)).status,
    ).toBe(400);
    expect(
      (await request(server, 'GET', `/api/call-history?before=${group.invitationId}`, third.cookie)).body
        .items,
    ).toEqual([]);

    await joinConversationCall(callerSocket, acceptedId);
    const accepted = await callerSocket.emitWithAck('call:invite', {
      conversationId: acceptedId,
      video: false,
    });
    expect(accepted).toMatchObject({ ok: true, recipients: 1 });
    expect(
      await recipientSocket.emitWithAck('call:check', { invitationId: accepted.invitationId }),
    ).toMatchObject({ ok: true });
    expect(
      await recipientSocket.emitWithAck('call:resolve', {
        invitationId: accepted.invitationId,
        decision: 'accept',
      }),
    ).toEqual({ ok: true });

    await joinConversationCall(callerSocket, cancelledId);
    const cancelled = await callerSocket.emitWithAck('call:invite', {
      conversationId: cancelledId,
      video: false,
    });
    expect(cancelled).toMatchObject({ ok: true, recipients: 1 });
    expect(await callerSocket.emitWithAck('call:cancel', { invitationId: cancelled.invitationId })).toEqual({
      ok: true,
    });
    await new Promise((done) => setTimeout(done, 600));
    expect((await request(server, 'GET', '/api/call-history', recipient.cookie)).body.items).toEqual([]);
    expect((await request(server, 'GET', '/api/call-history', third.cookie)).body.items).toHaveLength(1);

    expect((await request(server, 'POST', `/api/blocks/${caller.id}`, third.cookie)).status).toBe(200);
    expect((await request(server, 'GET', '/api/call-history', third.cookie)).body.items).toEqual([]);
    expect((await request(server, 'DELETE', `/api/blocks/${caller.id}`, third.cookie)).status).toBe(200);
    expect((await request(server, 'GET', '/api/call-history', third.cookie)).body.items).toHaveLength(1);

    for (const socket of sockets) socket.disconnect();
    await server.stop();
    stopped = true;
    server = await createNexusServer({ dataDir, port: 0, callInviteTtlMs: 500 });
    stopped = false;
    const afterRestart = await request(server, 'GET', '/api/call-history', third.cookie);
    expect(afterRestart.status).toBe(200);
    expect(afterRestart.body).toEqual(missed.body);
    expect((await request(server, 'GET', '/api/call-history', recipient.cookie)).body.items).toEqual([]);
  } finally {
    for (const socket of sockets) socket.disconnect();
    if (!stopped) await server.stop();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);

test('upgrading existing call history preserves unanswered records', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-history-upgrade-'));
  let database: DatabaseSync | undefined = new DatabaseSync(join(dataDir, 'nexus.db'));
  try {
    database.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    const offlineHistoryMigration = migrations.findIndex((migration) =>
      migration.includes('ADD COLUMN recipient_online'),
    );
    expect(offlineHistoryMigration).toBeGreaterThan(0);
    migrations.slice(0, offlineHistoryMigration).forEach((migration, index) => {
      database!.exec(migration);
      database!.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(index + 1, Date.now());
    });
    for (const id of ['caller', 'recipient'])
      database
        .prepare('INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
        .run(id, id, id, 'unused-test-hash', 1);
    database.prepare("INSERT INTO conversations (id,kind,created_at) VALUES ('conversation','dm',1)").run();
    database
      .prepare(
        `INSERT INTO call_invitation_records
          (invitation_id,recipient_id,caller_id,conversation_id,video,sent_at,expires_at,status,resolved_at)
          VALUES ('invitation','recipient','caller','conversation',0,10,20,'missed',20)`,
      )
      .run();
    database.close();
    database = undefined;
    database = (await openDatabase(dataDir)).sqlite;
    expect(
      database
        .prepare('SELECT status,sent_at,resolved_at,recipient_online FROM call_invitation_records')
        .get(),
    ).toMatchObject({ status: 'missed', sent_at: 10, resolved_at: 20, recipient_online: 1 });
  } finally {
    database?.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('offline call attempts persist without ringing on reconnect and obey access and cooldown rules', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-offline-call-history-'));
  let server = await createNexusServer({ dataDir, port: 0, callInviteTtlMs: 500 });
  const sockets: Socket[] = [];
  try {
    const [caller, offline, online, outsider] = await Promise.all(
      ['offlinecaller', 'offlinerecipient', 'onlinerecipient', 'offlineoutsider'].map((name) =>
        register(server, name),
      ),
    );
    const conversation = await request(server, 'POST', '/api/conversations', caller.cookie, {
      userIds: [offline.id, online.id],
    });
    expect(conversation.status).toBe(200);
    const conversationId = conversation.body.id as string;
    const address = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolveSocket, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolveSocket(socket));
        socket.once('connect_error', reject);
      });
    const [callerSocket, onlineSocket] = await Promise.all([
      connectUser(caller.cookie),
      connectUser(online.cookie),
    ]);
    await joinConversationCall(callerSocket, conversationId);
    const incoming = nextEvent<{ invitationId: string }>(onlineSocket, 'call:incoming');
    const invitation = await callerSocket.emitWithAck('call:invite', { conversationId, video: false });
    expect(invitation).toMatchObject({ ok: true, recipients: 1, offlineRecipients: 1 });
    expect(await incoming).toMatchObject({ invitationId: invitation.invitationId });
    expect(await callerSocket.emitWithAck('call:invite', { conversationId, video: false })).toEqual({
      error: 'Wait before inviting this conversation again',
    });

    const offlineHistory = await request(server, 'GET', '/api/call-history', offline.cookie);
    expect(offlineHistory.status).toBe(200);
    expect(offlineHistory.body.items).toEqual([
      {
        invitationId: invitation.invitationId,
        conversationId,
        conversationName: 'Group conversation',
        callerId: caller.id,
        callerName: 'offlinecaller',
        video: false,
        sentAt: expect.any(Number),
        reason: 'offline',
      },
    ]);
    expect((await request(server, 'GET', '/api/call-history', outsider.cookie)).body.items).toEqual([]);
    expect(
      (await request(server, 'GET', `/api/call-history?before=${invitation.invitationId}`, outsider.cookie))
        .status,
    ).toBe(400);
    const offlineSocket = await connectUser(offline.cookie);
    let rangAfterReconnect = false;
    offlineSocket.on('call:incoming', () => {
      rangAfterReconnect = true;
    });
    expect(await offlineSocket.emitWithAck('call:check', { invitationId: invitation.invitationId })).toEqual({
      error: 'Call invitation is no longer available',
    });
    expect(
      await onlineSocket.emitWithAck('call:resolve', {
        invitationId: invitation.invitationId,
        decision: 'decline',
      }),
    ).toEqual({ ok: true });
    await new Promise((done) => setTimeout(done, 600));
    expect(rangAfterReconnect).toBe(false);
    expect((await request(server, 'GET', '/api/call-history', online.cookie)).body.items).toEqual([]);

    offlineSocket.disconnect();
    const direct = await request(server, 'POST', '/api/conversations', caller.cookie, {
      userIds: [offline.id],
    });
    expect(direct.status).toBe(200);
    await joinConversationCall(callerSocket, direct.body.id);
    const offlineOnly = await callerSocket.emitWithAck('call:invite', {
      conversationId: direct.body.id,
      video: true,
    });
    expect(offlineOnly).toMatchObject({ ok: true, recipients: 0, offlineRecipients: 1 });
    expect(
      await callerSocket.emitWithAck('call:invite', { conversationId: direct.body.id, video: true }),
    ).toEqual({ error: 'Wait before inviting this conversation again' });
    expect(await callerSocket.emitWithAck('call:cancel', { invitationId: offlineOnly.invitationId })).toEqual(
      {
        ok: true,
      },
    );
    const durableHistory = await request(server, 'GET', '/api/call-history', offline.cookie);
    expect(durableHistory.body.items).toHaveLength(2);
    expect(durableHistory.body.items.every((item: { reason: string }) => item.reason === 'offline')).toBe(
      true,
    );

    for (const socket of sockets) socket.disconnect();
    await server.stop();
    server = await createNexusServer({ dataDir, port: 0, callInviteTtlMs: 500 });
    expect((await request(server, 'GET', '/api/call-history', offline.cookie)).body).toEqual(
      durableHistory.body,
    );
    expect((await request(server, 'POST', `/api/blocks/${caller.id}`, offline.cookie)).status).toBe(200);
    expect((await request(server, 'GET', '/api/call-history', offline.cookie)).body.items).toEqual([]);
    expect((await request(server, 'DELETE', `/api/blocks/${caller.id}`, offline.cookie)).status).toBe(200);
    expect((await request(server, 'GET', '/api/call-history', offline.cookie)).body).toEqual(
      durableHistory.body,
    );
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);
