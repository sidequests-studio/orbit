import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Server as SocketServer } from 'socket.io';
import { z } from 'zod';
import type { NexusDatabase } from './db.js';
import {
  E2EE_NEW_KEY_NEEDED,
  MAX_ENVELOPE,
  readEnvelope,
  verifyBackupUpdate,
  verifyPublicAccountKeys,
  type Envelope,
  type KeyBackup,
  type PublicAccountKeys,
  type WrappedChatKey,
} from '../shared/e2ee.js';
import type { E2eeChatState, E2eePoll } from '../shared/types.js';

/**
 * 0.68 (Day 1, 3 Dec 2026): end-to-end encryption for direct and group chats.
 *
 * The host keeps only what it can't read: each account's public keys and its private keys locked with a recovery
 * key nobody but the person has, the chat keys locked for each member, and every message as an envelope.
 * It still decides who is in a chat (as before) and checks an envelope's outside — the chat, the author, the
 * nonce and the key number — so a message can't be filed under someone else, and nobody keeps writing with a
 * key a departed member holds.
 */
export const E2EE_MIGRATION = `
  CREATE TABLE e2ee_accounts (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    dh TEXT NOT NULL, sign TEXT NOT NULL, proof TEXT NOT NULL,
    backup TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE e2ee_epochs (
    chat_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    members TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(chat_id, epoch)
  );
  CREATE TABLE e2ee_chat_keys (
    chat_id TEXT NOT NULL, epoch INTEGER NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    wrapped TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(chat_id, epoch, user_id),
    FOREIGN KEY(chat_id, epoch) REFERENCES e2ee_epochs(chat_id, epoch) ON DELETE CASCADE
  );
  CREATE INDEX e2ee_chat_keys_user_idx ON e2ee_chat_keys(user_id);
  CREATE TABLE e2ee_device_requests (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key TEXT NOT NULL, device TEXT NOT NULL DEFAULT '',
    grant_json TEXT,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE INDEX e2ee_device_requests_user_idx ON e2ee_device_requests(user_id);
  CREATE TABLE message_e2ee (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    envelope TEXT NOT NULL,
    poll TEXT
  );
  ALTER TABLE scheduled_messages ADD COLUMN e2ee TEXT;
  ALTER TABLE scheduled_messages ADD COLUMN e2ee_poll TEXT;
  ALTER TABLE chat_reports ADD COLUMN shown_text TEXT;`;
/**
 * 0.68.4 (encryption part 4): server channels get chat keys too, so the key tables no longer point at
 * conversations. Same rows under new names; a chat's or channel's keys go when it does.
 */
export const E2EE_CHANNELS_MIGRATION = `
  CREATE TABLE e2ee_scope_epochs (
    chat_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    members TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(chat_id, epoch)
  );
  CREATE TABLE e2ee_scope_keys (
    chat_id TEXT NOT NULL, epoch INTEGER NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    wrapped TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(chat_id, epoch, user_id),
    FOREIGN KEY(chat_id, epoch) REFERENCES e2ee_scope_epochs(chat_id, epoch) ON DELETE CASCADE
  );
  INSERT INTO e2ee_scope_epochs (chat_id, epoch, created_by, members, created_at)
    SELECT chat_id, epoch, created_by, members, created_at FROM e2ee_epochs;
  INSERT INTO e2ee_scope_keys (chat_id, epoch, user_id, wrapped, created_at)
    SELECT chat_id, epoch, user_id, wrapped, created_at FROM e2ee_chat_keys;
  DROP TABLE e2ee_chat_keys;
  DROP TABLE e2ee_epochs;
  CREATE INDEX e2ee_scope_keys_user_idx ON e2ee_scope_keys(user_id);
  CREATE TRIGGER e2ee_conversation_gone AFTER DELETE ON conversations BEGIN
    DELETE FROM e2ee_scope_epochs WHERE chat_id = old.id;
  END;
  CREATE TRIGGER e2ee_channel_gone AFTER DELETE ON channels BEGIN
    DELETE FROM e2ee_scope_epochs WHERE chat_id = old.id;
  END;
  ALTER TABLE message_reports ADD COLUMN shown_text TEXT;`;
/** 0.81.1 (security): each new epoch's commitment to its key (chatKeyCommit); NULL for older epochs. */
export const E2EE_COMMIT_MIGRATION = `ALTER TABLE e2ee_scope_epochs ADD COLUMN key_commit TEXT;`;

const DEVICE_REQUEST_MS = 15 * 60_000;
/** 0.81.1 (security): how long a copy its recipient dropped can't be locked again by the same sender. */
const REJECTED_COPY_MS = 10 * 60_000;
/** 0.81.1 (security): how often one member may replace a chat's newest key when nobody left. */
const REKEY_MS = 5 * 60_000;

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const b64 = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);
const idSchema = z.string().min(1).max(100);
const publicKeysSchema = z.object({ dh: b64(64), sign: b64(64), proof: b64(128) }).strict();
const backupSchema = z.object({ v: z.literal(1), iv: b64(32), data: b64(4000) }).strict();
const wrappedSchema = z
  .object({ eph: b64(64), iv: b64(32), data: b64(128), by: idSchema, sig: b64(128) })
  .strict();
export const envelopeSchema = z.string().max(MAX_ENVELOPE);
export const e2eePollSchema = z
  .object({
    anonymous: z.boolean(),
    endsAt: z.number().int().safe().nullable(),
    choices: z.number().int().min(1).max(10),
  })
  .strict();

type Options = {
  user: (request: FastifyRequest) => string;
  /** Current members of a direct or group chat, or 0.68.4: who can read a server channel (empty: no such one). */
  members: (chatId: string) => string[];
  /** 0.68.4: whether two people share a chat or a server (then each may fetch the other's public keys). */
  shareSomething: (userId: string, otherId: string) => boolean;
  /** 0.68.4: everyone who shares a chat or a server with someone (told when that person resets their keys). */
  peersOf: (userId: string) => string[];
  /** 0.68.4: whether someone may make a chat's new key (in a channel: whoever may post there, or join a voice one). */
  mayKey: (userId: string, chatId: string) => boolean;
  checkPassword: (userId: string, password: string) => Promise<boolean>;
  /** 0.68.5: who a rate limit counts (the account, else the address). */
  rateKey: (request: FastifyRequest) => string;
};

export function registerE2ee(
  app: FastifyInstance,
  database: NexusDatabase,
  io: SocketServer,
  options: Options,
) {
  const sql = database.sqlite;
  const accountRead = sql.prepare('SELECT dh, sign, proof, backup FROM e2ee_accounts WHERE user_id=?');
  const accountWrite =
    sql.prepare(`INSERT INTO e2ee_accounts (user_id, dh, sign, proof, backup, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET dh=excluded.dh, sign=excluded.sign,
    proof=excluded.proof, backup=excluded.backup, updated_at=excluded.updated_at`);
  const backupWrite = sql.prepare('UPDATE e2ee_accounts SET backup=?, updated_at=? WHERE user_id=?');
  const epochsRead = sql.prepare(
    `SELECT epoch, created_by, members, created_at, key_commit FROM e2ee_scope_epochs WHERE chat_id=?
    ORDER BY epoch`,
  );
  const latestRead = sql.prepare('SELECT MAX(epoch) AS epoch FROM e2ee_scope_epochs WHERE chat_id=?');
  const latestMembersRead = sql.prepare(
    'SELECT members FROM e2ee_scope_epochs WHERE chat_id=? ORDER BY epoch DESC LIMIT 1',
  );
  const epochWrite = sql.prepare(
    `INSERT INTO e2ee_scope_epochs (chat_id, epoch, created_by, members, created_at, key_commit)
    VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const keysForUser = sql.prepare('SELECT epoch, wrapped FROM e2ee_scope_keys WHERE chat_id=? AND user_id=?');
  const keyHolders = sql.prepare('SELECT epoch, user_id FROM e2ee_scope_keys WHERE chat_id=?');
  const keyHeld = sql.prepare('SELECT 1 FROM e2ee_scope_keys WHERE chat_id=? AND epoch=? AND user_id=?');
  const ownKeyDelete = sql.prepare('DELETE FROM e2ee_scope_keys WHERE chat_id=? AND epoch=? AND user_id=?');
  const ownKeyRead = sql.prepare(
    'SELECT wrapped FROM e2ee_scope_keys WHERE chat_id=? AND epoch=? AND user_id=?',
  );
  /**
   * 0.81.1 (security): copies their recipients dropped (`chat|epoch|recipient|sender` → until when). The first
   * copy in wins, so a member could plant a bad one again each time it was dropped; now the others get there first.
   */
  const rejected = new Map<string, number>();
  /**
   * 0.81.1 (security): until when each member can't replace a chat's newest key again (`chat|member`). Dropping your
   * own copy lets you make a new key, so one member could replace a working key with one nobody else can open, again
   * and again. Other members (whose copies didn't open) aren't held up, nor is a new key after someone left.
   */
  const rekeyed = new Map<string, number>();
  /** 0.68.5: limits on the key routes (per account, per window). */
  const limit = (max: number, timeWindow: string) => ({
    config: { rateLimit: { max, timeWindow, keyGenerator: options.rateKey } },
  });
  const keyWrite = sql.prepare(
    'INSERT OR IGNORE INTO e2ee_scope_keys (chat_id, epoch, user_id, wrapped, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  const keysOfUserDelete = sql.prepare('DELETE FROM e2ee_scope_keys WHERE user_id=?');
  const envelopeRead = sql.prepare('SELECT envelope, poll FROM message_e2ee WHERE message_id=?');
  const envelopeWrite = sql.prepare(`INSERT INTO message_e2ee (message_id, envelope, poll) VALUES (?, ?, ?)
    ON CONFLICT(message_id) DO UPDATE SET envelope=excluded.envelope, poll=COALESCE(excluded.poll, poll)`);
  const envelopeDelete = sql.prepare('DELETE FROM message_e2ee WHERE message_id=?');
  const requestWrite =
    sql.prepare(`INSERT INTO e2ee_device_requests (id, user_id, public_key, device, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const requestRead = sql.prepare('SELECT * FROM e2ee_device_requests WHERE id=? AND user_id=?');
  const requestsOpen =
    sql.prepare(`SELECT id, public_key, device, created_at, expires_at FROM e2ee_device_requests
    WHERE user_id=? AND grant_json IS NULL AND expires_at>? ORDER BY created_at DESC`);
  const requestGrant = sql.prepare(
    'UPDATE e2ee_device_requests SET grant_json=? WHERE id=? AND user_id=? AND grant_json IS NULL AND expires_at>?',
  );
  const requestDelete = sql.prepare('DELETE FROM e2ee_device_requests WHERE id=? AND user_id=?');
  const requestsSweep = sql.prepare('DELETE FROM e2ee_device_requests WHERE expires_at<?');

  type AccountRow = { dh: string; sign: string; proof: string; backup: string };
  const publicKeys = (userId: string): PublicAccountKeys | null => {
    const row = accountRead.get(userId) as AccountRow | undefined;
    return row ? { dh: row.dh, sign: row.sign, proof: row.proof } : null;
  };
  const latest = (chatId: string) => Number((latestRead.get(chatId) as { epoch: number | null }).epoch ?? 0);
  /** Someone who held the newest key isn't in the chat any more: the next message needs a new key. */
  const stale = (chatId: string) => {
    const row = latestMembersRead.get(chatId) as { members: string } | undefined;
    if (!row) return false;
    const current = new Set(options.members(chatId));
    return (JSON.parse(row.members) as string[]).some((userId) => !current.has(userId));
  };
  const requireMember = (chatId: string, userId: string) => {
    if (!options.members(chatId).includes(userId)) fail(404, 'Chat not found');
  };
  const tellChat = (chatId: string, userIds = options.members(chatId)) => {
    for (const userId of userIds) io.to(`user:${userId}`).emit('e2ee:chat-keys', { chatId });
  };

  // ---------- your own keys ----------
  app.get('/api/e2ee/me', async (request) => {
    const userId = options.user(request);
    const row = accountRead.get(userId) as AccountRow | undefined;
    return {
      keys: row ? { dh: row.dh, sign: row.sign, proof: row.proof } : null,
      backup: row ? (JSON.parse(row.backup) as KeyBackup) : null,
    };
  });
  // The first app to sign in makes the keys. Replacing them later ("reset encryption") needs the password,
  // makes every earlier encrypted message unreadable to you, and warns the people you chat with.
  app.put('/api/e2ee/me', limit(5, '10 minutes'), async (request) => {
    const userId = options.user(request);
    const input = z
      .object({ keys: publicKeysSchema, backup: backupSchema, password: z.string().max(200).optional() })
      .strict()
      .parse(request.body);
    if (!(await verifyPublicAccountKeys(userId, input.keys))) fail(400, 'These keys don’t belong together.');
    const existing = publicKeys(userId);
    if (existing && existing.sign === input.keys.sign && existing.dh === input.keys.dh)
      return { ok: true, reset: false };
    if (existing && !(input.password && (await options.checkPassword(userId, input.password))))
      fail(
        403,
        existing && input.password ? 'That password is wrong.' : 'Type your password to reset encryption.',
      );
    const now = Date.now();
    accountWrite.run(
      userId,
      input.keys.dh,
      input.keys.sign,
      input.keys.proof,
      JSON.stringify(input.backup),
      now,
      now,
    );
    // Chat keys locked for the old keys are useless now; members' apps lock them again for the new ones. 0.76.0: the
    // first keys too — chats made before them waited until someone's Orbit loaded the chat again.
    if (existing) keysOfUserDelete.run(userId);
    for (const memberId of new Set([userId, ...options.peersOf(userId)]))
      io.to(`user:${memberId}`).emit('e2ee:account-changed', { userId });
    return { ok: true, reset: !!existing };
  });
  // A new recovery key: the backup changes, the keys don't. Signed by the keys themselves.
  app.put('/api/e2ee/me/backup', limit(10, '10 minutes'), async (request) => {
    const userId = options.user(request);
    const input = z
      .object({ backup: backupSchema, signature: b64(128) })
      .strict()
      .parse(request.body);
    const keys = publicKeys(userId);
    if (!keys) fail(404, 'Set up encryption first.');
    if (!(await verifyBackupUpdate(userId, input.backup, input.signature, keys!.sign)))
      fail(403, 'Only a device with your keys can change your recovery key.');
    backupWrite.run(JSON.stringify(input.backup), Date.now(), userId);
    return { ok: true };
  });
  // Public keys of yourself and of people you share a chat or (0.68.4) a server with.
  app.get('/api/e2ee/users', limit(300, '1 minute'), async (request) => {
    const userId = options.user(request);
    const { ids } = z.object({ ids: z.string().max(4000) }).parse(request.query);
    const result: Record<string, PublicAccountKeys | null> = {};
    for (const id of ids.split(',').filter(Boolean).slice(0, 100))
      if (id === userId || options.shareSomething(userId, id)) result[id] = publicKeys(id);
    return result;
  });

  // ---------- chat keys ----------
  const chatState = (chatId: string, userId: string): E2eeChatState => {
    const members = options.members(chatId);
    const epochs = (
      epochsRead.all(chatId) as {
        epoch: number;
        created_by: string | null;
        members: string;
        created_at: number;
        key_commit: string | null;
      }[]
    ).map((row) => ({
      epoch: row.epoch,
      createdBy: row.created_by,
      members: JSON.parse(row.members) as string[],
      createdAt: row.created_at,
      commit: row.key_commit,
    }));
    const mine: Record<number, WrappedChatKey> = {};
    for (const row of keysForUser.all(chatId, userId) as { epoch: number; wrapped: string }[])
      mine[row.epoch] = JSON.parse(row.wrapped) as WrappedChatKey;
    const memberKeys: Record<string, PublicAccountKeys | null> = {};
    for (const memberId of members) memberKeys[memberId] = publicKeys(memberId);
    // Members (with keys) who lack a chat key you hold: your app locks a copy for them. New members read the
    // history, as before encryption; someone who reset their keys gets every key again.
    const held = new Set(
      (keyHolders.all(chatId) as { epoch: number; user_id: string }[]).map((r) => `${r.epoch}|${r.user_id}`),
    );
    const missing: { userId: string; epoch: number }[] = [];
    for (const epoch of Object.keys(mine).map(Number))
      for (const memberId of members)
        if (memberKeys[memberId] && !held.has(`${epoch}|${memberId}`) && missing.length < 500)
          missing.push({ userId: memberId, epoch });
    return {
      latest: epochs.at(-1)?.epoch ?? 0,
      stale: stale(chatId),
      epochs,
      mine,
      members: memberKeys,
      missing,
    };
  };
  app.get('/api/e2ee/chats/:id', limit(300, '1 minute'), async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireMember(id, userId);
    return chatState(id, userId);
  });
  // A new chat key (the first, or after someone left). It must be locked for every member who has keys.
  app.post('/api/e2ee/chats/:id/epochs', limit(10, '1 minute'), async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const input = z
      .object({
        epoch: z.number().int().min(1),
        keys: z.record(idSchema, wrappedSchema),
        commit: b64(64).optional(),
      })
      .strict()
      .parse(request.body);
    requireMember(id, userId);
    if (!options.mayKey(userId, id)) fail(403, 'Only people who can post here can make its key.');
    if (!publicKeys(userId)) fail(400, 'Set up encryption first.');
    const members = options.members(id);
    const now = latest(id);
    if (input.epoch !== now + 1) fail(409, 'Someone else made this chat’s key first.');
    // 0.68.5: a new key only when the chat needs one — its first, after someone lost access, or when this member has
    // no copy of the newest — so nobody can make everyone's apps start over again and again.
    const rekey = now && !stale(id) ? `${id}|${userId}` : '';
    if (rekey && keyHeld.get(id, now, userId)) fail(409, 'This chat already has a key you have.');
    for (const [slot, until] of rekeyed) if (until <= Date.now()) rekeyed.delete(slot);
    if (rekeyed.has(rekey)) fail(429, 'You made a new key for this chat a moment ago. Try again in a few minutes.');
    for (const memberId of members)
      if (publicKeys(memberId) && !input.keys[memberId]) fail(400, 'The chat key must reach every member.');
    for (const [recipientId, wrapped] of Object.entries(input.keys)) {
      if (!members.includes(recipientId) || !publicKeys(recipientId))
        fail(400, 'That person isn’t in this chat.');
      if (wrapped.by !== userId) fail(400, 'Chat keys are locked by whoever sends them.');
    }
    // 0.81.1 (security): the maker commits to the key, so members' apps refuse a copy of any other key (one
    // member could otherwise hand each member a different key, or plant a newcomer a wrong one).
    if (!input.commit) fail(400, 'Update Orbit to make this chat’s key.');
    const created = Date.now();
    database.orm.transaction(() => {
      epochWrite.run(id, input.epoch, userId, JSON.stringify(members), created, input.commit!);
      for (const [recipientId, wrapped] of Object.entries(input.keys))
        keyWrite.run(id, input.epoch, recipientId, JSON.stringify(wrapped), created);
    });
    if (rekey) rekeyed.set(rekey, created + REKEY_MS);
    tellChat(id, members);
    return chatState(id, userId);
  });
  // 0.68.5: drops your own copy of a chat key that doesn't open (broken, or locked by someone who changed keys since),
  // so another member's app can lock you a good one — or yours can make a new key — instead of being stuck on it.
  app.delete('/api/e2ee/chats/:id/keys/:epoch', limit(10, '1 minute'), async (request) => {
    const userId = options.user(request);
    const { id, epoch } = z
      .object({ id: idSchema, epoch: z.coerce.number().int().min(1).max(1_000_000) })
      .parse(request.params);
    requireMember(id, userId);
    const row = ownKeyRead.get(id, epoch, userId) as { wrapped: string } | undefined;
    const now = Date.now();
    for (const [slot, until] of rejected) if (until <= now) rejected.delete(slot);
    if (row) {
      const sender = (JSON.parse(row.wrapped) as WrappedChatKey).by;
      rejected.set(`${id}|${epoch}|${userId}|${sender}`, now + REJECTED_COPY_MS);
    }
    ownKeyDelete.run(id, epoch, userId);
    return { ok: true };
  });
  // Copies of chat keys you hold, locked for members who don't have them yet.
  app.post('/api/e2ee/chats/:id/keys', limit(120, '1 minute'), async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const input = z
      .object({
        keys: z
          .array(z.object({ epoch: z.number().int().min(1), userId: idSchema, key: wrappedSchema }).strict())
          .max(500),
      })
      .strict()
      .parse(request.body);
    requireMember(id, userId);
    const members = options.members(id);
    const reached = new Set<string>();
    const created = Date.now();
    database.orm.transaction(() => {
      for (const item of input.keys) {
        if (!keyHeld.get(id, item.epoch, userId)) fail(403, 'You can only pass on chat keys you have.');
        if (!members.includes(item.userId) || !publicKeys(item.userId))
          fail(400, 'That person isn’t in this chat.');
        if (item.key.by !== userId) fail(400, 'Chat keys are locked by whoever sends them.');
        if ((rejected.get(`${id}|${item.epoch}|${item.userId}|${userId}`) ?? 0) > created) continue;
        if (keyWrite.run(id, item.epoch, item.userId, JSON.stringify(item.key), created).changes)
          reached.add(item.userId);
      }
    });
    tellChat(id, [...reached]);
    return { ok: true, added: reached.size };
  });
  // 0.80: your app lacks a key (you're new in the server or group): the apps of members who hold one lock you a copy
  // now, instead of at their next message — which, within 30 s of their last, never came.
  app.post('/api/e2ee/chats/:id/wanted', limit(30, '1 minute'), async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireMember(id, userId);
    // Members still in the chat who hold a key (someone who left keeps their old copies), online ones first. A few
    // are enough: any one of them passes on every key it has.
    const members = new Set(options.members(id));
    const online = (holderId: string) => (io.sockets.adapter.rooms.get(`user:${holderId}`)?.size ?? 0) > 0;
    const holders = [
      ...new Set((keyHolders.all(id) as { user_id: string }[]).map((row) => row.user_id)),
    ].filter((holderId) => holderId !== userId && members.has(holderId));
    holders.sort((a, b) => Number(online(b)) - Number(online(a)));
    for (const holderId of holders.slice(0, 5))
      io.to(`user:${holderId}`).emit('e2ee:keys-wanted', { chatId: id });
    return { ok: true };
  });

  // ---------- approving a new device ----------
  const requestDTO = (row: {
    id: string;
    public_key: string;
    device: string;
    created_at: number;
    expires_at: number;
  }) => ({
    id: row.id,
    publicKey: row.public_key,
    device: row.device,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  });
  app.post('/api/e2ee/devices', limit(10, '10 minutes'), async (request) => {
    const userId = options.user(request);
    const input = z
      .object({ publicKey: b64(64), device: z.string().max(120).default('') })
      .strict()
      .parse(request.body);
    if (!publicKeys(userId)) fail(400, 'This account has no encryption keys yet.');
    const now = Date.now();
    requestsSweep.run(now);
    if ((requestsOpen.all(userId, now) as unknown[]).length >= 5)
      fail(429, 'Too many devices are waiting. Try again later.');
    const row = {
      id: randomUUID(),
      public_key: input.publicKey,
      device: input.device,
      created_at: now,
      expires_at: now + DEVICE_REQUEST_MS,
    };
    requestWrite.run(row.id, userId, row.public_key, row.device, row.created_at, row.expires_at);
    io.to(`user:${userId}`).emit('e2ee:device-request', { id: row.id });
    return requestDTO(row);
  });
  app.get('/api/e2ee/devices', async (request) => {
    const userId = options.user(request);
    return (requestsOpen.all(userId, Date.now()) as Parameters<typeof requestDTO>[0][]).map(requestDTO);
  });
  app.get('/api/e2ee/devices/:id', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const row = requestRead.get(id, userId) as { grant_json: string | null; expires_at: number } | undefined;
    if (!row) fail(404, 'That request is gone. Start again on the new device.');
    return {
      grant: row!.grant_json ? JSON.parse(row!.grant_json) : null,
      expired: row!.expires_at <= Date.now(),
    };
  });
  app.post('/api/e2ee/devices/:id/grant', limit(20, '10 minutes'), async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { grant } = z
      .object({ grant: z.object({ eph: b64(64), iv: b64(32), data: b64(4000) }).strict() })
      .strict()
      .parse(request.body);
    if (!requestGrant.run(JSON.stringify(grant), id, userId, Date.now()).changes)
      fail(404, 'That request was already answered or has run out. Start again on the new device.');
    io.to(`user:${userId}`).emit('e2ee:device-granted', { id });
    return { ok: true };
  });
  app.delete('/api/e2ee/devices/:id', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requestDelete.run(id, userId);
    io.to(`user:${userId}`).emit('e2ee:device-request', { id });
    return { ok: true };
  });

  // ---------- what message sending uses ----------
  return {
    /** A chat is encrypted once it has a chat key; from then on only envelopes are taken there. */
    encrypted: (chatId: string) => latest(chatId) > 0,
    /** 0.68.3: the chat's newest key number (0: not encrypted yet). A call in the chat is pinned to it as it starts. */
    latest,
    /** 0.68.4: someone who held the newest key lost access (a new call must not start on it). */
    stale,
    /**
     * Checks an envelope's outside against where it's sent. `scheduled` sends may use an older key (they were
     * sealed when scheduled).
     */
    check(
      text: string,
      at: { chatId: string; authorId: string; nonce: string; scheduled?: boolean },
    ): Envelope {
      const envelope = readEnvelope(text);
      if (!envelope) return fail(400, 'That encrypted message is damaged.');
      if (envelope.c !== at.chatId || envelope.a !== at.authorId || envelope.n !== at.nonce)
        fail(400, 'That encrypted message belongs somewhere else.');
      if (!keyHeld.get(at.chatId, envelope.k, at.authorId)) fail(400, 'That chat key isn’t one you have.');
      if (!at.scheduled && (envelope.k !== latest(at.chatId) || stale(at.chatId)))
        fail(409, E2EE_NEW_KEY_NEEDED);
      return envelope;
    },
    save(messageId: string, envelope: string, poll: E2eePoll | null) {
      envelopeWrite.run(messageId, envelope, poll ? JSON.stringify(poll) : null);
    },
    of(messageId: string): { envelope: string; poll: E2eePoll | null } | null {
      const row = envelopeRead.get(messageId) as { envelope: string; poll: string | null } | undefined;
      return row
        ? { envelope: row.envelope, poll: row.poll ? (JSON.parse(row.poll) as E2eePoll) : null }
        : null;
    },
    forget(messageId: string) {
      envelopeDelete.run(messageId);
    },
    hasKeys: (userId: string) => !!publicKeys(userId),
  };
}
export type E2ee = ReturnType<typeof registerE2ee>;
