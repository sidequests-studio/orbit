import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ServerTheme } from '../shared/types.js';
import type { NexusDatabase } from './db.js';

/** 0.57 (#3, #17): a server's own look — colours, a background picture, a colour per section and a font per channel. */
const hex = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((value) => value.toUpperCase());
const themeSchema = z
  .object({
    base: z.enum(['midnight', 'aurora', 'light']),
    colors: z.object({ accent: hex, background: hex, panel: hex, surface: hex, text: hex }).strict(),
    dim: z.number().int().min(0).max(90),
    imageId: z.string().uuid().nullable(),
    // Sections are category names (that's how channels name them).
    sections: z
      .record(z.string().trim().min(1).max(60), hex)
      .refine((value) => Object.keys(value).length <= 50),
    fonts: z
      .record(z.string().uuid(), z.enum(['default', 'serif', 'mono', 'narrow', 'hand']))
      .refine((value) => Object.keys(value).length <= 200),
  })
  .strict();
type Row = { theme: string; image_id: string | null };

export function registerServerThemes(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    requireAdmin: (userId: string, serverId: string) => void;
    ownedImage: (imageId: string, userId: string) => boolean;
    /** The old picture isn't used any more (it's cleaned up like an old group picture). */
    released: (imageId: string) => void;
    changed: (serverId: string) => void;
  },
) {
  const read = database.sqlite.prepare('SELECT theme, image_id FROM server_themes WHERE server_id=?');
  const write = database.sqlite.prepare(
    `INSERT INTO server_themes (server_id, theme, image_id, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id) DO UPDATE SET theme=excluded.theme, image_id=excluded.image_id, updated_at=excluded.updated_at`,
  );
  const remove = database.sqlite.prepare('DELETE FROM server_themes WHERE server_id=?');
  const visible = database.sqlite.prepare(
    'SELECT 1 AS ok FROM server_themes t JOIN server_members m ON m.server_id=t.server_id AND m.user_id=? WHERE t.image_id=? LIMIT 1',
  );

  app.put('/api/servers/:id/theme', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    options.requireAdmin(userId, id);
    const { theme } = z.object({ theme: themeSchema.nullable() }).strict().parse(request.body);
    const current = read.get(id) as Row | undefined;
    // Another admin may keep the picture someone else chose; a new one must be your own upload.
    if (theme?.imageId && theme.imageId !== current?.image_id && !options.ownedImage(theme.imageId, userId))
      throw Object.assign(new Error('Choose a picture of 25 MiB or smaller that you uploaded'), {
        statusCode: 400,
      });
    if (theme) {
      const { imageId, ...rest } = theme;
      write.run(id, JSON.stringify(rest), imageId, Date.now());
    } else remove.run(id);
    if (current?.image_id && current.image_id !== (theme?.imageId ?? null))
      options.released(current.image_id);
    options.changed(id);
    return { ok: true };
  });

  return {
    /** The theme members get with the server (null = none). */
    theme(serverId: string): ServerTheme | null {
      const row = read.get(serverId) as Row | undefined;
      if (!row) return null;
      try {
        return {
          ...JSON.parse(row.theme),
          imageUrl: row.image_id ? `/api/attachments/${row.image_id}` : null,
        };
      } catch {
        return null;
      }
    },
    /** 0.66: a new server made from a template starts with its theme (no picture). */
    start(serverId: string, theme: Omit<ServerTheme, 'imageUrl'>) {
      write.run(serverId, JSON.stringify(theme), null, Date.now());
    },
    /** Members of a server may load its background picture. */
    imageVisible: (imageId: string, userId: string) => !!visible.get(userId, imageId),
  };
}
