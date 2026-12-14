import { and, eq, lt, sql } from 'drizzle-orm';
import type { MessageMention } from '../../shared/types.js';
import type { NexusDatabase } from '../db.js';
import { channels, mentionAlerts, messageMentions, users } from '../schema.js';

/**
 * 0.81 (Day 1, gap day): people pinged by @Role or @here get a mention row from here on — no place in the text, so
 * badges, the inbox and pushes count them like a mention while `raw` and `labelled` (what's shown) leave them out.
 * An edit only adds to them (`after`: how many there are already), so nobody loses a ping they got.
 */
export const PING_OFFSET = 1_000_000;
export const pingMentions = (userIds: string[], after = 0): MessageMention[] =>
  userIds.map((id, index) => ({
    kind: 'user',
    id,
    start: PING_OFFSET + after + index,
    end: PING_OFFSET + after + index + 1,
    label: '',
  }));

export type StoredMention = {
  kind: 'user' | 'channel' | 'role';
  user_id: string | null;
  channel_id: string | null;
  /** 0.81: @Role in a readable message. */
  role_id?: string | null;
  start_offset: number;
  end_offset: number;
};
type LabelledMention = StoredMention & {
  username: string | null;
  channel_name: string | null;
  role_name?: string | null;
};
export interface MentionRepository {
  raw(id: string): StoredMention[];
  labelled(id: string): LabelledMention[];
  insert(id: string, mentions: MessageMention[]): void;
  alert(id: string, authorId: string, mentions: MessageMention[], now: number): string[];
  /** 0.81: who @Role and @here pinged so far. */
  pinged(id: string): string[];
  /** What's shown (an edit); with `includeAlerts` (a deletion) the pings and alerts too. */
  clear(id: string, includeAlerts?: boolean): void;
}

export function createMentionRepository(database: NexusDatabase): MentionRepository {
  const { orm, sqlite } = database;
  const fields = {
    kind: messageMentions.kind,
    user_id: messageMentions.userId,
    channel_id: messageMentions.channelId,
    start_offset: messageMentions.startOffset,
    end_offset: messageMentions.endOffset,
  };
  const shown = and(
    eq(messageMentions.messageId, sql.placeholder('id')),
    lt(messageMentions.startOffset, PING_OFFSET),
  );
  const raw = orm
    .select(fields)
    .from(messageMentions)
    .where(shown)
    .orderBy(messageMentions.startOffset)
    .prepare();
  const labelled = orm
    .select({ ...fields, username: users.username, channel_name: channels.name })
    .from(messageMentions)
    .leftJoin(users, eq(users.id, messageMentions.userId))
    .leftJoin(channels, eq(channels.id, messageMentions.channelId))
    .where(shown)
    .orderBy(messageMentions.startOffset)
    .prepare();
  const roleRows = sqlite.prepare(
    "SELECT 'role' AS kind, NULL AS user_id, NULL AS channel_id, NULL AS username, NULL AS channel_name, mr.role_id, r.name AS role_name, mr.start_offset, mr.end_offset FROM message_role_mentions mr JOIN server_roles r ON r.id=mr.role_id WHERE mr.message_id=?",
  );
  const insertRole = sqlite.prepare(
    'INSERT INTO message_role_mentions (message_id,start_offset,end_offset,role_id) VALUES (?,?,?,?)',
  );
  const clearRoles = sqlite.prepare('DELETE FROM message_role_mentions WHERE message_id=?');
  const pinged = sqlite.prepare(
    'SELECT user_id FROM message_mentions WHERE message_id=? AND start_offset>=? ORDER BY start_offset',
  );
  const withRoles = <T extends StoredMention>(id: string, rows: T[]) =>
    [...rows, ...(roleRows.all(id) as unknown as T[])].sort((a, b) => a.start_offset - b.start_offset);
  return {
    raw(id) {
      return withRoles<StoredMention>(id, raw.all({ id }));
    },
    labelled(id) {
      return withRoles<LabelledMention>(id, labelled.all({ id }));
    },
    insert(id, mentions) {
      for (const mention of mentions)
        if (mention.kind === 'role') insertRole.run(id, mention.start, mention.end, mention.id);
        else
          orm
            .insert(messageMentions)
            .values({
              messageId: id,
              startOffset: mention.start,
              endOffset: mention.end,
              kind: mention.kind,
              userId: mention.kind === 'user' ? mention.id : null,
              channelId: mention.kind === 'channel' ? mention.id : null,
            })
            .run();
    },
    alert(id, authorId, mentions, now) {
      const added: string[] = [];
      for (const userId of new Set(
        mentions.filter((mention) => mention.kind === 'user').map((mention) => mention.id),
      )) {
        if (
          userId !== authorId &&
          Number(
            orm
              .insert(mentionAlerts)
              .values({ messageId: id, userId, createdAt: now })
              .onConflictDoNothing()
              .run().changes,
          ) > 0
        )
          added.push(userId);
      }
      return added;
    },
    pinged(id) {
      return (pinged.all(id, PING_OFFSET) as { user_id: string }[]).map((row) => row.user_id);
    },
    clear(id, includeAlerts = false) {
      const message = eq(messageMentions.messageId, id);
      orm
        .delete(messageMentions)
        .where(includeAlerts ? message : and(message, lt(messageMentions.startOffset, PING_OFFSET)))
        .run();
      clearRoles.run(id);
      if (includeAlerts) orm.delete(mentionAlerts).where(eq(mentionAlerts.messageId, id)).run();
    },
  };
}
