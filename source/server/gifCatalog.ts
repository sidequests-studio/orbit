import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { GifCatalogResults, GifProvenance } from '../shared/gifCatalog.js';
import type { SavedMedia } from '../shared/types.js';
import {
  createCommonsGifProvider,
  GifCatalogError,
  type CommonsGifProvider,
  type ProviderGif,
} from './gifCatalogProvider.js';

export type GifImport = {
  bytes: Buffer;
  name: string;
  mime: 'image/gif';
  provenance: GifProvenance;
};

/** The host saves the validated file and provenance together using its normal storage quotas. */
export function registerGifCatalog(
  app: FastifyInstance,
  options: {
    requiredUser: (request: FastifyRequest) => string;
    save: (userId: string, file: GifImport) => SavedMedia | Promise<SavedMedia>;
    savedExists?: (userId: string, savedId: string) => boolean;
    provider?: CommonsGifProvider;
    now?: () => number;
  },
) {
  const provider = options.provider ?? createCommonsGifProvider();
  const now = options.now ?? Date.now;
  const lifetime = 15 * 60_000;
  const items = new Map<string, { userId: string; expires: number; item: ProviderGif; saved?: SavedMedia }>();
  const imports = new Map<string, Promise<SavedMedia>>();
  const downloads = new Map<string, Promise<Buffer>>();
  const cache = new Map<string, { bytes: Buffer; expires: number }>();
  const active = new Map<string, number>();
  const budgets = new Map<string, { searches: number; downloads: number; expires: number }>();
  let cachedBytes = 0;
  const fail = (status: number, message: string): never => {
    throw new GifCatalogError(status, message);
  };
  function prune() {
    for (const [id, entry] of items) if (entry.expires <= now() && !imports.has(id)) items.delete(id);
    for (const [url, entry] of cache)
      if (entry.expires <= now()) {
        cachedBytes -= entry.bytes.length;
        cache.delete(url);
      }
    for (const [owner, budget] of budgets) if (budget.expires <= now()) budgets.delete(owner);
  }
  function limited(userId: string, kind: 'searches' | 'downloads') {
    prune();
    let budget = budgets.get(userId);
    if (!budget) {
      if (budgets.size >= 4096) fail(503, 'GIF catalog is busy. Try again shortly.');
      budget = { searches: 0, downloads: 0, expires: now() + 60_000 };
      budgets.set(userId, budget);
    }
    if (++budget[kind] > (kind === 'searches' ? 20 : 36))
      throw new GifCatalogError(429, 'Too many GIF requests. Try again in a minute.', 60);
  }
  function resolve(request: FastifyRequest) {
    const userId = options.requiredUser(request);
    const id = (request.params as { id?: unknown }).id;
    if (
      typeof id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
    )
      fail(404, 'GIF result not found');
    prune();
    const entry = items.get(id as string);
    if (!entry || entry.userId !== userId || entry.expires <= now())
      fail(404, 'GIF result expired. Search again.');
    return { userId, id: id as string, entry: entry! };
  }
  async function download(item: ProviderGif) {
    const url = item.provenance.originalUrl;
    const cached = cache.get(url);
    if (cached && cached.expires > now()) {
      if (cached.bytes.length !== item.size) {
        cachedBytes -= cached.bytes.length;
        cache.delete(url);
        throw new GifCatalogError(409, 'This GIF changed on Wikimedia. Search again before saving it.');
      }
      cache.delete(url);
      cache.set(url, cached);
      return cached.bytes;
    }
    let task = downloads.get(url);
    if (!task) {
      if (downloads.size >= 16) fail(503, 'GIF catalog is busy. Try again shortly.');
      task = provider.download(item).then((bytes) => {
        // Only validated public GIFs are cached; account tokens are never cached.
        while (cache.size && cachedBytes + bytes.length > 32 * 1024 * 1024) {
          const oldest = cache.keys().next().value!;
          cachedBytes -= cache.get(oldest)!.bytes.length;
          cache.delete(oldest);
        }
        cache.set(url, { bytes, expires: now() + 5 * 60_000 });
        cachedBytes += bytes.length;
        return bytes;
      });
      downloads.set(url, task);
      void task.finally(() => downloads.delete(url)).catch(() => {});
    }
    return task;
  }
  async function run<T>(userId: string, action: () => Promise<T>, category = 'search', maximum = 2) {
    const key = `${category}:${userId}`;
    if ((active.get(key) ?? 0) >= maximum) fail(429, 'Wait for your current GIF request to finish');
    active.set(key, (active.get(key) ?? 0) + 1);
    try {
      return await action();
    } finally {
      const count = (active.get(key) ?? 1) - 1;
      if (count) active.set(key, count);
      else active.delete(key);
    }
  }
  app.get('/api/gif-catalog/search', async (request, reply): Promise<GifCatalogResults> => {
    const userId = options.requiredUser(request);
    const query = (request.query as { q?: unknown }).q;
    if (typeof query !== 'string' || query.length > 100)
      fail(400, 'Enter a GIF search between 1 and 100 characters');
    limited(userId, 'searches');
    const results = await run(userId, () => provider.search(query as string));
    prune();
    const owned = [...items].filter(([, entry]) => entry.userId === userId);
    for (const [id] of owned.slice(0, Math.max(0, owned.length + results.length - 96)))
      if (!imports.has(id)) items.delete(id);
    while (items.size + results.length > 4096) {
      const oldest = [...items.keys()].find((id) => !imports.has(id));
      if (!oldest) fail(503, 'GIF catalog is busy. Try again shortly.');
      items.delete(oldest!);
    }
    const expiresAt = now() + lifetime;
    reply.header('Cache-Control', 'no-store');
    return {
      provider: 'wikimedia-commons',
      expiresAt,
      items: results.map((item) => {
        const id = randomUUID();
        items.set(id, { userId, item, expires: expiresAt });
        return {
          id,
          title: item.title,
          size: item.size,
          width: item.width,
          height: item.height,
          provenance: item.provenance,
          previewUrl: `/api/gif-catalog/previews/${id}`,
        };
      }),
    };
  });
  app.get('/api/gif-catalog/previews/:id', async (request, reply) => {
    const { userId, entry } = resolve(request);
    limited(userId, 'downloads');
    const bytes = await run(userId, () => download(entry.item), 'preview', 12);
    return reply
      .type('image/gif')
      .headers({
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
        'Content-Disposition': 'inline',
      })
      .send(bytes);
  });
  app.post('/api/gif-catalog/import/:id', { bodyLimit: 1024 }, async (request, reply) => {
    const { userId, id, entry } = resolve(request);
    if (request.body !== undefined && request.body !== null && JSON.stringify(request.body) !== '{}')
      fail(400, 'GIF imports use a catalog result, not an arbitrary URL');
    reply.header('Cache-Control', 'no-store');
    if (entry.saved && (!options.savedExists || options.savedExists(userId, entry.saved.id)))
      return entry.saved;
    entry.saved = undefined;
    let task = imports.get(id);
    if (!task) {
      limited(userId, 'downloads');
      task = run(
        userId,
        async () => {
          const bytes = await download(entry.item);
          const saved = await options.save(userId, {
            bytes: Buffer.from(bytes),
            name: entry.item.title,
            mime: 'image/gif',
            provenance: structuredClone(entry.item.provenance),
          });
          entry.saved = saved;
          return saved;
        },
        'import',
      );
      imports.set(id, task);
      void task.finally(() => imports.delete(id)).catch(() => {});
    }
    return task;
  });
  app.addHook('onClose', async () => {
    items.clear();
    imports.clear();
    downloads.clear();
    cache.clear();
    active.clear();
    budgets.clear();
    cachedBytes = 0;
  });
}
