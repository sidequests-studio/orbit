// 0.81 (release): message requests — a direct chat from someone who isn't your friend waits under Message requests
// (no badge, push or alert) until you accept it or reply; declining hides it and their later messages; "Don't allow"
// refuses new ones; friends and chats from before 0.81 are untouched.
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import type { Bootstrap, Conversation } from '../shared/types';
import { createNexusServer, HOST_PRIVACY } from './index';
import { migrations } from './migrations';
import { EDIT_HISTORY_MIGRATION } from './editHistory';
import { MESSAGE_REQUESTS_MIGRATION } from './messageRequests';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Person = { id: string; cookie: string; name: string };

function helpers(host: Host) {
  const call = (method: Method, url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { host: 'localhost', cookie }, payload });
  const register = async (name: string): Promise<Person> => {
    const response = await call('POST', '/api/auth/register', '', {
      username: name,
      displayName: name,
      password: 'test-password-123',
    });
    return {
      id: response.json().user.id,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
      name,
    };
  };
  const bootstrap = async (person: Person) =>
    (await call('GET', '/api/bootstrap', person.cookie)).json<Bootstrap>();
  const chatIn = async (person: Person, chatId: string): Promise<Conversation | undefined> =>
    (await bootstrap(person)).conversations.find((conversation) => conversation.id === chatId);
  const start = async (from: Person, to: Person) =>
    call('POST', '/api/conversations', from.cookie, { userIds: [to.id] });
  const say = (from: Person, chatId: string, body = 'hello') =>
    call('POST', `/api/messages/conversation/${chatId}`, from.cookie, { body, clientNonce: randomUUID() });
  /** Everyone given shares one server (so direct messages are allowed between them). */
  const shareServer = async (owner: Person, others: Person[]) => {
    const serverId = (await call('POST', '/api/servers', owner.cookie, { name: 'Shared' })).json()
      .id as string;
    const code = (await call('POST', `/api/servers/${serverId}/invites`, owner.cookie, {})).json()
      .code as string;
    for (const person of others) await call('POST', `/api/invites/${code}/join`, person.cookie);
  };
  const befriend = async (first: Person, second: Person) => {
    await call('POST', '/api/friends/requests', first.cookie, { username: second.name });
    expect((await call('POST', `/api/friends/${first.id}/accept`, second.cookie)).statusCode).toBe(200);
  };
  /**
   * 1.0.2: only friends start chats now, so a request chat is made the way 0.81–1.0.1 left one on a server: started
   * while they weren't friends (here: friends, the chat, unfriended) and waiting under the other's Message requests.
   */
  const legacyRequest = async (from: Person, to: Person) => {
    await befriend(from, to);
    const chatId = (await start(from, to)).json().id as string;
    expect((await call('DELETE', `/api/friends/${to.id}`, from.cookie)).statusCode).toBe(200);
    host.database.sqlite
      .prepare('INSERT INTO message_requests (conversation_id, user_id, from_id, created_at) VALUES (?,?,?,?)')
      .run(chatId, to.id, from.id, Date.now());
    return chatId;
  };
  return { call, register, bootstrap, chatIn, start, say, shareServer, befriend, legacyRequest };
}

async function pushHost(dataDir: string) {
  const sent: string[] = [];
  const host = await createNexusServer({
    dataDir,
    port: 0,
    privacy: HOST_PRIVACY,
    pushEndpointAllowed: (endpoint) => endpoint.startsWith('https://push.test/'),
    pushFetch: async (input) => {
      sent.push(String(input));
      return new Response(null, { status: 201 });
    },
  });
  return { host, sent };
}
const phone = (name: string) => {
  const keys = createECDH('prime256v1');
  keys.generateKeys();
  return {
    endpoint: `https://push.test/${name}`,
    keys: { p256dh: keys.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
    rules: {},
  };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

test('a non-friend’s direct message waits under Message requests: no badge, push or inbox until accepted', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-requests-'));
  const { host, sent } = await pushHost(dataDir);
  try {
    const { call, register, bootstrap, chatIn, start, say, shareServer, befriend, legacyRequest } = helpers(host);
    const [amy, bo, dee] = await Promise.all(['rq_amy', 'rq_bo', 'rq_dee'].map(register));
    await shareServer(amy, [bo, dee]);
    await befriend(amy, dee);
    // 1.0.2: sharing a server isn't enough to start a chat any more.
    expect((await start(bo, dee)).statusCode).toBe(403);
    const chatId = await legacyRequest(bo, amy);
    const ready = await bootstrap(amy);
    expect(ready.features).toEqual(expect.arrayContaining(['message-requests', 'edit-history']));
    expect(ready.settings.messageRequests).toBe('requests');
    expect((await call('PUT', '/api/push/subscription', amy.cookie, phone('amy'))).statusCode).toBe(200);

    // Bo isn't a friend: an empty chat isn't shown yet; once he writes, it's a request — no unread, no push, no inbox.
    expect(await chatIn(amy, chatId)).toBeUndefined();
    const first = await say(bo, chatId, 'hi amy');
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ body: 'hi amy', delivery: { state: 'sent' } });
    expect(await chatIn(amy, chatId)).toMatchObject({ request: true, unread: 0, mentions: 0 });
    expect(await chatIn(bo, chatId)).not.toHaveProperty('request');
    await settle();
    expect(sent).toEqual([]);
    const inbox = (await call('GET', '/api/notifications', amy.cookie)).json();
    expect(inbox.unreadCount).toBe(0);
    expect(inbox.items).toEqual([]);

    // A friend's message, for comparison: counted and pushed.
    const friendChat = (await start(dee, amy)).json().id as string;
    await say(dee, friendChat);
    expect(await chatIn(amy, friendChat)).toMatchObject({ unread: 1 });
    expect(await chatIn(amy, friendChat)).not.toHaveProperty('request');
    await vi.waitFor(() => expect(sent).toHaveLength(1));

    // Amy's app hears of a request quietly (marked, without mentions); reading it doesn't accept it.
    const address = await host.start();
    const socket: Socket = connect(address, {
      extraHeaders: { cookie: amy.cookie },
      transports: ['websocket'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
      });
      const notices: { request?: boolean; mentionUserIds?: string[] }[] = [];
      socket.on('message:changed', (notice) => notices.push(notice));
      await say(bo, chatId, `@${amy.name} are you there?`);
      await vi.waitFor(() => expect(notices).toHaveLength(1));
      await settle();
      expect(notices).toEqual([expect.objectContaining({ request: true })]);
      expect(notices[0].mentionUserIds).toBeUndefined();
    } finally {
      socket.disconnect();
    }
    const read = await call('GET', `/api/messages/conversation/${chatId}`, amy.cookie);
    expect(read.json().messages.map((message: { body: string }) => message.body)).toEqual([
      'hi amy',
      `@${amy.name} are you there?`,
    ]);
    expect(await chatIn(amy, chatId)).toMatchObject({ request: true, unread: 0 });

    // Accepted: an ordinary chat from now on.
    expect((await call('POST', `/api/message-requests/${chatId}/accept`, amy.cookie)).statusCode).toBe(200);
    expect((await call('POST', `/api/message-requests/${chatId}/accept`, amy.cookie)).statusCode).toBe(404);
    await say(bo, chatId, 'thanks');
    const accepted = await chatIn(amy, chatId);
    expect(accepted).not.toHaveProperty('request');
    expect(accepted!.unread).toBeGreaterThan(0);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('replying accepts; declining hides it and later messages until you are friends', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-requests-decline-'));
  const { host, sent } = await pushHost(dataDir);
  try {
    const { call, register, chatIn, say, shareServer, befriend, legacyRequest } = helpers(host);
    const [amy, bo, cy] = await Promise.all(['rd_amy', 'rd_bo', 'rd_cy'].map(register));
    await shareServer(amy, [bo, cy]);

    const replied = await legacyRequest(bo, amy);
    const declined = await legacyRequest(cy, amy);
    await say(bo, replied);
    expect(await chatIn(amy, replied)).toMatchObject({ request: true });
    await say(amy, replied, 'hi bo');
    expect(await chatIn(amy, replied)).not.toHaveProperty('request');

    expect((await call('PUT', '/api/push/subscription', amy.cookie, phone('amy'))).statusCode).toBe(200);
    await say(cy, declined);
    expect((await call('POST', `/api/message-requests/${declined}/decline`, amy.cookie)).statusCode).toBe(
      200,
    );
    expect(await chatIn(amy, declined)).toBeUndefined();
    // Cy isn't told: his next message goes out as usual and stays hidden from Amy.
    expect((await say(cy, declined, 'again')).statusCode).toBe(200);
    expect(await chatIn(cy, declined)).toBeDefined();
    expect(await chatIn(amy, declined)).toBeUndefined();
    const inbox = (await call('GET', '/api/notifications', amy.cookie)).json();
    expect(inbox.items.map((item: { message: { scopeId: string } }) => item.message.scopeId)).not.toContain(
      declined,
    );
    await settle();
    expect(sent).toEqual([]);

    // Friends now: the chat is an ordinary one.
    await befriend(amy, cy);
    expect(await chatIn(amy, declined)).toMatchObject({ unread: 2 });
    expect(await chatIn(amy, declined)).not.toHaveProperty('request');
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('"Don\'t allow" refuses a waiting request, not friends or accepted chats; non-friends start none (1.0.2)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-requests-deny-'));
  const host = await createNexusServer({ dataDir, privacy: HOST_PRIVACY });
  try {
    const { call, register, chatIn, start, say, shareServer, befriend, legacyRequest } = helpers(host);
    const [amy, bo, cy, dee] = await Promise.all(['rn_amy', 'rn_bo', 'rn_cy', 'rn_dee'].map(register));
    await shareServer(amy, [bo, cy, dee]);
    await befriend(amy, dee);
    const accepted = await legacyRequest(bo, amy);
    await say(bo, accepted);
    await say(amy, accepted);
    const waiting = await legacyRequest(cy, amy);
    await say(cy, waiting);

    expect((await call('PUT', '/api/message-requests/rule', amy.cookie, { mode: 'nope' })).statusCode).toBe(
      400,
    );
    expect((await call('PUT', '/api/message-requests/rule', amy.cookie, { mode: 'deny' })).statusCode).toBe(
      200,
    );
    expect((await call('GET', '/api/bootstrap', amy.cookie)).json<Bootstrap>().settings.messageRequests).toBe(
      'deny',
    );
    const eve = await register('rn_eve');
    await shareServer(eve, [amy]);
    const refused = await start(eve, amy);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe(
      'You can only start a chat with your friends. Add them as a friend first (Friends, then Add friend).',
    );
    // A request still waiting is refused too; an accepted chat and a friend's carry on.
    expect((await say(cy, waiting)).statusCode).toBe(403);
    expect((await say(bo, accepted)).statusCode).toBe(200);
    const friendChat = (await start(dee, amy)).json().id as string;
    expect((await say(dee, friendChat)).statusCode).toBe(200);

    // "Allow" doesn't let a non-friend start one either (1.0.2); a friend's new chat is an ordinary one.
    await call('PUT', '/api/message-requests/rule', amy.cookie, { mode: 'allow' });
    expect((await start(eve, amy)).statusCode).toBe(403);
    await befriend(amy, eve);
    const open = (await start(eve, amy)).json().id as string;
    await say(eve, open);
    expect(await chatIn(amy, open)).toMatchObject({ unread: 1 });
    expect(await chatIn(amy, open)).not.toHaveProperty('request');
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('direct chats from before 0.81 count as accepted after the upgrade', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-requests-upgrade-'));
  let host = await createNexusServer({ dataDir, privacy: HOST_PRIVACY });
  try {
    const before = helpers(host);
    const [amy, bo] = await Promise.all(['ru_amy', 'ru_bo'].map(before.register));
    await before.shareServer(amy, [bo]);
    // A chat between people who aren't friends (1.0.2: started while they were, then unfriended).
    await before.befriend(bo, amy);
    const chatId = (await before.start(bo, amy)).json().id as string;
    await before.say(bo, chatId);
    expect((await before.call('DELETE', `/api/friends/${amy.id}`, bo.cookie)).statusCode).toBe(200);
    await host.stop();
    // The database as 0.80 left it: no edit history or message request tables, their migration not applied yet.
    const version = migrations.indexOf(EDIT_HISTORY_MIGRATION + MESSAGE_REQUESTS_MIGRATION) + 1;
    expect(version).toBeGreaterThan(0);
    const { DatabaseSync } = await import('node:sqlite');
    const legacy = new DatabaseSync(join(dataDir, 'nexus.db'));
    legacy.exec(`DROP TABLE message_requests; DROP TABLE message_request_rules; DROP TRIGGER message_versions_gone;
      DROP TABLE message_versions; DELETE FROM schema_migrations WHERE version=${version};`);
    legacy.close();

    host = await createNexusServer({ dataDir, privacy: HOST_PRIVACY });
    const after = helpers(host);
    expect(await after.chatIn(amy, chatId)).toMatchObject({ unread: 1 });
    expect(await after.chatIn(amy, chatId)).not.toHaveProperty('request');
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('hosts without the friends rules for direct messages have no message requests', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-requests-off-'));
  const host = await createNexusServer({ dataDir });
  try {
    const { register, bootstrap, chatIn, start, say } = helpers(host);
    const [amy, bo] = await Promise.all(['ro_amy', 'ro_bo'].map(register));
    expect((await bootstrap(amy)).features).not.toContain('message-requests');
    const chatId = (await start(bo, amy)).json().id as string;
    await say(bo, chatId);
    expect(await chatIn(amy, chatId)).toMatchObject({ unread: 1 });
    expect(await chatIn(amy, chatId)).not.toHaveProperty('request');
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
