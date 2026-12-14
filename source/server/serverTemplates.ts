import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  ServerTemplate,
  ServerTemplateChannel,
  ServerTemplateTheme,
  ServerTheme,
} from '../shared/types.js';
import type { NexusDatabase } from './db.js';

/**
 * 0.66 (Day 1, old plan #10): server templates. A server's owner publishes its layout — channels, sections,
 * roles and theme (no messages, members, pictures or permissions) — for everyone on this host; anyone can
 * start a new server from one (or from a ready-made one) after a preview.
 */
const LIMIT_PER_PERSON = 20;

const dark = {
  accent: '#7C5CFF',
  background: '#0F1020',
  panel: '#16182B',
  surface: '#1E2138',
  text: '#E8E9F5',
};
const ready = (
  id: string,
  name: string,
  description: string,
  channels: [string, 'text' | 'voice', string, string?][],
  roles: string[],
  theme: ServerTemplateTheme | null = null,
): ServerTemplate => ({
  id,
  name,
  description,
  builtIn: true,
  createdBy: null,
  createdAt: 0,
  channels: channels.map(([channelName, type, category, topic = '']) => ({
    name: channelName,
    type,
    category,
    topic,
  })),
  roles: roles.map((roleName) => ({ name: roleName, tempRooms: false })),
  theme,
});
export const READY_TEMPLATES: ServerTemplate[] = [
  ready(
    'ready-friends',
    'Friends hangout',
    'A small place for a group of friends: chat, plans, pictures and a couple of voice rooms.',
    [
      ['general', 'text', 'GENERAL', 'Say hi'],
      ['plans', 'text', 'GENERAL', 'What are we doing this weekend?'],
      ['pictures', 'text', 'GENERAL'],
      ['Hangout', 'voice', 'VOICE'],
      ['Quiet room', 'voice', 'VOICE'],
    ],
    ['Close friends'],
  ),
  ready(
    'ready-gaming',
    'Gaming group',
    'For a group that plays together: looking-for-group, clips, and voice rooms per squad.',
    [
      ['general', 'text', 'GENERAL'],
      ['looking-for-group', 'text', 'GAMES', 'Who’s on tonight?'],
      ['clips', 'text', 'GAMES', 'Your best moments'],
      ['patch-notes', 'text', 'GAMES'],
      ['Lobby', 'voice', 'VOICE'],
      ['Squad 1', 'voice', 'VOICE'],
      ['Squad 2', 'voice', 'VOICE'],
    ],
    ['Moderators', 'Regulars'],
    {
      base: 'midnight',
      colors: { ...dark, accent: '#22C55E' },
      dim: 40,
      sections: { GAMES: '#22C55E', VOICE: '#38BDF8' },
      fonts: {},
    },
  ),
  ready(
    'ready-study',
    'Study group',
    'Classes, homework help and quiet study rooms.',
    [
      ['announcements', 'text', 'INFO', 'Dates, tests and deadlines'],
      ['general', 'text', 'INFO'],
      ['homework-help', 'text', 'STUDY', 'Ask anything'],
      ['notes', 'text', 'STUDY'],
      ['Study room', 'voice', 'ROOMS'],
      ['Quiet focus', 'voice', 'ROOMS'],
    ],
    ['Teachers', 'Students'],
    {
      base: 'light',
      colors: {
        accent: '#2563EB',
        background: '#F5F7FB',
        panel: '#FFFFFF',
        surface: '#EEF2F8',
        text: '#1F2937',
      },
      dim: 0,
      sections: {},
      fonts: { '3': 'serif' },
    },
  ),
];

type Row = {
  id: string;
  name: string;
  description: string;
  created_by: string | null;
  server_id: string | null;
  data: string;
  created_at: number;
};
type Body = Pick<ServerTemplate, 'channels' | 'roles' | 'theme'>;

export function registerServerTemplates(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    isOwner: (userId: string, serverId: string) => boolean;
    /** Whoever runs the server may also take a template down. */
    runsServer: (userId: string) => boolean;
    /** The channels a template keeps (no temporary rooms or broadcasts), in order. */
    channels: (serverId: string) => (ServerTemplateChannel & { id: string })[];
    roles: (serverId: string) => { name: string; tempRooms?: boolean }[];
    theme: (serverId: string) => ServerTheme | null;
  },
) {
  const list = database.sqlite.prepare('SELECT * FROM server_templates ORDER BY created_at DESC LIMIT 500');
  const one = database.sqlite.prepare('SELECT * FROM server_templates WHERE id=?');
  const ofServer = database.sqlite.prepare('SELECT * FROM server_templates WHERE server_id=?');
  const countBy = database.sqlite.prepare('SELECT COUNT(*) AS n FROM server_templates WHERE created_by=?');
  const insert = database.sqlite.prepare(
    'INSERT INTO server_templates (id, name, description, created_by, server_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const update = database.sqlite.prepare(
    'UPDATE server_templates SET name=?, description=?, data=?, created_at=? WHERE id=?',
  );
  const remove = database.sqlite.prepare('DELETE FROM server_templates WHERE id=?');

  const fromRow = (row: Row, viewerId: string): ServerTemplate | null => {
    try {
      const body = JSON.parse(row.data) as Body;
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        builtIn: false,
        createdBy: row.created_by,
        createdAt: row.created_at,
        ...body,
        // Only its publisher learns which server it came from (to update or remove it there).
        ...(row.created_by === viewerId && row.server_id ? { serverId: row.server_id } : {}),
      };
    } catch {
      return null;
    }
  };
  /** The layout of a server as a template body: channel ids become positions in the list. */
  const snapshot = (serverId: string): Body => {
    const channels = options.channels(serverId);
    const theme = options.theme(serverId);
    let templateTheme: ServerTemplateTheme | null = null;
    if (theme) {
      const fonts: Record<string, ServerTemplateTheme['fonts'][string]> = {};
      channels.forEach((channel, index) => {
        const font = theme.fonts[channel.id];
        if (font && font !== 'default') fonts[String(index)] = font;
      });
      // The background picture stays with the server; it isn't shared.
      templateTheme = {
        base: theme.base,
        colors: theme.colors,
        dim: theme.dim,
        sections: theme.sections,
        fonts,
      };
    }
    return {
      channels: channels.map(({ name, type, category, topic }) => ({ name, type, category, topic })),
      roles: options.roles(serverId).map((role) => ({ name: role.name, tempRooms: !!role.tempRooms })),
      theme: templateTheme,
    };
  };

  app.get('/api/server-templates', async (request) => {
    const userId = options.user(request);
    const published = (list.all() as Row[]).flatMap((row) => fromRow(row, userId) ?? []);
    return [...READY_TEMPLATES, ...published];
  });
  // Publish (or update) this server's template. One per server; owners only.
  app.put('/api/servers/:id/template', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    if (!options.isOwner(userId, id))
      throw Object.assign(new Error('Only the server’s owner can publish it as a template'), {
        statusCode: 403,
      });
    const { name, description } = z
      .object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(300).default('') })
      .strict()
      .parse(request.body);
    const body = JSON.stringify(snapshot(id));
    const existing = ofServer.get(id) as Row | undefined;
    const now = Date.now();
    if (existing) {
      update.run(name, description, body, now, existing.id);
      return fromRow({ ...existing, name, description, data: body, created_at: now }, userId);
    }
    if ((countBy.get(userId) as { n: number }).n >= LIMIT_PER_PERSON)
      throw Object.assign(new Error(`You can publish up to ${LIMIT_PER_PERSON} templates`), {
        statusCode: 400,
      });
    const templateId = randomUUID();
    insert.run(templateId, name, description, userId, id, body, now);
    return fromRow(one.get(templateId) as Row, userId);
  });
  app.delete('/api/server-templates/:id', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const row = one.get(id) as Row | undefined;
    if (!row) throw Object.assign(new Error('Template not found'), { statusCode: 404 });
    if (row.created_by !== userId && !options.runsServer(userId))
      throw Object.assign(new Error('Only whoever published it can remove it'), { statusCode: 403 });
    remove.run(id);
    return { ok: true };
  });

  return {
    /** A template to start a new server from (ready-made or published), or null. */
    find(id: string): ServerTemplate | null {
      const builtIn = READY_TEMPLATES.find((template) => template.id === id);
      if (builtIn) return builtIn;
      const row = one.get(id) as Row | undefined;
      return row ? fromRow(row, '') : null;
    },
  };
}
