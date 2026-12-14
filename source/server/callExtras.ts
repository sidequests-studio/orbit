import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Server as SocketServer, Socket } from 'socket.io';
import { z } from 'zod';
import type { SoundItem } from '../shared/types.js';
import type { NexusDatabase } from './db.js';

/**
 * 0.59 (#13, #25): the soundboard (your own short sounds and each server's) and drawing on a shared screen.
 * Sounds are stored in the database (small, so backups keep them); playing one only tells everyone in the call
 * which sound — each app plays it itself, at its own soundboard volume, and not at all for people muted for you.
 * Drawing is live only (nothing is kept): the sharer decides who may draw.
 */
type ScopeType = 'channel' | 'conversation';
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
export const MAX_SOUND_BYTES = 1024 * 1024;
const SOUND_MIMES = ['audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/mp4'] as const;
const MAX_USER_SOUNDS = 30;
const MAX_SERVER_SOUNDS = 60;
const idSchema = z.string().regex(/^[0-9a-f]{16}$/);
/** The first bytes of the audio formats the soundboard takes. */
function looksLikeAudio(bytes: Buffer, mime: string) {
  const ascii = (start: number, text: string) =>
    bytes.subarray(start, start + text.length).toString('latin1') === text;
  switch (mime) {
    case 'audio/mpeg':
      return ascii(0, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
    case 'audio/ogg':
      return ascii(0, 'OggS');
    case 'audio/wav':
      return ascii(0, 'RIFF') && ascii(8, 'WAVE');
    case 'audio/webm':
      return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    case 'audio/mp4':
      return ascii(4, 'ftyp');
    default:
      return false;
  }
}

export function registerCallExtras(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    serverRole: (userId: string, serverId: string) => 'owner' | 'admin' | 'member' | undefined;
    /** 0.81.1 (security): throws when this many more bytes would go past the person's or the host's upload quota. */
    requireSpace: (userId: string, bytes: number) => void;
  },
) {
  const sql = database.sqlite;
  // 0.81.1 (security): sounds of servers deleted before they were removed along with them.
  sql.exec("DELETE FROM sounds WHERE owner_type='server' AND owner_id NOT IN (SELECT id FROM servers)");
  const list = sql.prepare(
    `SELECT id, owner_type, owner_id, created_by, name, emoji FROM sounds
     WHERE (owner_type='user' AND owner_id=?) OR (owner_type='server' AND owner_id=?) ORDER BY created_at`,
  );
  const row = sql.prepare('SELECT id, owner_type, owner_id, created_by, name, emoji FROM sounds WHERE id=?');
  const data = sql.prepare('SELECT owner_type, owner_id, mime, data FROM sounds WHERE id=?');
  const count = sql.prepare('SELECT COUNT(*) AS n FROM sounds WHERE owner_type=? AND owner_id=?');
  const insert = sql.prepare(
    'INSERT INTO sounds (id, owner_type, owner_id, created_by, name, emoji, mime, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const drop = sql.prepare('DELETE FROM sounds WHERE id=?');
  type Row = {
    id: string;
    owner_type: 'user' | 'server';
    owner_id: string;
    created_by: string | null;
    name: string;
    emoji: string;
  };
  const dto = (sound: Row): SoundItem => ({
    id: sound.id,
    name: sound.name,
    emoji: sound.emoji,
    url: `/api/sounds/${sound.id}`,
    owner: sound.owner_type,
    ownerId: sound.owner_id,
    createdBy: sound.created_by,
  });
  app.get('/api/sounds', async (request) => {
    const userId = options.user(request);
    const { serverId } = z.object({ serverId: z.string().uuid().optional() }).parse(request.query);
    if (serverId && !options.serverRole(userId, serverId)) fail(403, 'You are not in this server.');
    return (list.all(userId, serverId ?? '') as Row[]).map(dto);
  });
  app.post('/api/sounds', { bodyLimit: 1_600_000 }, async (request) => {
    const userId = options.user(request);
    const body = z
      .object({
        serverId: z.string().uuid().nullable(),
        name: z.string().trim().min(1).max(32),
        emoji: z.string().trim().max(8).default(''),
        mime: z.enum(SOUND_MIMES),
        data: z.string().max(1_450_000),
      })
      .strict()
      .parse(request.body);
    if (body.serverId && !options.serverRole(userId, body.serverId)) fail(403, 'You are not in this server.');
    const bytes = Buffer.from(body.data, 'base64');
    if (!bytes.length || bytes.length > MAX_SOUND_BYTES) fail(400, 'A sound can be 1 MB at most.');
    if (!looksLikeAudio(bytes, body.mime)) fail(400, 'That file is not an MP3, OGG, WAV, WebM or M4A sound.');
    const ownerType = body.serverId ? 'server' : 'user';
    const ownerId = body.serverId ?? userId;
    const limit = body.serverId ? MAX_SERVER_SOUNDS : MAX_USER_SOUNDS;
    if (((count.get(ownerType, ownerId) as { n: number }).n ?? 0) >= limit)
      fail(413, `There are already ${limit} sounds. Remove one first.`);
    options.requireSpace(userId, bytes.length);
    const id = randomBytes(8).toString('hex');
    insert.run(id, ownerType, ownerId, userId, body.name, body.emoji, body.mime, bytes, Date.now());
    return dto({
      id,
      owner_type: ownerType,
      owner_id: ownerId,
      created_by: userId,
      name: body.name,
      emoji: body.emoji,
    });
  });
  app.delete('/api/sounds/:id', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const sound = row.get(id) as Row | undefined;
    if (!sound) fail(404, 'Sound not found');
    const allowed =
      sound!.owner_type === 'user'
        ? sound!.owner_id === userId
        : sound!.created_by === userId ||
          ['owner', 'admin'].includes(options.serverRole(userId, sound!.owner_id) ?? '');
    if (!allowed) fail(403, 'Only whoever added it (or a server owner or admin) can remove it.');
    drop.run(id);
    return { ok: true };
  });
  app.get('/api/sounds/:id', async (request, reply) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const sound = data.get(id) as
      (Pick<Row, 'owner_type' | 'owner_id'> & { mime: string; data: Uint8Array }) | undefined;
    // 0.81.1 (security): a server's sounds are for its members (someone outside, or who left, learns nothing, as with
    // server stickers). Your own sounds stay open to whoever has the id: the others in a DM call play them.
    if (!sound || (sound.owner_type === 'server' && !options.serverRole(userId, sound.owner_id)))
      fail(404, 'Sound not found');
    return reply
      .header('Content-Type', sound!.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .send(Buffer.from(sound!.data));
  });
  return { sound: (id: string) => row.get(id) as Row | undefined };
}

const roomSchema = z.object({ type: z.enum(['channel', 'conversation']), id: z.string().uuid() });
const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const pointsSchema = z
  .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]))
  .min(1)
  .max(64);

/** Live call extras on each connection: playing sounds, and drawing on someone's shared screen. */
export function createCallLive(
  io: SocketServer,
  options: {
    /** Who is in this call right now. */
    members: (type: ScopeType, id: string) => string[];
    /** Is this person sharing their screen in this call? */
    sharing: (type: ScopeType, id: string, userId: string) => boolean;
    /** The server a channel belongs to (sounds of that server play there). */
    channelServer: (channelId: string) => string | undefined;
    sound: (
      id: string,
    ) => { owner_type: 'user' | 'server'; owner_id: string; name: string; emoji: string } | undefined;
    /** 0.81.1 (security): may this person be heard in this call now (posting rules; a broadcast's speakers)? */
    mayPlay: (userId: string, type: ScopeType, id: string) => boolean;
  },
) {
  const lastPlayed = new Map<string, number>();
  const drawRate = new Map<string, { at: number; count: number }>();
  // Who may draw on whose share: "type:id:sharerId" → the people the sharer allowed.
  const allowed = new Map<string, Set<string>>();
  const keyOf = (type: string, id: string, sharerId: string) => `${type}:${id}:${sharerId}`;
  const toMembers = (type: ScopeType, id: string, event: string, payload: unknown, except?: string) => {
    for (const memberId of options.members(type, id))
      if (memberId !== except) io.to(`user:${memberId}`).emit(event, payload);
  };
  const shareState = (type: ScopeType, id: string, sharerId: string) => ({
    type,
    id,
    sharerId,
    allowed: [...(allowed.get(keyOf(type, id, sharerId)) ?? [])],
  });
  return {
    attach(socket: Socket, userId: string) {
      socket.on('soundboard:play', (raw: unknown, ack?: (value: unknown) => void) => {
        const parsed = roomSchema.extend({ soundId: idSchema }).safeParse(raw);
        const reply = (value: unknown) => typeof ack === 'function' && ack(value);
        if (!parsed.success) return reply({ ok: false, error: 'Invalid sound' });
        const { type, id, soundId } = parsed.data;
        if (!options.members(type, id).includes(userId))
          return reply({ ok: false, error: 'Join the call first.' });
        // 0.81.1 (security): a timed-out, rules-gated or blocked member, or a broadcast's listener, plays nothing.
        if (!options.mayPlay(userId, type, id))
          return reply({ ok: false, error: 'You can’t play sounds here right now.' });
        const sound = options.sound(soundId);
        const usable =
          !!sound &&
          (sound.owner_type === 'user'
            ? sound.owner_id === userId
            : type === 'channel' && options.channelServer(id) === sound.owner_id);
        if (!usable) return reply({ ok: false, error: 'That sound can’t be played here.' });
        const now = Date.now();
        if (now - (lastPlayed.get(userId) ?? 0) < 1500)
          return reply({ ok: false, error: 'Wait a moment between sounds.' });
        lastPlayed.set(userId, now);
        if (lastPlayed.size > 10_000) lastPlayed.delete(lastPlayed.keys().next().value!);
        toMembers(type, id, 'soundboard:played', {
          type,
          id,
          soundId,
          from: userId,
          name: sound!.name,
          emoji: sound!.emoji,
        });
        reply({ ok: true });
      });
      // The sharer is asked; only they allow or stop drawing on their screen.
      socket.on('draw:request', (raw: unknown) => {
        const parsed = roomSchema.extend({ sharerId: z.string().uuid() }).safeParse(raw);
        if (!parsed.success) return;
        const { type, id, sharerId } = parsed.data;
        const members = options.members(type, id);
        if (!members.includes(userId) || sharerId === userId || !options.sharing(type, id, sharerId)) return;
        io.to(`user:${sharerId}`).emit('draw:requested', { type, id, from: userId });
      });
      socket.on('draw:allow', (raw: unknown) => {
        const parsed = roomSchema.extend({ userId: z.string().uuid(), allow: z.boolean() }).safeParse(raw);
        if (!parsed.success) return;
        const { type, id, allow } = parsed.data;
        if (!options.sharing(type, id, userId)) return;
        const key = keyOf(type, id, userId);
        const set = allowed.get(key) ?? new Set<string>();
        if (allow && options.members(type, id).includes(parsed.data.userId)) set.add(parsed.data.userId);
        else set.delete(parsed.data.userId);
        if (set.size) allowed.set(key, set);
        else allowed.delete(key);
        toMembers(type, id, 'draw:state', shareState(type, id, userId));
      });
      socket.on('draw:state', (raw: unknown) => {
        const parsed = roomSchema.extend({ sharerId: z.string().uuid() }).safeParse(raw);
        if (!parsed.success || !options.members(parsed.data.type, parsed.data.id).includes(userId)) return;
        socket.emit('draw:state', shareState(parsed.data.type, parsed.data.id, parsed.data.sharerId));
      });
      socket.on('draw:points', (raw: unknown) => {
        const parsed = roomSchema
          .extend({
            sharerId: z.string().uuid(),
            stroke: z.string().regex(/^[A-Za-z0-9_-]{4,40}$/),
            tool: z.enum(['pen', 'pointer']),
            color: colorSchema,
            points: pointsSchema,
          })
          .strict()
          .safeParse(raw);
        if (!parsed.success) return;
        const { type, id, sharerId } = parsed.data;
        if (!options.sharing(type, id, sharerId) || !options.members(type, id).includes(userId)) return;
        if (sharerId !== userId && !allowed.get(keyOf(type, id, sharerId))?.has(userId)) return;
        // At most 40 pieces a second per person.
        const now = Date.now();
        const rate = drawRate.get(userId);
        if (rate && now - rate.at < 1000) {
          if (++rate.count > 40) return;
        } else drawRate.set(userId, { at: now, count: 1 });
        if (drawRate.size > 10_000) drawRate.delete(drawRate.keys().next().value!);
        toMembers(type, id, 'draw:points', { ...parsed.data, from: userId }, userId);
      });
      socket.on('draw:clear', (raw: unknown) => {
        const parsed = roomSchema.extend({ sharerId: z.string().uuid() }).safeParse(raw);
        if (!parsed.success) return;
        const { type, id, sharerId } = parsed.data;
        if (!options.sharing(type, id, sharerId)) return;
        if (sharerId !== userId && !allowed.get(keyOf(type, id, sharerId))?.has(userId)) return;
        toMembers(type, id, 'draw:clear', { type, id, sharerId, from: userId });
      });
    },
    /** A share ended: nobody may draw on it any more (they ask again next time). */
    shareEnded(type: ScopeType, id: string, sharerId: string) {
      allowed.delete(keyOf(type, id, sharerId));
    },
  };
}
