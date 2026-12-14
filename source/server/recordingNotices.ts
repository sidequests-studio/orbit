import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
type ScopeType = 'channel' | 'conversation';

export type RecordingNotice = { userId: string; recordingId: string; startedAt: number; expiresAt: number };
export function registerRecordingNotices(
  app: FastifyInstance,
  options: {
    authorize: (request: FastifyRequest, type: ScopeType, id: string) => string;
    participant: (userId: string, type: ScopeType, id: string) => Promise<boolean>;
    changed: (type: ScopeType, id: string) => void;
    rateKey?: (request: FastifyRequest) => string;
    ttl?: number;
  },
) {
  const ttl = options.ttl ?? 30_000;
  const notices = new Map<string, RecordingNotice & { type: ScopeType; id: string }>();
  const params = z.object({ type: z.enum(['channel', 'conversation']), id: z.string().uuid() });
  const prune = () => {
    const now = Date.now();
    for (const [key, entry] of notices)
      if (entry.expiresAt <= now) {
        notices.delete(key);
        options.changed(entry.type, entry.id);
      }
  };
  const timer = setInterval(prune, Math.min(10_000, ttl));
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    notices.clear();
  });
  app.get('/api/call-recordings/:type/:id', async (request) => {
    const { type, id } = params.parse(request.params);
    options.authorize(request, type, id);
    prune();
    return [...notices.values()]
      .filter((entry) => entry.type === type && entry.id === id)
      .map(({ userId, recordingId, startedAt, expiresAt }) => ({
        userId,
        recordingId,
        startedAt,
        expiresAt,
      }));
  });
  app.post(
    '/api/call-recordings/:type/:id',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          ...(options.rateKey ? { keyGenerator: options.rateKey } : {}),
        },
      },
    },
    async (request) => {
      const { type, id } = params.parse(request.params);
      const { active, recordingId } = z
        .object({ active: z.boolean(), recordingId: z.string().uuid() })
        .strict()
        .parse(request.body);
      const userId = options.authorize(request, type, id);
      const key = `${type}:${id}:${userId}`;
      prune();
      if (!active) {
        if (notices.get(key)?.recordingId === recordingId) {
          notices.delete(key);
          options.changed(type, id);
        }
        return { ok: true };
      }
      if (!(await options.participant(userId, type, id)))
        throw Object.assign(new Error('Join the call before recording'), { statusCode: 403 });
      if (options.authorize(request, type, id) !== userId)
        throw Object.assign(new Error('Sign in again'), { statusCode: 401 });
      const existing = notices.get(key);
      if (existing && existing.recordingId !== recordingId)
        throw Object.assign(new Error('Another device is already recording this call'), { statusCode: 409 });
      if (!existing && notices.size >= 1000)
        throw Object.assign(new Error('The host has too many active recordings'), { statusCode: 503 });
      const now = Date.now();
      notices.set(key, {
        type,
        id,
        userId,
        recordingId,
        startedAt: existing?.startedAt ?? now,
        expiresAt: now + ttl,
      });
      if (!existing) options.changed(type, id);
      return { ok: true };
    },
  );
}
