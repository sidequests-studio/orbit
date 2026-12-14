import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Countdown, CustomEmoji, Message, Reminder, SavedItem } from '../shared/types.js';
import type { NexusDatabase } from './db.js';

type ScopeType = 'channel' | 'conversation';
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const scopeSchema = z.enum(['channel', 'conversation']);

/** 0.59 (#4): a personal emoji in a message is `<:name:id>`; the composer shows `:name:`. */
export const CUSTOM_EMOJI_TOKEN = /^<:([a-z0-9_]{2,32}):([0-9a-f]{16})>$/;
export const MAX_EMOJI_BYTES = 256 * 1024;
const MAX_EMOJI = 100;
const EMOJI_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

/** 0.59 (#22): /roll [NdM±K] and /coin, decided by the host so nobody can fake a result. */
export function rollDice(
  body: string,
  random: (min: number, max: number) => number = randomInt,
): string | null {
  const coin = /^\/coin\s*$/i.test(body);
  if (coin) return `🪙 flipped a coin: **${random(0, 2) ? 'Heads' : 'Tails'}**`;
  // "/roll", "/roll 20" (one 20-sided die), "/roll d20", "/roll 2d6", "/roll 2d6+3".
  const match = /^\/roll(?:\s+(?:(\d{1,4})|(\d{1,2})?d(\d{1,4}))\s*([+-]\s*\d{1,4})?)?\s*$/i.exec(body);
  if (!match) return null;
  const count = match[1] !== undefined ? 1 : Math.max(1, Number(match[2] ?? 1));
  const sides = Number(match[1] ?? match[3] ?? 6);
  const bonus = match[4] ? Number(match[4].replace(/\s/g, '')) : 0;
  if (count > 20 || sides < 2 || sides > 1000) return null;
  const rolls = Array.from({ length: count }, () => random(1, sides + 1));
  const total = rolls.reduce((sum, value) => sum + value, 0) + bonus;
  const label = `${count}d${sides}${bonus ? (bonus > 0 ? `+${bonus}` : bonus) : ''}`;
  const shown =
    rolls.length === 1 && !bonus
      ? `**${total}**`
      : `${rolls.join(' + ')}${bonus ? ` ${bonus > 0 ? '+' : '−'} ${Math.abs(bonus)}` : ''} = **${total}**`;
  return `🎲 rolled **${label}**: ${shown}`;
}

export function registerMessageExtras(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    access: (userId: string, type: ScopeType, id: string) => boolean;
    message: (id: string, viewerId: string) => Message;
    /** "#general · Pixel Forge", "Bo", "Study group". */
    whereOf: (type: ScopeType, id: string, viewerId: string) => string;
    /** Owners and admins of the channel's server (countdowns in channels are theirs). */
    channelAdmin: (userId: string, channelId: string) => boolean;
    /** A one-to-one chat where one of the two blocked the other. */
    blockedDirect: (userId: string, conversationId: string) => boolean;
    isImage: (bytes: Buffer, mime: string) => boolean;
    emitScope: (type: ScopeType, id: string, event: string, payload: unknown) => void;
    emitUser: (userId: string, event: string, payload: unknown) => void;
    online: (userId: string) => boolean;
    /** 0.81.1 (security): throws when this many more bytes would go past the person's or the host's upload quota. */
    requireSpace: (userId: string, bytes: number) => void;
  },
) {
  const sql = database.sqlite;
  const messageRow = sql.prepare('SELECT scope_type, scope_id, deleted_at, kind FROM messages WHERE id=?');

  // #5, #20: bookmarks (kept) and read later (ticked off when read). Only you see them.
  const savedRows = sql.prepare(
    `SELECT s.message_id, s.list, s.created_at FROM saved_messages s JOIN messages m ON m.id=s.message_id
     WHERE s.user_id=? AND m.deleted_at IS NULL ORDER BY s.created_at DESC LIMIT 300`,
  );
  const saveRow = sql.prepare(
    'INSERT OR IGNORE INTO saved_messages (user_id, message_id, list, created_at) VALUES (?, ?, ?, ?)',
  );
  const unsaveRow = sql.prepare('DELETE FROM saved_messages WHERE user_id=? AND message_id=? AND list=?');
  const savedCount = sql.prepare('SELECT COUNT(*) AS n FROM saved_messages WHERE user_id=?');
  app.get('/api/saved', async (request): Promise<SavedItem[]> => {
    const userId = options.user(request);
    const rows = savedRows.all(userId) as {
      message_id: string;
      list: 'bookmark' | 'later';
      created_at: number;
    }[];
    return rows.flatMap((row) => {
      const m = messageRow.get(row.message_id) as { scope_type: ScopeType; scope_id: string } | undefined;
      // Something you can't see any more (you left, it was deleted) quietly drops out.
      if (!m || !options.access(userId, m.scope_type, m.scope_id)) return [];
      return [
        {
          list: row.list,
          savedAt: row.created_at,
          message: options.message(row.message_id, userId),
          where: options.whereOf(m.scope_type, m.scope_id, userId),
        },
      ];
    });
  });
  app.put('/api/saved/:messageId', async (request) => {
    const userId = options.user(request);
    const { messageId } = z.object({ messageId: z.string().uuid() }).parse(request.params);
    const { list, saved } = z
      .object({ list: z.enum(['bookmark', 'later']), saved: z.boolean() })
      .strict()
      .parse(request.body);
    if (!saved) {
      unsaveRow.run(userId, messageId, list);
      return { ok: true };
    }
    const m = messageRow.get(messageId) as
      { scope_type: ScopeType; scope_id: string; deleted_at: number | null; kind: string } | undefined;
    if (!m || m.deleted_at !== null || !options.access(userId, m.scope_type, m.scope_id))
      fail(404, 'Message not found');
    if (((savedCount.get(userId) as { n: number }).n ?? 0) >= 1000)
      fail(413, 'You have 1,000 saved messages. Remove some first.');
    saveRow.run(userId, messageId, list, Date.now());
    return { ok: true };
  });

  // #4: your own emoji. Anyone signed in can see one (it's in messages they read); only you use yours.
  const emojiRows = sql.prepare('SELECT id, name, owner_id FROM custom_emoji WHERE owner_id=? ORDER BY name');
  const emojiData = sql.prepare('SELECT mime, data FROM custom_emoji WHERE id=?');
  const emojiCount = sql.prepare('SELECT COUNT(*) AS n FROM custom_emoji WHERE owner_id=?');
  const emojiInsert = sql.prepare(
    'INSERT INTO custom_emoji (id, owner_id, name, mime, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const emojiDelete = sql.prepare('DELETE FROM custom_emoji WHERE id=? AND owner_id=?');
  const emojiRename = sql.prepare('UPDATE custom_emoji SET name=? WHERE id=? AND owner_id=?');
  const emojiNameTaken = sql.prepare('SELECT 1 FROM custom_emoji WHERE owner_id=? AND name=? AND id<>?');
  const emojiDTO = (row: { id: string; name: string; owner_id: string }): CustomEmoji => ({
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    url: `/api/emoji/${row.id}`,
  });
  const nameSchema = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{2,32}$/, 'Use 2–32 letters, numbers or _');
  const addEmoji = (userId: string, name: string, mime: string, data: Buffer) => {
    if (((emojiCount.get(userId) as { n: number }).n ?? 0) >= MAX_EMOJI)
      fail(413, 'You have 100 emoji. Remove one first.');
    if (emojiNameTaken.get(userId, name, '')) fail(409, `You already have :${name}:`);
    options.requireSpace(userId, data.length);
    const id = randomBytes(8).toString('hex');
    emojiInsert.run(id, userId, name, mime, data, Date.now());
    return emojiDTO({ id, name, owner_id: userId });
  };
  app.get('/api/emoji', async (request) =>
    (emojiRows.all(options.user(request)) as { id: string; name: string; owner_id: string }[]).map(emojiDTO),
  );
  app.post('/api/emoji', { bodyLimit: 512 * 1024 }, async (request) => {
    const userId = options.user(request);
    const body = z
      .object({ name: nameSchema, mime: z.enum(EMOJI_MIMES), data: z.string().max(400_000) })
      .strict()
      .parse(request.body);
    const bytes = Buffer.from(body.data, 'base64');
    if (!bytes.length || bytes.length > MAX_EMOJI_BYTES) fail(400, 'Choose a picture of 256 KB or smaller.');
    if (!options.isImage(bytes, body.mime)) fail(400, 'That file is not a PNG, JPEG, GIF or WebP picture.');
    return addEmoji(userId, body.name, body.mime, bytes);
  });
  app.post('/api/emoji/:id/copy', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }).parse(request.params);
    const { name } = z.object({ name: nameSchema }).strict().parse(request.body);
    const row = emojiData.get(id) as { mime: string; data: Uint8Array } | undefined;
    if (!row) fail(404, 'That emoji is gone.');
    return addEmoji(userId, name, row!.mime, Buffer.from(row!.data));
  });
  app.patch('/api/emoji/:id', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }).parse(request.params);
    const { name } = z.object({ name: nameSchema }).strict().parse(request.body);
    if (emojiNameTaken.get(userId, name, id)) fail(409, `You already have :${name}:`);
    if (!emojiRename.run(name, id, userId).changes) fail(404, 'Emoji not found');
    return { ok: true };
  });
  app.delete('/api/emoji/:id', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }).parse(request.params);
    if (!emojiDelete.run(id, userId).changes) fail(404, 'Emoji not found');
    return { ok: true };
  });
  app.get('/api/emoji/:id', async (request, reply) => {
    options.user(request);
    const { id } = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) }).parse(request.params);
    const row = emojiData.get(id) as { mime: string; data: Uint8Array } | undefined;
    if (!row) fail(404, 'Emoji not found');
    // An emoji id never gets other bytes (a renamed one keeps its picture), so the PC may keep it.
    return reply
      .header('Content-Type', row!.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .send(Buffer.from(row!.data));
  });

  // #22: /remind — the host keeps it and tells all your apps when it's time (or when you're next online).
  const reminderInsert = sql.prepare(
    'INSERT INTO reminders (id, user_id, scope_type, scope_id, text, due_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const reminderList = sql.prepare(
    'SELECT * FROM reminders WHERE user_id=? AND delivered_at IS NULL ORDER BY due_at LIMIT 100',
  );
  const reminderCount = sql.prepare(
    'SELECT COUNT(*) AS n FROM reminders WHERE user_id=? AND delivered_at IS NULL',
  );
  const reminderDelete = sql.prepare('DELETE FROM reminders WHERE id=? AND user_id=?');
  const reminderDueUsers = sql.prepare(
    'SELECT DISTINCT user_id FROM reminders WHERE delivered_at IS NULL AND due_at<=?',
  );
  const reminderDueFor = sql.prepare(
    'SELECT * FROM reminders WHERE user_id=? AND delivered_at IS NULL AND due_at<=? ORDER BY due_at LIMIT 50',
  );
  const reminderDone = sql.prepare('UPDATE reminders SET delivered_at=? WHERE id=?');
  const reminderPrune = sql.prepare(
    'DELETE FROM reminders WHERE delivered_at IS NOT NULL AND delivered_at<?',
  );
  type ReminderRow = {
    id: string;
    user_id: string;
    scope_type: ScopeType;
    scope_id: string;
    text: string;
    due_at: number;
    created_at: number;
    delivered_at: number | null;
  };
  const reminderDTO = (row: ReminderRow): Reminder => ({
    id: row.id,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    text: row.text,
    dueAt: row.due_at,
    createdAt: row.created_at,
    deliveredAt: row.delivered_at,
  });
  app.get('/api/reminders', async (request) =>
    (reminderList.all(options.user(request)) as ReminderRow[]).map(reminderDTO),
  );
  // 0.59 bugs (#9): reminders that went off in a chat (kept 7 days), shown in it to you alone.
  const reminderDelivered = sql.prepare(
    `SELECT * FROM reminders WHERE user_id=? AND scope_type=? AND scope_id=? AND delivered_at IS NOT NULL
     ORDER BY delivered_at DESC LIMIT 100`,
  );
  app.get('/api/reminders/delivered/:scopeType/:scopeId', async (request) => {
    const userId = options.user(request);
    const { scopeType, scopeId } = z
      .object({ scopeType: scopeSchema, scopeId: z.string().uuid() })
      .parse(request.params);
    return (reminderDelivered.all(userId, scopeType, scopeId) as ReminderRow[]).reverse().map(reminderDTO);
  });
  app.post('/api/reminders', async (request) => {
    const userId = options.user(request);
    const body = z
      .object({
        scopeType: scopeSchema,
        scopeId: z.string().uuid(),
        text: z.string().trim().min(1).max(500),
        dueAt: z.number().int().safe(),
      })
      .strict()
      .parse(request.body);
    const now = Date.now();
    if (body.dueAt < now + 30_000 || body.dueAt > now + 366 * 24 * 60 * 60_000)
      fail(400, 'Pick a time at least 30 seconds from now (and within a year).');
    if (!options.access(userId, body.scopeType, body.scopeId)) fail(403, 'You cannot access this chat');
    if (((reminderCount.get(userId) as { n: number }).n ?? 0) >= 100)
      fail(413, 'You have 100 reminders waiting.');
    const row: ReminderRow = {
      id: randomUUID(),
      user_id: userId,
      scope_type: body.scopeType,
      scope_id: body.scopeId,
      text: body.text,
      due_at: body.dueAt,
      created_at: now,
      delivered_at: null,
    };
    reminderInsert.run(row.id, userId, row.scope_type, row.scope_id, row.text, row.due_at, now);
    options.emitUser(userId, 'reminders:changed', {});
    return reminderDTO(row);
  });
  app.delete('/api/reminders/:id', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    if (!reminderDelete.run(id, userId).changes) fail(404, 'Reminder not found');
    options.emitUser(userId, 'reminders:changed', {});
    return { ok: true };
  });
  const deliver = (row: ReminderRow, now: number) => {
    reminderDone.run(now, row.id);
    options.emitUser(row.user_id, 'reminder:due', reminderDTO({ ...row, delivered_at: now }));
    options.emitUser(row.user_id, 'reminders:changed', {});
  };
  const deliverDue = () => {
    const now = Date.now();
    // Only to people with Orbit open; the rest get theirs when they come back (and can't hold up the others).
    for (const { user_id } of reminderDueUsers.all(now) as { user_id: string }[])
      if (options.online(user_id))
        for (const row of reminderDueFor.all(user_id, now) as ReminderRow[]) deliver(row, now);
    reminderPrune.run(now - 7 * 24 * 60 * 60_000);
  };
  const timer = setInterval(deliverDue, 10_000);
  timer.unref?.();
  app.addHook('onClose', async () => clearInterval(timer));

  // #24: countdowns at the top of a chat (exams, events). Channels: owners and admins; chats: everyone.
  const countdownList = sql.prepare(
    'SELECT * FROM countdowns WHERE scope_type=? AND scope_id=? AND ends_at>? ORDER BY ends_at LIMIT 10',
  );
  const countdownCount = sql.prepare(
    'SELECT COUNT(*) AS n FROM countdowns WHERE scope_type=? AND scope_id=? AND ends_at>?',
  );
  const countdownInsert = sql.prepare(
    'INSERT INTO countdowns (id, scope_type, scope_id, title, ends_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const countdownRow = sql.prepare('SELECT * FROM countdowns WHERE id=?');
  const countdownDelete = sql.prepare('DELETE FROM countdowns WHERE id=?');
  type CountdownRow = {
    id: string;
    scope_type: ScopeType;
    scope_id: string;
    title: string;
    ends_at: number;
    created_by: string | null;
    created_at: number;
  };
  const countdownDTO = (row: CountdownRow): Countdown => ({
    id: row.id,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    title: row.title,
    endsAt: row.ends_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
  });
  // A finished countdown stays a day ("Now!") and then goes.
  const KEEP_AFTER_END = 24 * 60 * 60_000;
  const mayManage = (userId: string, type: ScopeType, id: string) =>
    options.access(userId, type, id) &&
    (type === 'conversation' ? !options.blockedDirect(userId, id) : options.channelAdmin(userId, id));
  app.get('/api/countdowns/:type/:id', async (request) => {
    const userId = options.user(request);
    const { type, id } = z.object({ type: scopeSchema, id: z.string().uuid() }).parse(request.params);
    if (!options.access(userId, type, id)) fail(403, 'You cannot access this chat');
    return (countdownList.all(type, id, Date.now() - KEEP_AFTER_END) as CountdownRow[]).map(countdownDTO);
  });
  app.post('/api/countdowns/:type/:id', async (request) => {
    const userId = options.user(request);
    const { type, id } = z.object({ type: scopeSchema, id: z.string().uuid() }).parse(request.params);
    const body = z
      .object({ title: z.string().trim().min(1).max(80), endsAt: z.number().int().safe() })
      .strict()
      .parse(request.body);
    if (!mayManage(userId, type, id)) fail(403, 'Only owners and admins add countdowns in server channels.');
    const now = Date.now();
    if (body.endsAt <= now + 60_000 || body.endsAt > now + 5 * 366 * 24 * 60 * 60_000)
      fail(400, 'Pick a time at least a minute from now (and within 5 years).');
    if (((countdownCount.get(type, id, now - KEEP_AFTER_END) as { n: number }).n ?? 0) >= 5)
      fail(413, 'A chat can show 5 countdowns. Remove one first.');
    const row: CountdownRow = {
      id: randomUUID(),
      scope_type: type,
      scope_id: id,
      title: body.title,
      ends_at: body.endsAt,
      created_by: userId,
      created_at: now,
    };
    countdownInsert.run(row.id, type, id, row.title, row.ends_at, userId, now);
    options.emitScope(type, id, 'countdowns:changed', { type, id });
    return countdownDTO(row);
  });
  app.delete('/api/countdowns/:id', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const row = countdownRow.get(id) as CountdownRow | undefined;
    if (!row) fail(404, 'Countdown not found');
    // 0.81.1 (security): whoever added it removes it only while they can still see the chat.
    if (!options.access(userId, row!.scope_type, row!.scope_id)) fail(403, 'You cannot access this chat');
    if (row!.created_by !== userId && !mayManage(userId, row!.scope_type, row!.scope_id))
      fail(403, 'Only whoever added it (or an owner or admin) can remove it.');
    countdownDelete.run(id);
    options.emitScope(row!.scope_type, row!.scope_id, 'countdowns:changed', {
      type: row!.scope_type,
      id: row!.scope_id,
    });
    return { ok: true };
  });

  return {
    /** Reminders that came due while this person was away, now that an app of theirs connected. */
    deliverWaiting(userId: string) {
      const now = Date.now();
      for (const row of reminderDueFor.all(userId, now) as ReminderRow[]) deliver(row, now);
    },
  };
}
