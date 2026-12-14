import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { User } from '../shared/types.js';
import type { NexusDatabase } from './db.js';
import { withoutBidiControls } from './fileNames.js';

/**
 * 0.59 (#7, #9, #11): nicknames per chat, birthdays (with the 13+ check at sign-up), locked accounts, and
 * statuses that go back by themselves.
 */
type Status = 'online' | 'idle' | 'dnd' | 'invisible';
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
export const MIN_AGE = 13;
const AGE_BLOCK_MS = 365 * 24 * 60 * 60_000;
export const UNDER_AGE =
  'Sorry — you need to be at least 13 to use Orbit. (If you typed the wrong date, ask the person who runs this server.)';
export const LOCKED = 'This account is locked. Ask the person who runs this server to unlock it.';
export const birthDateSchema = z
  .object({
    year: z.number().int().min(1900).max(2100),
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
  })
  .strict();
export type BirthDate = z.infer<typeof birthDateSchema>;
/** A real calendar day that isn't in the future. */
export function realBirthDate({ year, month, day }: BirthDate, today = new Date()) {
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date.getTime() <= today.getTime()
  );
}
/** Whole years old on `today` (the server's own calendar day). */
export function ageOn({ year, month, day }: BirthDate, today = new Date()) {
  let age = today.getFullYear() - year;
  if (today.getMonth() + 1 < month || (today.getMonth() + 1 === month && today.getDate() < day)) age--;
  return age;
}
/** Is the day and month today? 29 February counts on the 28th in other years. */
export function birthdayIsToday(day: number, month: number, today = new Date()) {
  const leap = new Date(today.getFullYear(), 1, 29).getMonth() === 1;
  if (month === 2 && day === 29 && !leap) return today.getMonth() === 1 && today.getDate() === 28;
  return today.getMonth() + 1 === month && today.getDate() === day;
}
const deviceHash = (deviceId: string) =>
  createHash('sha256').update(`orbit-device-v1\0${deviceId}`).digest('hex');
export const deviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);

export function registerPeople(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    /** A one-to-one chat where one of the two blocked the other. */
    blockedDirect: (userId: string, conversationId: string) => boolean;
    areFriends: (userId: string, otherId: string) => boolean;
    profile: (userId: string) => User | undefined;
    serverRole: (userId: string, serverId: string) => 'owner' | 'admin' | 'member' | undefined;
    conversation: (
      id: string,
    ) => { kind: 'dm' | 'group'; ownerId: string | null; memberIds: string[] } | undefined;
    serverMemberIds: (serverId: string) => string[];
    channelServer: (channelId: string) => { serverId: string; type: string } | undefined;
    runsServer: (userId: string) => boolean;
    navigationChanged: (userIds: string[], serverId?: string) => void;
    userChanged: (userId: string) => void;
    /** Signs this account out everywhere (sessions and live connections). */
    signOutEverywhere: (userId: string) => void;
    /** Puts a status back (after a status timer ran out). */
    setStatus: (userId: string, status: Status) => void;
    /** Posts the birthday line in a channel, as the birthday person; returns the message id. */
    postBirthday: (channelId: string, userId: string, body: string) => string;
    /** 0.81 (release): a full birth date was given (sign-up or the prompt), for age-restricted channels. */
    birthDateGiven?: (userId: string, date: BirthDate) => void;
    /** 0.81.1 (security): a full birth date was given already, so POST /api/me/birthday can't replace it. */
    birthDateKnown: (userId: string) => boolean;
  },
) {
  const sql = database.sqlite;

  // #7: nicknames — everyone in the chat sees them.
  // 0.59 bugs (#11, feedback: "only me"): you change only your own, in servers and groups; a server can stop its
  // members doing even that (owners and admins still can; members' nicknames then don't show there). A friend
  // can get a nickname from you that only you see, everywhere Orbit shows them to you (friend_nicknames).
  const nickRows = sql.prepare('SELECT user_id, nickname FROM nicknames WHERE scope_type=? AND scope_id=?');
  const nickLockRead = sql.prepare('SELECT locked FROM server_nickname_rules WHERE server_id=?');
  const nickLockWrite = sql.prepare(
    `INSERT INTO server_nickname_rules (server_id, locked) VALUES (?, ?)
     ON CONFLICT(server_id) DO UPDATE SET locked=excluded.locked`,
  );
  const nicknamesLocked = (serverId: string) =>
    !!(nickLockRead.get(serverId) as { locked: number } | undefined)?.locked;
  const nickWrite = sql.prepare(
    `INSERT INTO nicknames (scope_type, scope_id, user_id, nickname, set_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope_type, scope_id, user_id) DO UPDATE SET nickname=excluded.nickname, set_by=excluded.set_by,
       updated_at=excluded.updated_at`,
  );
  const nickDelete = sql.prepare('DELETE FROM nicknames WHERE scope_type=? AND scope_id=? AND user_id=?');
  const nicknames = (scopeType: 'server' | 'conversation', scopeId: string) => {
    const result: Record<string, string> = {};
    const locked = scopeType === 'server' && nicknamesLocked(scopeId);
    for (const row of nickRows.all(scopeType, scopeId) as { user_id: string; nickname: string }[])
      if (!locked || options.serverRole(row.user_id, scopeId) !== 'member')
        result[row.user_id] = row.nickname;
    return result;
  };
  app.put('/api/nicknames/:scopeType/:scopeId/:userId', async (request) => {
    const userId = options.user(request);
    const {
      scopeType,
      scopeId,
      userId: targetId,
    } = z
      .object({
        scopeType: z.enum(['server', 'conversation']),
        scopeId: z.string().uuid(),
        userId: z.string().uuid(),
      })
      .parse(request.params);
    // 0.81.1 (security): others see it, so no direction overrides or isolates (fileNames.ts withoutBidiControls).
    const { nickname } = z
      .object({ nickname: z.string().overwrite(withoutBidiControls).trim().max(32) })
      .strict()
      .parse(request.body);
    const clean = nickname.replace(/\s+/g, ' ');
    if (targetId !== userId) fail(403, 'You can only change your own nickname.');
    if (scopeType === 'server') {
      const mine = options.serverRole(userId, scopeId);
      if (!mine) fail(404, 'They are not in this server.');
      if (mine === 'member' && nicknamesLocked(scopeId))
        fail(403, 'This server doesn’t let members change their nickname.');
      if (clean) nickWrite.run('server', scopeId, targetId, clean, userId, Date.now());
      else nickDelete.run('server', scopeId, targetId);
      options.navigationChanged([], scopeId);
      return { nickname: clean || null };
    }
    const chat = options.conversation(scopeId);
    if (!chat || !chat.memberIds.includes(userId)) fail(404, 'They are not in this chat.');
    if (clean) nickWrite.run('conversation', scopeId, targetId, clean, userId, Date.now());
    else nickDelete.run('conversation', scopeId, targetId);
    options.navigationChanged(chat!.memberIds);
    return { nickname: clean || null };
  });
  app.put('/api/servers/:serverId/nickname-rule', async (request) => {
    const userId = options.user(request);
    const { serverId } = z.object({ serverId: z.string().uuid() }).parse(request.params);
    const { membersMayChange } = z.object({ membersMayChange: z.boolean() }).strict().parse(request.body);
    const mine = options.serverRole(userId, serverId);
    if (!mine) fail(404, 'Server not found');
    if (mine === 'member') fail(403, 'Only owners and admins can change this.');
    nickLockWrite.run(serverId, membersMayChange ? 0 : 1);
    options.navigationChanged([], serverId);
    return { membersMayChange };
  });
  const friendNickRows = sql.prepare('SELECT target_id, nickname FROM friend_nicknames WHERE user_id=?');
  const friendNickWrite = sql.prepare(
    `INSERT INTO friend_nicknames (user_id, target_id, nickname, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, target_id) DO UPDATE SET nickname=excluded.nickname, updated_at=excluded.updated_at`,
  );
  const friendNickDelete = sql.prepare('DELETE FROM friend_nicknames WHERE user_id=? AND target_id=?');
  const friendNicknames = (userId: string) => {
    const result: Record<string, string> = {};
    for (const row of friendNickRows.all(userId) as { target_id: string; nickname: string }[])
      result[row.target_id] = row.nickname;
    return result;
  };
  app.put('/api/friend-nicknames/:userId', async (request) => {
    const userId = options.user(request);
    const { userId: targetId } = z.object({ userId: z.string().uuid() }).parse(request.params);
    const { nickname } = z
      .object({ nickname: z.string().trim().max(32) })
      .strict()
      .parse(request.body);
    const clean = nickname.replace(/\s+/g, ' ');
    if (targetId === userId) fail(400, 'Nicknames here are for your friends.');
    if (clean && !options.areFriends(userId, targetId))
      fail(403, 'You can only give your friends a nickname.');
    if (clean) friendNickWrite.run(userId, targetId, clean, Date.now());
    else friendNickDelete.run(userId, targetId);
    options.navigationChanged([userId]);
    return { nickname: clean || null };
  });

  // #9: birthdays. Only day and month are kept; the year is used once, for the 13+ check, and dropped.
  // 0.81 (release): and for whether they're 18 yet (channelRules.ts keeps only that).
  const birthdayRead = sql.prepare('SELECT day, month, announce, show FROM birthdays WHERE user_id=?');
  const birthdaysRead = sql.prepare('SELECT user_id, day, month, announce, show FROM birthdays');
  const birthdayWrite = sql.prepare(
    `INSERT INTO birthdays (user_id, day, month, announce, show, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET day=excluded.day, month=excluded.month, announce=excluded.announce,
       show=excluded.show, updated_at=excluded.updated_at`,
  );
  const lockRead = sql.prepare('SELECT reason, locked_at FROM account_locks WHERE user_id=?');
  const lockWrite = sql.prepare(
    'INSERT OR REPLACE INTO account_locks (user_id, reason, locked_at) VALUES (?, ?, ?)',
  );
  const lockDelete = sql.prepare("DELETE FROM account_locks WHERE user_id=? AND reason='age'");
  const lockList = sql.prepare(
    // Day 2 #6: only the age check's locks (the Owner page lists accounts it turned off or removed).
    "SELECT user_id, reason, locked_at FROM account_locks WHERE reason='age' ORDER BY locked_at DESC",
  );
  const blockRead = sql.prepare('SELECT until FROM age_blocks WHERE device_hash=?');
  const blockWrite = sql.prepare(
    `INSERT INTO age_blocks (device_hash, until, user_id, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(device_hash) DO UPDATE SET until=MAX(until, excluded.until), user_id=COALESCE(excluded.user_id, user_id)`,
  );
  const blockForget = sql.prepare('DELETE FROM age_blocks WHERE user_id=?');
  const blockPrune = sql.prepare('DELETE FROM age_blocks WHERE until<?');
  type BirthdayRow = { day: number; month: number; announce: number; show: number };
  const birthday = (userId: string) => birthdayRead.get(userId) as BirthdayRow | undefined;
  const deviceBlocked = (deviceId: string | undefined, now = Date.now()) => {
    if (!deviceId) return false;
    const row = blockRead.get(deviceHash(deviceId)) as { until: number } | undefined;
    return !!row && row.until > now;
  };
  /**
   * Too young: this device can't try again (with another date) for a year. A fixed length on purpose: a date
   * worked out from the birthday ("until they're 13") would keep their birth year here.
   */
  const blockDevice = (deviceId: string | undefined, userId: string | null, now = Date.now()) => {
    if (!deviceId) return;
    blockWrite.run(deviceHash(deviceId), now + AGE_BLOCK_MS, userId, now);
  };
  const readDevice = (request: FastifyRequest) => {
    const raw = request.headers['x-orbit-device'];
    const parsed = deviceIdSchema.safeParse(Array.isArray(raw) ? raw[0] : raw);
    return parsed.success ? parsed.data : undefined;
  };

  app.post('/api/me/birthday', async (request, reply) => {
    const userId = options.user(request);
    // 0.81.1 (security): the full date is given once (like the year in PATCH); a new one would reopen 18+ channels.
    if (options.birthDateKnown(userId)) fail(409, 'Your birth date is already set.');
    const date = birthDateSchema.parse(request.body);
    if (!realBirthDate(date)) fail(400, 'That date doesn’t exist (or hasn’t happened yet).');
    const deviceId = readDevice(request);
    if (ageOn(date) < MIN_AGE || deviceBlocked(deviceId)) {
      blockDevice(deviceId, userId);
      lockWrite.run(userId, 'age', Date.now());
      options.signOutEverywhere(userId);
      return reply.code(403).send({ error: UNDER_AGE, locked: true });
    }
    const current = birthday(userId);
    birthdayWrite.run(userId, date.day, date.month, current?.announce ?? 1, current?.show ?? 0, Date.now());
    options.birthDateGiven?.(userId, date);
    options.userChanged(userId);
    return { ok: true };
  });
  app.patch('/api/me/birthday', async (request) => {
    const userId = options.user(request);
    const current = birthday(userId);
    if (!current) fail(409, 'Add your birth date first.');
    const body = z
      .object({
        day: z.number().int().min(1).max(31).optional(),
        month: z.number().int().min(1).max(12).optional(),
        announce: z.boolean().optional(),
        show: z.boolean().optional(),
      })
      .strict()
      .parse(request.body);
    const day = body.day ?? current!.day;
    const month = body.month ?? current!.month;
    // Any year works for the check (2000 was a leap year, so 29 February is allowed).
    if (new Date(2000, month - 1, day).getDate() !== day) fail(400, 'That day doesn’t exist.');
    birthdayWrite.run(
      userId,
      day,
      month,
      +(body.announce ?? !!current!.announce),
      +(body.show ?? !!current!.show),
      Date.now(),
    );
    options.userChanged(userId);
    return { ok: true };
  });
  app.get('/api/locked-accounts', async (request) => {
    const userId = options.user(request);
    if (!options.runsServer(userId)) fail(403, 'Only the person who runs this server sees locked accounts.');
    return (lockList.all() as { user_id: string; reason: string; locked_at: number }[]).flatMap((row) => {
      const profile = options.profile(row.user_id);
      return profile ? [{ user: profile, reason: row.reason, lockedAt: row.locked_at }] : [];
    });
  });
  app.post('/api/locked-accounts/:id/unlock', async (request) => {
    const userId = options.user(request);
    if (!options.runsServer(userId)) fail(403, 'Only the person who runs this server can unlock accounts.');
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    if (!lockDelete.run(id).changes) fail(404, 'That account isn’t locked.');
    // Their devices may try again (they'll be asked for their birth date once more).
    blockForget.run(id);
    return { ok: true };
  });

  // Owners and admins pick the channel birthdays are announced in (none = no announcements).
  const channelRead = sql.prepare('SELECT channel_id FROM server_birthdays WHERE server_id=?');
  const channelWrite = sql.prepare(
    'INSERT INTO server_birthdays (server_id, channel_id) VALUES (?, ?) ON CONFLICT(server_id) DO UPDATE SET channel_id=excluded.channel_id',
  );
  const channelDelete = sql.prepare('DELETE FROM server_birthdays WHERE server_id=?');
  app.put('/api/servers/:id/birthday-channel', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const role = options.serverRole(userId, id);
    if (role !== 'owner' && role !== 'admin') fail(403, 'Administrator permission required');
    const { channelId } = z.object({ channelId: z.string().uuid().nullable() }).strict().parse(request.body);
    if (channelId) {
      const channel = options.channelServer(channelId);
      if (!channel || channel.serverId !== id || channel.type !== 'text')
        fail(400, 'Pick a text channel of this server.');
      channelWrite.run(id, channelId);
    } else channelDelete.run(id);
    options.navigationChanged([], id);
    return { channelId };
  });

  // Once a day (after 8:00 on the server's clock), each server with a birthday channel says so.
  const todays = sql.prepare(
    'SELECT b.user_id, b.day, b.month FROM birthdays b WHERE b.announce=1 AND (b.month=? OR b.month=2)',
  );
  const memberServers = sql.prepare(
    'SELECT m.server_id, s.channel_id FROM server_members m JOIN server_birthdays s ON s.server_id=m.server_id WHERE m.user_id=?',
  );
  const postedRead = sql.prepare('SELECT 1 FROM birthday_posts WHERE user_id=? AND server_id=? AND year=?');
  const postedWrite = sql.prepare(
    'INSERT OR IGNORE INTO birthday_posts (user_id, server_id, year, message_id) VALUES (?, ?, ?, ?)',
  );
  const postOf = sql.prepare('SELECT user_id FROM birthday_posts WHERE message_id=?');
  const escape = (value: string) => value.replace(/[\\`*_~|[\]<>#@]/g, '\\$&');
  const announce = (now = new Date()) => {
    if (now.getHours() < 8) return;
    for (const row of todays.all(now.getMonth() + 1) as { user_id: string; day: number; month: number }[]) {
      if (!birthdayIsToday(row.day, row.month, now)) continue;
      const profile = options.profile(row.user_id);
      if (!profile) continue;
      for (const server of memberServers.all(row.user_id) as { server_id: string; channel_id: string }[]) {
        if (postedRead.get(row.user_id, server.server_id, now.getFullYear())) continue;
        try {
          const messageId = options.postBirthday(
            server.channel_id,
            row.user_id,
            `🎂 Today is **${escape(profile.displayName)}**'s birthday! Wish them a happy birthday 🎉`,
          );
          postedWrite.run(row.user_id, server.server_id, now.getFullYear(), messageId);
        } catch (error) {
          app.log.warn({ err: error }, 'Could not post a birthday announcement');
        }
      }
    }
    blockPrune.run(Date.now());
  };
  const announceTimer = setInterval(() => announce(), 10 * 60_000);
  announceTimer.unref?.();
  const firstAnnounce = setTimeout(() => announce(), 5_000);
  firstAnnounce.unref?.();

  // #11: a status that goes back by itself (e.g. Do not disturb for 2 hours).
  const timerRead = sql.prepare('SELECT until FROM status_timers WHERE user_id=?');
  const timerWrite = sql.prepare(
    'INSERT OR REPLACE INTO status_timers (user_id, until, restore) VALUES (?, ?, ?)',
  );
  const timerDelete = sql.prepare('DELETE FROM status_timers WHERE user_id=?');
  const timersDue = sql.prepare('SELECT user_id, restore FROM status_timers WHERE until<=?');
  const restoreDue = (now = Date.now()) => {
    for (const row of timersDue.all(now) as { user_id: string; restore: Status }[]) {
      timerDelete.run(row.user_id);
      try {
        options.setStatus(row.user_id, row.restore);
      } catch (error) {
        app.log.warn({ err: error }, 'Could not put a status back');
      }
    }
  };
  const statusTimer = setInterval(() => restoreDue(), 15_000);
  statusTimer.unref?.();
  app.addHook('onClose', async () => {
    clearTimeout(firstAnnounce);
    clearInterval(announceTimer);
    clearInterval(statusTimer);
  });

  return {
    nicknames,
    nicknamesLocked,
    friendNicknames,
    birthday,
    /** Bootstrap: your own birthday settings, and whether Orbit still has to ask. */
    ownBirthday(userId: string) {
      const row = birthday(userId);
      return row ? { day: row.day, month: row.month, announce: !!row.announce, show: !!row.show } : null;
    },
    /** Day 2 #15: everyone's birthday in one read, for listing every person (null: none set). */
    birthdays() {
      const rows = new Map(
        (birthdaysRead.all() as (BirthdayRow & { user_id: string })[]).map((row) => [row.user_id, row]),
      );
      return (userId: string): BirthdayRow | null => rows.get(userId) ?? null;
    },
    /** What others see: the day and month when shown; "today" for friends when they let people know. */
    publicBirthday(
      userId: string,
      friend: boolean,
      now = new Date(),
      row: BirthdayRow | null | undefined = birthday(userId),
    ) {
      if (!row) return {};
      return {
        ...(row.show ? { birthday: { day: row.day, month: row.month } } : {}),
        ...(friend && row.announce && birthdayIsToday(row.day, row.month, now)
          ? { birthdayToday: true }
          : {}),
      };
    },
    birthdayChannel: (serverId: string) =>
      (channelRead.get(serverId) as { channel_id: string } | undefined)?.channel_id ?? null,
    birthdayPost: (messageId: string) =>
      (postOf.get(messageId) as { user_id: string } | undefined)?.user_id ?? null,
    locked: (userId: string) => !!lockRead.get(userId),
    readDevice,
    /** Sign-up: refuses the too-young (and their device, for a while), remembers only day and month. */
    checkSignUp(deviceId: string | undefined, date: BirthDate | undefined) {
      if (deviceBlocked(deviceId)) fail(403, UNDER_AGE);
      if (!date) return;
      if (!realBirthDate(date)) fail(400, 'That birth date doesn’t exist (or hasn’t happened yet).');
      if (ageOn(date) < MIN_AGE) {
        blockDevice(deviceId, null);
        fail(403, UNDER_AGE);
      }
    },
    saveSignUpBirthday(userId: string, date: BirthDate) {
      birthdayWrite.run(userId, date.day, date.month, 1, 0, Date.now());
      options.birthDateGiven?.(userId, date);
    },
    statusUntil: (userId: string) => (timerRead.get(userId) as { until: number } | undefined)?.until ?? null,
    setStatusTimer(userId: string, until: number | null, restore: Status) {
      if (until === null) timerDelete.run(userId);
      else timerWrite.run(userId, until, restore);
    },
    announce,
    restoreDue,
  };
}
