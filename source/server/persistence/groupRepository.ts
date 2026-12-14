// 0.50: group chats — the owner, and the lines a group shows when someone leaves, is removed, the
// group is renamed or gets a new picture, or ownership moves. Event lines are ordinary messages with
// readable text (older apps show the text) plus a row in message_events that marks them.
import type { GroupEvent } from '../../shared/types.js';
import type { NexusDatabase } from '../db.js';

export interface GroupRepository {
  /** The group's owner, or undefined when this isn't a group. */
  group(conversationId: string): { ownerId: string | null } | undefined;
  setOwner(conversationId: string, userId: string | null): void;
  /** The member who joined first (insertion order), leaving out one person. */
  earliestMember(conversationId: string, except: string): string | undefined;
  /** Writes the event line; the caller adds receipts and tells everyone. */
  addEvent(input: {
    id: string;
    conversationId: string;
    actorId: string;
    body: string;
    event: GroupEvent;
    now: number;
  }): void;
  event(messageId: string): GroupEvent | undefined;
}

export function createGroupRepository(database: NexusDatabase): GroupRepository {
  const { sqlite } = database;
  const groupRow = sqlite.prepare("SELECT owner_id FROM conversations WHERE id=? AND kind='group'");
  const setOwner = sqlite.prepare('UPDATE conversations SET owner_id=? WHERE id=?');
  const earliest = sqlite.prepare(
    'SELECT user_id FROM conversation_members WHERE conversation_id=? AND user_id<>? ORDER BY rowid LIMIT 1',
  );
  const insertMessage = sqlite.prepare(
    "INSERT INTO messages (id, scope_type, scope_id, author_id, body, created_at) VALUES (?, 'conversation', ?, ?, ?, ?)",
  );
  const insertEvent = sqlite.prepare('INSERT INTO message_events (message_id, type, data) VALUES (?, ?, ?)');
  const readEvent = sqlite.prepare('SELECT type, data FROM message_events WHERE message_id=?');
  return {
    group(conversationId) {
      const row = groupRow.get(conversationId) as { owner_id: string | null } | undefined;
      return row ? { ownerId: row.owner_id } : undefined;
    },
    setOwner: (conversationId, userId) => void setOwner.run(userId, conversationId),
    earliestMember: (conversationId, except) =>
      (earliest.get(conversationId, except) as { user_id: string } | undefined)?.user_id,
    addEvent({ id, conversationId, actorId, body, event, now }) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        insertMessage.run(id, conversationId, actorId, body, now);
        const { type, ...data } = event;
        insertEvent.run(id, type, JSON.stringify(data));
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    event(messageId) {
      const row = readEvent.get(messageId) as { type: GroupEvent['type']; data: string } | undefined;
      if (!row) return undefined;
      try {
        return { type: row.type, ...(JSON.parse(row.data) as Omit<GroupEvent, 'type'>) } as GroupEvent;
      } catch {
        return undefined;
      }
    },
  };
}
