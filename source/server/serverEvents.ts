// 0.81 (release): scheduled server events. Owners, admins and roles with "Can make events" plan them; members mark
// themselves interested. The host tells interested people when one starts or is cancelled. Event details are
// server-level info, kept readable here (not end-to-end encrypted), like a channel's name.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  EVENT_DEFAULT_LENGTH_MS,
  EVENT_KEEP_PAST_MS,
  EVENT_LIMITS,
  eventEnd,
  type ServerEvent,
  type ServerEventAlert,
} from '../shared/serverEvents.js';
import type { NexusDatabase } from './db.js';

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const idSchema = z.string().uuid();
const eventSchema = z
  .object({
    title: z.string().trim().min(1).max(EVENT_LIMITS.title),
    description: z.string().trim().max(EVENT_LIMITS.description).default(''),
    startsAt: z.number().int().safe(),
    endsAt: z.number().int().safe().nullable().default(null),
    channelId: idSchema.nullable().default(null),
    place: z.string().trim().max(EVENT_LIMITS.place).nullable().default(null),
  })
  .strict();

export const SERVER_EVENTS_MIGRATION = `
  CREATE TABLE server_events (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    starts_at INTEGER NOT NULL,
    ends_at INTEGER,
    channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
    place TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    started_at INTEGER
  );
  CREATE INDEX server_events_server_idx ON server_events(server_id, starts_at);
  CREATE INDEX server_events_due_idx ON server_events(starts_at) WHERE started_at IS NULL;
  CREATE TABLE server_event_interest (
    event_id TEXT NOT NULL REFERENCES server_events(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(event_id, user_id)
  );
  ALTER TABLE server_roles ADD COLUMN events INTEGER NOT NULL DEFAULT 0;`;

type EventRow = {
  id: string;
  server_id: string;
  title: string;
  description: string;
  starts_at: number;
  ends_at: number | null;
  channel_id: string | null;
  place: string | null;
  created_by: string | null;
  started_at: number | null;
};
const endOf = (row: EventRow) => eventEnd({ startsAt: row.starts_at, endsAt: row.ends_at });

export function registerServerEvents(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    role: (userId: string, serverId: string) => string | null | undefined;
    /** Owners, admins and members with a role that has "Can make events". */
    mayMake: (userId: string, serverId: string) => boolean;
    /** The server's events changed (everyone in it reloads them). */
    changed: (serverId: string) => void;
    /** Tells these members: their open apps, and the phones of those not using Orbit. */
    alert: (userIds: string[], alert: ServerEventAlert, about: { authorId: string | null }) => void;
  },
) {
  const sql = database.sqlite;
  const list = sql.prepare('SELECT * FROM server_events WHERE server_id=? ORDER BY starts_at, id');
  const read = sql.prepare('SELECT * FROM server_events WHERE id=? AND server_id=?');
  const openCount = sql.prepare(
    'SELECT COUNT(*) AS n FROM server_events WHERE server_id=? AND COALESCE(ends_at, starts_at + ?) > ?',
  );
  const insert =
    sql.prepare(`INSERT INTO server_events (title, description, starts_at, ends_at, channel_id, place,
      updated_at, started_at, id, server_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update =
    sql.prepare(`UPDATE server_events SET title=?, description=?, starts_at=?, ends_at=?, channel_id=?,
      place=?, updated_at=?, started_at=? WHERE id=? AND server_id=?`);
  const remove = sql.prepare('DELETE FROM server_events WHERE id=?');
  // Only people still in the server count (someone who left keeps no say, and hears nothing).
  const interested = sql.prepare(
    `SELECT i.user_id FROM server_event_interest i
     JOIN server_members m ON m.server_id=? AND m.user_id=i.user_id
     WHERE i.event_id=? ORDER BY i.created_at`,
  );
  const interestAdd = sql.prepare(
    'INSERT OR IGNORE INTO server_event_interest (event_id, user_id, created_at) VALUES (?, ?, ?)',
  );
  const interestRemove = sql.prepare('DELETE FROM server_event_interest WHERE event_id=? AND user_id=?');
  const channelRead = sql.prepare('SELECT server_id, type FROM channels WHERE id=?');
  const serverName = sql.prepare('SELECT name FROM servers WHERE id=?');
  const due = sql.prepare('SELECT * FROM server_events WHERE started_at IS NULL AND starts_at<=?');
  const claim = sql.prepare('UPDATE server_events SET started_at=? WHERE id=? AND started_at IS NULL');
  const expired = sql.prepare(
    'SELECT id, server_id FROM server_events WHERE COALESCE(ends_at, starts_at + ?) < ?',
  );

  const interestedIds = (row: EventRow) =>
    (interested.all(row.server_id, row.id) as { user_id: string }[]).map((entry) => entry.user_id);
  const toEvent = (row: EventRow): ServerEvent => ({
    id: row.id,
    serverId: row.server_id,
    title: row.title,
    description: row.description,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    channelId: row.channel_id,
    place: row.place,
    createdBy: row.created_by,
    interestedIds: interestedIds(row),
  });
  const tell = (row: EventRow, kind: ServerEventAlert['kind']) => {
    const people = interestedIds(row);
    if (!people.length) return;
    const name = (serverName.get(row.server_id) as { name: string } | undefined)?.name ?? 'A server';
    options.alert(
      people,
      { kind, eventId: row.id, serverId: row.server_id, serverName: name, title: row.title },
      { authorId: row.created_by },
    );
  };

  const member = (request: FastifyRequest) => {
    const userId = options.user(request);
    const ids = z.object({ id: idSchema, eventId: idSchema.optional() }).parse(request.params);
    if (!options.role(userId, ids.id)) fail(403, 'You’re not in this server.');
    return { userId, ...ids };
  };
  const existing = (serverId: string, eventId: string) =>
    (read.get(eventId, serverId) as EventRow | undefined) ?? fail(404, 'That event is gone.');
  /** Owners, admins, and creators who can still make events change or cancel an event. */
  const mayChange = (userId: string, row: EventRow) => {
    const role = options.role(userId, row.server_id);
    // 0.81.1 (security): losing the events role also ends a creator's power to move (re-announce) or cancel.
    return (
      role === 'owner' ||
      role === 'admin' ||
      (row.created_by === userId && options.mayMake(userId, row.server_id))
    );
  };
  const clean = (serverId: string, raw: unknown, now: number, previous?: EventRow) => {
    const body = eventSchema.parse(raw);
    const place = body.place || null;
    if (!!body.channelId === !!place) fail(400, 'Choose a voice channel or write where it happens.');
    if (body.channelId) {
      const channel = channelRead.get(body.channelId) as { server_id: string; type: string } | undefined;
      if (channel?.server_id !== serverId || channel.type !== 'voice')
        fail(400, 'Pick a voice channel of this server.');
    }
    // An event that already started keeps its start; a new start must be ahead (and within a year).
    const moved = body.startsAt !== previous?.starts_at;
    if (moved && (body.startsAt <= now || body.startsAt > now + EVENT_LIMITS.aheadMs))
      fail(400, 'Pick a start time in the future, within a year.');
    if (
      body.endsAt !== null &&
      (body.endsAt <= body.startsAt || body.endsAt > body.startsAt + EVENT_LIMITS.aheadMs)
    )
      fail(400, 'The end has to come after the start.');
    return [
      body.title,
      body.description,
      body.startsAt,
      body.endsAt,
      body.channelId,
      place,
      now,
      // A new start time is announced again when it comes.
      moved ? null : (previous?.started_at ?? null),
    ] as const;
  };

  app.get('/api/servers/:id/events', async (request): Promise<ServerEvent[]> => {
    const { id } = member(request);
    return (list.all(id) as EventRow[]).map(toEvent);
  });
  app.post('/api/servers/:id/events', async (request): Promise<ServerEvent> => {
    const { userId, id } = member(request);
    if (!options.mayMake(userId, id)) fail(403, 'Ask an admin for a role that can make events.');
    const now = Date.now();
    const values = clean(id, request.body, now);
    if ((openCount.get(id, EVENT_DEFAULT_LENGTH_MS, now) as { n: number }).n >= EVENT_LIMITS.open)
      fail(400, `A server can plan up to ${EVENT_LIMITS.open} events at a time.`);
    const eventId = randomUUID();
    insert.run(...values, eventId, id, userId, now);
    options.changed(id);
    return toEvent(existing(id, eventId));
  });
  app.put('/api/servers/:id/events/:eventId', async (request): Promise<ServerEvent> => {
    const { userId, id, eventId } = member(request);
    const row = existing(id, eventId!);
    if (!mayChange(userId, row))
      fail(403, 'Only owners, admins and its maker (while they can make events) can change this event.');
    update.run(...clean(id, request.body, Date.now(), row), eventId!, id);
    options.changed(id);
    return toEvent(existing(id, eventId!));
  });
  app.delete('/api/servers/:id/events/:eventId', async (request) => {
    const { userId, id, eventId } = member(request);
    const row = existing(id, eventId!);
    if (!mayChange(userId, row))
      fail(403, 'Only owners, admins and its maker (while they can make events) can cancel this event.');
    // Read who to tell before the row (and its interested list) goes; an event that's over just leaves quietly.
    if (endOf(row) > Date.now()) tell(row, 'cancelled');
    remove.run(eventId!);
    options.changed(id);
    return { ok: true };
  });
  app.put('/api/servers/:id/events/:eventId/interest', async (request): Promise<ServerEvent> => {
    const { userId, id, eventId } = member(request);
    const { interested: on } = z.object({ interested: z.boolean() }).strict().parse(request.body);
    const row = existing(id, eventId!);
    if (on) interestAdd.run(row.id, userId, Date.now());
    else interestRemove.run(row.id, userId);
    options.changed(id);
    return toEvent(row);
  });

  /** Tells interested people about events that started, and removes those over for a week. Reads the database, so
   *  nothing is lost over a restart; each start is announced once. */
  const sweep = (now = Date.now()) => {
    const touched = new Set<string>();
    for (const row of due.all(now) as EventRow[]) {
      if (!claim.run(now, row.id).changes) continue;
      touched.add(row.server_id);
      // After a long downtime an event that is already over isn't announced as starting.
      if (endOf(row) > now) tell(row, 'started');
    }
    for (const row of expired.all(EVENT_DEFAULT_LENGTH_MS, now - EVENT_KEEP_PAST_MS) as {
      id: string;
      server_id: string;
    }[]) {
      remove.run(row.id);
      touched.add(row.server_id);
    }
    for (const serverId of touched) options.changed(serverId);
  };
  const sweepTimer = setInterval(() => {
    try {
      sweep();
    } catch (error) {
      app.log.warn({ err: error }, 'Could not check server events');
    }
  }, 30_000);
  sweepTimer.unref();
  app.addHook('onClose', async () => clearInterval(sweepTimer));

  return { sweep };
}
