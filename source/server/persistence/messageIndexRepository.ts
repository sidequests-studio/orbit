import type { NexusDatabase } from '../db.js';
export type MessageReadScope = { type: 'channel' | 'conversation'; id: string };
export type SearchFilters = {
  q?: string;
  authorId?: string;
  after?: number;
  before?: number;
  pageSize?: number;
  cursor?: string;
};
export type MessageIdPage = { ids: string[]; hasMore: boolean; nextCursor: string | null };
export class MessageIndexCursorError extends Error {
  constructor(kind: 'search' | 'activity' | 'file') {
    super(`Invalid ${kind} cursor`);
    this.name = 'MessageIndexCursorError';
  }
}
export interface MessageIndexRepository {
  search(scope: MessageReadScope, filters: SearchFilters): MessageIdPage;
  /** 0.53: `important` keeps only pings (mentions, @everyone), calls and polls. */
  activity(scope: MessageReadScope, before?: string, important?: boolean): MessageIdPage;
  files(
    scope: MessageReadScope,
    before?: string,
  ): { rows: { attachmentId: string; messageId: string }[]; hasMore: boolean; nextCursor: string | null };
}
/** 0.81.1 (security): a text search checks at most this many of the scope's newest candidates per page, so a
 * scope stuffed with long messages can't hold the (synchronous) database, and so the whole host, for seconds. */
const SEARCH_SCAN_LIMIT = 1000;
/** 0.81.1 (security): every distinct trigram of the term as an FTS5 query (each quoted, so nothing in it is syntax). A
 * message holding the term holds them all; shorter terms have none. NUL would end the query early, so it's left out. */
const trigramQuery = (q: string) => {
  const characters = [...q];
  const trigrams = new Set<string>();
  for (let index = 0; index + 3 <= characters.length; index++)
    trigrams.add(characters.slice(index, index + 3).join(''));
  return [...trigrams]
    .filter((trigram) => !trigram.includes('\0'))
    .map((trigram) => `"${trigram.replaceAll('"', '""')}"`)
    .join(' AND ');
};
/** The SQLite-specific FTS and index plans stay behind this adapter. Authorization is checked by the caller. */
export function createMessageIndexRepository(database: NexusDatabase): MessageIndexRepository {
  const one = <T>(query: string, ...args: (string | number | null)[]) =>
    database.sqlite.prepare(query).get(...args) as T | undefined;
  const many = <T>(query: string, ...args: (string | number | null)[]) =>
    database.sqlite.prepare(query).all(...args) as T[];
  return {
    search({ type, id }, { q, authorId, after, before, pageSize, cursor: cursorId }) {
      // Call entries have generated bodies; search and activity list only written messages.
      const conditions = ['scope_type=?', 'scope_id=?', 'deleted_at IS NULL', "kind='text'"];
      const parameters: (string | number)[] = [type, id];
      if (q !== undefined) {
        // 0.68: encrypted messages hold only a placeholder here; the app searches them itself.
        conditions.push('NOT EXISTS (SELECT 1 FROM message_e2ee x WHERE x.message_id=messages.id)');
        // 0.81.1 (security): every term of 3+ characters goes through the trigram index, not only plain ASCII ones,
        // so one odd character can't turn the search into a scan of the whole scope. The exact check is below.
        const trigrams = trigramQuery(q);
        if (trigrams) {
          conditions.push('rowid IN (SELECT rowid FROM message_text_fts WHERE message_text_fts MATCH ?)');
          parameters.push(trigrams);
        }
      }
      // 0.81.1 (security): the same literal, ASCII-only case-insensitive match the escaped LIKE made, without LIKE's
      // backtracking (a crafted 100-character term cost it about 0.3 ms for each 4,000-character message).
      const matches = q === undefined ? '' : ' AND instr(lower(body),lower(?))>0';
      const matchParameters = q === undefined ? [] : [q];
      if (authorId !== undefined) {
        // A bot's post is stored under the server owner; it isn't theirs to find by author.
        conditions.push(
          'author_id=? AND NOT EXISTS (SELECT 1 FROM bot_posts b WHERE b.message_id=messages.id)',
        );
        parameters.push(authorId);
      }
      if (after !== undefined) {
        conditions.push('created_at>=?');
        parameters.push(after);
      }
      if (before !== undefined) {
        conditions.push('created_at<=?');
        parameters.push(before);
      }
      if (cursorId) {
        const cursor = one<{ created_at: number }>(
          `SELECT created_at FROM messages WHERE id=? AND ${conditions.join(' AND ')}${matches}`,
          cursorId,
          ...parameters,
          ...matchParameters,
        );
        if (!cursor) throw new MessageIndexCursorError('search');
        conditions.push('(created_at<? OR (created_at=? AND id<?))');
        parameters.push(cursor.created_at, cursor.created_at, cursorId);
      }
      const pageLimit = pageSize ?? 50;
      const where = conditions.join(' AND ');
      const newest = 'ORDER BY created_at DESC,id DESC';
      const page = `${newest} LIMIT ${pageSize === undefined ? pageLimit : pageLimit + 1}`;
      // shortcut: a page only looks through the newest SEARCH_SCAN_LIMIT candidates after its cursor, so a term too
      // rare among them (only likely for 2-character terms, which the index can't narrow) ends the results early;
      // a search worker thread could lift the limit if deep 2-character searches are ever needed.
      const rows =
        q === undefined
          ? many<{ id: string }>(`SELECT id FROM messages WHERE ${where} ${page}`, ...parameters)
          : many<{ id: string }>(
              `SELECT id FROM messages WHERE rowid IN (SELECT rowid FROM messages WHERE ${where} ${newest} LIMIT ${SEARCH_SCAN_LIMIT})${matches} ${page}`,
              ...parameters,
              ...matchParameters,
            );
      const ids = rows.slice(0, pageLimit).map((row) => row.id);
      const hasMore = rows.length > pageLimit;
      return { ids, hasMore, nextCursor: hasMore ? (ids.at(-1) ?? null) : null };
    },
    activity({ type, id }, before, important = false) {
      const kinds = important ? "kind IN ('text','call')" : "kind='text'";
      const filter = important
        ? " AND (kind='call' OR body LIKE '📊 **%' OR EXISTS (SELECT 1 FROM message_e2ee x WHERE x.message_id=messages.id AND x.poll IS NOT NULL) OR EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id=messages.id AND mm.kind='user') OR EXISTS (SELECT 1 FROM message_everyone_mentions e WHERE e.message_id=messages.id))"
        : '';
      const cursor = before
        ? one<{ created_at: number }>(
            `SELECT created_at FROM messages WHERE id=? AND scope_type=? AND scope_id=? AND deleted_at IS NULL AND ${kinds}`,
            before!,
            type,
            id,
          )
        : null;
      if (before && !cursor) throw new MessageIndexCursorError('activity');
      const rows = cursor
        ? many<{ id: string }>(
            `SELECT id FROM messages INDEXED BY messages_scope_visible_time_idx WHERE scope_type=? AND scope_id=? AND deleted_at IS NULL AND ${kinds}${filter} AND (created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC LIMIT 31`,
            type,
            id,
            cursor.created_at,
            cursor.created_at,
            before!,
          )
        : many<{ id: string }>(
            `SELECT id FROM messages INDEXED BY messages_scope_visible_time_idx WHERE scope_type=? AND scope_id=? AND deleted_at IS NULL AND ${kinds}${filter} ORDER BY created_at DESC,id DESC LIMIT 31`,
            type,
            id,
          );
      const ids = rows.slice(0, 30).map((row) => row.id);
      const hasMore = rows.length > 30;
      return { ids, hasMore, nextCursor: hasMore ? (ids.at(-1) ?? null) : null };
    },
    files({ type, id }, before) {
      const cursor = before
        ? one<{ created_at: number; message_id: string }>(
            'SELECT m.created_at,a.message_id FROM attachments a JOIN messages m ON m.id=a.message_id WHERE a.id=? AND m.scope_type=? AND m.scope_id=? AND m.deleted_at IS NULL',
            before,
            type,
            id,
          )
        : null;
      if (before && !cursor) throw new MessageIndexCursorError('file');
      const rows = cursor
        ? many<{ attachment_id: string; message_id: string }>(
            'SELECT a.id AS attachment_id,m.id AS message_id FROM messages m INDEXED BY messages_scope_visible_time_idx CROSS JOIN attachments a INDEXED BY attachments_message_file_order_idx WHERE a.message_id=m.id AND m.scope_type=? AND m.scope_id=? AND m.deleted_at IS NULL AND (m.created_at<? OR (m.created_at=? AND m.id<?) OR (m.created_at=? AND m.id=? AND a.id<?)) ORDER BY m.created_at DESC,m.id DESC,a.id DESC LIMIT 31',
            type,
            id,
            cursor.created_at,
            cursor.created_at,
            cursor.message_id,
            cursor.created_at,
            cursor.message_id,
            before!,
          )
        : many<{ attachment_id: string; message_id: string }>(
            'SELECT a.id AS attachment_id,m.id AS message_id FROM messages m INDEXED BY messages_scope_visible_time_idx CROSS JOIN attachments a INDEXED BY attachments_message_file_order_idx WHERE a.message_id=m.id AND m.scope_type=? AND m.scope_id=? AND m.deleted_at IS NULL ORDER BY m.created_at DESC,m.id DESC,a.id DESC LIMIT 31',
            type,
            id,
          );
      const items = rows
        .slice(0, 30)
        .map((row) => ({ attachmentId: row.attachment_id, messageId: row.message_id }));
      const hasMore = rows.length > 30;
      return { rows: items, hasMore, nextCursor: hasMore ? (items.at(-1)?.attachmentId ?? null) : null };
    },
  };
}
