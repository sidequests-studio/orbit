import type { GifProvenance } from '../shared/gifCatalog.js';
import { MAX_SAVED_MEDIA_BYTES } from '../shared/fileLimits.js';

export class GifCatalogError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'GifCatalogError';
  }
}

export type ProviderGif = {
  title: string;
  width: number;
  height: number;
  size: number;
  provenance: GifProvenance;
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Metadata is displayed as React text, never inserted as HTML. */
export function metadataText(value: unknown, limit = 500): string {
  if (typeof value !== 'string') return '';
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return (
    value
      .slice(0, 10_000)
      .replace(/<[^>]*>/g, ' ')
      .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_match, entity: string) => {
        if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? '';
        const code =
          entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
        return code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
          ? String.fromCodePoint(code)
          : '';
      })
      // eslint-disable-next-line no-control-regex -- Strip nonprinting provider metadata and direction overrides.
      .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limit)
  );
}

function safeUrl(value: unknown, allowQuery = false): URL | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      (allowQuery || !url.search)
      ? url
      : null;
  } catch {
    return null;
  }
}

export function approvedGifUrl(value: unknown): string | null {
  const url = safeUrl(value, true);
  if (
    !url ||
    url.hostname !== 'upload.wikimedia.org' ||
    !/^\/wikipedia\/commons\/[0-9a-f]\/[0-9a-f]{2}\/[^/]+\.gif$/i.test(url.pathname)
  )
    return null;
  if (/%(?:2f|5c|00)/i.test(url.pathname)) return null;
  // Imageinfo adds analytics parameters. Drop those before any download.
  if (
    [...url.searchParams.keys()].some((key) => !['utm_source', 'utm_campaign', 'utm_content'].includes(key))
  )
    return null;
  url.search = '';
  return url.href;
}

function licenseUrl(value: unknown): string | null {
  // Commons still emits historical HTTP license links; use their HTTPS equivalent.
  const url = safeUrl(typeof value === 'string' ? value.replace(/^http:\/\//, 'https://') : value);
  if (!url) return null;
  if (url.hostname === 'creativecommons.org' && /^\/(licenses|publicdomain)\//.test(url.pathname))
    return url.href;
  if (url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/wiki/')) return url.href;
  // 0.82 (legal): not GNU licenses: the GFDL wants its whole text shipped with every copy.
  return null;
}

export function normalizeGifQuery(value: string): string {
  const query = value
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!query || query.length > 100)
    throw new GifCatalogError(400, 'Enter a GIF search between 1 and 100 characters');
  return query;
}

function parseResult(value: unknown): ProviderGif | null {
  const page = record(value);
  const info = record(Array.isArray(page.imageinfo) ? page.imageinfo[0] : undefined);
  const meta = record(info.extmetadata);
  const get = (name: string) => record(meta[name]).value;
  const originalUrl = approvedGifUrl(info.url);
  const source = safeUrl(info.descriptionurl);
  const license = metadataText(get('LicenseShortName'), 100);
  const licenseLink = licenseUrl(get('LicenseUrl'));
  const width = Number(info.width),
    height = Number(info.height),
    size = Number(info.size);
  const title = metadataText(page.title, 240).replace(/^File:/, '');
  if (
    !Number.isSafeInteger(page.pageid) ||
    Number(page.pageid) <= 0 ||
    info.mime !== 'image/gif' ||
    !originalUrl ||
    !source ||
    source.hostname !== 'commons.wikimedia.org' ||
    !source.pathname.startsWith('/wiki/File:') ||
    !license ||
    !licenseLink ||
    !title ||
    (/gfdl|gnu free documentation/i.test(license) && !/\bcc\b|creative commons/i.test(license))
  )
    return null;
  if (
    ![width, height, size].every(Number.isSafeInteger) ||
    size < 1 ||
    size > MAX_SAVED_MEDIA_BYTES ||
    width < 1 ||
    height < 1 ||
    width > 8192 ||
    height > 8192 ||
    width * height > 16_777_216
  )
    return null;
  // Commons files with additional restrictions are excluded from automatic import.
  if (metadataText(get('Restrictions'))) return null;
  const artist = metadataText(get('Artist'));
  if (!artist) return null;
  return {
    title,
    width,
    height,
    size,
    provenance: {
      provider: 'wikimedia-commons',
      pageId: Number(page.pageid),
      sourceUrl: source.href,
      originalUrl,
      title,
      artist,
      credit: metadataText(get('Credit')),
      license,
      licenseUrl: licenseLink,
      attributionRequired: metadataText(get('AttributionRequired')).toLowerCase() !== 'false',
    },
  };
}

/** Stream limits apply even when Content-Length is absent or misleading. */
async function limitedBytes(response: Response, maximum: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maximum) {
    await response.body?.cancel();
    throw new GifCatalogError(413, 'The catalog file is too large');
  }
  if (!response.body) throw new GifCatalogError(502, 'The GIF catalog returned an empty response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) {
        await reader.cancel();
        throw new GifCatalogError(413, 'The catalog response is too large');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    reader.releaseLock();
  }
}

/** Validate the GIF container, dimensions and decoded frame budget before serving it. */
export function validateCatalogGif(bytes: Buffer): { width: number; height: number; frames: number } {
  const invalid = (): never => {
    throw new GifCatalogError(502, 'The catalog returned an invalid or unsupported GIF');
  };
  if (
    bytes.length < 14 ||
    bytes.length > MAX_SAVED_MEDIA_BYTES ||
    !['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))
  )
    return invalid();
  const width = bytes.readUInt16LE(6),
    height = bytes.readUInt16LE(8);
  if (!width || !height || width > 8192 || height > 8192 || width * height > 16_777_216) return invalid();
  let offset = 13 + (bytes[10] & 0x80 ? 3 * 2 ** ((bytes[10] & 7) + 1) : 0);
  let frames = 0,
    pixels = 0;
  const skipBlocks = () => {
    while (offset < bytes.length) {
      const length = bytes[offset++];
      if (!length) return;
      offset += length;
      if (offset > bytes.length) invalid();
    }
    invalid();
  };
  while (offset < bytes.length) {
    const marker = bytes[offset++];
    if (marker === 0x3b) return frames && offset === bytes.length ? { width, height, frames } : invalid();
    if (marker === 0x21) {
      if (offset >= bytes.length) return invalid();
      offset++;
      skipBlocks();
    } else if (marker === 0x2c) {
      if (offset + 9 > bytes.length) return invalid();
      const left = bytes.readUInt16LE(offset),
        top = bytes.readUInt16LE(offset + 2);
      const w = bytes.readUInt16LE(offset + 4),
        h = bytes.readUInt16LE(offset + 6);
      if (!w || !h || left + w > width || top + h > height) return invalid();
      const packed = bytes[offset + 8];
      offset += 9 + (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0);
      if (offset >= bytes.length || bytes[offset] < 2 || bytes[offset] > 8) return invalid();
      offset++;
      if (++frames > 1000 || (pixels += w * h) > 200_000_000) return invalid();
      skipBlocks();
    } else return invalid();
  }
  return invalid();
}

export function createCommonsGifProvider(options: { fetch?: typeof fetch; now?: () => number } = {}) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { expires: number; items: ProviderGif[] }>();
  const pending = new Map<string, Promise<ProviderGif[]>>();
  let blockedUntil = 0,
    requests = 0;
  const waiting: { grant: () => void; timer: ReturnType<typeof setTimeout> }[] = [];
  const acquire = () => {
    if (requests < 4) {
      requests++;
      return Promise.resolve();
    }
    if (waiting.length >= 12)
      return Promise.reject(new GifCatalogError(503, 'GIF catalog is busy. Try again shortly.', 5));
    return new Promise<void>((resolve, reject) => {
      const entry = {
        grant: resolve,
        timer: setTimeout(() => {
          const index = waiting.indexOf(entry);
          if (index !== -1) waiting.splice(index, 1);
          reject(new GifCatalogError(503, 'GIF catalog is busy. Try again shortly.', 5));
        }, 15_000),
      };
      waiting.push(entry);
    });
  };
  const release = () => {
    const next = waiting.shift();
    if (next) {
      clearTimeout(next.timer);
      next.grant();
    } else requests--;
  };
  async function request(
    url: string,
    maximum: number,
    mime: 'application/json' | 'image/gif',
  ): Promise<Buffer> {
    if (now() < blockedUntil)
      throw new GifCatalogError(
        503,
        'Wikimedia is temporarily limiting GIF requests. Try again later.',
        Math.ceil((blockedUntil - now()) / 1000),
      );
    await acquire();
    try {
      if (now() < blockedUntil)
        throw new GifCatalogError(
          503,
          'Wikimedia is temporarily limiting GIF requests. Try again later.',
          Math.ceil((blockedUntil - now()) / 1000),
        );
      const response = await fetcher(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
        credentials: 'omit',
        headers: { Accept: mime, 'User-Agent': 'Orbit/0.29 (account-free Wikimedia GIF catalog)' },
      });
      if (response.status === 429 || response.status === 503) {
        const retry = response.headers.get('retry-after');
        const seconds =
          retry && /^\d+$/.test(retry)
            ? Number(retry)
            : retry
              ? Math.ceil((Date.parse(retry) - now()) / 1000)
              : 60;
        const delay = Math.max(15, Math.min(Number.isFinite(seconds) ? seconds : 60, 3600));
        blockedUntil = now() + delay * 1000;
        await response.body?.cancel();
        throw new GifCatalogError(
          503,
          'Wikimedia is temporarily limiting GIF requests. Try again later.',
          delay,
        );
      }
      if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mime) {
        await response.body?.cancel();
        throw new GifCatalogError(502, 'Wikimedia returned an unavailable or unsupported response');
      }
      return await limitedBytes(response, maximum);
    } catch (error) {
      if (error instanceof GifCatalogError) throw error;
      throw new GifCatalogError(502, 'Cannot reach the Wikimedia GIF catalog. Try again later.');
    } finally {
      release();
    }
  }
  return {
    async search(raw: string): Promise<ProviderGif[]> {
      const query = normalizeGifQuery(raw);
      const cached = cache.get(query.toLowerCase());
      if (cached && cached.expires > now()) return structuredClone(cached.items);
      let task = pending.get(query.toLowerCase());
      if (!task) {
        task = (async () => {
          const url = new URL('https://commons.wikimedia.org/w/api.php');
          url.search = new URLSearchParams({
            action: 'query',
            generator: 'search',
            gsrsearch: `${query} filemime:image/gif`,
            gsrnamespace: '6',
            gsrlimit: '12',
            prop: 'imageinfo',
            iiprop: 'url|size|mime|extmetadata',
            format: 'json',
            formatversion: '2',
          }).toString();
          let result: Record<string, unknown>;
          try {
            result = record(
              JSON.parse((await request(url.href, 1024 * 1024, 'application/json')).toString('utf8')),
            );
          } catch (error) {
            if (error instanceof GifCatalogError) throw error;
            throw new GifCatalogError(502, 'The GIF catalog returned invalid search data');
          }
          if (result.error) throw new GifCatalogError(502, 'The GIF catalog could not process this search');
          const queryResult = record(result.query);
          const pages = Array.isArray(queryResult.pages) ? queryResult.pages : [];
          const items = pages
            .slice(0, 12)
            .map(parseResult)
            .filter((item): item is ProviderGif => !!item);
          cache.delete(query.toLowerCase());
          cache.set(query.toLowerCase(), { expires: now() + 5 * 60_000, items });
          while (cache.size > 50) cache.delete(cache.keys().next().value!);
          return items;
        })();
        pending.set(query.toLowerCase(), task);
        void task.finally(() => pending.delete(query.toLowerCase())).catch(() => {});
      }
      return structuredClone(await task);
    },
    async download(item: ProviderGif): Promise<Buffer> {
      const url = approvedGifUrl(item.provenance.originalUrl);
      if (!url) throw new GifCatalogError(400, 'Only verified Wikimedia GIFs can be imported');
      const bytes = await request(url, MAX_SAVED_MEDIA_BYTES, 'image/gif');
      const dimensions = validateCatalogGif(bytes);
      if (bytes.length !== item.size || dimensions.width !== item.width || dimensions.height !== item.height)
        throw new GifCatalogError(409, 'This GIF changed on Wikimedia. Search again before saving it.');
      return bytes;
    },
  };
}

export type CommonsGifProvider = ReturnType<typeof createCommonsGifProvider>;
