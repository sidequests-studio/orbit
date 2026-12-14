import type { NexusDatabase } from '../db.js';

/**
 * Session 5 additions that sit next to the existing stores: who reacted with what (poll voters),
 * @everyone mentions, and marking a whole conversation read.
 */
export interface ExtrasRepository {
  /** emoji → user ids, oldest first. */
  reactionUsers(messageId: string): Map<string, string[]>;
  everyone(messageId: string): boolean;
  setEveryone(messageId: string, on: boolean): void;
  /** 0.81: @here that the author was allowed to use (who may use @everyone). */
  here(messageId: string): boolean;
  setHere(messageId: string, on: boolean): void;
  /** 0.81: a reply sent with "@ Off": the author it replies to isn't pinged. */
  quietReply(messageId: string): boolean;
  setQuietReply(messageId: string): void;
  /** Every receipt and mention alert in the conversation read, manual unread cleared. */
  readConversation(userId: string, conversationId: string, now: number): number;
  /** A usable invite with its server name and member count, or undefined. */
  invitePreview(code: string, now: number): { serverId: string; name: string; members: number } | undefined;
  memberIds(serverId: string): string[];
  /** Removes the server row; its members, roles, invites, channels and sounds go with it. */
  deleteServer(serverId: string): void;
  /** Voice channels in a category, across all servers (broadcast cleanup). */
  voiceChannelsIn(category: string): string[];
}

export function createExtrasRepository(database: NexusDatabase): ExtrasRepository {
  const { sqlite, orm } = database;
  const reactionUsers = sqlite.prepare(
    'SELECT emoji, user_id FROM reactions WHERE message_id=? ORDER BY rowid',
  );
  const hasEveryone = sqlite.prepare('SELECT 1 AS present FROM message_everyone_mentions WHERE message_id=?');
  const addEveryone = sqlite.prepare(
    'INSERT INTO message_everyone_mentions (message_id) VALUES (?) ON CONFLICT(message_id) DO NOTHING',
  );
  const removeEveryone = sqlite.prepare('DELETE FROM message_everyone_mentions WHERE message_id=?');
  const hasHere = sqlite.prepare('SELECT 1 AS present FROM message_here_mentions WHERE message_id=?');
  const addHere = sqlite.prepare(
    'INSERT INTO message_here_mentions (message_id) VALUES (?) ON CONFLICT(message_id) DO NOTHING',
  );
  const removeHere = sqlite.prepare('DELETE FROM message_here_mentions WHERE message_id=?');
  const isQuietReply = sqlite.prepare('SELECT 1 AS present FROM message_quiet_replies WHERE message_id=?');
  const addQuietReply = sqlite.prepare(
    'INSERT INTO message_quiet_replies (message_id) VALUES (?) ON CONFLICT(message_id) DO NOTHING',
  );
  const readReceipts = sqlite.prepare(
    "UPDATE message_receipts SET delivered_at=COALESCE(delivered_at,?), read_at=MAX(COALESCE(delivered_at,?),?) WHERE user_id=? AND read_at IS NULL AND message_id IN (SELECT id FROM messages WHERE scope_type='conversation' AND scope_id=?)",
  );
  const readMentions = sqlite.prepare(
    "UPDATE mention_alerts SET read_at=COALESCE(read_at,?) WHERE user_id=? AND message_id IN (SELECT id FROM messages WHERE scope_type='conversation' AND scope_id=?)",
  );
  const readMember = sqlite.prepare(
    'UPDATE conversation_members SET last_read=?, manual_unread=0 WHERE conversation_id=? AND user_id=?',
  );
  const readScope = sqlite.prepare(
    "INSERT INTO user_reads (scope_type,scope_id,user_id,last_read) VALUES ('conversation',?,?,?) ON CONFLICT(scope_type,scope_id,user_id) DO UPDATE SET last_read=excluded.last_read",
  );
  const invitePreview = sqlite.prepare(
    'SELECT i.server_id AS serverId, s.name AS name, (SELECT COUNT(*) FROM server_members m WHERE m.server_id=i.server_id) AS members FROM server_invites i JOIN servers s ON s.id=i.server_id WHERE i.code=? AND i.expires_at>? AND i.uses<i.max_uses',
  );
  const memberIds = sqlite.prepare('SELECT user_id FROM server_members WHERE server_id=?');
  const deleteServer = sqlite.prepare('DELETE FROM servers WHERE id=?');
  // 0.81.1 (security): a server's sounds have no foreign key to it (a sound belongs to a person or a server), so
  // they go here; left behind, a member could add 60, delete the server and repeat, filling the disk unseen.
  const deleteServerSounds = sqlite.prepare("DELETE FROM sounds WHERE owner_type='server' AND owner_id=?");
  const voiceChannelsIn = sqlite.prepare("SELECT id FROM channels WHERE category=? AND type='voice'");
  return {
    invitePreview(code, now) {
      return invitePreview.get(code, now) as { serverId: string; name: string; members: number } | undefined;
    },
    memberIds(serverId) {
      return (memberIds.all(serverId) as { user_id: string }[]).map((row) => row.user_id);
    },
    deleteServer(serverId) {
      orm.transaction(() => {
        deleteServerSounds.run(serverId);
        deleteServer.run(serverId);
      });
    },
    voiceChannelsIn(category) {
      return (voiceChannelsIn.all(category) as { id: string }[]).map((row) => row.id);
    },
    reactionUsers(messageId) {
      const result = new Map<string, string[]>();
      for (const row of reactionUsers.all(messageId) as { emoji: string; user_id: string }[]) {
        const list = result.get(row.emoji) ?? [];
        list.push(row.user_id);
        result.set(row.emoji, list);
      }
      return result;
    },
    everyone(messageId) {
      return !!hasEveryone.get(messageId);
    },
    setEveryone(messageId, on) {
      if (on) addEveryone.run(messageId);
      else removeEveryone.run(messageId);
    },
    here(messageId) {
      return !!hasHere.get(messageId);
    },
    setHere(messageId, on) {
      if (on) addHere.run(messageId);
      else removeHere.run(messageId);
    },
    quietReply(messageId) {
      return !!isQuietReply.get(messageId);
    },
    setQuietReply(messageId) {
      addQuietReply.run(messageId);
    },
    readConversation(userId, conversationId, now) {
      let changed: number;
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        changed = Number(readReceipts.run(now, now, now, userId, conversationId).changes);
        readMentions.run(now, userId, conversationId);
        readMember.run(now, conversationId, userId);
        readScope.run(conversationId, userId, now);
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
      return changed;
    },
  };
}
