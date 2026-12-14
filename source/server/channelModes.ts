import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ForumPost, Message, ThreadSummary } from '../shared/types.js';
import type { NexusDatabase } from './db.js';

/**
 * 0.59 (#1, #2, #6, #21): channel modes — forums (every message is a post with its own thread), slow mode,
 * read-only channels and announcement channels with a "Got it" button. Owners and admins set them; they always
 * post, never wait.
 */
export type ChannelModes = { forum: boolean; announcement: boolean; readOnly: boolean; slowMode: number };
const NONE: ChannelModes = { forum: false, announcement: false, readOnly: false, slowMode: 0 };
export const SLOW_MODE_CHOICES = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600];
export const MAX_TITLE = 100;
type ModeRow = { forum: number; announcement: number; read_only: number; slow_mode: number };
type ScopeType = 'channel' | 'conversation';
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};

export function registerChannelModes(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    /** The channel's server, or undefined when there's no such channel. */
    serverOf: (channelId: string) => string | undefined;
    isAdmin: (userId: string, serverId: string) => boolean;
    requireAccess: (userId: string, type: ScopeType, id: string) => void;
    canReact: (userId: string, channelId: string) => boolean;
    message: (id: string, viewerId: string) => Message;
    changed: (serverId: string) => void;
    messageChanged: (messageId: string) => void;
  },
) {
  const sql = database.sqlite;
  const readModes = sql.prepare(
    'SELECT forum, announcement, read_only, slow_mode FROM channel_modes WHERE channel_id=?',
  );
  const writeModes = sql.prepare(
    `INSERT INTO channel_modes (channel_id, forum, announcement, read_only, slow_mode) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(channel_id) DO UPDATE SET forum=excluded.forum, announcement=excluded.announcement,
       read_only=excluded.read_only, slow_mode=excluded.slow_mode`,
  );
  const readTitle = sql.prepare('SELECT title FROM message_titles WHERE message_id=?');
  const writeTitle = sql.prepare(
    'INSERT INTO message_titles (message_id, title) VALUES (?, ?) ON CONFLICT(message_id) DO UPDATE SET title=excluded.title',
  );
  const ackRows = sql.prepare('SELECT user_id FROM message_acks WHERE message_id=? ORDER BY at, user_id');
  const ackAdd = sql.prepare('INSERT OR IGNORE INTO message_acks (message_id, user_id, at) VALUES (?, ?, ?)');
  const ackRemove = sql.prepare('DELETE FROM message_acks WHERE message_id=? AND user_id=?');
  const messageRow = sql.prepare(
    'SELECT scope_type, scope_id, author_id, thread_root_id, deleted_at, kind FROM messages WHERE id=?',
  );
  const postsQuery = sql.prepare(
    `SELECT m.id,
       (SELECT COUNT(*) FROM messages r WHERE r.thread_root_id=m.id AND r.deleted_at IS NULL) AS replies,
       COALESCE((SELECT MAX(r.created_at) FROM messages r WHERE r.thread_root_id=m.id AND r.deleted_at IS NULL),
         m.created_at) AS last
     FROM messages m
     WHERE m.scope_type='channel' AND m.scope_id=? AND m.thread_root_id IS NULL AND m.deleted_at IS NULL
       AND m.kind='text'
     ORDER BY last DESC, m.id DESC LIMIT ? OFFSET ?`,
  );
  const threadsQuery = sql.prepare(
    `SELECT r.thread_root_id AS id, COUNT(*) AS replies, MAX(r.created_at) AS last
     FROM messages r JOIN messages root ON root.id=r.thread_root_id AND root.deleted_at IS NULL
     WHERE r.scope_type=? AND r.scope_id=? AND r.thread_root_id IS NOT NULL AND r.deleted_at IS NULL
     GROUP BY r.thread_root_id ORDER BY last DESC LIMIT 50`,
  );

  const modes = (channelId: string): ChannelModes => {
    const row = readModes.get(channelId) as ModeRow | undefined;
    return row
      ? {
          forum: !!row.forum,
          announcement: !!row.announcement,
          readOnly: !!row.read_only,
          slowMode: row.slow_mode,
        }
      : NONE;
  };
  // Slow mode: when each person last posted in each channel (memory only — a restart forgives everyone).
  const lastSent = new Map<string, number>();

  app.put('/api/channels/:id/mode', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const serverId = options.serverOf(id) ?? fail(404, 'Channel not found');
    if (!options.isAdmin(userId, serverId)) fail(403, 'Administrator permission required');
    const body = z
      .object({
        forum: z.boolean().optional(),
        announcement: z.boolean().optional(),
        readOnly: z.boolean().optional(),
        slowMode: z
          .number()
          .int()
          .refine((value) => SLOW_MODE_CHOICES.includes(value))
          .optional(),
      })
      .strict()
      .parse(request.body);
    const next = { ...modes(id), ...body };
    // A forum's posts are threads; announcements are one post after another. Not both.
    if (next.forum && next.announcement)
      fail(400, 'A channel can be a forum or an announcement channel, not both.');
    writeModes.run(id, +next.forum, +next.announcement, +next.readOnly, next.slowMode);
    options.changed(serverId);
    return next;
  });

  app.get('/api/channels/:id/posts', async (request): Promise<{ items: ForumPost[]; hasMore: boolean }> => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    options.requireAccess(userId, 'channel', id);
    const { offset, limit } = z
      .object({
        offset: z.coerce.number().int().min(0).max(100_000).default(0),
        limit: z.coerce.number().int().min(1).max(50).default(30),
      })
      .parse(request.query);
    const rows = postsQuery.all(id, limit + 1, offset) as { id: string; replies: number; last: number }[];
    return {
      items: rows.slice(0, limit).map((row) => ({
        message: options.message(row.id, userId),
        replyCount: row.replies,
        lastActivityAt: row.last,
      })),
      hasMore: rows.length > limit,
    };
  });

  app.get('/api/messages/:type/:id/threads', async (request): Promise<ThreadSummary[]> => {
    const userId = options.user(request);
    const { type, id } = z
      .object({ type: z.enum(['channel', 'conversation']), id: z.string().uuid() })
      .parse(request.params);
    options.requireAccess(userId, type, id);
    const rows = threadsQuery.all(type, id) as { id: string; replies: number; last: number }[];
    return rows.map((row) => ({
      root: options.message(row.id, userId),
      replyCount: row.replies,
      lastReplyAt: row.last,
    }));
  });

  app.post('/api/messages/:id/ack', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { done } = z.object({ done: z.boolean() }).strict().parse(request.body);
    const row = messageRow.get(id) as
      | {
          scope_type: ScopeType;
          scope_id: string;
          author_id: string;
          thread_root_id: string | null;
          deleted_at: number | null;
          kind: string;
        }
      | undefined;
    if (!row || row.deleted_at !== null) fail(404, 'Message not found');
    options.requireAccess(userId, row!.scope_type, row!.scope_id);
    if (row!.scope_type !== 'channel' || row!.thread_root_id || !modes(row!.scope_id).announcement)
      fail(400, 'Only announcements have "Got it".');
    if (row!.author_id === userId) fail(400, 'You wrote this announcement.');
    if (!options.canReact(userId, row!.scope_id)) fail(403, 'You cannot answer in this channel');
    if (done) ackAdd.run(id, userId, Date.now());
    else ackRemove.run(id, userId);
    options.messageChanged(id);
    return options.message(id, userId);
  });

  return {
    modes,
    /** Why this person can't post here (read-only or announcements), or null. */
    postRefusal(userId: string, channelId: string, serverId: string) {
      const mode = modes(channelId);
      if ((mode.readOnly || mode.announcement) && !options.isAdmin(userId, serverId))
        return mode.announcement
          ? 'Only owners and admins post announcements here.'
          : 'This channel is read-only. Only owners and admins post here.';
      return null;
    },
    /** Slow mode: refuses (429) while this person must still wait; owners and admins never wait. */
    checkSlowMode(userId: string, channelId: string, serverId: string, now = Date.now()) {
      const seconds = modes(channelId).slowMode;
      if (!seconds || options.isAdmin(userId, serverId)) return;
      const last = lastSent.get(`${userId}:${channelId}`) ?? 0;
      const wait = Math.ceil((last + seconds * 1000 - now) / 1000);
      if (wait > 0) fail(429, `Slow mode is on — you can send again in ${wait} s.`);
    },
    noteSent(userId: string, channelId: string, now = Date.now()) {
      if (!modes(channelId).slowMode) return;
      lastSent.set(`${userId}:${channelId}`, now);
      if (lastSent.size > 20_000) lastSent.delete(lastSent.keys().next().value!);
    },
    title(messageId: string) {
      return (readTitle.get(messageId) as { title: string } | undefined)?.title ?? null;
    },
    setTitle(messageId: string, title: string) {
      writeTitle.run(messageId, title.slice(0, MAX_TITLE));
    },
    /** "Got it" on announcements (root messages in announcement channels). */
    acks(messageId: string, channelId: string, viewerId: string) {
      if (!modes(channelId).announcement) return undefined;
      const userIds = (ackRows.all(messageId) as { user_id: string }[]).map((row) => row.user_id);
      return { count: userIds.length, mine: userIds.includes(viewerId), userIds };
    },
  };
}
