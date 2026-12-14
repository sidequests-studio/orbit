import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  BADGE_COLORS,
  BADGE_NAME_MAX,
  MAX_SERVER_BADGES,
  MAX_TITLES,
  TITLE_IDS,
  isBadgeEmoji,
} from '../shared/badges.js';
import type { PublicBadge, ServerBadge } from '../shared/types.js';
import type { NexusDatabase } from './db.js';

/**
 * 0.65 (Day 1): badges next to names. A server's owners and admins make badges and give them to members;
 * each holder decides whether a badge shows only in that server or everywhere. Everyone may also pick a few
 * titles from a fixed list for themselves. Leaving a server takes its badges away (a trigger does it).
 */
export const BADGES_MIGRATION = `
  CREATE TABLE server_badges (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    emoji TEXT NOT NULL,
    color TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX server_badges_server_idx ON server_badges(server_id);
  CREATE TABLE badge_holders (
    badge_id TEXT NOT NULL REFERENCES server_badges(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    everywhere INTEGER NOT NULL DEFAULT 0,
    given_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    given_at INTEGER NOT NULL,
    PRIMARY KEY (badge_id, user_id)
  );
  CREATE INDEX badge_holders_user_idx ON badge_holders(user_id);
  CREATE TRIGGER badge_holders_leave AFTER DELETE ON server_members BEGIN
    DELETE FROM badge_holders WHERE user_id=OLD.user_id
      AND badge_id IN (SELECT id FROM server_badges WHERE server_id=OLD.server_id);
  END;
  CREATE TABLE user_titles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    titles TEXT NOT NULL
  );
`;

const badgeSchema = z
  .object({
    name: z.string().trim().min(1).max(BADGE_NAME_MAX),
    emoji: z.string().trim().refine(isBadgeEmoji, 'Pick one emoji for the badge'),
    color: z
      .string()
      .transform((value) => value.toUpperCase())
      .refine((value) => BADGE_COLORS.includes(value), 'Pick one of the badge colours'),
  })
  .strict();
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};

export function registerBadges(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    requireAdmin: (userId: string, serverId: string) => void;
    isMember: (userId: string, serverId: string) => boolean;
    /** The server's badges or who holds them changed (members fetch the server again). */
    serverChanged: (serverId: string) => void;
    /** Someone's titles or everywhere-badges changed (everyone who sees them gets the new profile). */
    userChanged: (userId: string) => void;
  },
) {
  const sql = database.sqlite;
  const badgeQuery = sql.prepare('SELECT id, server_id FROM server_badges WHERE id=?');
  const countQuery = sql.prepare('SELECT COUNT(*) AS n FROM server_badges WHERE server_id=?');
  const publicHolders = sql.prepare('SELECT user_id FROM badge_holders WHERE badge_id=? AND everywhere=1');

  /** The badge, checked to belong to this server. */
  const badgeIn = (serverId: string, badgeId: string) => {
    const badge = badgeQuery.get(badgeId) as { id: string; server_id: string } | undefined;
    if (!badge || badge.server_id !== serverId) fail(404, 'That badge is gone');
    return badge!;
  };
  const params = z.object({ id: z.string().uuid() });
  const badgeParams = z.object({ id: z.string().uuid(), badgeId: z.string().uuid() });
  const holderParams = badgeParams.extend({ userId: z.string().uuid() });

  app.post('/api/servers/:id/badges', async (request) => {
    const userId = options.user(request);
    const { id } = params.parse(request.params);
    options.requireAdmin(userId, id);
    const body = badgeSchema.parse(request.body);
    if ((countQuery.get(id) as { n: number }).n >= MAX_SERVER_BADGES)
      fail(400, `A server can have up to ${MAX_SERVER_BADGES} badges`);
    const badgeId = randomUUID();
    sql
      .prepare('INSERT INTO server_badges (id, server_id, name, emoji, color, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(badgeId, id, body.name, body.emoji, body.color, Date.now());
    options.serverChanged(id);
    return { id: badgeId };
  });
  app.patch('/api/servers/:id/badges/:badgeId', async (request) => {
    const userId = options.user(request);
    const { id, badgeId } = badgeParams.parse(request.params);
    options.requireAdmin(userId, id);
    badgeIn(id, badgeId);
    const body = badgeSchema.parse(request.body);
    sql
      .prepare('UPDATE server_badges SET name=?, emoji=?, color=? WHERE id=?')
      .run(body.name, body.emoji, body.color, badgeId);
    options.serverChanged(id);
    for (const { user_id } of publicHolders.all(badgeId) as { user_id: string }[]) options.userChanged(user_id);
    return { ok: true };
  });
  app.delete('/api/servers/:id/badges/:badgeId', async (request) => {
    const userId = options.user(request);
    const { id, badgeId } = badgeParams.parse(request.params);
    options.requireAdmin(userId, id);
    badgeIn(id, badgeId);
    const shown = publicHolders.all(badgeId) as { user_id: string }[];
    sql.prepare('DELETE FROM server_badges WHERE id=?').run(badgeId);
    options.serverChanged(id);
    for (const { user_id } of shown) options.userChanged(user_id);
    return { ok: true };
  });
  app.put('/api/servers/:id/badges/:badgeId/holders/:userId', async (request) => {
    const actorId = options.user(request);
    const { id, badgeId, userId } = holderParams.parse(request.params);
    options.requireAdmin(actorId, id);
    badgeIn(id, badgeId);
    if (!options.isMember(userId, id)) fail(400, 'Only members of this server can get its badges');
    sql
      .prepare(
        'INSERT OR IGNORE INTO badge_holders (badge_id, user_id, everywhere, given_by, given_at) VALUES (?, ?, 0, ?, ?)',
      )
      .run(badgeId, userId, actorId, Date.now());
    options.serverChanged(id);
    return { ok: true };
  });
  app.delete('/api/servers/:id/badges/:badgeId/holders/:userId', async (request) => {
    const actorId = options.user(request);
    const { id, badgeId, userId } = holderParams.parse(request.params);
    options.requireAdmin(actorId, id);
    badgeIn(id, badgeId);
    const removed = sql
      .prepare('DELETE FROM badge_holders WHERE badge_id=? AND user_id=? RETURNING everywhere')
      .get(badgeId, userId) as { everywhere: number } | undefined;
    options.serverChanged(id);
    if (removed?.everywhere) options.userChanged(userId);
    return { ok: true };
  });
  // The holder decides where a badge shows: only in its server, or everywhere.
  app.patch('/api/me/badges/:badgeId', async (request) => {
    const userId = options.user(request);
    const { badgeId } = z.object({ badgeId: z.string().uuid() }).parse(request.params);
    const { everywhere } = z.object({ everywhere: z.boolean() }).strict().parse(request.body);
    const changed = sql
      .prepare('UPDATE badge_holders SET everywhere=? WHERE badge_id=? AND user_id=?')
      .run(everywhere ? 1 : 0, badgeId, userId).changes;
    if (!changed) fail(404, "You don't have that badge");
    options.userChanged(userId);
    return { ok: true };
  });
  app.put('/api/me/titles', async (request) => {
    const userId = options.user(request);
    const { titles } = z
      .object({ titles: z.array(z.enum(TITLE_IDS as [string, ...string[]])).max(MAX_TITLES) })
      .strict()
      .parse(request.body);
    const unique = [...new Set(titles)];
    if (unique.length) {
      sql
        .prepare(
          'INSERT INTO user_titles (user_id, titles) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET titles=excluded.titles',
        )
        .run(userId, JSON.stringify(unique));
    } else sql.prepare('DELETE FROM user_titles WHERE user_id=?').run(userId);
    options.userChanged(userId);
    return { titles: unique };
  });
}

/** Reads badges for the server list and for profiles (made before the routes, which need more of the app). */
export function badgeReader(database: NexusDatabase) {
  const sql = database.sqlite;
  const listQuery = sql.prepare(
    'SELECT id, name, emoji, color FROM server_badges WHERE server_id=? ORDER BY created_at, id',
  );
  const holdersQuery = sql.prepare(
    `SELECT h.badge_id, h.user_id FROM badge_holders h JOIN server_badges b ON b.id=h.badge_id
     WHERE b.server_id=? ORDER BY h.given_at, h.user_id`,
  );
  const publicQuery = sql.prepare(
    `SELECT b.id, b.name, b.emoji, b.color, b.server_id, s.name AS server FROM badge_holders h
     JOIN server_badges b ON b.id=h.badge_id JOIN servers s ON s.id=b.server_id
     WHERE h.user_id=? AND h.everywhere=1 ORDER BY h.given_at, b.id`,
  );
  const titlesQuery = sql.prepare('SELECT titles FROM user_titles WHERE user_id=?');
  // Day 2 #15: the same for everyone at once (the start-up data lists every person).
  const everyonePublicQuery = sql.prepare(
    `SELECT h.user_id, b.id, b.name, b.emoji, b.color, b.server_id, s.name AS server FROM badge_holders h
     JOIN server_badges b ON b.id=h.badge_id JOIN servers s ON s.id=b.server_id
     WHERE h.everywhere=1 ORDER BY h.given_at, b.id`,
  );
  const everyoneTitlesQuery = sql.prepare('SELECT user_id, titles FROM user_titles');
  type BadgeRow = Omit<PublicBadge, 'serverId'> & { server_id: string };
  const asBadge = ({ server_id, ...badge }: BadgeRow): PublicBadge => ({ ...badge, serverId: server_id });
  const shown = (stored: string | undefined, badges: PublicBadge[]): { titles?: string[]; badges?: PublicBadge[] } => {
    let titles: string[];
    try {
      titles = stored ? (JSON.parse(stored) as string[]).filter((id) => TITLE_IDS.includes(id)) : [];
    } catch {
      titles = [];
    }
    return { ...(titles.length ? { titles } : {}), ...(badges.length ? { badges } : {}) };
  };
  return {
    /** The server's badges with who holds each (members get them with the server). */
    forServer(serverId: string): ServerBadge[] {
      const badges = listQuery.all(serverId) as Omit<ServerBadge, 'memberIds'>[];
      if (!badges.length) return [];
      const holders = new Map<string, string[]>();
      for (const row of holdersQuery.all(serverId) as { badge_id: string; user_id: string }[])
        holders.set(row.badge_id, [...(holders.get(row.badge_id) ?? []), row.user_id]);
      return badges.map((badge) => ({ ...badge, memberIds: holders.get(badge.id) ?? [] }));
    },
    /** What everyone sees next to someone's name: their titles and the badges they show everywhere. */
    profile(userId: string) {
      const row = titlesQuery.get(userId) as { titles: string } | undefined;
      return shown(row?.titles, (publicQuery.all(userId) as BadgeRow[]).map(asBadge));
    },
    /** Everyone's titles and everywhere-badges from two reads; returns a lookup by person. */
    everyone() {
      const titles = new Map(
        (everyoneTitlesQuery.all() as { user_id: string; titles: string }[]).map((row) => [row.user_id, row.titles]),
      );
      const badges = new Map<string, PublicBadge[]>();
      for (const { user_id, ...row } of everyonePublicQuery.all() as (BadgeRow & { user_id: string })[])
        badges.set(user_id, [...(badges.get(user_id) ?? []), asBadge(row)]);
      return (userId: string) => shown(titles.get(userId), badges.get(userId) ?? []);
    },
  };
}
