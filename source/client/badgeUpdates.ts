// 0.79: the chat list's badges and order follow the live notices, so the apps no longer fetch the whole start-up data
// after every message (the next capacity limit after 0.78). The rules match the server's
// counts (server/persistence/badgeRepository.ts and receiptRepository.ts); Workspace still fetches the start-up data
// on reconnect and at most once a minute after changes, to correct anything a notice couldn't.
import type { Bootstrap } from '../shared/types';

/** The safety check: after live changes, the start-up data is fetched again at most this often. */
export const BADGE_CHECK_MS = 60_000;
/** After a deletion (it may take back an unread message), sooner. */
export const BADGE_SOON_MS = 5_000;

/** What a new message's notice carries (`message:changed` with kind 'created'). */
export type NewMessageNotice = {
  type: 'channel' | 'conversation';
  id: string;
  authorId?: string;
  mentionUserIds?: string[];
  everyone?: boolean;
  /** 0.79 hosts: whose message this one replies to. */
  replyToAuthorId?: string;
  /** 0.79 hosts: the server's time of the message. */
  createdAt?: number;
};

/** A read's notice from 0.79 hosts: the chat's counts after it. */
export type ReadCounts = { type: 'channel' | 'conversation'; id: string; unread: number; mentions: number };

/** Meant for you, as the server counts it: a mention of you, @everyone, or a reply to one of your messages. */
export const isForYou = (notice: NewMessageNotice, meId: string) =>
  notice.authorId !== meId &&
  (!!notice.mentionUserIds?.includes(meId) || !!notice.everyone || notice.replyToAuthorId === meId);

/**
 * The start-up data with a new message counted, or null when only a reload can tell: a chat this app doesn't list
 * yet, a hidden chat the message may bring back, a call entry (no author), or an older server without the details.
 */
export function withNewMessage(data: Bootstrap, notice: NewMessageNotice, meId: string): Bootstrap | null {
  const { authorId, createdAt } = notice;
  if (!authorId || createdAt === undefined) return null;
  const counted = authorId === meId ? 0 : 1;
  const forYou = isForYou(notice, meId) ? 1 : 0;
  if (notice.type === 'conversation') {
    const conversation = data.conversations.find((entry) => entry.id === notice.id);
    if (!conversation || conversation.hidden) return null;
    return {
      ...data,
      conversations: data.conversations.map((entry) =>
        entry === conversation
          ? {
              ...entry,
              lastMessageAt: Math.max(entry.lastMessageAt ?? 0, createdAt),
              unread: entry.unread + counted,
              mentions: (entry.mentions ?? 0) + forYou,
            }
          : entry,
      ),
    };
  }
  const server = data.servers.find((entry) => entry.channels.some((channel) => channel.id === notice.id));
  if (!server) return null;
  // Only text channels have unread counts (the server gives others 0).
  const textChannel = server.channels.some((channel) => channel.id === notice.id && channel.type === 'text');
  if (!counted || !textChannel) return data;
  return {
    ...data,
    servers: data.servers.map((entry) =>
      entry === server
        ? {
            ...entry,
            channels: entry.channels.map((channel) =>
              channel.id === notice.id
                ? { ...channel, unread: channel.unread + 1, mentions: (channel.mentions ?? 0) + forYou }
                : channel,
            ),
          }
        : entry,
    ),
  };
}

/** The start-up data with a chat's counts after a read (from any of your apps), or null if this app doesn't list it. */
export function withReadCounts(data: Bootstrap, counts: ReadCounts): Bootstrap | null {
  const set = <T extends { id: string; unread: number; mentions?: number }>(entry: T): T =>
    entry.id === counts.id ? { ...entry, unread: counts.unread, mentions: counts.mentions } : entry;
  if (counts.type === 'conversation')
    return data.conversations.some((entry) => entry.id === counts.id)
      ? { ...data, conversations: data.conversations.map(set) }
      : null;
  return data.servers.some((server) => server.channels.some((channel) => channel.id === counts.id))
    ? { ...data, servers: data.servers.map((server) => ({ ...server, channels: server.channels.map(set) })) }
    : null;
}

/** A read's notice with its counts (0.79 hosts); older notices only say that something was read. */
export const readCountsOf = (event: unknown): ReadCounts | null => {
  const value = event as Partial<ReadCounts> | undefined;
  return value &&
    (value.type === 'channel' || value.type === 'conversation') &&
    typeof value.id === 'string' &&
    typeof value.unread === 'number' &&
    typeof value.mentions === 'number'
    ? { type: value.type, id: value.id, unread: value.unread, mentions: value.mentions }
    : null;
};
