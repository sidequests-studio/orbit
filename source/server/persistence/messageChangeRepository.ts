import { and, asc, eq, gt, lte, or, sql } from 'drizzle-orm';
import type { NexusDatabase } from '../db.js';
import { messageChanges, messageScopeHeads } from '../schema.js';
export type ChangeScope = { type: 'channel' | 'conversation'; id: string };
export interface MessageChangeRepository {
  revision(scope: ChangeScope): number;
  page(
    scope: ChangeScope,
    since: number | undefined,
    rootId?: string,
  ): {
    revision: number;
    reset: boolean;
    hasMore: boolean;
    messageIds: string[];
  };
}
export function createMessageChangeRepository(database: NexusDatabase): MessageChangeRepository {
  const { orm } = database;
  const head = orm
    .select()
    .from(messageScopeHeads)
    .where(
      and(
        eq(messageScopeHeads.scopeType, sql.placeholder('type')),
        eq(messageScopeHeads.scopeId, sql.placeholder('id')),
      ),
    )
    .prepare();
  return {
    revision: (scope) => head.get(scope)?.revision ?? 0,
    page(scope, since, rootId) {
      const current = head.get(scope);
      const revision = current?.revision ?? 0;
      if (since === undefined || since > revision || since < (current?.discardedBefore ?? 0))
        return { revision, reset: true, hasMore: false, messageIds: [] };
      const rows = orm
        .select()
        .from(messageChanges)
        .where(
          and(
            eq(messageChanges.scopeType, scope.type),
            eq(messageChanges.scopeId, scope.id),
            gt(messageChanges.revision, since),
            lte(messageChanges.revision, revision),
            rootId
              ? or(eq(messageChanges.messageId, rootId), eq(messageChanges.threadRootId, rootId))
              : undefined,
          ),
        )
        .orderBy(asc(messageChanges.revision))
        .limit(101)
        .all();
      const hasMore = rows.length > 100;
      const records = rows.slice(0, 100);
      return {
        revision: hasMore ? records.at(-1)!.revision : revision,
        reset: false,
        hasMore,
        messageIds: [
          ...new Set(records.map((row) => (rootId ? row.messageId : (row.threadRootId ?? row.messageId)))),
        ],
      };
    },
  };
}
