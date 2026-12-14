import type { CallEventInfo } from '../../shared/types.js';
import { UNHIDE_UNLESS_PIN } from './hiddenChatsRepository.js';
import type { NexusDatabase } from '../db.js';

/** A conversation call that has not ended yet. The starter is the author of its timeline entry. */
export type OpenConversationCall = {
  id: string;
  conversationId: string;
  messageId: string;
  starterId: string;
  video: boolean;
  startedAt: number;
  lastActiveAt: number;
  participantCount: number;
};
export type ConversationCallStart = {
  id: string;
  messageId: string;
  conversationId: string;
  starterId: string;
  /** Everyone present when the call starts, starter first. */
  participantIds: string[];
  video: boolean;
  now: number;
};
export interface ConversationCallRepository {
  open(conversationId: string): OpenConversationCall | undefined;
  openCalls(): OpenConversationCall[];
  /** Creates the call entry, its receipts and the call rows in one transaction. Reuses an open call if one exists. */
  start(input: ConversationCallStart): { call: OpenConversationCall; created: boolean };
  /** Adds participants. Returns true when someone new was added; the entry is then touched for live sync. */
  join(callId: string, userIds: string[], now: number): boolean;
  /** Records that the call was still active at `now` (used to end it correctly after a restart). */
  touch(callId: string, now: number): void;
  /** Marks an open call as a video call. Returns the entry's message id when it changed. */
  markVideo(callId: string): string | null;
  /** Ends an open call. Returns the entry's message id when it was still open. */
  end(callId: string, endedAt: number): string | null;
  info(messageId: string): CallEventInfo | undefined;
}

export const callStartedBody = (video: boolean) => `📞 Started a ${video ? 'video' : 'voice'} call`;
export function callDurationText(durationMs: number) {
  if (durationMs < 60_000) return 'less than a minute';
  const totalMinutes = Math.round(durationMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const part = (value: number, unit: string) => `${value} ${unit}${value === 1 ? '' : 's'}`;
  if (!hours) return part(minutes, 'minute');
  return minutes ? `${part(hours, 'hour')} ${part(minutes, 'minute')}` : part(hours, 'hour');
}
export const callEndedBody = (durationMs: number) => `📞 Call ended · lasted ${callDurationText(durationMs)}`;

type OpenCallRow = {
  id: string;
  conversation_id: string;
  message_id: string;
  starter_id: string;
  video: number;
  started_at: number;
  last_active_at: number;
  participant_count: number;
};
const openCall = (row: OpenCallRow): OpenConversationCall => ({
  id: row.id,
  conversationId: row.conversation_id,
  messageId: row.message_id,
  starterId: row.starter_id,
  video: !!row.video,
  startedAt: row.started_at,
  lastActiveAt: row.last_active_at,
  participantCount: row.participant_count,
});

export function createConversationCallRepository(database: NexusDatabase): ConversationCallRepository {
  const { orm, sqlite } = database;
  const openSelect = `SELECT c.id,c.conversation_id,c.message_id,m.author_id AS starter_id,c.video,c.started_at,
    c.last_active_at,(SELECT COUNT(*) FROM conversation_call_participants p WHERE p.call_id=c.id) AS participant_count
    FROM conversation_calls c JOIN messages m ON m.id=c.message_id WHERE c.ended_at IS NULL`;
  const openQuery = sqlite.prepare(`${openSelect} AND c.conversation_id=?`);
  const openCallsQuery = sqlite.prepare(`${openSelect} ORDER BY c.started_at,c.id`);
  const insertMessage = sqlite.prepare(
    "INSERT INTO messages (id,scope_type,scope_id,author_id,body,kind,created_at) VALUES (?,'conversation',?,?,?,'call',?)",
  );
  // Same receipt and un-hide rules as a normal conversation message (receiptRepository.created).
  const insertReceipts = sqlite.prepare(
    'INSERT INTO message_receipts (message_id,user_id) SELECT ?,user_id FROM conversation_members WHERE conversation_id=? AND user_id<>?',
  );
  const unhide = sqlite.prepare(UNHIDE_UNLESS_PIN);
  const insertCall = sqlite.prepare(
    'INSERT INTO conversation_calls (id,conversation_id,message_id,video,started_at,last_active_at) VALUES (?,?,?,?,?,?)',
  );
  const insertParticipant = sqlite.prepare(
    'INSERT OR IGNORE INTO conversation_call_participants (call_id,user_id,joined_at) VALUES (?,?,?)',
  );
  const touchCall = sqlite.prepare(
    'UPDATE conversation_calls SET last_active_at=MAX(last_active_at,?) WHERE id=? AND ended_at IS NULL',
  );
  // A body-only update without edited_at: the message journal trigger still fires, so live sync refetches it.
  const touchMessage = sqlite.prepare(
    'UPDATE messages SET body=body WHERE id=(SELECT message_id FROM conversation_calls WHERE id=?)',
  );
  const setBody = sqlite.prepare('UPDATE messages SET body=? WHERE id=?');
  const callRow = sqlite.prepare('SELECT message_id,started_at,ended_at FROM conversation_calls WHERE id=?');
  const setVideo = sqlite.prepare(
    'UPDATE conversation_calls SET video=1 WHERE id=? AND ended_at IS NULL AND video=0',
  );
  const setEnded = sqlite.prepare(
    'UPDATE conversation_calls SET ended_at=?,last_active_at=MAX(last_active_at,?) WHERE id=? AND ended_at IS NULL',
  );
  const infoQuery = sqlite.prepare(
    'SELECT id,video,started_at,ended_at FROM conversation_calls WHERE message_id=?',
  );
  const participantQuery = sqlite.prepare(
    'SELECT user_id FROM conversation_call_participants WHERE call_id=? ORDER BY joined_at,rowid',
  );
  const open = (conversationId: string) => {
    const row = openQuery.get(conversationId) as OpenCallRow | undefined;
    return row ? openCall(row) : undefined;
  };
  const addParticipants = (callId: string, userIds: string[], now: number) => {
    let added = 0;
    for (const userId of new Set(userIds))
      added += Number(insertParticipant.run(callId, userId, now).changes);
    touchCall.run(now, callId);
    return added;
  };
  const immediate = { behavior: 'immediate' } as const;
  return {
    open,
    openCalls: () => (openCallsQuery.all() as OpenCallRow[]).map(openCall),
    start(input) {
      return orm.transaction(() => {
        const existing = open(input.conversationId);
        if (existing) {
          if (addParticipants(existing.id, input.participantIds, input.now)) touchMessage.run(existing.id);
          return { call: open(input.conversationId)!, created: false };
        }
        insertMessage.run(
          input.messageId,
          input.conversationId,
          input.starterId,
          callStartedBody(input.video),
          input.now,
        );
        insertReceipts.run(input.messageId, input.conversationId, input.starterId);
        unhide.run(input.conversationId);
        insertCall.run(
          input.id,
          input.conversationId,
          input.messageId,
          Number(input.video),
          input.now,
          input.now,
        );
        addParticipants(input.id, [input.starterId, ...input.participantIds], input.now);
        return { call: open(input.conversationId)!, created: true };
      }, immediate);
    },
    join(callId, userIds, now) {
      return orm.transaction(() => {
        const added = addParticipants(callId, userIds, now);
        if (added) touchMessage.run(callId);
        return added > 0;
      }, immediate);
    },
    touch(callId, now) {
      touchCall.run(now, callId);
    },
    markVideo(callId) {
      return orm.transaction((): string | null => {
        if (!setVideo.run(callId).changes) return null;
        const row = callRow.get(callId) as { message_id: string } | undefined;
        if (!row) return null;
        setBody.run(callStartedBody(true), row.message_id);
        return row.message_id;
      }, immediate);
    },
    end(callId, endedAt) {
      return orm.transaction((): string | null => {
        const row = callRow.get(callId) as
          { message_id: string; started_at: number; ended_at: number | null } | undefined;
        if (!row || row.ended_at !== null) return null;
        const ended = Math.max(endedAt, row.started_at);
        setEnded.run(ended, ended, callId);
        setBody.run(callEndedBody(ended - row.started_at), row.message_id);
        return row.message_id;
      }, immediate);
    },
    info(messageId) {
      const row = infoQuery.get(messageId) as
        { id: string; video: number; started_at: number; ended_at: number | null } | undefined;
      if (!row) return undefined;
      return {
        id: row.id,
        video: !!row.video,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        durationMs: row.ended_at === null ? null : row.ended_at - row.started_at,
        participantIds: (participantQuery.all(row.id) as { user_id: string }[]).map((entry) => entry.user_id),
      };
    },
  };
}
