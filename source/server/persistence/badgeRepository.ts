// 0.40 (feedback 3): unread messages that are meant for you — a mention of you, @everyone, a reply to
// one of your messages, or (in chats) a call. Groups and servers show these as a number; other unread
// messages only as a dot.
import type { NexusDatabase } from '../db.js';

export interface BadgeRepository {
  channelMentions(userId: string, channelId: string): number;
  conversationMentions(userId: string, conversationId: string): number;
}

const forYou = `(EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id=m.id AND mm.user_id=?)
  OR EXISTS (SELECT 1 FROM message_everyone_mentions e WHERE e.message_id=m.id)
  OR EXISTS (SELECT 1 FROM messages p WHERE p.id=m.reply_to AND p.author_id=?
    AND NOT EXISTS (SELECT 1 FROM message_quiet_replies q WHERE q.message_id=m.id)))`;

export function createBadgeRepository(database: NexusDatabase): BadgeRepository {
  const { sqlite } = database;
  const channel = sqlite.prepare(
    `SELECT COUNT(*) AS n FROM messages m
     WHERE m.scope_type='channel' AND m.scope_id=? AND m.author_id<>? AND m.deleted_at IS NULL
       AND m.created_at>COALESCE((SELECT ur.last_read FROM user_reads ur WHERE ur.scope_type='channel' AND ur.scope_id=m.scope_id AND ur.user_id=?),0)
       AND ${forYou}`,
  );
  const conversation = sqlite.prepare(
    `SELECT COUNT(*) AS n FROM messages m
     JOIN message_receipts r ON r.message_id=m.id AND r.user_id=? AND r.read_at IS NULL
     WHERE m.scope_type='conversation' AND m.scope_id=? AND m.author_id<>? AND m.deleted_at IS NULL
       AND (m.kind='call' OR ${forYou})`,
  );
  return {
    channelMentions: (userId, channelId) =>
      (channel.get(channelId, userId, userId, userId, userId) as { n: number }).n,
    conversationMentions: (userId, conversationId) =>
      (conversation.get(userId, conversationId, userId, userId, userId) as { n: number }).n,
  };
}
