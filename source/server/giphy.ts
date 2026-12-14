import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

/**
 * 0.58 (session 2 #5): GIF search on Giphy (Google closed Tenor's API on 30 June 2026). The key stays on the server
 * (NEXUS_GIPHY_API_KEY); previews come through the signed link-preview picture route, and a picked GIF is sent as
 * its giphy.com link, which Orbit already shows as the moving GIF. Without a key the app keeps searching Wikimedia.
 */
type GiphyImage = { url?: string; webp?: string; width?: string; height?: string };
type GiphyGif = { id?: string; title?: string; images?: { fixed_width?: GiphyImage } };
export type GiphyResult = { id: string; title: string; preview: string; width: number; height: number; url: string };

const CACHE_MS = 10 * 60_000;

export function registerGiphy(
  app: FastifyInstance,
  options: {
    key: string;
    user: (request: FastifyRequest) => string;
    /** The signed /api/link-preview/image address for a picture. */
    picture: (url: string) => string;
    rateKey: (request: FastifyRequest) => string;
    fetch?: typeof fetch;
  },
) {
  // Free Giphy keys allow 100 searches an hour, so the same search is asked once per 10 minutes.
  const cache = new Map<string, { at: number; results: GiphyResult[] }>();
  app.get(
    '/api/giphy/search',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: options.rateKey } } },
    async (request): Promise<{ results: GiphyResult[] }> => {
      options.user(request);
      const q = z.object({ q: z.string().trim().max(100).default('') }).parse(request.query).q;
      const cached = cache.get(q.toLowerCase());
      if (cached && Date.now() - cached.at < CACHE_MS) return { results: cached.results };
      // Nothing typed yet: what's trending.
      const url = new URL(`https://api.giphy.com/v1/gifs/${q ? 'search' : 'trending'}`);
      url.search = new URLSearchParams({ api_key: options.key, limit: '24', rating: 'pg-13', ...(q ? { q } : {}) }).toString();
      const response = await (options.fetch ?? fetch)(url, { signal: AbortSignal.timeout(8000) }).catch(() => null);
      if (!response?.ok)
        throw Object.assign(
          new Error(
            response?.status === 429
              ? 'Giphy has had too many searches from this server this hour. Try again later.'
              : 'Giphy is not answering right now. Try again later.',
          ),
          { statusCode: 502 },
        );
      const body = (await response.json().catch(() => ({}))) as { data?: GiphyGif[] };
      const results = (Array.isArray(body.data) ? body.data : []).flatMap((gif): GiphyResult[] => {
        const image = gif.images?.fixed_width;
        const id = typeof gif.id === 'string' && /^[A-Za-z0-9]{1,64}$/.test(gif.id) ? gif.id : null;
        let preview: URL;
        try {
          // The animated WebP is a fraction of the GIF's size.
          preview = new URL(image?.webp || image?.url || '');
        } catch {
          return [];
        }
        // Only Giphy's own picture servers.
        if (!id || preview.protocol !== 'https:' || !/(^|\.)giphy\.com$/i.test(preview.hostname)) return [];
        return [
          {
            id,
            title: typeof gif.title === 'string' ? gif.title.slice(0, 120) : '',
            preview: options.picture(preview.href),
            width: Number(image?.width) || 200,
            height: Number(image?.height) || 200,
            url: `https://giphy.com/gifs/${id}`,
          },
        ];
      });
      cache.set(q.toLowerCase(), { at: Date.now(), results });
      if (cache.size > 200) cache.delete(cache.keys().next().value!);
      return { results };
    },
  );
}
