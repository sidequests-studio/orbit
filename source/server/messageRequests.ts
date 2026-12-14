import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Server as SocketServer } from 'socket.io';
import { z } from 'zod';
import type { NexusDatabase } from './db.js';

// 0.81 (release): message requests. A direct chat started by someone who isn't your friend waits under "Message
// requests" until you accept it or reply; declining hides it, and their later messages, until you're friends. No row
// is an ordinary chat, so every chat from before 0.81 counts as accepted.
export const MESSAGE_REQUESTS_MIGRATION = `
  CREATE TABLE message_requests (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    declined INTEGER NOT NULL DEFAULT 0 CHECK(declined IN (0,1)),
    created_at INTEGER NOT NULL,
    PRIMARY KEY(conversation_id, user_id)
  );
  CREATE INDEX message_requests_user_idx ON message_requests(user_id, from_id);
  CREATE TABLE message_request_rules (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK(mode IN ('requests','deny','allow'))
  );`;

export type MessageRequestMode = 'requests' | 'deny' | 'allow';
type Row = { user_id: string; from_id: string; declined: number };

type Options = {
  /** Off: every direct chat is an ordinary one (hosts without the friends rules for direct messages). */
  enabled: boolean;
  user: (request: FastifyRequest) => string;
  areFriends: (userId: string, otherId: string) => boolean;
  displayName: (userId: string) => string;
};

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};

export function registerMessageRequests(
  app: FastifyInstance,
  database: NexusDatabase,
  io: SocketServer,
  options: Options,
) {
  const sql = database.sqlite;
  const rowRead = sql.prepare(
    'SELECT user_id, from_id, declined FROM message_requests WHERE conversation_id=? AND user_id=?',
  );
  const rowsRead = sql.prepare(
    'SELECT user_id, from_id, declined FROM message_requests WHERE conversation_id=?',
  );
  const rowWrite = sql.prepare(`INSERT OR IGNORE INTO message_requests
    (conversation_id, user_id, from_id, declined, created_at) VALUES (?, ?, ?, 0, ?)`);
  const rowDelete = sql.prepare('DELETE FROM message_requests WHERE conversation_id=? AND user_id=?');
  const rowDecline = sql.prepare(
    'UPDATE message_requests SET declined=1 WHERE conversation_id=? AND user_id=?',
  );
  const fromDecline = sql.prepare('UPDATE message_requests SET declined=1 WHERE user_id=? AND from_id=?');
  const pairDelete = sql.prepare(
    'DELETE FROM message_requests WHERE (user_id=? AND from_id=?) OR (user_id=? AND from_id=?)',
  );
  const wroteRead = sql.prepare(`SELECT 1 FROM messages WHERE scope_type='conversation' AND scope_id=?
    AND author_id=? AND deleted_at IS NULL LIMIT 1`);
  const directRead = sql.prepare(`SELECT 1 FROM conversations c
    JOIN conversation_members a ON a.conversation_id=c.id AND a.user_id=?
    JOIN conversation_members b ON b.conversation_id=c.id AND b.user_id=? WHERE c.kind='dm' LIMIT 1`);
  const modeRead = sql.prepare('SELECT mode FROM message_request_rules WHERE user_id=?');
  const modeWrite = sql.prepare(`INSERT INTO message_request_rules (user_id, mode) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET mode=excluded.mode`);

  const mode = (userId: string): MessageRequestMode =>
    (modeRead.get(userId) as { mode: MessageRequestMode } | undefined)?.mode ?? 'requests';
  /** A request row that still counts (friends since: an ordinary chat). */
  const live = (row: Row | undefined) =>
    options.enabled && !!row && !options.areFriends(row.user_id, row.from_id) ? row : null;
  /** Where a direct chat stands for someone: under their Message requests, declined, or (null) an ordinary chat. */
  const state = (conversationId: string, userId: string) => {
    const row = live(rowRead.get(conversationId, userId) as Row | undefined);
    return row ? (row.declined ? 'declined' : 'pending') : null;
  };
  const refusal = (userId: string) =>
    `${options.displayName(userId)} only accepts direct messages from friends.`;

  app.post('/api/message-requests/:id/:answer', async (request) => {
    const userId = options.user(request);
    const { id, answer } = z
      .object({ id: z.string().min(1).max(100), answer: z.enum(['accept', 'decline']) })
      .parse(request.params);
    if (!state(id, userId)) fail(404, 'That message request is gone.');
    (answer === 'accept' ? rowDelete : rowDecline).run(id, userId);
    io.to(`user:${userId}`).emit('navigation:updated');
    return { ok: true };
  });
  app.put('/api/message-requests/rule', async (request) => {
    const userId = options.user(request);
    const input = z
      .object({ mode: z.enum(['requests', 'deny', 'allow']) })
      .strict()
      .parse(request.body);
    modeWrite.run(userId, input.mode);
    return input;
  });

  return {
    state,
    mode,
    /** Shown in someone's chat list: not declined, and a waiting request only once its sender has written. */
    shown(conversationId: string, userId: string) {
      const row = live(rowRead.get(conversationId, userId) as Row | undefined);
      return !row || (!row.declined && !!wroteRead.get(conversationId, row.from_id));
    },
    /** Everyone (but the author) a new message in this chat is still a request for. */
    askedIn(conversationId: string, authorId: string) {
      return (rowsRead.all(conversationId) as Row[]).flatMap((row) =>
        row.user_id !== authorId && live(row) ? [{ userId: row.user_id, declined: !!row.declined }] : [],
      );
    },
    /** Before a new direct chat: refused when the other person allows no new ones from non-friends. */
    refuseNew(fromId: string, toId: string) {
      if (
        options.enabled &&
        !options.areFriends(fromId, toId) &&
        mode(toId) === 'deny' &&
        !directRead.get(fromId, toId)
      )
        fail(403, refusal(toId));
    },
    /** A new direct chat: a request for the other person, unless they're friends or let anyone in. */
    started(conversationId: string, fromId: string, toId: string) {
      if (options.enabled && !options.areFriends(fromId, toId) && mode(toId) !== 'allow')
        rowWrite.run(conversationId, toId, fromId, Date.now());
    },
    /** Before sending into a chat that is still a request for the other person. */
    checkSend(conversationId: string, toId: string) {
      if (state(conversationId, toId) && mode(toId) === 'deny') fail(403, refusal(toId));
    },
    /** Replying counts as accepting (true: it was a request until now). */
    replied: (conversationId: string, userId: string) => rowDelete.run(conversationId, userId).changes > 0,
    /** Blocking someone declines their requests too, so unblocking doesn't bring them back. */
    declineFrom: (userId: string, fromId: string) => fromDecline.run(userId, fromId),
    /** Friends now: whatever was between them is settled for good. */
    forgetBetween: (userId: string, otherId: string) => pairDelete.run(userId, otherId, otherId, userId),
  };
}
export type MessageRequests = ReturnType<typeof registerMessageRequests>;
