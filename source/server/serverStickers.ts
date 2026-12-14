// 0.81 (release): a server's own stickers, added by owners and admins. Kept like personal emoji (the picture in the
// database), so removing a server takes its stickers along. Only members of the server fetch one; messages carry a
// reference (`<sticker:id>`) inside their sealed text, so the host can't tell which sticker was sent.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { STICKER_LIMITS, STICKER_MIMES, type ServerSticker } from '../shared/serverStickers.js';
import type { NexusDatabase } from './db.js';

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const serverIdSchema = z.string().uuid();
const stickerIdSchema = z.string().regex(/^[0-9a-f]{16}$/);

export const SERVER_STICKERS_MIGRATION = `
  CREATE TABLE server_stickers (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX server_stickers_server_idx ON server_stickers(server_id, created_at);`;

type StickerRow = { id: string; name: string };
const toSticker = (row: StickerRow): ServerSticker => ({
  id: row.id,
  name: row.name,
  url: `/api/server-stickers/${row.id}`,
});

export function registerServerStickers(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    role: (userId: string, serverId: string) => string | null | undefined;
    requireAdmin: (userId: string, serverId: string) => void;
    /** The picture's size when its first bytes really are this type (null: they aren't). */
    imageSize: (bytes: Buffer, mime: string) => { width: number; height: number } | null;
    /** Bootstrap changed for everyone in the server. */
    changed: (serverId: string) => void;
    /** 0.81.1 (security): throws when this many more bytes would go past the person's or the host's upload quota. */
    requireSpace: (userId: string, bytes: number) => void;
  },
) {
  const sql = database.sqlite;
  const list = sql.prepare('SELECT id, name FROM server_stickers WHERE server_id=? ORDER BY created_at, id');
  const count = sql.prepare('SELECT COUNT(*) AS n FROM server_stickers WHERE server_id=?');
  const insert = sql.prepare(
    'INSERT INTO server_stickers (id, server_id, name, mime, data, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const remove = sql.prepare('DELETE FROM server_stickers WHERE id=? AND server_id=?');
  const picture = sql.prepare('SELECT server_id, mime, data FROM server_stickers WHERE id=?');
  const stickers = (serverId: string) => (list.all(serverId) as StickerRow[]).map(toSticker);

  app.get('/api/servers/:id/stickers', async (request) => {
    const userId = options.user(request);
    const id = serverIdSchema.parse((request.params as { id: unknown }).id);
    if (!options.role(userId, id)) fail(403, 'You’re not in this server.');
    return stickers(id);
  });
  // A picture of 512 KB is about 700 KB as base64.
  app.post(
    '/api/servers/:id/stickers',
    { bodyLimit: 800 * 1024 },
    async (request): Promise<ServerSticker> => {
      const userId = options.user(request);
      const id = serverIdSchema.parse((request.params as { id: unknown }).id);
      options.requireAdmin(userId, id);
      const body = z
        .object({
          name: z.string().trim().min(1).max(STICKER_LIMITS.name),
          mime: z.enum(STICKER_MIMES),
          data: z.string().max(Math.ceil(STICKER_LIMITS.bytes / 3) * 4),
        })
        .strict()
        .parse(request.body);
      const bytes = Buffer.from(body.data, 'base64');
      if (!bytes.length || bytes.length > STICKER_LIMITS.bytes)
        fail(400, 'Choose a picture of 512 KB or smaller.');
      const size = options.imageSize(bytes, body.mime);
      if (!size) fail(400, 'That file is not a PNG, APNG, GIF or WebP picture.');
      if (
        Math.min(size!.width, size!.height) < 1 ||
        Math.max(size!.width, size!.height) > STICKER_LIMITS.side
      )
        fail(400, `Choose a picture up to ${STICKER_LIMITS.side} × ${STICKER_LIMITS.side} pixels.`);
      if ((count.get(id) as { n: number }).n >= STICKER_LIMITS.perServer)
        fail(400, `A server can have up to ${STICKER_LIMITS.perServer} stickers. Remove one first.`);
      options.requireSpace(userId, bytes.length);
      const stickerId = randomBytes(8).toString('hex');
      insert.run(stickerId, id, body.name, body.mime, bytes, userId, Date.now());
      options.changed(id);
      return toSticker({ id: stickerId, name: body.name });
    },
  );
  app.delete('/api/servers/:id/stickers/:stickerId', async (request) => {
    const userId = options.user(request);
    const { id, stickerId } = z
      .object({ id: serverIdSchema, stickerId: stickerIdSchema })
      .parse(request.params);
    options.requireAdmin(userId, id);
    if (!remove.run(stickerId, id).changes) fail(404, 'That sticker is gone.');
    options.changed(id);
    return { ok: true };
  });
  app.get('/api/server-stickers/:stickerId', async (request, reply) => {
    const userId = options.user(request);
    const { stickerId } = z.object({ stickerId: stickerIdSchema }).parse(request.params);
    const row = picture.get(stickerId) as { server_id: string; mime: string; data: Uint8Array } | undefined;
    // Someone outside the server learns nothing, not even that it exists.
    if (!row || !options.role(userId, row.server_id)) fail(404, 'Sticker not found');
    // A sticker id never gets other bytes, so the PC may keep it; a removed one leaves the server's list instead.
    return reply
      .header('Content-Type', row!.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .send(Buffer.from(row!.data));
  });

  return {
    /** Bootstrap: the server's stickers, for the sticker picker and for showing them in messages. */
    serverView(serverId: string): { stickers?: ServerSticker[] } {
      const found = stickers(serverId);
      return found.length ? { stickers: found } : {};
    },
  };
}
