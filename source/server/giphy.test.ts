import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createNexusServer } from './index';

function removeTestDirectory(path: string) {
  if (dirname(resolve(path)) !== resolve(tmpdir())) throw new Error('Unsafe test directory');
  rmSync(path, { recursive: true, force: true });
}

const dirs = [mkdtempSync(join(tmpdir(), 'nexus-giphy-')), mkdtempSync(join(tmpdir(), 'nexus-nogiphy-'))];
let withKey: Awaited<ReturnType<typeof createNexusServer>>;
let withoutKey: Awaited<ReturnType<typeof createNexusServer>>;
const cookies: string[] = [];

beforeAll(async () => {
  withKey = await createNexusServer({ dataDir: dirs[0], port: 0, giphyApiKey: 'test-key' });
  withoutKey = await createNexusServer({ dataDir: dirs[1], port: 0, giphyApiKey: '' });
  for (const server of [withKey, withoutKey]) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'gifer', displayName: 'Gifer', password: 'test-password-123' },
    });
    cookies.push(String(response.headers['set-cookie']).split(';')[0]);
  }
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await withKey?.stop();
  await withoutKey?.stop();
  for (const dir of dirs) removeTestDirectory(dir);
});

test('0.58: with a key, Giphy search returns signed previews and giphy.com links (asked once per 10 minutes)', async () => {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL) => {
      asked.push(String(url));
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'abc123',
              title: 'Happy cat',
              images: { fixed_width: { url: 'https://media2.giphy.com/media/abc123/200w.gif', webp: 'https://media2.giphy.com/media/abc123/200w.webp', width: '200', height: '150' } },
            },
            { id: 'evil', images: { fixed_width: { url: 'https://evil.example/x.gif' } } },
            { id: '../bad', images: { fixed_width: { url: 'https://media.giphy.com/x.gif' } } },
          ],
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    }),
  );
  const search = () =>
    withKey.app.inject({ method: 'GET', url: '/api/giphy/search?q=cats', headers: { cookie: cookies[0] } });
  const first = await search();
  expect(first.statusCode).toBe(200);
  expect(first.json().results).toEqual([
    {
      id: 'abc123',
      title: 'Happy cat',
      preview: expect.stringMatching(/^\/api\/link-preview\/image\?u=https%3A%2F%2Fmedia2\.giphy\.com%2Fmedia%2Fabc123%2F200w\.webp&s=/),
      width: 200,
      height: 150,
      url: 'https://giphy.com/gifs/abc123',
    },
  ]);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatch(/^https:\/\/api\.giphy\.com\/v1\/gifs\/search\?api_key=test-key&limit=24&rating=pg-13&q=cats$/);
  expect((await search()).statusCode).toBe(200);
  expect(asked).toHaveLength(1);
  // Nothing typed: trending.
  await withKey.app.inject({ method: 'GET', url: '/api/giphy/search', headers: { cookie: cookies[0] } });
  expect(asked[1]).toMatch(/\/v1\/gifs\/trending\?/);
  // Signed in only.
  expect((await withKey.app.inject({ method: 'GET', url: '/api/giphy/search?q=dogs' })).statusCode).toBe(401);
  const boot = await withKey.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie: cookies[0] } });
  expect(boot.json().features).toContain('giphy');
});

test('0.58: without a key there is no Giphy search (the app keeps Wikimedia)', async () => {
  const boot = await withoutKey.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie: cookies[1] } });
  expect(boot.json().features).not.toContain('giphy');
  expect(
    (await withoutKey.app.inject({ method: 'GET', url: '/api/giphy/search?q=cats', headers: { cookie: cookies[1] } }))
      .statusCode,
  ).toBe(404);
});
