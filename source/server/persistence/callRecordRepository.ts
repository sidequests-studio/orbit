import { and, eq, sql } from 'drizzle-orm';
import type { CallHistoryPage, MissedCallItem } from '../../shared/types.js';
import type { NexusDatabase } from '../db.js';
import { callInvitationRecords } from '../schema.js';

export interface CallAttempt {
  invitationId: string;
  callerId: string;
  conversationId: string;
  video: boolean;
  sentAt: number;
  expiresAt: number;
  recipients: { id: string; online: boolean }[];
}
export interface CallRecordRepository {
  recoverPending(now: number): void;
  createAttempt(attempt: CallAttempt): void;
  finish(
    invitationId: string,
    recipientId: string,
    status: 'accepted' | 'declined' | 'missed' | 'cancelled',
    now: number,
  ): boolean;
  /** 0.74.1: someone who was offline when it rang answers on their phone: their "missed" is open again. */
  reopen(invitationId: string, recipientId: string): boolean;
  history(userId: string, before?: string): CallHistoryPage;
}
export class CallHistoryCursorError extends Error {
  readonly statusCode = 400;
  constructor() {
    super('Invalid call history cursor');
  }
}
type CallHistoryRow = {
  invitation_id: string;
  conversation_id: string;
  conversation_name: string | null;
  caller_id: string;
  caller_name: string;
  member_count: number;
  video: number;
  sent_at: number;
  recipient_online: number;
};
export function createCallRecordRepository(database: NexusDatabase): CallRecordRepository {
  const { orm, sqlite } = database;
  const from = `FROM call_invitation_records r
    JOIN conversation_members cm ON cm.conversation_id=r.conversation_id AND cm.user_id=r.recipient_id
    JOIN conversations c ON c.id=r.conversation_id
    JOIN users caller ON caller.id=r.caller_id`;
  const visible = `r.recipient_id=? AND r.status='missed' AND NOT EXISTS (
    SELECT 1 FROM conversation_members member JOIN blocks b ON
      (b.blocker_id=r.recipient_id AND b.blocked_id=member.user_id) OR
      (b.blocked_id=r.recipient_id AND b.blocker_id=member.user_id)
    WHERE member.conversation_id=r.conversation_id AND member.user_id<>r.recipient_id
  )`;
  const cursorQuery = sqlite.prepare(`SELECT r.sent_at ${from} WHERE ${visible} AND r.invitation_id=?`);
  const pageQuery = (cursor: boolean) =>
    sqlite.prepare(`SELECT r.invitation_id,r.conversation_id,c.name AS conversation_name,
    r.caller_id,caller.display_name AS caller_name,r.video,r.sent_at,r.recipient_online,
    (SELECT COUNT(*) FROM conversation_members count_members WHERE count_members.conversation_id=r.conversation_id) AS member_count
    ${from} WHERE ${visible} ${cursor ? 'AND (r.sent_at<? OR (r.sent_at=? AND r.invitation_id<?))' : ''}
    ORDER BY r.sent_at DESC,r.invitation_id DESC LIMIT 31`);
  const firstPage = pageQuery(false),
    nextPage = pageQuery(true);
  return {
    recoverPending(now) {
      orm
        .update(callInvitationRecords)
        .set({
          status: sql`CASE WHEN ${callInvitationRecords.expiresAt}<=${now} THEN 'missed' ELSE 'cancelled' END`,
          resolvedAt: now,
        })
        .where(eq(callInvitationRecords.status, 'pending'))
        .run();
    },
    createAttempt(attempt) {
      if (!attempt.recipients.length) return;
      orm.transaction(
        () => {
          orm
            .insert(callInvitationRecords)
            .values(
              attempt.recipients.map((recipient) => ({
                invitationId: attempt.invitationId,
                recipientId: recipient.id,
                callerId: attempt.callerId,
                conversationId: attempt.conversationId,
                video: Number(attempt.video),
                sentAt: attempt.sentAt,
                expiresAt: attempt.expiresAt,
                status: recipient.online ? ('pending' as const) : ('missed' as const),
                recipientOnline: Number(recipient.online),
                resolvedAt: recipient.online ? null : attempt.sentAt,
              })),
            )
            .run();
        },
        { behavior: 'immediate' },
      );
    },
    finish: (invitationId, recipientId, status, now) =>
      orm
        .update(callInvitationRecords)
        .set({ status, resolvedAt: now })
        .where(
          and(
            eq(callInvitationRecords.invitationId, invitationId),
            eq(callInvitationRecords.recipientId, recipientId),
            eq(callInvitationRecords.status, 'pending'),
          ),
        )
        .run().changes > 0,
    reopen: (invitationId, recipientId) =>
      orm
        .update(callInvitationRecords)
        .set({ status: 'pending', resolvedAt: null })
        .where(
          and(
            eq(callInvitationRecords.invitationId, invitationId),
            eq(callInvitationRecords.recipientId, recipientId),
            eq(callInvitationRecords.status, 'missed'),
          ),
        )
        .run().changes > 0,
    history(userId, before) {
      const cursor = before
        ? (cursorQuery.get(userId, before) as { sent_at: number } | undefined)
        : undefined;
      if (before && !cursor) throw new CallHistoryCursorError();
      const rows = (cursor
        ? nextPage.all(userId, cursor.sent_at, cursor.sent_at, before!)
        : firstPage.all(userId)) as unknown as CallHistoryRow[];
      const items = rows.slice(0, 30).map((row): MissedCallItem => ({
        invitationId: row.invitation_id,
        conversationId: row.conversation_id,
        conversationName:
          row.conversation_name || (row.member_count > 2 ? 'Group conversation' : row.caller_name),
        callerId: row.caller_id,
        callerName: row.caller_name,
        video: !!row.video,
        sentAt: row.sent_at,
        reason: row.recipient_online ? 'unanswered' : 'offline',
      }));
      const hasMore = rows.length > 30;
      const last = items.at(-1);
      return {
        items,
        hasMore,
        nextCursor: hasMore ? last!.invitationId : null,
        ...(last ? { rangeEnd: { time: last.sentAt, ids: [last.invitationId] } } : {}),
      };
    },
  };
}
