import { and, asc, count, countDistinct, desc, eq, gt, gte, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { NexusDatabase } from '../db.js';
import { messageReceipts, messages, pins, reactions } from '../schema.js';

/** Different emojis one message can carry (like Discord's 20). */
export const MAX_REACTION_EMOJIS = 20;

const columns = {
  id: messages.id,
  scope_type: messages.scopeType,
  scope_id: messages.scopeId,
  thread_root_id: messages.threadRootId,
  author_id: messages.authorId,
  body: messages.body,
  reply_to: messages.replyTo,
  forwarded_from: messages.forwardedFrom,
  client_nonce: messages.clientNonce,
  created_at: messages.createdAt,
  edited_at: messages.editedAt,
  deleted_at: messages.deletedAt,
  kind: messages.kind,
};
export type StoredMessage = {
  id: string;
  scope_type: 'channel' | 'conversation';
  scope_id: string;
  thread_root_id: string | null;
  author_id: string;
  body: string;
  reply_to: string | null;
  forwarded_from: string | null;
  client_nonce: string | null;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
  /** 'call' entries are written only by the conversation call repository. */
  kind: 'text' | 'call';
};
export type HistoryScope = { type: 'channel' | 'conversation'; id: string } | { rootId: string };
export type HistoryCursor = { before?: string; after?: string; around?: string };
export type HistoryPage = { ids: string[]; hasMore: boolean; hasMoreBefore: boolean; hasMoreAfter: boolean };
export class HistoryCursorError extends Error {
  constructor() {
    super('Invalid history cursor');
    this.name = 'HistoryCursorError';
  }
}
export interface MessageRepository {
  find(id: string): StoredMessage | undefined;
  active(id: string): StoredMessage | undefined;
  create(record: StoredMessage, writeReferences: () => string[]): string[];
  edit(id: string, body: string, now: number, rewriteMentions: () => string[]): string[];
  remove(id: string, now: number, revokeReferences: () => string[]): string[];
  withPin(id: string): (StoredMessage & { pinned: string | null }) | undefined;
  byNonce(
    authorId: string,
    type: 'channel' | 'conversation',
    scopeId: string,
    nonce: string,
  ): StoredMessage | undefined;
  replyCount(rootId: string): number;
  deliveryCounts(id: string): { recipientCount: number; deliveredCount: number; readCount: number };
  reactions(id: string, viewerId: string): { emoji: string; count: number; mine: boolean }[];
  history(scope: HistoryScope, cursor: HistoryCursor): HistoryPage;
  /** 0.81 (Day 1, gap day): the first message of a chat on or after a time (not thread replies or deleted ones). */
  firstFrom(type: 'channel' | 'conversation', id: string, time: number): string | undefined;
  /** False when the emoji would be one more than MAX_REACTION_EMOJIS different ones on the message (nothing changes). */
  toggleReaction(id: string, userId: string, emoji: string): boolean;
  togglePin(id: string, userId: string, now: number): void;
  pinnedIds(type: 'channel' | 'conversation', id: string): string[];
}

export function createMessageRepository(database: NexusDatabase): MessageRepository {
  const { orm } = database;
  const find = orm
    .select(columns)
    .from(messages)
    .where(eq(messages.id, sql.placeholder('id')))
    .prepare();
  const active = orm
    .select(columns)
    .from(messages)
    .where(and(eq(messages.id, sql.placeholder('id')), isNull(messages.deletedAt)))
    .prepare();
  const withPin = orm
    .select({ ...columns, pinned: pins.messageId })
    .from(messages)
    .leftJoin(pins, eq(pins.messageId, messages.id))
    .where(eq(messages.id, sql.placeholder('id')))
    .prepare();
  const nonceQuery = orm
    .select(columns)
    .from(messages)
    .where(
      and(
        eq(messages.authorId, sql.placeholder('authorId')),
        eq(messages.scopeType, sql.placeholder('type')),
        eq(messages.scopeId, sql.placeholder('scopeId')),
        eq(messages.clientNonce, sql.placeholder('nonce')),
      ),
    )
    .prepare();
  const replyCount = orm
    .select({ n: count() })
    .from(messages)
    .where(and(eq(messages.threadRootId, sql.placeholder('rootId')), isNull(messages.deletedAt)))
    .prepare();
  const delivery = orm
    .select({
      recipientCount: count(),
      deliveredCount: count(messageReceipts.deliveredAt),
      readCount: count(messageReceipts.readAt),
    })
    .from(messageReceipts)
    .where(eq(messageReceipts.messageId, sql.placeholder('id')))
    .prepare();
  const reactionList = orm
    .select({
      emoji: reactions.emoji,
      count: count(),
      mine: sql<number>`max(case when ${reactions.userId} = ${sql.placeholder('viewerId')} then 1 else 0 end)`,
    })
    .from(reactions)
    .where(eq(reactions.messageId, sql.placeholder('id')))
    .groupBy(reactions.emoji)
    .prepare();
  const scopeCondition = (scope: HistoryScope) =>
    'rootId' in scope
      ? eq(messages.threadRootId, scope.rootId)
      : and(
          eq(messages.scopeType, scope.type),
          eq(messages.scopeId, scope.id),
          isNull(messages.threadRootId),
        )!;
  const pageIds = (
    scope: SQL,
    cursor: StoredMessage | undefined,
    direction: 'before' | 'after',
    limit: number,
  ) => {
    const comparison =
      cursor &&
      (direction === 'after'
        ? or(
            gt(messages.createdAt, cursor.created_at),
            and(eq(messages.createdAt, cursor.created_at), gt(messages.id, cursor.id)),
          )
        : or(
            lt(messages.createdAt, cursor.created_at),
            and(eq(messages.createdAt, cursor.created_at), lt(messages.id, cursor.id)),
          ));
    return orm
      .select({ id: messages.id })
      .from(messages)
      .where(and(scope, comparison))
      .orderBy(
        direction === 'after' ? asc(messages.createdAt) : desc(messages.createdAt),
        direction === 'after' ? asc(messages.id) : desc(messages.id),
      )
      .limit(limit)
      .all()
      .map((row) => row.id);
  };
  const insert = (record: StoredMessage) => {
    orm
      .insert(messages)
      .values({
        id: record.id,
        scopeType: record.scope_type,
        scopeId: record.scope_id,
        threadRootId: record.thread_root_id,
        authorId: record.author_id,
        body: record.body,
        replyTo: record.reply_to,
        forwardedFrom: record.forwarded_from,
        clientNonce: record.client_nonce,
        createdAt: record.created_at,
        editedAt: record.edited_at,
        deletedAt: record.deleted_at,
        kind: record.kind,
      })
      .run();
  };
  return {
    find(id) {
      return find.get({ id });
    },
    active(id) {
      return active.get({ id });
    },
    create(record, writeReferences) {
      return orm.transaction(
        () => {
          insert(record);
          return writeReferences();
        },
        { behavior: 'immediate' },
      );
    },
    edit(id, body, now, rewriteMentions) {
      return orm.transaction(
        () => {
          orm.update(messages).set({ body, editedAt: now }).where(eq(messages.id, id)).run();
          return rewriteMentions();
        },
        { behavior: 'immediate' },
      );
    },
    remove(id, now, revokeReferences) {
      return orm.transaction(
        () => {
          orm.update(messages).set({ body: '', deletedAt: now }).where(eq(messages.id, id)).run();
          const sources = revokeReferences();
          orm.delete(reactions).where(eq(reactions.messageId, id)).run();
          orm.delete(pins).where(eq(pins.messageId, id)).run();
          return sources;
        },
        { behavior: 'immediate' },
      );
    },
    withPin(id) {
      return withPin.get({ id });
    },
    byNonce(authorId, type, scopeId, nonce) {
      return nonceQuery.get({ authorId, type, scopeId, nonce });
    },
    replyCount(rootId) {
      return replyCount.get({ rootId })?.n ?? 0;
    },
    deliveryCounts(id) {
      return delivery.get({ id })!;
    },
    reactions(id, viewerId) {
      return reactionList.all({ id, viewerId }).map((row) => ({ ...row, mine: !!row.mine }));
    },
    history(scope, { before, after, around }) {
      const condition = scopeCondition(scope);
      const cursorId = before ?? after ?? around;
      const cursor = cursorId
        ? orm
            .select(columns)
            .from(messages)
            .where(and(eq(messages.id, cursorId), condition))
            .get()
        : undefined;
      if (cursorId && !cursor) throw new HistoryCursorError();
      if (around) {
        const older = pageIds(condition, cursor, 'before', 50);
        const newer = pageIds(condition, cursor, 'after', 50);
        let beforeCount = Math.min(25, older.length);
        let afterCount = Math.min(24, newer.length);
        let remaining = 49 - beforeCount - afterCount;
        const moreBefore = Math.min(remaining, older.length - beforeCount);
        beforeCount += moreBefore;
        remaining -= moreBefore;
        afterCount += Math.min(remaining, newer.length - afterCount);
        const hasMoreBefore = older.length > beforeCount;
        const hasMoreAfter = newer.length > afterCount;
        return {
          ids: [...older.slice(0, beforeCount).reverse(), around, ...newer.slice(0, afterCount)],
          hasMore: hasMoreBefore,
          hasMoreBefore,
          hasMoreAfter,
        };
      }
      const rows = pageIds(condition, cursor, after ? 'after' : 'before', 51);
      const hasMore = rows.length > 50;
      return {
        ids: after ? rows.slice(0, 50) : rows.slice(0, 50).reverse(),
        hasMore,
        hasMoreBefore: after ? true : hasMore,
        hasMoreAfter: after ? hasMore : !!before,
      };
    },
    firstFrom(type, id, time) {
      return orm
        .select({ id: messages.id })
        .from(messages)
        .where(and(scopeCondition({ type, id }), isNull(messages.deletedAt), gte(messages.createdAt, time)))
        .orderBy(asc(messages.createdAt), asc(messages.id))
        .limit(1)
        .get()?.id;
    },
    toggleReaction(id, userId, emoji) {
      const key = and(eq(reactions.messageId, id), eq(reactions.userId, userId), eq(reactions.emoji, emoji));
      return orm.transaction(
        (tx) => {
          if (tx.select({ id: reactions.messageId }).from(reactions).where(key).get()) {
            tx.delete(reactions).where(key).run();
            return true;
          }
          // 0.81.1 (security): every reaction rides in the message for every viewer, so a message takes at most
          // MAX_REACTION_EMOJIS different ones. Joining one that is already there always works.
          const onMessage = eq(reactions.messageId, id);
          const known = tx
            .select({ id: reactions.messageId })
            .from(reactions)
            .where(and(onMessage, eq(reactions.emoji, emoji)))
            .get();
          if (
            !known &&
            tx.select({ n: countDistinct(reactions.emoji) }).from(reactions).where(onMessage).get()!.n >=
              MAX_REACTION_EMOJIS
          )
            return false;
          tx.insert(reactions).values({ messageId: id, userId, emoji }).run();
          return true;
        },
        { behavior: 'immediate' },
      );
    },
    togglePin(id, userId, now) {
      orm.transaction(
        (tx) => {
          if (tx.select({ id: pins.messageId }).from(pins).where(eq(pins.messageId, id)).get())
            tx.delete(pins).where(eq(pins.messageId, id)).run();
          else tx.insert(pins).values({ messageId: id, pinnedBy: userId, pinnedAt: now }).run();
        },
        { behavior: 'immediate' },
      );
    },
    pinnedIds(type, id) {
      return orm
        .select({ id: messages.id })
        .from(messages)
        .innerJoin(pins, eq(pins.messageId, messages.id))
        .where(and(eq(messages.scopeType, type), eq(messages.scopeId, id), isNull(messages.deletedAt)))
        .orderBy(desc(pins.pinnedAt))
        .all()
        .map((row) => row.id);
    },
  };
}
