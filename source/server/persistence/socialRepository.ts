import type { NexusDatabase } from '../db.js';

/** Day 4: friends (separate from sharing a server), read-receipt privacy, notes to self, block lookups. */
export type FriendList = {
  friends: { userId: string; since: number }[];
  incoming: { userId: string; at: number }[];
  outgoing: { userId: string; at: number }[];
};
export type FriendRequestResult = 'sent' | 'accepted' | 'already-friends' | 'already-sent';

export interface SocialRepository {
  friends(userId: string): FriendList;
  areFriends(firstId: string, secondId: string): boolean;
  /** 0.40: the two are members of at least one common server. */
  sharesServer(firstId: string, secondId: string): boolean;
  /**
   * 1.0.2: the people this user may see — themselves, friends and friend requests either way, the members of their
   * chats and communities, and the people they blocked. A new account is in nobody's list until they're friends.
   */
  visibleIds(userId: string): string[];
  /** 1.0.2: the two already have a direct chat. */
  shareDirectChat(firstId: string, secondId: string): boolean;
  /** Accepted friends' ids. */
  friendIds(userId: string): string[];
  /** A request; if the other person already asked you, you become friends. */
  request(fromId: string, toId: string, now: number): FriendRequestResult;
  /** Accepts an incoming request. */
  accept(userId: string, otherId: string, now: number): boolean;
  /** Declines, cancels or unfriends. */
  remove(userId: string, otherId: string): boolean;
  readReceipts(userId: string): boolean;
  setReadReceipts(userId: string, enabled: boolean): void;
  receiptsHiddenFrom(userId: string): string[];
  setReceiptsHidden(userId: string, otherId: string, hidden: boolean): void;
  /** Recipients who read the message and let its author see that. */
  visibleReadCount(messageId: string, authorId: string): number;
  /** Each recipient of a message, with whether their read may be shown to the author. */
  receiptsFor(
    messageId: string,
    authorId: string,
  ): { user_id: string; delivered_at: number | null; read_at: number | null; visible: number }[];
  /** The "notes to self" conversation: a direct conversation whose only member is you. */
  selfConversation(userId: string): string | undefined;
  /** People who blocked this user. */
  blockersOf(userId: string): string[];
  /** blockerId blocked blockedId (one direction). */
  blocked(blockerId: string, blockedId: string): boolean;
  /** Case-insensitive username lookup. */
  userIdByUsername(username: string): string | undefined;
  /** Creates the notes-to-self conversation (a direct conversation with only you). */
  createSelfConversation(id: string, userId: string, now: number): void;
  /** Shows a hidden conversation again for this member. */
  unhide(conversationId: string, userId: string): void;
}

const pair = (first: string, second: string) => (first < second ? [first, second] : [second, first]);

export function createSocialRepository(database: NexusDatabase): SocialRepository {
  const { sqlite } = database;
  const list = sqlite.prepare(
    'SELECT user_a, user_b, requester_id, status, created_at, accepted_at FROM friendships WHERE user_a=? OR user_b=?',
  );
  const one = sqlite.prepare('SELECT requester_id, status FROM friendships WHERE user_a=? AND user_b=?');
  const insert = sqlite.prepare(
    "INSERT INTO friendships (user_a,user_b,requester_id,status,created_at) VALUES (?,?,?,'pending',?)",
  );
  const acceptRow = sqlite.prepare(
    "UPDATE friendships SET status='accepted', accepted_at=? WHERE user_a=? AND user_b=? AND status='pending' AND requester_id<>?",
  );
  const removeRow = sqlite.prepare('DELETE FROM friendships WHERE user_a=? AND user_b=?');
  const receiptsSetting = sqlite.prepare('SELECT read_receipts FROM user_settings WHERE user_id=?');
  const setReceipts = sqlite.prepare(
    'INSERT INTO user_settings (user_id, read_receipts) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET read_receipts=excluded.read_receipts',
  );
  const hiddenList = sqlite.prepare('SELECT hidden_from_id FROM receipt_privacy WHERE user_id=?');
  const hide = sqlite.prepare(
    'INSERT INTO receipt_privacy (user_id, hidden_from_id) VALUES (?, ?) ON CONFLICT DO NOTHING',
  );
  const unhide = sqlite.prepare('DELETE FROM receipt_privacy WHERE user_id=? AND hidden_from_id=?');
  const visibleReads = sqlite.prepare(
    `SELECT COUNT(*) AS n FROM message_receipts r
     WHERE r.message_id=? AND r.read_at IS NOT NULL
       AND COALESCE((SELECT s.read_receipts FROM user_settings s WHERE s.user_id=r.user_id), 1)=1
       AND NOT EXISTS (SELECT 1 FROM receipt_privacy p WHERE p.user_id=r.user_id AND p.hidden_from_id=?)`,
  );
  const receiptRows = sqlite.prepare(
    `SELECT r.user_id, r.delivered_at, r.read_at,
       (COALESCE((SELECT s.read_receipts FROM user_settings s WHERE s.user_id=r.user_id), 1)=1
        AND NOT EXISTS (SELECT 1 FROM receipt_privacy p WHERE p.user_id=r.user_id AND p.hidden_from_id=?)) AS visible
     FROM message_receipts r WHERE r.message_id=?
     ORDER BY r.read_at IS NULL, r.read_at, r.delivered_at IS NULL, r.delivered_at`,
  );
  const sharedServer = sqlite.prepare(
    'SELECT 1 AS shared FROM server_members a JOIN server_members b ON a.server_id=b.server_id WHERE a.user_id=? AND b.user_id=? LIMIT 1',
  );
  const visible = sqlite.prepare(
    `SELECT @user AS id
     UNION SELECT CASE WHEN user_a=@user THEN user_b ELSE user_a END FROM friendships WHERE user_a=@user OR user_b=@user
     UNION SELECT m.user_id FROM conversation_members m
       JOIN conversation_members mine ON mine.conversation_id=m.conversation_id WHERE mine.user_id=@user
     UNION SELECT m.user_id FROM server_members m JOIN server_members mine ON mine.server_id=m.server_id WHERE mine.user_id=@user
     UNION SELECT blocked_id FROM blocks WHERE blocker_id=@user`,
  );
  const directChat = sqlite.prepare(
    `SELECT 1 FROM conversations c JOIN conversation_members a ON a.conversation_id=c.id AND a.user_id=?
     JOIN conversation_members b ON b.conversation_id=c.id AND b.user_id=? WHERE c.kind='dm' LIMIT 1`,
  );
  const acceptedFriends = sqlite.prepare(
    "SELECT CASE WHEN user_a=? THEN user_b ELSE user_a END AS id FROM friendships WHERE status='accepted' AND (user_a=? OR user_b=?)",
  );
  const selfConversation = sqlite.prepare(
    `SELECT c.id FROM conversations c JOIN conversation_members m ON m.conversation_id=c.id
     WHERE c.kind='dm' AND m.user_id=?
       AND (SELECT COUNT(*) FROM conversation_members other WHERE other.conversation_id=c.id)=1
     ORDER BY c.created_at LIMIT 1`,
  );
  const blockers = sqlite.prepare('SELECT blocker_id FROM blocks WHERE blocked_id=?');
  const blockedOne = sqlite.prepare('SELECT 1 AS present FROM blocks WHERE blocker_id=? AND blocked_id=?');
  const byUsername = sqlite.prepare('SELECT id FROM users WHERE username=? COLLATE NOCASE');
  const addConversation = sqlite.prepare(
    "INSERT INTO conversations (id, name, kind, created_at) VALUES (?, NULL, 'dm', ?)",
  );
  const addMember = sqlite.prepare(
    'INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)',
  );
  const unhideMember = sqlite.prepare(
    'UPDATE conversation_members SET hidden=0 WHERE conversation_id=? AND user_id=?',
  );
  return {
    friends(userId) {
      const result: FriendList = { friends: [], incoming: [], outgoing: [] };
      for (const row of list.all(userId, userId) as {
        user_a: string;
        user_b: string;
        requester_id: string;
        status: 'pending' | 'accepted';
        created_at: number;
        accepted_at: number | null;
      }[]) {
        const other = row.user_a === userId ? row.user_b : row.user_a;
        if (row.status === 'accepted')
          result.friends.push({ userId: other, since: row.accepted_at ?? row.created_at });
        else if (row.requester_id === userId) result.outgoing.push({ userId: other, at: row.created_at });
        else result.incoming.push({ userId: other, at: row.created_at });
      }
      return result;
    },
    sharesServer(firstId, secondId) {
      return !!sharedServer.get(firstId, secondId);
    },
    visibleIds(userId) {
      return (visible.all({ user: userId }) as { id: string }[]).map((row) => row.id);
    },
    shareDirectChat(firstId, secondId) {
      return !!directChat.get(firstId, secondId);
    },
    friendIds(userId) {
      return (acceptedFriends.all(userId, userId, userId) as { id: string }[]).map((row) => row.id);
    },
    areFriends(firstId, secondId) {
      const [a, b] = pair(firstId, secondId);
      return (one.get(a, b) as { status: string } | undefined)?.status === 'accepted';
    },
    request(fromId, toId, now) {
      const [a, b] = pair(fromId, toId);
      const existing = one.get(a, b) as { requester_id: string; status: string } | undefined;
      if (existing?.status === 'accepted') return 'already-friends';
      if (existing && existing.requester_id === fromId) return 'already-sent';
      if (existing) {
        acceptRow.run(now, a, b, fromId);
        return 'accepted';
      }
      insert.run(a, b, fromId, now);
      return 'sent';
    },
    accept(userId, otherId, now) {
      const [a, b] = pair(userId, otherId);
      return Number(acceptRow.run(now, a, b, userId).changes) > 0;
    },
    remove(userId, otherId) {
      const [a, b] = pair(userId, otherId);
      return Number(removeRow.run(a, b).changes) > 0;
    },
    readReceipts(userId) {
      const row = receiptsSetting.get(userId) as { read_receipts: number } | undefined;
      return row ? !!row.read_receipts : true;
    },
    setReadReceipts(userId, enabled) {
      setReceipts.run(userId, enabled ? 1 : 0);
    },
    receiptsHiddenFrom(userId) {
      return (hiddenList.all(userId) as { hidden_from_id: string }[]).map((row) => row.hidden_from_id);
    },
    setReceiptsHidden(userId, otherId, hidden) {
      if (hidden) hide.run(userId, otherId);
      else unhide.run(userId, otherId);
    },
    visibleReadCount(messageId, authorId) {
      return (visibleReads.get(messageId, authorId) as { n: number }).n;
    },
    receiptsFor(messageId, authorId) {
      return receiptRows.all(authorId, messageId) as {
        user_id: string;
        delivered_at: number | null;
        read_at: number | null;
        visible: number;
      }[];
    },
    selfConversation(userId) {
      return (selfConversation.get(userId) as { id: string } | undefined)?.id;
    },
    blockersOf(userId) {
      return (blockers.all(userId) as { blocker_id: string }[]).map((row) => row.blocker_id);
    },
    blocked(blockerId, blockedId) {
      return !!blockedOne.get(blockerId, blockedId);
    },
    userIdByUsername(username) {
      return (byUsername.get(username.replace(/^@/, '').trim()) as { id: string } | undefined)?.id;
    },
    createSelfConversation(id, userId, now) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        addConversation.run(id, now);
        addMember.run(id, userId);
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    unhide(conversationId, userId) {
      unhideMember.run(conversationId, userId);
    },
  };
}
