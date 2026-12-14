import { and, desc, eq, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { NexusDatabase } from '../db.js';
import { blocks, conversationMembers, conversations } from '../schema.js';

export interface ConversationPatch {
  name?: string;
  muted?: boolean;
  hidden?: boolean;
}
export interface ConversationSummary {
  id: string;
  name: string | null;
  kind: 'dm' | 'group';
  muted: boolean;
  hidden: boolean;
  memberIds: string[];
  unread: number;
  /** 0.40: who owns a group chat (null for direct chats and very old groups). */
  ownerId: string | null;
  iconPath: string | null;
  /** 0.50: newest message time (or when the chat began), so chats sort by latest activity. */
  lastMessageAt: number;
}
/** Unread messages for a member: their manual "mark unread" or the messages they haven't read (and mentions of them). */
const unreadSql = (userId: string) => sql<number>`max(${conversationMembers.manualUnread}, (
          SELECT COUNT(DISTINCT m.id) FROM messages m
          JOIN message_receipts r ON r.message_id=m.id AND r.user_id=${userId}
          WHERE m.scope_type='conversation' AND m.scope_id=${conversations.id} AND m.deleted_at IS NULL
          AND (r.read_at IS NULL OR EXISTS (
            SELECT 1 FROM mention_alerts ma JOIN message_mentions mm
            ON mm.message_id=ma.message_id AND mm.user_id=ma.user_id
            WHERE ma.message_id=m.id AND ma.user_id=${userId} AND ma.read_at IS NULL
          ))
        ))`;

export interface ConversationRepository {
  hasMember(id: string, userId: string): boolean;
  kind(id: string): 'dm' | 'group' | undefined;
  memberIds(id: string): string[];
  idsForUser(userId: string): string[];
  list(userId: string): ConversationSummary[];
  /** 0.79: one chat's unread count for this member, by the same rule as `list` (0 if they aren't in it). */
  unreadFor(userId: string, conversationId: string): number;
  blockedBetween(firstId: string, secondId: string): boolean;
  blockedIds(userId: string): string[];
  start(
    record: { id: string; name: string | null; memberIds: string[]; createdAt: number },
    userId: string,
  ): { id: string; created: boolean };
  patch(id: string, userId: string, patch: ConversationPatch): void;
  leave(id: string, userId: string): void;
  markUnread(id: string, userId: string): void;
  block(userId: string, blockedId: string): string[];
  unblock(userId: string, blockedId: string): void;
}
export class ConversationStorageError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export function createConversationRepository(database: NexusDatabase): ConversationRepository {
  const { orm } = database;
  const memberWhere = (id: string, userId: string) =>
    and(eq(conversationMembers.conversationId, id), eq(conversationMembers.userId, userId));
  const membership = orm
    .select({ id: conversationMembers.conversationId })
    .from(conversationMembers)
    .where(
      and(
        eq(conversationMembers.conversationId, sql.placeholder('id')),
        eq(conversationMembers.userId, sql.placeholder('userId')),
      ),
    )
    .prepare();
  const memberQuery = orm
    .select({ id: conversationMembers.userId })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, sql.placeholder('id')))
    .prepare();
  const idsQuery = orm
    .select({ id: conversationMembers.conversationId })
    .from(conversationMembers)
    .where(eq(conversationMembers.userId, sql.placeholder('userId')))
    .prepare();
  const kindQuery = orm
    .select({ kind: conversations.kind })
    .from(conversations)
    .where(eq(conversations.id, sql.placeholder('id')))
    .prepare();
  const blockedQuery = orm
    .select({ id: blocks.blockedId })
    .from(blocks)
    .where(
      or(
        and(
          eq(blocks.blockerId, sql.placeholder('firstId')),
          eq(blocks.blockedId, sql.placeholder('secondId')),
        ),
        and(
          eq(blocks.blockerId, sql.placeholder('secondId')),
          eq(blocks.blockedId, sql.placeholder('firstId')),
        ),
      ),
    )
    .limit(1)
    .prepare();
  const first = alias(conversationMembers, 'first_member');
  const second = alias(conversationMembers, 'second_member');
  const sharedQuery = orm
    .select({ id: first.conversationId })
    .from(first)
    .innerJoin(second, eq(second.conversationId, first.conversationId))
    .where(and(eq(first.userId, sql.placeholder('userId')), eq(second.userId, sql.placeholder('otherId'))))
    .prepare();
  const dmQuery = orm
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(first, eq(first.conversationId, conversations.id))
    .innerJoin(second, eq(second.conversationId, conversations.id))
    .where(
      and(
        eq(conversations.kind, 'dm'),
        eq(first.userId, sql.placeholder('userId')),
        eq(second.userId, sql.placeholder('otherId')),
      ),
    )
    .limit(1)
    .prepare();

  return {
    hasMember: (id, userId) => !!membership.get({ id, userId }),
    kind: (id) => kindQuery.get({ id })?.kind,
    memberIds: (id) => memberQuery.all({ id }).map((member) => member.id),
    idsForUser: (userId) => idsQuery.all({ userId }).map((conversation) => conversation.id),
    blockedBetween: (firstId, secondId) => !!blockedQuery.get({ firstId, secondId }),
    blockedIds: (userId) =>
      orm
        .select({ id: blocks.blockedId })
        .from(blocks)
        .where(eq(blocks.blockerId, userId))
        .all()
        .map((block) => block.id),
    unreadFor(userId, conversationId) {
      const row = orm
        .select({ unread: unreadSql(userId) })
        .from(conversations)
        .innerJoin(conversationMembers, eq(conversationMembers.conversationId, conversations.id))
        .where(and(eq(conversationMembers.userId, userId), eq(conversations.id, conversationId)))
        .get();
      return row?.unread ?? 0;
    },
    list(userId) {
      const rows = orm
        .select({
          id: conversations.id,
          name: conversations.name,
          kind: conversations.kind,
          ownerId: conversations.ownerId,
          iconPath: conversations.iconPath,
          lastMessageAt: sql<number>`COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.scope_type='conversation' AND m.scope_id=${conversations.id} AND m.deleted_at IS NULL), ${conversations.createdAt})`,
          muted: conversationMembers.muted,
          hidden: conversationMembers.hidden,
          unread: unreadSql(userId),
        })
        .from(conversations)
        .innerJoin(conversationMembers, eq(conversationMembers.conversationId, conversations.id))
        .where(eq(conversationMembers.userId, userId))
        .orderBy(desc(conversations.createdAt), desc(conversations.id))
        .all();
      if (!rows.length) return [];
      const members = orm
        .select({ conversationId: conversationMembers.conversationId, userId: conversationMembers.userId })
        .from(conversationMembers)
        .innerJoin(first, eq(first.conversationId, conversationMembers.conversationId))
        .where(eq(first.userId, userId))
        .all();
      const grouped = new Map<string, string[]>();
      for (const member of members) {
        const group = grouped.get(member.conversationId) ?? [];
        group.push(member.userId);
        grouped.set(member.conversationId, group);
      }
      return rows.map((row) => ({
        ...row,
        muted: !!row.muted,
        hidden: !!row.hidden,
        memberIds: grouped.get(row.id) ?? [],
      }));
    },
    start(record, userId) {
      return orm.transaction(
        () => {
          if (record.memberIds.length === 2) {
            const otherId = record.memberIds.find((id) => id !== userId)!;
            const existing = dmQuery.get({ userId, otherId });
            if (existing) {
              orm
                .update(conversationMembers)
                .set({ hidden: 0 })
                .where(memberWhere(existing.id, userId))
                .run();
              return { id: existing.id, created: false };
            }
          }
          orm
            .insert(conversations)
            .values({
              id: record.id,
              // 0.81.1 (security): only groups have a name. A direct chat's was a title its starter picked, shown
              // to the other person instead of who wrote, that nobody could change.
              name: record.memberIds.length === 2 ? null : record.name,
              kind: record.memberIds.length === 2 ? 'dm' : 'group',
              createdAt: record.createdAt,
              // 0.40: whoever starts a group owns it.
              ownerId: record.memberIds.length === 2 ? null : userId,
            })
            .run();
          orm
            .insert(conversationMembers)
            .values(record.memberIds.map((memberId) => ({ conversationId: record.id, userId: memberId })))
            .run();
          return { id: record.id, created: true };
        },
        { behavior: 'immediate' },
      );
    },
    patch(id, userId, patch) {
      orm.transaction(
        () => {
          if (patch.name !== undefined) {
            if (kindQuery.get({ id })?.kind !== 'group')
              throw new ConversationStorageError('Only groups can be renamed');
            orm.update(conversations).set({ name: patch.name }).where(eq(conversations.id, id)).run();
          }
          const settings = {
            ...(patch.muted !== undefined ? { muted: Number(patch.muted) } : {}),
            ...(patch.hidden !== undefined ? { hidden: Number(patch.hidden) } : {}),
          };
          if (Object.keys(settings).length)
            orm.update(conversationMembers).set(settings).where(memberWhere(id, userId)).run();
        },
        { behavior: 'immediate' },
      );
    },
    leave(id, userId) {
      orm.transaction(
        () => {
          if (kindQuery.get({ id })?.kind !== 'group')
            throw new ConversationStorageError('Hide a direct message instead');
          orm.delete(conversationMembers).where(memberWhere(id, userId)).run();
        },
        { behavior: 'immediate' },
      );
    },
    markUnread: (id, userId) => {
      orm.update(conversationMembers).set({ manualUnread: 1 }).where(memberWhere(id, userId)).run();
    },
    block(userId, blockedId) {
      return orm.transaction(
        () => {
          orm.insert(blocks).values({ blockerId: userId, blockedId }).onConflictDoNothing().run();
          return sharedQuery.all({ userId, otherId: blockedId }).map((row) => row.id);
        },
        { behavior: 'immediate' },
      );
    },
    unblock: (userId, blockedId) => {
      orm
        .delete(blocks)
        .where(and(eq(blocks.blockerId, userId), eq(blocks.blockedId, blockedId)))
        .run();
    },
  };
}
