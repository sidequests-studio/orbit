// 0.40 (feedback 3): hidden chats behind a PIN. With a PIN set, hidden chats stay hidden when new
// messages arrive and are left out of the chat list until the PIN is entered.
import type { NexusDatabase } from '../db.js';

export interface HiddenChatsRepository {
  pinHash(userId: string): string | null;
  setPinHash(userId: string, hash: string | null): void;
  hiddenIds(userId: string): string[];
  /** A hidden one-to-one chat between these two, if there is one. */
  hiddenDirectWith(userId: string, otherId: string): string | undefined;
}

export function createHiddenChatsRepository(database: NexusDatabase): HiddenChatsRepository {
  const { sqlite } = database;
  const getPin = sqlite.prepare('SELECT hidden_pin_hash FROM user_settings WHERE user_id=?');
  const setPin = sqlite.prepare(
    'INSERT INTO user_settings (user_id, hidden_pin_hash) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET hidden_pin_hash=excluded.hidden_pin_hash',
  );
  const hidden = sqlite.prepare(
    'SELECT conversation_id AS id FROM conversation_members WHERE user_id=? AND hidden=1 ORDER BY conversation_id',
  );
  const hiddenDirect = sqlite.prepare(
    `SELECT c.id FROM conversations c
     JOIN conversation_members me ON me.conversation_id=c.id AND me.user_id=? AND me.hidden=1
     JOIN conversation_members other ON other.conversation_id=c.id AND other.user_id=?
     WHERE c.kind='dm' AND (SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id=c.id)=2
     LIMIT 1`,
  );
  return {
    pinHash: (userId) =>
      (getPin.get(userId) as { hidden_pin_hash: string | null } | undefined)?.hidden_pin_hash ?? null,
    setPinHash: (userId, hash) => void setPin.run(userId, hash),
    hiddenIds: (userId) => (hidden.all(userId) as { id: string }[]).map((row) => row.id),
    hiddenDirectWith: (userId, otherId) =>
      (hiddenDirect.get(userId, otherId) as { id: string } | undefined)?.id,
  };
}

/** Members who hid a chat behind a PIN keep it hidden when a new message arrives. */
export const UNHIDE_UNLESS_PIN =
  'UPDATE conversation_members SET hidden=0 WHERE conversation_id=? AND user_id NOT IN (SELECT user_id FROM user_settings WHERE hidden_pin_hash IS NOT NULL)';
