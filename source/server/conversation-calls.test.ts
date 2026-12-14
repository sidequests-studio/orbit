import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import type { Message } from '../shared/types';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { openDatabase } from './db';
import { createNexusServer } from './index';
import { migrations } from './migrations';
import { callDurationText } from './persistence/conversationCallRepository';

type NexusServer = Awaited<ReturnType<typeof createNexusServer>>;
type Account = { id: string; cookie: string };
type MessageChanged = {
  type: string;
  id: string;
  messageId: string;
  threadRootId: string | null;
  kind: 'created' | 'updated';
  authorId?: string;
};

async function request(server: NexusServer, method: string, url: string, cookie?: string, payload?: object) {
  const response = await server.app.inject({
    method: method as 'GET',
    url,
    headers: cookie ? { cookie } : {},
    payload,
  });
  return { status: response.statusCode, body: response.json() as any };
}

async function register(server: NexusServer, username: string): Promise<Account> {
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
}

function connectUser(address: string, cookie: string, sockets: Socket[]) {
  return new Promise<Socket>((resolve, reject) => {
    const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
    sockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function nextEvent<T>(socket: Socket, name: string, match: (event: T) => boolean = () => true) {
  return new Promise<T>((resolve, reject) => {
    const onEvent = (event: T) => {
      if (!match(event)) return;
      clearTimeout(timer);
      socket.off(name, onEvent);
      resolve(event);
    };
    const timer = setTimeout(() => {
      socket.off(name, onEvent);
      reject(new Error(`${name} was not delivered`));
    }, 4_000);
    socket.on(name, onEvent);
  });
}

async function joinCall(socket: Socket, conversationId: string) {
  expect(await socket.emitWithAck('call:join', { type: 'conversation', id: conversationId })).toMatchObject({
    peers: expect.any(Array),
  });
}

async function history(server: NexusServer, conversationId: string, cookie: string): Promise<Message[]> {
  const page = await request(server, 'GET', `/api/messages/conversation/${conversationId}`, cookie);
  expect(page.status).toBe(200);
  return page.body.messages;
}

const callEntries = (messages: Message[]) => messages.filter((message) => message.kind === 'call');

test('a conversation call creates one entry, adds joiners, survives a quick rejoin and ends after the grace period', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-conversation-calls-'));
  const server = await createNexusServer({ dataDir, port: 0, callEndGraceMs: 600 });
  const sockets: Socket[] = [];
  try {
    const [alice, bob, charlie] = await Promise.all(
      ['callentryalice', 'callentrybob', 'callentrycharlie'].map((name) => register(server, name)),
    );
    const conversationId = (
      await request(server, 'POST', '/api/conversations', alice.cookie, { userIds: [bob.id, charlie.id] })
    ).body.id as string;
    // Bob hid the conversation; a call brings it back like a message does.
    await request(server, 'PATCH', `/api/conversations/${conversationId}`, bob.cookie, { hidden: true });
    const address = await server.start();
    const [aliceSocket, aliceSecond, bobSocket] = await Promise.all([
      connectUser(address, alice.cookie, sockets),
      connectUser(address, alice.cookie, sockets),
      connectUser(address, bob.cookie, sockets),
    ]);
    const bobChanges: MessageChanged[] = [];
    bobSocket.on('message:changed', (event: MessageChanged) => bobChanges.push(event));

    // The first person in starts the entry; the event has no authorId, so no extra notification.
    const created = nextEvent<MessageChanged>(
      bobSocket,
      'message:changed',
      (event) => event.kind === 'created',
    );
    const navigation = nextEvent<{ reason?: string }>(bobSocket, 'navigation:updated');
    await joinCall(aliceSocket, conversationId);
    const createdEvent = await created;
    expect(createdEvent).toEqual({
      type: 'conversation',
      id: conversationId,
      messageId: expect.any(String),
      threadRootId: null,
      kind: 'created',
    });
    expect(await navigation).toEqual({ reason: 'message' });
    const [entry] = await history(server, conversationId, bob.cookie);
    expect(entry).toMatchObject({
      id: createdEvent.messageId,
      kind: 'call',
      author: { id: alice.id },
      body: '📞 Started a voice call',
      editedAt: null,
      call: { video: false, endedAt: null, durationMs: null, participantIds: [alice.id] },
    });
    const bootstrap = await request(server, 'GET', '/api/bootstrap', bob.cookie);
    expect(
      bootstrap.body.conversations.find((item: { id: string }) => item.id === conversationId),
    ).toMatchObject({
      hidden: false,
      unread: 1,
    });

    // A second device of the same person, and a quick leave and rejoin, keep the same call.
    await joinCall(aliceSecond, conversationId);
    aliceSecond.emit('call:leave', { type: 'conversation', id: conversationId });
    aliceSocket.emit('call:leave', { type: 'conversation', id: conversationId });
    await joinCall(aliceSocket, conversationId);
    await new Promise((resolve) => setTimeout(resolve, 900));
    let entries = callEntries(await history(server, conversationId, bob.cookie));
    expect(entries).toHaveLength(1);
    expect(entries[0].call).toMatchObject({ endedAt: null, participantIds: [alice.id] });
    expect(bobChanges.filter((event) => event.kind === 'created')).toHaveLength(1);

    // A video invitation marks the call as a video call.
    const videoUpdate = nextEvent<MessageChanged>(
      bobSocket,
      'message:changed',
      (event) => event.kind === 'updated',
    );
    expect(await aliceSocket.emitWithAck('call:invite', { conversationId, video: true })).toMatchObject({
      ok: true,
    });
    expect((await videoUpdate).messageId).toBe(entry.id);
    entries = callEntries(await history(server, conversationId, bob.cookie));
    expect(entries[0]).toMatchObject({ body: '📞 Started a video call', call: { video: true } });

    // Another person joining is added to the same entry, without marking it edited.
    const joined = nextEvent<MessageChanged>(
      bobSocket,
      'message:changed',
      (event) => event.kind === 'updated',
    );
    await joinCall(bobSocket, conversationId);
    expect((await joined).messageId).toBe(entry.id);
    expect(bobChanges.every((event) => event.authorId === undefined)).toBe(true);
    entries = callEntries(await history(server, conversationId, charlie.cookie));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      editedAt: null,
      call: { endedAt: null, participantIds: [alice.id, bob.id] },
    });

    // Everyone leaves: after the grace period the entry ends with its duration.
    const ended = nextEvent<MessageChanged>(
      bobSocket,
      'message:changed',
      (event) => event.kind === 'updated',
    );
    aliceSocket.emit('call:leave', { type: 'conversation', id: conversationId });
    const lastLeftBefore = Date.now();
    bobSocket.emit('call:leave', { type: 'conversation', id: conversationId });
    expect((await ended).messageId).toBe(entry.id);
    entries = callEntries(await history(server, conversationId, charlie.cookie));
    const call = entries[0].call!;
    expect(call.endedAt).toEqual(expect.any(Number));
    expect(call.endedAt).toBeGreaterThanOrEqual(lastLeftBefore - 50);
    expect(call.endedAt).toBeLessThan(Date.now() - 400);
    expect(call.durationMs).toBe(call.endedAt! - call.startedAt);
    expect(entries[0].body).toBe('📞 Call ended · lasted less than a minute');

    // Joining after the call ended starts a new entry.
    const second = nextEvent<MessageChanged>(
      bobSocket,
      'message:changed',
      (event) => event.kind === 'created',
    );
    await joinCall(bobSocket, conversationId);
    expect((await second).messageId).not.toBe(entry.id);
    entries = callEntries(await history(server, conversationId, alice.cookie));
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      author: { id: bob.id },
      call: { endedAt: null, participantIds: [bob.id] },
    });
    bobSocket.emit('call:leave', { type: 'conversation', id: conversationId });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 20_000);

test('call entries reject edits and references, stay out of notifications, search and activity', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-conversation-call-guards-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  try {
    const [alice, bob] = await Promise.all(
      ['callguardalice', 'callguardbob'].map((name) => register(server, name)),
    );
    const conversationId = (
      await request(server, 'POST', '/api/conversations', alice.cookie, { userIds: [bob.id] })
    ).body.id as string;
    const address = await server.start();
    const [aliceSocket, bobSocket] = await Promise.all([
      connectUser(address, alice.cookie, sockets),
      connectUser(address, bob.cookie, sockets),
    ]);
    const created = nextEvent<MessageChanged>(
      bobSocket,
      'message:changed',
      (event) => event.kind === 'created',
    );
    await joinCall(aliceSocket, conversationId);
    const callId = (await created).messageId;
    const sent = await request(server, 'POST', `/api/messages/conversation/${conversationId}`, alice.cookie, {
      body: 'call me later',
      clientNonce: randomUUID(),
    });
    expect(sent.status).toBe(200);
    expect(sent.body.kind).toBe('text');
    expect(sent.body).not.toHaveProperty('call');

    for (const cookie of [alice.cookie, bob.cookie]) {
      const edit = await request(server, 'PATCH', `/api/messages/${callId}`, cookie, { body: 'changed' });
      expect(edit).toEqual({ status: 400, body: { error: 'Calls cannot be edited' } });
      const remove = await request(server, 'DELETE', `/api/messages/${callId}`, cookie);
      expect(remove).toEqual({ status: 400, body: { error: 'Calls cannot be deleted' } });
      const pin = await request(server, 'POST', `/api/messages/${callId}/pin`, cookie, {});
      expect(pin).toEqual({ status: 400, body: { error: 'Calls cannot be pinned' } });
    }
    const reply = await request(server, 'POST', `/api/messages/conversation/${conversationId}`, bob.cookie, {
      body: 'answering',
      replyTo: callId,
      clientNonce: randomUUID(),
    });
    expect(reply).toEqual({ status: 400, body: { error: 'You cannot reply to a call' } });
    const forward = await request(
      server,
      'POST',
      `/api/messages/conversation/${conversationId}`,
      bob.cookie,
      {
        body: '📞 Started a voice call',
        forwardedFrom: callId,
        clientNonce: randomUUID(),
      },
    );
    expect(forward).toEqual({ status: 400, body: { error: 'Calls cannot be forwarded' } });
    const thread = await request(server, 'POST', `/api/threads/${callId}`, bob.cookie, {
      body: 'thread reply',
      clientNonce: randomUUID(),
    });
    expect(thread).toEqual({ status: 400, body: { error: 'Calls cannot have threads' } });
    expect((await request(server, 'GET', `/api/threads/${callId}`, bob.cookie)).status).toBe(400);
    expect(await history(server, conversationId, bob.cookie)).toMatchObject([
      { id: callId, kind: 'call', body: '📞 Started a voice call', deletedAt: null, pinned: false },
      { kind: 'text', body: 'call me later' },
    ]);

    // Notifications ignore the entry; the DM unread count still includes it.
    const notifications = await request(server, 'GET', '/api/notifications', bob.cookie);
    expect(notifications.body.items.map((item: { message: Message }) => item.message.body)).toEqual([
      'call me later',
    ]);
    expect(notifications.body.unreadCount).toBe(1);
    const bootstrap = await request(server, 'GET', '/api/bootstrap', bob.cookie);
    expect(bootstrap.body.conversations[0]).toMatchObject({ id: conversationId, unread: 2 });
    const search = await request(
      server,
      'GET',
      `/api/messages/conversation/${conversationId}/search?q=call`,
      bob.cookie,
    );
    expect(search.body.map((message: Message) => message.body)).toEqual(['call me later']);
    const byAuthor = await request(
      server,
      'GET',
      `/api/messages/conversation/${conversationId}/search?authorId=${alice.id}`,
      bob.cookie,
    );
    expect(byAuthor.body.map((message: Message) => message.kind)).toEqual(['text']);
    const activity = await request(
      server,
      'GET',
      `/api/messages/conversation/${conversationId}/activity`,
      bob.cookie,
    );
    expect(activity.body.items.map((message: Message) => message.body)).toEqual(['call me later']);
    aliceSocket.emit('call:leave', { type: 'conversation', id: conversationId });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 20_000);

test('open calls survive a restart briefly: people who return resume them, otherwise they end', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-conversation-call-restart-'));
  let server = await createNexusServer({ dataDir, port: 0, callEndGraceMs: 30_000 });
  let stopped = false;
  const sockets: Socket[] = [];
  try {
    const [alice, bob] = await Promise.all(
      ['restartalice', 'restartbob'].map((name) => register(server, name)),
    );
    const conversationId = (
      await request(server, 'POST', '/api/conversations', alice.cookie, { userIds: [bob.id] })
    ).body.id as string;
    let address = await server.start();
    let aliceSocket = await connectUser(address, alice.cookie, sockets);
    await joinCall(aliceSocket, conversationId);
    await vi.waitFor(async () =>
      expect(callEntries(await history(server, conversationId, bob.cookie))).toHaveLength(1),
    );
    const [first] = callEntries(await history(server, conversationId, bob.cookie));

    // Restart while the call is going and come back within the grace period: same entry.
    await server.stop();
    stopped = true;
    server = await createNexusServer({ dataDir, port: 0, callEndGraceMs: 2_000 });
    stopped = false;
    address = await server.start();
    aliceSocket = await connectUser(address, alice.cookie, sockets);
    await joinCall(aliceSocket, conversationId);
    await new Promise((resolve) => setTimeout(resolve, 2_300));
    let entries = callEntries(await history(server, conversationId, bob.cookie));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: first.id, call: { endedAt: null } });

    // Restart and nobody returns: the entry ends at the time it was last active.
    const stoppedAt = Date.now();
    await server.stop();
    stopped = true;
    server = await createNexusServer({ dataDir, port: 0, callEndGraceMs: 200 });
    stopped = false;
    await vi.waitFor(
      async () => {
        entries = callEntries(await history(server, conversationId, bob.cookie));
        expect(entries[0].call!.endedAt).toEqual(expect.any(Number));
      },
      { timeout: 4_000 },
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].call!.endedAt).toBeGreaterThanOrEqual(stoppedAt - 1_000);
    expect(entries[0].call!.endedAt).toBeLessThanOrEqual(stoppedAt + 1_000);
    expect(entries[0].body).toBe('📞 Call ended · lasted less than a minute');
  } finally {
    for (const socket of sockets) socket.disconnect();
    if (!stopped) await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 25_000);

test('the call entry migration applies to an existing database', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-conversation-call-migration-'));
  try {
    const legacy = new DatabaseSync(join(dataDir, 'nexus.db'));
    legacy.exec('PRAGMA foreign_keys = ON');
    legacy.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    const callMigration = migrations.findIndex((migration) =>
      migration.includes('CREATE TABLE conversation_calls'),
    );
    expect(callMigration).toBeGreaterThan(0);
    migrations.slice(0, callMigration).forEach((migration, index) => {
      legacy.exec(migration);
      legacy.prepare('INSERT INTO schema_migrations (version,applied_at) VALUES (?,?)').run(index + 1, 1);
    });
    legacy
      .prepare('INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
      .run('legacy-user', 'legacyuser', 'Legacy', 'unused', 1);
    legacy.prepare("INSERT INTO conversations (id,kind,created_at) VALUES ('legacy-dm','dm',1)").run();
    legacy
      .prepare(
        "INSERT INTO messages (id,scope_type,scope_id,author_id,body,created_at) VALUES ('legacy-message','conversation','legacy-dm','legacy-user','hello',2)",
      )
      .run();
    legacy.close();

    const database = await openDatabase(dataDir);
    try {
      const { sqlite } = database;
      expect(sqlite.prepare('SELECT max(version) AS version FROM schema_migrations').get()).toEqual({
        version: migrations.length,
      });
      expect(sqlite.prepare("SELECT kind,body FROM messages WHERE id='legacy-message'").get()).toEqual({
        kind: 'text',
        body: 'hello',
      });
      expect(() =>
        sqlite.prepare("UPDATE messages SET kind='system' WHERE id='legacy-message'").run(),
      ).toThrow();
      const insertCall = sqlite.prepare(
        "INSERT INTO conversation_calls (id,conversation_id,message_id,started_at,last_active_at) VALUES (?,'legacy-dm','legacy-message',1,1)",
      );
      insertCall.run('call-one');
      expect(
        sqlite.prepare("SELECT video,ended_at FROM conversation_calls WHERE id='call-one'").get(),
      ).toEqual({
        video: 0,
        ended_at: null,
      });
      sqlite
        .prepare(
          "INSERT INTO conversation_call_participants (call_id,user_id,joined_at) VALUES ('call-one','legacy-user',1)",
        )
        .run();
      expect(() =>
        sqlite
          .prepare(
            "INSERT INTO messages (id,scope_type,scope_id,author_id,body,kind,created_at) VALUES ('second','conversation','legacy-dm','legacy-user','',?,3)",
          )
          .run('call'),
      ).not.toThrow();
      // Only one open call per conversation.
      expect(() =>
        sqlite
          .prepare(
            "INSERT INTO conversation_calls (id,conversation_id,message_id,started_at,last_active_at) VALUES ('call-two','legacy-dm','second',3,3)",
          )
          .run(),
      ).toThrow();
      expect(() =>
        sqlite.prepare("UPDATE conversation_calls SET ended_at=0 WHERE id='call-one'").run(),
      ).toThrow();
    } finally {
      database.close();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});

test('call durations read naturally', () => {
  expect(callDurationText(0)).toBe('less than a minute');
  expect(callDurationText(59_999)).toBe('less than a minute');
  expect(callDurationText(60_000)).toBe('1 minute');
  expect(callDurationText(5 * 60_000 + 10_000)).toBe('5 minutes');
  expect(callDurationText(60 * 60_000)).toBe('1 hour');
  expect(callDurationText(125 * 60_000)).toBe('2 hours 5 minutes');
});
