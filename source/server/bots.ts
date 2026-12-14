// 0.81 (Day 1, bot builder): no-code bots for owners and admins. A bot wakes when someone joins, says a keyword (their
// app matches before sealing and names the bot — the host can't read the text) or on a schedule, then posts a message
// and/or gives a role. A bot's text is the admin's and kept on the host anyway, so its posts are written readable by
// the host (like birthday posts). They never go through sendMessage, so a bot's post can't wake another bot.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BOT_LIMITS, cleanKeywords, type KeywordBot, type ServerBot } from '../shared/bots.js';
import type { MessageMention } from '../shared/types.js';
import { auditContext } from './auditContext.js';
import type { NexusDatabase } from './db.js';

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const idSchema = z.string().uuid();
const validZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};
const botSchema = z
  .object({
    name: z.string().trim().min(1).max(BOT_LIMITS.name),
    enabled: z.boolean(),
    trigger: z.enum(['join', 'keyword', 'schedule']),
    keywords: z.array(z.string().max(BOT_LIMITS.keywordLength)).max(BOT_LIMITS.keywords).default([]),
    channelIds: z.array(idSchema).max(100).default([]),
    scheduleTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .nullable()
      .default(null),
    scheduleDays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    timeZone: z.string().max(64).refine(validZone, 'Unknown time zone').nullable().default(null),
    postChannelId: idSchema.nullable().default(null),
    postText: z.string().trim().max(BOT_LIMITS.text).nullable().default(null),
    roleId: idSchema.nullable().default(null),
  })
  .strict();

export const botsMigration = () => `
  CREATE TABLE server_bots (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('join','keyword','schedule')),
    keywords TEXT NOT NULL DEFAULT '[]',
    channel_ids TEXT NOT NULL DEFAULT '[]',
    schedule_time TEXT,
    schedule_days TEXT NOT NULL DEFAULT '[]',
    time_zone TEXT,
    post_channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
    post_text TEXT,
    role_id TEXT REFERENCES server_roles(id) ON DELETE SET NULL,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX server_bots_server_idx ON server_bots(server_id);
  CREATE TABLE bot_runs (
    bot_id TEXT NOT NULL REFERENCES server_bots(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    PRIMARY KEY(bot_id, day)
  );
  CREATE TABLE bot_posts (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name TEXT NOT NULL
  );`;

type BotRow = {
  id: string;
  server_id: string;
  name: string;
  enabled: number;
  trigger_kind: ServerBot['trigger'];
  keywords: string;
  channel_ids: string;
  schedule_time: string | null;
  schedule_days: string;
  time_zone: string | null;
  post_channel_id: string | null;
  post_text: string | null;
  role_id: string | null;
  created_by: string;
};
const toBot = (row: BotRow): ServerBot => ({
  id: row.id,
  name: row.name,
  enabled: !!row.enabled,
  trigger: row.trigger_kind,
  keywords: JSON.parse(row.keywords) as string[],
  channelIds: JSON.parse(row.channel_ids) as string[],
  scheduleTime: row.schedule_time,
  scheduleDays: JSON.parse(row.schedule_days) as number[],
  timeZone: row.time_zone,
  postChannelId: row.post_channel_id,
  postText: row.post_text,
  roleId: row.role_id,
});

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** The date, weekday (0 = Sunday) and minute of the day at `now` in this time zone. */
export function localTime(now: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: WEEKDAYS.indexOf(parts.weekday),
    minute: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

const escape = (value: string) => value.replace(/[\\`*_~|[\]<>#@]/g, '\\$&');
/** {user} becomes a mention of the person ("everyone" on a schedule), {server} the server's name. */
export function fillText(
  template: string,
  person: { id: string; username: string } | null,
  serverName: string,
) {
  let body = '';
  const mentions: MessageMention[] = [];
  for (const part of template.split(/(\{user\}|\{server\})/)) {
    if (part === '{user}' && person) {
      const start = body.length;
      body += `@${person.username}`;
      mentions.push({ kind: 'user', id: person.id, start, end: body.length, label: '' });
    } else if (part === '{user}') body += 'everyone';
    else if (part === '{server}') body += escape(serverName);
    else body += part;
  }
  return { body, mentions };
}

export function registerBots(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    requireAdmin: (userId: string, serverId: string) => void;
    /** Writes a readable channel message as `authorId`; `mark` runs in the same transaction. */
    postMessage: (
      channelId: string,
      authorId: string,
      body: string,
      mentions: MessageMention[],
      mark: (messageId: string) => void,
    ) => void;
    /** Gives a member a role, like the roles route (channel rooms and navigation follow). */
    assignRole: (serverId: string, roleId: string, userId: string) => void;
    /** Bootstrap changed for everyone in the server. */
    changed: (serverId: string) => void;
  },
) {
  const sql = database.sqlite;
  const list = sql.prepare('SELECT * FROM server_bots WHERE server_id=? ORDER BY created_at');
  const read = sql.prepare('SELECT * FROM server_bots WHERE id=?');
  const count = sql.prepare('SELECT COUNT(*) AS n FROM server_bots WHERE server_id=?');
  const insert = sql.prepare(`INSERT INTO server_bots (name, enabled, trigger_kind, keywords, channel_ids,
      schedule_time, schedule_days, time_zone, post_channel_id, post_text, role_id, updated_at, id, server_id,
      created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update =
    sql.prepare(`UPDATE server_bots SET name=?, enabled=?, trigger_kind=?, keywords=?, channel_ids=?,
      schedule_time=?, schedule_days=?, time_zone=?, post_channel_id=?, post_text=?, role_id=?, updated_at=?
    WHERE id=? AND server_id=?`);
  const remove = sql.prepare('DELETE FROM server_bots WHERE id=? AND server_id=?');
  const joinBots = sql.prepare(
    "SELECT * FROM server_bots WHERE server_id=? AND enabled=1 AND trigger_kind='join' ORDER BY created_at",
  );
  const keywordBots = sql.prepare(
    "SELECT id, keywords, channel_ids FROM server_bots WHERE server_id=? AND enabled=1 AND trigger_kind='keyword' ORDER BY created_at",
  );
  const scheduleBots = sql.prepare("SELECT * FROM server_bots WHERE enabled=1 AND trigger_kind='schedule'");
  const claimDay = sql.prepare('INSERT OR IGNORE INTO bot_runs (bot_id, day) VALUES (?, ?)');
  const pruneRuns = sql.prepare('DELETE FROM bot_runs WHERE day<?');
  const postWrite = sql.prepare(
    'INSERT INTO bot_posts (message_id, bot_id, server_id, name) VALUES (?, ?, ?, ?)',
  );
  const postRead = sql.prepare('SELECT bot_id, name FROM bot_posts WHERE message_id=?');
  const channelRead = sql.prepare('SELECT server_id, type FROM channels WHERE id=?');
  const roleRead = sql.prepare('SELECT 1 FROM server_roles WHERE id=? AND server_id=?');
  const serverRow = sql.prepare('SELECT name, owner_id FROM servers WHERE id=?');
  const personRead = sql.prepare('SELECT id, username FROM users WHERE id=?');
  const channelOf = (id: string) => channelRead.get(id) as { server_id: string; type: string } | undefined;

  const attempt = (botId: string, run: () => void) => {
    try {
      run();
    } catch (error) {
      app.log.warn({ err: error, botId }, 'A bot could not run');
    }
  };
  // In memory: a bot runs at most BOT_LIMITS.runsPerMinute times a minute, so two bots can't feed each other.
  const recentRuns = new Map<string, number[]>();
  const mayRun = (botId: string, now: number) => {
    const recent = (recentRuns.get(botId) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= BOT_LIMITS.runsPerMinute) return false;
    recentRuns.set(botId, [...recent, now]);
    return true;
  };
  const run = (bot: BotRow, personId: string | null, now = Date.now()) => {
    if (!mayRun(bot.id, now)) return;
    const channelId = bot.post_channel_id;
    const channel = channelId ? channelOf(channelId) : undefined;
    // A deleted channel clears the column; one moved elsewhere or not a text channel gets no post either.
    if (channelId && bot.post_text && channel?.server_id === bot.server_id && channel.type === 'text')
      attempt(bot.id, () => {
        const person = personId
          ? (personRead.get(personId) as { id: string; username: string } | undefined)
          : null;
        const server = serverRow.get(bot.server_id) as { name: string; owner_id: string } | undefined;
        if (!server) return;
        const name = server.name;
        const { body, mentions } = fillText(bot.post_text!, person ?? null, name);
        // Stored under the owner (always a member), not the bot's maker, who may leave or lose admin; never shown.
        options.postMessage(channelId, server.owner_id, body, mentions, (messageId) =>
          postWrite.run(messageId, bot.id, bot.server_id, bot.name),
        );
      });
    const roleId = bot.role_id;
    if (roleId && personId)
      attempt(bot.id, () => {
        // The moderation log names the bot (audit.ts reads 'bot:' operations); same request id, so it refreshes.
        const outer = auditContext.getStore();
        auditContext.run(
          { actorId: null, requestId: outer?.requestId ?? randomUUID(), operation: `bot:${bot.name}` },
          () => options.assignRole(bot.server_id, roleId, personId),
        );
      });
  };

  const clean = (serverId: string, raw: unknown) => {
    const body = botSchema.parse(raw);
    const keyword = body.trigger === 'keyword';
    const schedule = body.trigger === 'schedule';
    const keywords = keyword ? cleanKeywords(body.keywords) : [];
    if (keyword && !keywords.length) fail(400, 'Add at least one word.');
    if (schedule && (!body.scheduleTime || !body.timeZone || !body.scheduleDays.length))
      fail(400, 'Pick a time and at least one day.');
    if (schedule && body.roleId) fail(400, 'A bot on a schedule has nobody to give a role to.');
    const postText = body.postText || null;
    if (!!body.postChannelId !== !!postText) fail(400, 'A post needs both a channel and its text.');
    if (!body.postChannelId && !body.roleId)
      fail(400, 'Choose what the bot does: post a message, give a role, or both.');
    const textChannel = (id: string) => {
      const channel = channelOf(id);
      return channel?.server_id === serverId && channel.type === 'text';
    };
    if (body.postChannelId && !textChannel(body.postChannelId))
      fail(400, 'Pick a text channel of this server.');
    const channelIds = keyword ? [...new Set(body.channelIds)] : [];
    if (!channelIds.every(textChannel)) fail(400, 'Pick text channels of this server.');
    if (body.roleId && !roleRead.get(body.roleId, serverId)) fail(400, 'Pick a role of this server.');
    return [
      body.name,
      +body.enabled,
      body.trigger,
      JSON.stringify(keywords),
      JSON.stringify(channelIds),
      schedule ? body.scheduleTime : null,
      JSON.stringify(schedule ? [...new Set(body.scheduleDays)].sort((a, b) => a - b) : []),
      schedule ? body.timeZone : null,
      body.postChannelId,
      postText,
      body.roleId,
      Date.now(),
    ] as const;
  };
  const params = (request: FastifyRequest) => {
    const userId = options.user(request);
    const ids = z.object({ id: idSchema, botId: idSchema.optional() }).parse(request.params);
    options.requireAdmin(userId, ids.id);
    return { userId, ...ids };
  };

  app.get('/api/servers/:id/bots', async (request): Promise<ServerBot[]> => {
    const { id } = params(request);
    return (list.all(id) as BotRow[]).map(toBot);
  });
  app.post('/api/servers/:id/bots', async (request): Promise<ServerBot> => {
    const { userId, id } = params(request);
    const values = clean(id, request.body);
    if ((count.get(id) as { n: number }).n >= BOT_LIMITS.bots)
      fail(400, `A server can have up to ${BOT_LIMITS.bots} bots.`);
    const botId = randomUUID();
    insert.run(...values, botId, id, userId, Date.now());
    options.changed(id);
    return toBot(read.get(botId) as BotRow);
  });
  app.put('/api/servers/:id/bots/:botId', async (request): Promise<ServerBot> => {
    const { id, botId } = params(request);
    if (!update.run(...clean(id, request.body), botId!, id).changes) fail(404, 'That bot is gone.');
    options.changed(id);
    return toBot(read.get(botId!) as BotRow);
  });
  app.delete('/api/servers/:id/bots/:botId', async (request) => {
    const { id, botId } = params(request);
    if (!remove.run(botId!, id).changes) fail(404, 'That bot is gone.');
    recentRuns.delete(botId!);
    options.changed(id);
    return { ok: true };
  });

  /** Runs the schedule bots that are due: a chosen weekday, up to an hour after their time, once a local day. */
  const sweep = (now = new Date()) => {
    for (const bot of scheduleBots.all() as BotRow[])
      attempt(bot.id, () => {
        if (!bot.schedule_time || !bot.time_zone) return;
        const local = localTime(now, bot.time_zone);
        const [hours, minutes] = bot.schedule_time.split(':').map(Number);
        const late = local.minute - (hours * 60 + minutes);
        // No stale posts after a long downtime: more than an hour late, it waits for the next day.
        if (late < 0 || late >= 60 || !(JSON.parse(bot.schedule_days) as number[]).includes(local.weekday))
          return;
        if (claimDay.run(bot.id, local.date).changes) run(bot, null, now.getTime());
      });
    pruneRuns.run(new Date(now.getTime() - 3 * 86_400_000).toISOString().slice(0, 10));
  };
  const sweepTimer = setInterval(() => sweep(), 30_000);
  sweepTimer.unref();
  app.addHook('onClose', async () => clearInterval(sweepTimer));

  return {
    sweep,
    /** A member joined (an invite, or an approved request): the server's join bots greet them. */
    joined(serverId: string, userId: string) {
      for (const bot of joinBots.all(serverId) as BotRow[]) run(bot, userId);
    },
    /** After a channel message was sent: the keyword bots the sender's app named (it matched before sealing). */
    keyword(userId: string, channelId: string, botIds: string[]) {
      const channel = channelOf(channelId);
      for (const botId of new Set(botIds)) {
        const bot = read.get(botId) as BotRow | undefined;
        if (
          !channel ||
          !bot?.enabled ||
          bot.trigger_kind !== 'keyword' ||
          bot.server_id !== channel.server_id
        )
          continue;
        const channelIds = JSON.parse(bot.channel_ids) as string[];
        if (!channelIds.length || channelIds.includes(channelId)) run(bot, userId);
      }
    },
    /** Bootstrap: the enabled keyword bots, so members' apps can match before sealing (never the rest). */
    serverView(serverId: string): { keywordBots?: KeywordBot[] } {
      const rows = keywordBots.all(serverId) as { id: string; keywords: string; channel_ids: string }[];
      if (!rows.length) return {};
      return {
        keywordBots: rows.map((row) => ({
          id: row.id,
          keywords: JSON.parse(row.keywords) as string[],
          channelIds: JSON.parse(row.channel_ids) as string[],
        })),
      };
    },
    /** The message DTO: which bot wrote this post (null: not a bot's). */
    post(messageId: string) {
      const row = postRead.get(messageId) as { bot_id: string; name: string } | undefined;
      return row ? { id: row.bot_id, name: row.name } : null;
    },
  };
}
