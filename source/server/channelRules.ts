// 0.81 (release): channel rules — a voice channel's user limit, and age-restricted (18+) text and voice channels.
// Members under 18, and accounts that haven't given a full birth date here yet, don't see an age-restricted channel at
// all: index.ts folds `hidden` into channelPolicy, so its messages, voice and keys are refused like a private channel's.
// Of the birth year only whether someone is 18 is kept: nothing more for adults, the day they turn 18 for the rest.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { NexusDatabase } from './db.js';
import type { BirthDate } from './people.js';

export const VOICE_FULL = 'This voice channel is full';
const ADULT_AGE = 18;

export const channelRulesMigration = () => `
  CREATE TABLE channel_rules (
    channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    age_restricted INTEGER NOT NULL DEFAULT 0,
    user_limit INTEGER
  );
  CREATE TABLE adult_status (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    adult_from INTEGER NOT NULL
  );`;

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
type RuleRow = { age_restricted: number; user_limit: number | null; server_id: string };

export function registerChannelRules(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    role: (userId: string, serverId: string) => string | undefined | null;
    channel: (id: string) => { server_id: string; type: string } | undefined;
    /** The rules changed: channel rooms, calls and every member's navigation follow. */
    changed: (serverId: string) => void;
  },
) {
  const sql = database.sqlite;
  const ruleRead = sql.prepare(
    `SELECT r.age_restricted, r.user_limit, c.server_id FROM channel_rules r JOIN channels c ON c.id=r.channel_id
     WHERE r.channel_id=?`,
  );
  const ruleWrite = sql.prepare(
    `INSERT INTO channel_rules (channel_id, age_restricted, user_limit) VALUES (?, ?, ?)
     ON CONFLICT(channel_id) DO UPDATE SET age_restricted=excluded.age_restricted, user_limit=excluded.user_limit`,
  );
  const adultRead = sql.prepare('SELECT adult_from FROM adult_status WHERE user_id=?');
  // 0.81.1 (security): write-once, so a second birth date can't turn an under-18 into an adult.
  const adultWrite = sql.prepare(
    'INSERT INTO adult_status (user_id, adult_from) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING',
  );
  const gatedServer = sql.prepare(
    `SELECT 1 FROM server_members m JOIN channels c ON c.server_id=m.server_id
     JOIN channel_rules r ON r.channel_id=c.id AND r.age_restricted=1 WHERE m.user_id=? LIMIT 1`,
  );
  const read = (channelId: string) => ruleRead.get(channelId) as RuleRow | undefined;
  const staff = (userId: string, serverId: string) =>
    ['owner', 'admin'].includes(options.role(userId, serverId) ?? '');
  const isAdult = (userId: string, now: number) => {
    const row = adultRead.get(userId) as { adult_from: number } | undefined;
    return !!row && row.adult_from <= now;
  };
  const rules = (channelId: string) => {
    const row = read(channelId);
    return { ageRestricted: !!row?.age_restricted, userLimit: row?.user_limit ?? null };
  };

  app.put('/api/channels/:id/rules', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const channel = options.channel(id) ?? fail(404, 'Channel not found');
    if (!staff(userId, channel.server_id)) fail(403, 'Administrator permission required');
    const body = z
      .object({
        ageRestricted: z.boolean().optional(),
        userLimit: z.number().int().min(2).max(99).nullable().optional(),
      })
      .strict()
      .parse(request.body);
    if (body.userLimit && channel.type !== 'voice') fail(400, 'Only voice channels have a user limit.');
    const current = rules(id);
    const next = {
      ageRestricted: body.ageRestricted ?? current.ageRestricted,
      userLimit: body.userLimit === undefined ? current.userLimit : body.userLimit,
    };
    ruleWrite.run(id, +next.ageRestricted, next.userLimit);
    options.changed(channel.server_id);
    return next;
  });

  return {
    rules,
    /** Bootstrap: only the rules that are set. */
    view(channelId: string) {
      const { ageRestricted, userLimit } = rules(channelId);
      return { ...(ageRestricted ? { ageRestricted: true } : {}), ...(userLimit ? { userLimit } : {}) };
    },
    /** An age-restricted channel this person mustn't see: under 18, or no birth date yet. Owners and admins see it. */
    hidden(userId: string, channelId: string, now = Date.now()) {
      const row = read(channelId);
      return !!row?.age_restricted && !staff(userId, row.server_id) && !isAdult(userId, now);
    },
    /** Joining would go over the channel's user limit (`others`: people already in). Owners and admins still join. */
    full(userId: string, channelId: string, others: number) {
      const row = read(channelId);
      return !!row?.user_limit && others >= row.user_limit && !staff(userId, row.server_id);
    },
    /** A full birth date was given (sign-up or the birthday prompt). */
    noteBirthDate(userId: string, date: BirthDate, now = Date.now()) {
      const adultOn = new Date(date.year + ADULT_AGE, date.month - 1, date.day).getTime();
      adultWrite.run(userId, adultOn <= now ? 0 : adultOn);
    },
    /** A full birth date was given here already (it's never asked for again). */
    knowsBirthDate: (userId: string) => !!adultRead.get(userId),
    /** In a server with an age-restricted channel, but never gave a full birth date here: the app asks once. */
    mustAsk(userId: string) {
      return !adultRead.get(userId) && !!gatedServer.get(userId);
    },
  };
}
