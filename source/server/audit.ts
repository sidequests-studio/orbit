import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { auditContext } from './auditContext.js';
import { sessionFromRequest, sessionUserId } from './auth.js';
import type { NexusDatabase } from './db.js';
import type { AuditEvent, ScopePanelPage } from '../shared/types.js';

type StoredAudit = {
  id: number;
  server_id: string;
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  before_json: string | null;
  after_json: string | null;
  created_at: number;
  request_id: string;
  operation: string;
};
export function registerAudit(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    requireAdmin: (userId: string, serverId: string) => void;
    changed: (serverId: string) => void;
  },
) {
  app.addHook('onRequest', (request, _reply, done) => {
    auditContext.run(
      {
        actorId: sessionUserId(database, sessionFromRequest(request)),
        requestId: randomUUID(),
        operation: `${request.method} ${request.routeOptions.url ?? 'unknown'}`,
      },
      done,
    );
  });
  const page = database.sqlite.prepare(`SELECT a.*,u.display_name AS actor_name FROM audit_events a
    LEFT JOIN users u ON u.id=a.actor_id WHERE a.server_id=? AND a.id<? ORDER BY a.id DESC LIMIT 51`);
  const requests = database.sqlite.prepare('SELECT DISTINCT server_id FROM audit_events WHERE request_id=?');
  const cursor = database.sqlite.prepare('SELECT server_id FROM audit_events WHERE id=?');
  app.addHook('onResponse', async (request) => {
    const id = auditContext.getStore()?.requestId;
    if (!id || request.method === 'GET' || request.method === 'HEAD') return;
    for (const item of requests.all(id) as { server_id: string }[]) options.changed(item.server_id);
  });
  app.get('/api/servers/:id/audit', async (request): Promise<ScopePanelPage<AuditEvent>> => {
    if (!request.userId) throw Object.assign(new Error('Sign in required'), { statusCode: 401 });
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    options.requireAdmin(request.userId, id);
    const { before } = z
      .object({ before: z.coerce.number().int().safe().positive().optional() })
      .strict()
      .parse(request.query);
    if (before && (cursor.get(before) as { server_id: string } | undefined)?.server_id !== id)
      throw Object.assign(new Error('Invalid audit cursor'), { statusCode: 400 });
    const records = page.all(id, before ?? Number.MAX_SAFE_INTEGER) as StoredAudit[];
    const hasMore = records.length > 50;
    const items = records.slice(0, 50).map((row): AuditEvent => ({
      id: String(row.id),
      serverId: row.server_id,
      actorId: row.actor_id,
      // 0.81 (Day 1, bot builder): a bot gave a role (server/bots.ts) — the log names the bot.
      actorName: row.operation.startsWith('bot:') ? `${row.operation.slice(4)} (bot)` : row.actor_name,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      before: row.before_json ? JSON.parse(row.before_json) : null,
      after: row.after_json ? JSON.parse(row.after_json) : null,
      createdAt: row.created_at,
      requestId: row.request_id,
    }));
    const last = items.at(-1);
    return {
      items,
      hasMore,
      nextCursor: hasMore && last ? last.id : null,
      ...(last ? { rangeEnd: { time: last.createdAt, ids: [last.id.padStart(20, '0')] } } : {}),
    };
  });
}
