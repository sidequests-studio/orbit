// 0.81 (release): scheduled server events. Their details are server-level info (like a channel's name), so the host
// keeps them readable — they aren't end-to-end encrypted.
export const EVENT_LIMITS = {
  title: 100,
  description: 1000,
  place: 100,
  /** Events that haven't ended yet, per server. */
  open: 50,
  /** How far ahead an event may start. */
  aheadMs: 366 * 24 * 60 * 60_000,
} as const;
/** An event without an end shows "Happening now" this long after it starts. */
export const EVENT_DEFAULT_LENGTH_MS = 2 * 60 * 60_000;
/** A finished event stays under "Past" this long, then the host removes it. */
export const EVENT_KEEP_PAST_MS = 7 * 24 * 60 * 60_000;

export type ServerEvent = {
  id: string;
  serverId: string;
  title: string;
  description: string;
  startsAt: number;
  endsAt: number | null;
  /** A voice channel of the server, or null when it happens somewhere else (`place`). */
  channelId: string | null;
  place: string | null;
  createdBy: string | null;
  /** Members who pressed "Interested". */
  interestedIds: string[];
};
/** What the host tells interested people (socket `server-event:alert`). */
export type ServerEventAlert = {
  kind: 'started' | 'cancelled';
  eventId: string;
  serverId: string;
  serverName: string;
  title: string;
};

export const eventEnd = (event: Pick<ServerEvent, 'startsAt' | 'endsAt'>) =>
  event.endsAt ?? event.startsAt + EVENT_DEFAULT_LENGTH_MS;
export function eventState(event: Pick<ServerEvent, 'startsAt' | 'endsAt'>, now: number) {
  if (now < event.startsAt) return 'upcoming' as const;
  return now < eventEnd(event) ? ('live' as const) : ('past' as const);
}
