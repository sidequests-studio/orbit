import { afterEach, describe, expect, test, vi } from 'vitest';
import Fastify from 'fastify';
import { registerGifCatalog } from './gifCatalog.js';
import {
  approvedGifUrl,
  createCommonsGifProvider,
  GifCatalogError,
  metadataText,
  normalizeGifQuery,
  validateCatalogGif,
  type ProviderGif,
} from './gifCatalogProvider.js';

const gif = Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b', 'hex');
const original = 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Cat.gif';
const page = {
  pageid: 123,
  title: 'File:Cat.gif',
  imageinfo: [
    {
      url: original,
      descriptionurl: 'https://commons.wikimedia.org/wiki/File:Cat.gif',
      mime: 'image/gif',
      width: 1,
      height: 1,
      size: gif.length,
      extmetadata: {
        Artist: { value: '<a href="https://example.test">Alice &amp; Bob</a>' },
        Credit: { value: 'Own work' },
        LicenseShortName: { value: 'CC BY-SA 4.0' },
        LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
        AttributionRequired: { value: 'true' },
      },
    },
  ],
};
function searchResponse(pages: unknown[] = [page]) {
  return Response.json({ query: { pages } });
}
async function result(): Promise<ProviderGif> {
  const provider = createCommonsGifProvider({ fetch: vi.fn(async () => searchResponse()) as typeof fetch });
  return (await provider.search('cat'))[0];
}
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const action of cleanup.splice(0)) await action();
});

describe('Wikimedia provider boundaries', () => {
  test('coalesces searches, fixes GIF namespace/filter, caches defensively and retains attribution', async () => {
    let clock = 0;
    const fetcher = vi.fn(async (_url: string | URL | Request) => searchResponse());
    const provider = createCommonsGifProvider({ fetch: fetcher as typeof fetch, now: () => clock });
    const [a, b] = await Promise.all([provider.search('cat'), provider.search('cat')]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const url = new URL(fetcher.mock.calls[0][0] as string);
    expect(url.origin).toBe('https://commons.wikimedia.org');
    expect(url.searchParams.get('gsrsearch')).toBe('cat filemime:image/gif');
    expect(url.searchParams.get('gsrnamespace')).toBe('6');
    expect(a[0].provenance).toMatchObject({
      artist: 'Alice & Bob',
      license: 'CC BY-SA 4.0',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Cat.gif',
      attributionRequired: true,
    });
    const tracked = structuredClone(page);
    tracked.imageinfo[0].url +=
      '?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original';
    tracked.imageinfo[0].extmetadata.LicenseUrl.value = 'http://creativecommons.org/licenses/by-sa/4.0/';
    const modern = await createCommonsGifProvider({
      fetch: vi.fn(async () => searchResponse([tracked])) as typeof fetch,
    }).search('cat');
    expect(modern[0].provenance.originalUrl).toBe(original);
    expect(modern[0].provenance.licenseUrl).toBe('https://creativecommons.org/licenses/by-sa/4.0/');
    a[0].provenance.originalUrl = 'https://evil.test/image.gif';
    expect(b[0].provenance.originalUrl).toBe(original);
    expect((await provider.search('CAT'))[0].provenance.originalUrl).toBe(original);
    clock = 301_000;
    await provider.search('cat');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  test('rejects URL tricks, search operators and unsafe or unlicensed result metadata', async () => {
    for (const url of [
      'http://upload.wikimedia.org/wikipedia/commons/a/ab/Cat.gif',
      'https://upload.wikimedia.org.evil.test/wikipedia/commons/a/ab/Cat.gif',
      'https://upload.wikimedia.org@127.0.0.1/wikipedia/commons/a/ab/Cat.gif',
      'https://upload.wikimedia.org:444/wikipedia/commons/a/ab/Cat.gif',
      `${original}?redirect=https://evil.test`,
      `${original}#x`,
      'https://upload.wikimedia.org/wikipedia/commons/a/ab/%2Fetc.gif',
      'https://upload.wikimedia.org/wikipedia/commons/a/ab/Cat.svg',
    ])
      expect(approvedGifUrl(url)).toBeNull();
    expect(normalizeGifQuery('cats filemime:application/pdf')).toBe('cats filemime application pdf');
    expect(() => normalizeGifQuery('***')).toThrow(GifCatalogError);
    expect(metadataText('<script>alert(1)</script> &lt;img&gt; &#0;')).toBe('alert(1) <img>');
    const bad = structuredClone(page);
    bad.imageinfo[0].url = 'https://127.0.0.1/file.gif';
    const unlicensed = structuredClone(page);
    unlicensed.imageinfo[0].extmetadata.LicenseUrl.value = 'javascript:alert(1)';
    const restricted = structuredClone(page);
    Object.assign(restricted.imageinfo[0].extmetadata, { Restrictions: { value: 'trademarked' } });
    const provider = createCommonsGifProvider({
      fetch: vi.fn(async () => searchResponse([bad, unlicensed, restricted])) as typeof fetch,
    });
    expect(await provider.search('cats')).toEqual([]);
  });
  test('honors upstream backoff and rejects HTML, redirects, malformed JSON and streamed overflow', async () => {
    let clock = 0;
    const fetcher = vi.fn(
      async () => new Response('slow down', { status: 429, headers: { 'retry-after': '120' } }),
    );
    const provider = createCommonsGifProvider({ fetch: fetcher as typeof fetch, now: () => clock });
    await expect(provider.search('cat')).rejects.toMatchObject({ statusCode: 503, retryAfter: 120 });
    await expect(provider.search('dog')).rejects.toMatchObject({ statusCode: 503 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    clock = 121_000;
    await expect(provider.search('cat')).rejects.toMatchObject({ statusCode: 503 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const cases = [
      async () => new Response('<html>hostile</html>', { headers: { 'content-type': 'text/html' } }),
      async () => new Response('{', { headers: { 'content-type': 'application/json' } }),
      async () =>
        new Response('x'.repeat(1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } }),
      async (_url: unknown, init: RequestInit) => {
        expect(init.redirect).toBe('error');
        throw new TypeError('redirect');
      },
    ];
    for (const fetchCase of cases)
      await expect(
        createCommonsGifProvider({ fetch: fetchCase as typeof fetch }).search('cat'),
      ).rejects.toBeInstanceOf(GifCatalogError);
  });
  test('validates structure, sizes and dimensions before downloading any result', async () => {
    expect(validateCatalogGif(gif)).toEqual({ width: 1, height: 1, frames: 1 });
    for (const bytes of [
      gif.subarray(0, -1),
      Buffer.concat([gif, Buffer.from('<html>')]),
      Buffer.from('<svg>'),
      Buffer.alloc(11 * 1024 * 1024),
    ])
      expect(() => validateCatalogGif(bytes)).toThrow();
    const huge = Buffer.from(gif);
    huge.writeUInt16LE(8193, 6);
    expect(() => validateCatalogGif(huge)).toThrow();
    const outside = Buffer.from(gif);
    outside.writeUInt16LE(2, 24);
    expect(() => validateCatalogGif(outside)).toThrow();
    const item = await result();
    const provider = createCommonsGifProvider({
      fetch: vi.fn(
        async () => new Response(gif, { headers: { 'content-type': 'image/gif' } }),
      ) as typeof fetch,
    });
    expect(await provider.download(item)).toEqual(gif);
    await expect(provider.download({ ...item, size: gif.length + 1 })).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(
      provider.download({
        ...item,
        provenance: { ...item.provenance, originalUrl: 'https://127.0.0.1/image.gif' },
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});

test('authenticated routes bind opaque results to an account, expire them, and coalesce retry imports', async () => {
  let clock = 0;
  const app = Fastify();
  cleanup.push(() => app.close());
  const item = await result();
  const download = vi.fn(async () => gif);
  const save = vi.fn(async (_owner, file) => ({
    id: 'saved',
    name: file.name,
    mime: 'image/gif',
    size: file.bytes.length,
    kind: 'gif' as const,
    url: '/api/attachments/saved',
    createdAt: 0,
    provenance: file.provenance,
  }));
  let exists = true;
  registerGifCatalog(app, {
    requiredUser: (request) => {
      const owner = request.headers['x-test-account'];
      if (typeof owner !== 'string') throw Object.assign(new Error('Sign in required'), { statusCode: 401 });
      return owner;
    },
    provider: { search: async () => [item], download },
    save,
    savedExists: () => exists,
    now: () => clock,
  });
  const headers = { 'x-test-account': 'alice' };
  expect((await app.inject('/api/gif-catalog/search?q=cat')).statusCode).toBe(401);
  const search = await app.inject({ url: '/api/gif-catalog/search?q=cat', headers });
  expect(search.statusCode).toBe(200);
  const id = search.json().items[0].id;
  expect(
    (await app.inject({ url: `/api/gif-catalog/previews/${id}`, headers: { 'x-test-account': 'bob' } }))
      .statusCode,
  ).toBe(404);
  expect((await app.inject({ url: `/api/gif-catalog/previews/${id}`, headers })).rawPayload).toEqual(gif);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: `/api/gif-catalog/import/${id}`,
        headers,
        payload: { url: 'http://127.0.0.1' },
      })
    ).statusCode,
  ).toBe(400);
  const request = { method: 'POST' as const, url: `/api/gif-catalog/import/${id}`, headers, payload: {} };
  const imports = await Promise.all([app.inject(request), app.inject(request), app.inject(request)]);
  expect(imports.map((response) => response.statusCode)).toEqual([200, 200, 200]);
  expect(save).toHaveBeenCalledTimes(1);
  expect(download).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0]).toBe('alice');
  expect(imports[0].json().provenance.artist).toBe('Alice & Bob');
  expect((await app.inject(request)).json().id).toBe('saved');
  exists = false;
  expect((await app.inject(request)).statusCode).toBe(200);
  expect(save).toHaveBeenCalledTimes(2);
  clock = 901_000;
  expect((await app.inject({ url: `/api/gif-catalog/previews/${id}`, headers })).statusCode).toBe(404);
});

test('a full grid of previews queues within provider concurrency limits', async () => {
  let inFlight = 0,
    peak = 0;
  const fetcher = vi.fn(async (_url: string | URL | Request) => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((resolve) => setTimeout(resolve, 10));
    inFlight--;
    return searchResponse();
  });
  const provider = createCommonsGifProvider({ fetch: fetcher as typeof fetch });
  const queries = await Promise.all(Array.from({ length: 12 }, (_, n) => provider.search(`cat ${n}`)));
  expect(queries.every((items) => items.length === 1)).toBe(true);
  expect(peak).toBe(4);
  const app = Fastify();
  cleanup.push(() => app.close());
  const item = await result();
  registerGifCatalog(app, {
    requiredUser: () => 'alice',
    provider: {
      search: async () =>
        Array.from({ length: 12 }, (_, n) => ({
          ...item,
          provenance: { ...item.provenance, originalUrl: original.replace('Cat.gif', `Cat${n}.gif`) },
        })),
      download: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return gif;
      },
    },
    save: () => {
      throw new Error('unused');
    },
  });
  const search = await app.inject('/api/gif-catalog/search?q=cat');
  const previews = await Promise.all(
    search.json().items.map((entry: { previewUrl: string }) => app.inject(entry.previewUrl)),
  );
  expect(previews.every((response) => response.statusCode === 200)).toBe(true);
});

test('applies per-account catalog request limits', async () => {
  const app = Fastify();
  cleanup.push(() => app.close());
  registerGifCatalog(app, {
    requiredUser: (request) => String(request.headers['x-test-account']),
    provider: { search: async () => [], download: async () => gif },
    save: async () => {
      throw new Error('unused');
    },
  });
  for (let n = 0; n < 20; n++)
    expect(
      (await app.inject({ url: '/api/gif-catalog/search?q=cat', headers: { 'x-test-account': 'alice' } }))
        .statusCode,
    ).toBe(200);
  expect(
    (await app.inject({ url: '/api/gif-catalog/search?q=cat', headers: { 'x-test-account': 'alice' } }))
      .statusCode,
  ).toBe(429);
  expect(
    (await app.inject({ url: '/api/gif-catalog/search?q=cat', headers: { 'x-test-account': 'bob' } }))
      .statusCode,
  ).toBe(200);
});
