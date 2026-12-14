import { and, eq, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { NexusDatabase } from '../db.js';
import { channels, conversationMembers, conversations, serverMembers, servers, users } from '../schema.js';

export interface NotificationSources {
  channels: { id: string; name: string; serverId: string; serverName: string }[];
  conversations: { id: string; name: string | null; others: { id: string; displayName: string }[] }[];
}
export interface NotificationFilters {
  before?: string;
  unread?: boolean;
  mentions?: boolean;
  summary?: boolean;
  /** 0.40: only messages meant for you (your mention, @everyone, a reply to you), after your last "Clear all". */
  forYou?: boolean;
}
export interface NotificationRow {
  id: string;
  scope_type: 'channel' | 'conversation';
  scope_id: string;
  unread: number;
  mentioned: number;
  sort_at: number;
}
export interface NotificationRepository {
  sources(userId: string): NotificationSources;
  /** 0.40: "Clear all" in the inbox: hides everything up to now and settles mention badges. */
  clear(userId: string, now: number): void;
  page(
    userId: string,
    visible: { channelIds: string[]; conversationIds: string[] },
    filters: NotificationFilters,
  ): {
    rows: NotificationRow[];
    unreadCount: number;
    hasMore: boolean;
    nextCursor: string | null;
  };
}
export class NotificationCursorError extends Error {
  readonly statusCode = 400;
  constructor() {
    super('Invalid notification cursor');
  }
}

export function createNotificationRepository(database: NexusDatabase): NotificationRepository {
  const { orm, sqlite } = database;
  const first = alias(conversationMembers, 'viewer_membership');
  const channelSources = orm
    .select({ id: channels.id, name: channels.name, serverId: channels.serverId, serverName: servers.name })
    .from(channels)
    .innerJoin(servers, eq(servers.id, channels.serverId))
    .innerJoin(serverMembers, eq(serverMembers.serverId, servers.id))
    .where(and(eq(serverMembers.userId, sql.placeholder('userId')), eq(channels.type, 'text')))
    .prepare();
  const conversationSources = orm
    .select({ id: conversations.id, name: conversations.name })
    .from(conversations)
    .innerJoin(conversationMembers, eq(conversationMembers.conversationId, conversations.id))
    .where(and(eq(conversationMembers.userId, sql.placeholder('userId')), eq(conversationMembers.hidden, 0)))
    .prepare();
  const others = orm
    .select({
      conversationId: conversationMembers.conversationId,
      id: users.id,
      displayName: users.displayName,
    })
    .from(conversationMembers)
    .innerJoin(first, eq(first.conversationId, conversationMembers.conversationId))
    .innerJoin(users, eq(users.id, conversationMembers.userId))
    .where(
      and(
        eq(first.userId, sql.placeholder('userId')),
        eq(first.hidden, 0),
        ne(conversationMembers.userId, sql.placeholder('userId')),
      ),
    )
    .orderBy(users.displayName, users.id)
    .prepare();
  return {
    sources(userId) {
      const grouped = new Map<string, { id: string; displayName: string }[]>();
      for (const member of others.all({ userId })) {
        const group = grouped.get(member.conversationId) ?? [];
        group.push({ id: member.id, displayName: member.displayName });
        grouped.set(member.conversationId, group);
      }
      return {
        channels: channelSources.all({ userId }),
        conversations: conversationSources
          .all({ userId })
          .map((conversation) => ({ ...conversation, others: grouped.get(conversation.id) ?? [] })),
      };
    },
    clear(userId, now) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        sqlite
          .prepare(
            'INSERT INTO notification_clears (user_id, cleared_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET cleared_at=excluded.cleared_at',
          )
          .run(userId, now);
        sqlite
          .prepare('UPDATE mention_alerts SET read_at=COALESCE(read_at,?) WHERE user_id=?')
          .run(now, userId);
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    page(userId, visible, filters) {
      if (!visible.channelIds.length && !visible.conversationIds.length) {
        if (filters.before) throw new NotificationCursorError();
        return { rows: [], unreadCount: 0, hasMore: false, nextCursor: null };
      }
      // SQLite-specific bounded list binding lives inside this adapter.
      const inScope =
        "((m.scope_type='channel' AND m.scope_id IN (SELECT value FROM json_each(?))) OR (m.scope_type='conversation' AND m.scope_id IN (SELECT value FROM json_each(?))))";
      // Call entries are timeline events, not notifications (the Calls tab covers them).
      let eligible = `m.deleted_at IS NULL AND m.kind='text' AND m.author_id<>? AND ${inScope} AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=m.author_id) OR (b.blocker_id=m.author_id AND b.blocked_id=?))`;
      const eligibleParams: (string | number)[] = [
        userId,
        JSON.stringify(visible.channelIds),
        JSON.stringify(visible.conversationIds),
        userId,
        userId,
      ];
      if (filters.forYou) {
        eligible += ` AND (EXISTS (SELECT 1 FROM mention_alerts fa JOIN message_mentions fm ON fm.message_id=fa.message_id AND fm.user_id=fa.user_id WHERE fa.message_id=m.id AND fa.user_id=?) OR EXISTS (SELECT 1 FROM message_everyone_mentions fe WHERE fe.message_id=m.id) OR EXISTS (SELECT 1 FROM messages parent WHERE parent.id=m.reply_to AND parent.author_id=? AND NOT EXISTS (SELECT 1 FROM message_quiet_replies q WHERE q.message_id=m.id))) AND m.created_at>COALESCE((SELECT nc.cleared_at FROM notification_clears nc WHERE nc.user_id=?),0)`;
        eligibleParams.push(userId, userId, userId);
      }
      const unread =
        "(CASE WHEN m.scope_type='channel' THEN m.created_at>COALESCE((SELECT ur.last_read FROM user_reads ur WHERE ur.scope_type='channel' AND ur.scope_id=m.scope_id AND ur.user_id=?),0) ELSE EXISTS (SELECT 1 FROM message_receipts mr WHERE mr.message_id=m.id AND mr.user_id=? AND mr.read_at IS NULL) END OR EXISTS (SELECT 1 FROM mention_alerts ma JOIN message_mentions mm ON mm.message_id=ma.message_id AND mm.user_id=ma.user_id WHERE ma.message_id=m.id AND ma.user_id=? AND ma.read_at IS NULL))";
      const unreadParams = [userId, userId, userId];
      const unreadCount = (
        sqlite
          .prepare(`SELECT COUNT(*) AS n FROM messages m WHERE ${eligible} AND (${unread})`)
          .get(...eligibleParams, ...unreadParams) as { n: number }
      ).n;
      if (filters.summary) return { rows: [], unreadCount, hasMore: false, nextCursor: null };
      const mentionJoin = filters.mentions
        ? 'JOIN mention_alerts ma ON ma.message_id=m.id AND ma.user_id=?'
        : '';
      const mentionParams = filters.mentions ? [userId] : [];
      const activeMention = filters.mentions
        ? 'AND EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id=m.id AND mm.user_id=ma.user_id)'
        : '';
      const sortTime = filters.mentions ? 'ma.created_at' : 'm.created_at';
      const cursor = filters.before
        ? (sqlite
            .prepare(
              `SELECT ${sortTime} AS created_at FROM messages m ${mentionJoin} WHERE m.id=? AND ${eligible} ${activeMention}`,
            )
            .get(...mentionParams, filters.before, ...eligibleParams) as { created_at: number } | undefined)
        : undefined;
      if (filters.before && !cursor) throw new NotificationCursorError();
      const cursorSql = cursor ? `AND (${sortTime}<? OR (${sortTime}=? AND m.id<?))` : '';
      // A personal mention, or @everyone (session 5).
      const mentioned =
        '(EXISTS (SELECT 1 FROM mention_alerts alert JOIN message_mentions mm ON mm.message_id=alert.message_id AND mm.user_id=alert.user_id WHERE alert.message_id=m.id AND alert.user_id=?) OR EXISTS (SELECT 1 FROM message_everyone_mentions everyone WHERE everyone.message_id=m.id))';
      const rows = sqlite
        .prepare(
          `SELECT m.id,m.scope_type,m.scope_id,${sortTime} AS sort_at,${unread} AS unread,${mentioned} AS mentioned FROM messages m ${mentionJoin} WHERE ${eligible} ${activeMention} ${cursorSql} ${filters.unread ? `AND (${unread})` : ''} ORDER BY ${sortTime} DESC,m.id DESC LIMIT 31`,
        )
        .all(
          ...unreadParams,
          userId,
          ...mentionParams,
          ...eligibleParams,
          ...(cursor ? [cursor.created_at, cursor.created_at, filters.before!] : []),
          ...(filters.unread ? unreadParams : []),
        ) as unknown as NotificationRow[];
      const hasMore = rows.length > 30;
      return { rows: rows.slice(0, 30), unreadCount, hasMore, nextCursor: hasMore ? rows[29].id : null };
    },
  };
}
