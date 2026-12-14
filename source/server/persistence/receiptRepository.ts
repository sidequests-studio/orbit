import type { NexusDatabase } from '../db.js';
import { UNHIDE_UNLESS_PIN } from './hiddenChatsRepository.js';
export class ReceiptScopeError extends Error {
  constructor() {
    super('Messages must belong to this conversation');
    this.name = 'ReceiptScopeError';
  }
}
export interface ReceiptRepository {
  created(messageId: string, conversationId: string, authorId: string): void;
  acknowledge(
    userId: string,
    conversationId: string,
    messageIds: string[],
    read: boolean,
    now: number,
  ): { acknowledged: number; changed: number };
  markChannel(userId: string, channelId: string, now: number): void;
  channelUnread(userId: string, channelId: string): number;
}
export function createReceiptRepository(database: NexusDatabase): ReceiptRepository {
  const unread = database.sqlite.prepare(
    "SELECT COUNT(*) AS n FROM messages WHERE scope_type='channel' AND scope_id=? AND author_id<>? AND deleted_at IS NULL AND created_at>COALESCE((SELECT last_read FROM user_reads WHERE scope_type='channel' AND scope_id=? AND user_id=?),0)",
  );
  const many = <T>(query: string, ...args: (string | number | null)[]) =>
    database.sqlite.prepare(query).all(...args) as T[];
  const run = (query: string, ...args: (string | number | null)[]) =>
    database.sqlite.prepare(query).run(...args);
  return {
    channelUnread: (userId, channelId) =>
      (unread.get(channelId, userId, channelId, userId) as { n: number }).n,
    created(messageId, conversationId, authorId) {
      run(
        'INSERT INTO message_receipts (message_id,user_id) SELECT ?,user_id FROM conversation_members WHERE conversation_id=? AND user_id<>?',
        messageId,
        conversationId,
        authorId,
      );
      // 0.40: a chat hidden behind a PIN stays hidden for that member.
      run(UNHIDE_UNLESS_PIN, conversationId);
    },
    acknowledge(userId, conversationId, messageIds, read, now) {
      const ids = [...new Set(messageIds)];
      const matching = many<{ id: string }>(
        `SELECT id FROM messages WHERE scope_type='conversation' AND scope_id=? AND id IN (${ids.map(() => '?').join(',')})`,
        conversationId,
        ...ids,
      );
      if (matching.length !== ids.length) throw new ReceiptScopeError();
      let changed = 0;
      database.orm.transaction(
        () => {
          for (const messageId of ids) {
            if (read) {
              changed += Number(
                run(
                  'UPDATE message_receipts SET delivered_at=COALESCE(delivered_at,?),read_at=MAX(COALESCE(delivered_at,?),?) WHERE message_id=? AND user_id=? AND read_at IS NULL',
                  now,
                  now,
                  now,
                  messageId,
                  userId,
                ).changes,
              );
              run(
                'UPDATE mention_alerts SET read_at=COALESCE(read_at,?) WHERE message_id=? AND user_id=?',
                now,
                messageId,
                userId,
              );
            } else
              changed += Number(
                run(
                  'UPDATE message_receipts SET delivered_at=? WHERE message_id=? AND user_id=? AND delivered_at IS NULL',
                  now,
                  messageId,
                  userId,
                ).changes,
              );
          }
          if (read) {
            run(
              'UPDATE conversation_members SET last_read=?,manual_unread=0 WHERE conversation_id=? AND user_id=?',
              now,
              conversationId,
              userId,
            );
            run(
              'INSERT INTO user_reads (scope_type,scope_id,user_id,last_read) VALUES (?,?,?,?) ON CONFLICT(scope_type,scope_id,user_id) DO UPDATE SET last_read=excluded.last_read',
              'conversation',
              conversationId,
              userId,
              now,
            );
          }
        },
        { behavior: 'immediate' },
      );
      return { acknowledged: ids.length, changed };
    },
    markChannel(userId, channelId, now) {
      database.orm.transaction(
        () => {
          run(
            'INSERT INTO user_reads (scope_type,scope_id,user_id,last_read) VALUES (?,?,?,?) ON CONFLICT(scope_type,scope_id,user_id) DO UPDATE SET last_read=excluded.last_read',
            'channel',
            channelId,
            userId,
            now,
          );
          run(
            "UPDATE mention_alerts SET read_at=COALESCE(read_at,?) WHERE user_id=? AND message_id IN (SELECT id FROM messages WHERE scope_type='channel' AND scope_id=?)",
            now,
            userId,
            channelId,
          );
        },
        { behavior: 'immediate' },
      );
    },
  };
}
