import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { NexusDatabase } from './db.js';

/** 0.57 (#1): the game someone is playing right now (in memory; the desktop app reports it). */
export type PlayingNow = {
  key: string;
  name: string;
  storeUrl: string | null;
  icon: string | null;
  since: number;
};
export type GameEntry = {
  key: string;
  name: string;
  storeUrl: string | null;
  /** Session 1 (#24): the game's icon, a small PNG data address, or null. */
  icon: string | null;
  totalSeconds: number;
  lastPlayedAt: number;
  hidden: boolean;
};
type GameRow = {
  game_key: string;
  name: string;
  store_url: string | null;
  icon: string | null;
  total_seconds: number;
  last_played_at: number;
  hidden: number;
  played_hidden: number;
};

// Store links only go to these sites, so a made-up "store page" can't send friends anywhere else.
const STORE_HOSTS = new Set([
  'store.steampowered.com',
  'store.epicgames.com',
  'www.roblox.com',
  'www.leagueoflegends.com',
  'playvalorant.com',
  'www.minecraft.net',
  'overwatch.blizzard.com',
  'worldofwarcraft.blizzard.com',
  'www.rockstargames.com',
  'genshin.hoyoverse.com',
  'osu.ppy.sh',
  'www.ea.com',
  // Session 1 (#21): the other launchers' stores and the Battle.net games.
  'www.gog.com',
  'store.ubisoft.com',
  'www.xbox.com',
  'www.riotgames.com',
  'diablo4.blizzard.com',
  'hearthstone.blizzard.com',
  'starcraft2.blizzard.com',
  'www.callofduty.com',
]);
const storeUrlSchema = z
  .string()
  .max(300)
  .url()
  .refine((value) => {
    const url = new URL(value);
    return url.protocol === 'https:' && STORE_HOSTS.has(url.hostname);
  }, 'That store link is not allowed')
  .nullable();
const gameSchema = z
  .object({
    key: z
      .string()
      .min(3)
      .max(100)
      .regex(/^[a-z]+:[^\s][^\0]*$/),
    name: z.string().trim().min(1).max(100),
    storeUrl: storeUrlSchema,
    // A 32 px PNG is a few kB; only PNG data addresses, so it can't point anywhere.
    icon: z
      .string()
      .max(16_000)
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/)
      .nullable()
      .optional(),
  })
  .strict();
/** One report counts at most this much time, so an app that vanished without saying "stopped" can't add hours. */
const MAX_STEP_MS = 10 * 60_000;

export function registerGames(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    /** Whether `viewerId` may see `userId`'s status and games (friends-only rule, blocks). */
    sees: (userId: string, viewerId: string) => boolean;
    /** 0.59 bugs (#5): they chose invisible (then nobody else sees what they play right now). */
    invisible: (userId: string) => boolean;
    exists: (userId: string) => boolean;
    changed: (userId: string) => void;
  },
) {
  const now = new Map<string, PlayingNow & { checkpoint: number; iconAt?: number }>();
  const upsert = database.sqlite.prepare(
    `INSERT INTO user_games
       (user_id, game_key, name, store_url, icon, total_seconds, last_played_at, hidden, played_hidden)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(user_id, game_key) DO UPDATE SET name=excluded.name, store_url=excluded.store_url,
       icon=COALESCE(excluded.icon, icon),
       total_seconds=total_seconds+excluded.total_seconds, last_played_at=excluded.last_played_at,
       played_hidden=MAX(played_hidden, excluded.played_hidden)`,
  );
  const list = database.sqlite.prepare(
    'SELECT * FROM user_games WHERE user_id=? ORDER BY last_played_at DESC LIMIT 200',
  );
  // 0.81.1 (security): the library keeps the 200 games it shows, so fresh keys can't pile up icons without end.
  const trim = database.sqlite.prepare(
    `DELETE FROM user_games WHERE user_id=?1 AND game_key NOT IN
       (SELECT game_key FROM user_games WHERE user_id=?1 ORDER BY last_played_at DESC LIMIT 200)`,
  );
  const setHidden = database.sqlite.prepare('UPDATE user_games SET hidden=? WHERE user_id=? AND game_key=?');
  const hiddenRead = database.sqlite.prepare('SELECT hidden FROM user_games WHERE user_id=? AND game_key=?');
  // 0.60 bugs (#1): games played while invisible stay off their list for others until they're visible again (the
  // time and "last played" would give them away once the game ends) — marked on the game's row (`played_hidden`).
  const hiddenNow = (userId: string) => (options.invisible(userId) ? 1 : 0);
  const showPlayed = database.sqlite.prepare(
    'UPDATE user_games SET played_hidden=0 WHERE user_id=? AND played_hidden=1',
  );
  /** Adds the time since the last report to the library. */
  const record = (userId: string, at: number) => {
    const current = now.get(userId);
    if (!current) return;
    const seconds = Math.floor(Math.min(MAX_STEP_MS, Math.max(0, at - current.checkpoint)) / 1000);
    upsert.run(userId, current.key, current.name, current.storeUrl, current.icon, seconds, at, hiddenNow(userId));
    current.checkpoint = at;
  };
  const stop = (userId: string) => {
    if (!now.has(userId)) return false;
    record(userId, Date.now());
    now.delete(userId);
    return true;
  };

  // The app reports the game it sees every few minutes while it runs, and null when it stops.
  app.put('/api/games/playing', async (request) => {
    const userId = options.user(request);
    const { game } = z.object({ game: gameSchema.nullable() }).strict().parse(request.body);
    const current = now.get(userId);
    const at = Date.now();
    if (!game) {
      if (stop(userId)) options.changed(userId);
      return { playing: null };
    }
    const icon = game.icon ?? null;
    if (current?.key === game.key) {
      // 0.60 bugs (#1): a newer icon replaces the first one (that was often the game's anti-cheat launcher's) — at
      // most every 10 s, and nobody is told while they're invisible (nothing they can see changed).
      const iconChanged = !!icon && icon !== current.icon && at - (current.iconAt ?? current.since) >= 10_000;
      if (iconChanged) {
        current.icon = icon;
        current.iconAt = at;
      }
      record(userId, at);
      if (iconChanged && !options.invisible(userId)) options.changed(userId);
      return {
        playing: {
          key: current.key,
          name: current.name,
          storeUrl: current.storeUrl,
          icon: current.icon,
          since: current.since,
        },
      };
    }
    if (current) stop(userId);
    now.set(userId, { ...game, icon, since: at, checkpoint: at });
    upsert.run(userId, game.key, game.name, game.storeUrl, icon, 0, at, hiddenNow(userId));
    trim.run(userId);
    options.changed(userId);
    return { playing: { ...game, icon, since: at } };
  });
  app.get('/api/users/:id/games', async (request) => {
    const viewerId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    if (!options.exists(id)) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    const own = id === viewerId;
    if (!own && !options.sees(id, viewerId)) return { games: [] };
    // 0.59 bugs (#5): while they're invisible, the game they're playing isn't listed for others at all (its time
    // and "last played" would give it away) — 0.60 bugs (#1): nor the games they played while invisible.
    const invisible = options.invisible(id);
    if (!invisible) showPlayed.run(id);
    const hiding = !own && invisible ? now.get(id)?.key : undefined;
    const games = (list.all(id) as GameRow[])
      .filter(
        (row) => (own || !row.hidden) && !(!own && invisible && row.played_hidden) && row.game_key !== hiding,
      )
      .map((row): GameEntry => ({
        key: row.game_key,
        name: row.name,
        storeUrl: row.store_url,
        icon: row.icon,
        // The game running right now counts too, so the profile doesn't lag behind.
        totalSeconds:
          row.total_seconds +
          (now.get(id)?.key === row.game_key
            ? Math.floor(Math.min(MAX_STEP_MS, Date.now() - now.get(id)!.checkpoint) / 1000)
            : 0),
        lastPlayedAt: row.last_played_at,
        hidden: !!row.hidden,
      }));
    return { games };
  });
  // 0.62 (#5): the song a music app on their PC is playing (any app Windows' media controls know), memory only.
  const listeningNow = new Map<string, { title: string; artist: string; since: number }>();
  app.put('/api/music/listening', async (request) => {
    const userId = options.user(request);
    const { track } = z
      .object({
        track: z
          .object({ title: z.string().trim().min(1).max(200), artist: z.string().trim().max(200) })
          .strict()
          .nullable(),
      })
      .strict()
      .parse(request.body);
    const current = listeningNow.get(userId);
    if (!track) {
      if (listeningNow.delete(userId)) options.changed(userId);
      return { listening: null };
    }
    if (current?.title === track.title && current.artist === track.artist) return { listening: current };
    const next = { ...track, since: Date.now() };
    listeningNow.set(userId, next);
    if (!options.invisible(userId)) options.changed(userId);
    return { listening: next };
  });
  app.patch('/api/games/:key', async (request) => {
    const userId = options.user(request);
    const { key } = z.object({ key: z.string().min(3).max(100) }).parse(request.params);
    const { hidden } = z.object({ hidden: z.boolean() }).strict().parse(request.body);
    if (!setHidden.run(hidden ? 1 : 0, userId, key).changes)
      throw Object.assign(new Error('That game is not in your library'), { statusCode: 404 });
    options.changed(userId);
    return { ok: true };
  });

  return {
    /** What `userId` plays now, as `viewerId` may see it. */
    playing: (userId: string, viewerId: string) => {
      const current = now.get(userId);
      if (!current || !options.sees(userId, viewerId)) return null;
      // A game you hid from your profile isn't shown as "Playing" either (your own view still shows it).
      const row = hiddenRead.get(userId, current.key) as { hidden: number } | undefined;
      if (row?.hidden && userId !== viewerId) return null;
      return { name: current.name, storeUrl: current.storeUrl, icon: current.icon, since: current.since };
    },
    /** 0.62 (#5): what they're listening to, as `viewerId` may see it. */
    listening: (userId: string, viewerId: string) => {
      // The song first: most people have none, and who may see it takes two reads.
      const song = listeningNow.get(userId);
      return song && options.sees(userId, viewerId) ? song : null;
    },
    /** Their last app went offline: the game (and the song) ends there. */
    offline: (userId: string) => {
      const song = listeningNow.delete(userId);
      if (stop(userId) || song) options.changed(userId);
    },
  };
}
