import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createNexusServer } from './index';

function removeTestDirectory(path: string) {
  if (dirname(resolve(path)) !== resolve(tmpdir())) throw new Error('Unsafe test directory');
  rmSync(path, { recursive: true, force: true });
}

const dataDir = mkdtempSync(join(tmpdir(), 'nexus-games-'));
let server: Awaited<ReturnType<typeof createNexusServer>>;
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};
const call = async (who: string, method: 'GET' | 'PUT' | 'PATCH' | 'POST', url: string, payload?: object) => {
  const response = await server.app.inject({ method, url, payload, headers: { cookie: cookies[who] } });
  return { status: response.statusCode, body: response.json() as any };
};
const seen = async (viewer: string, who: string) =>
  ((await call(viewer, 'GET', '/api/bootstrap')).body.users as any[]).find((user) => user.id === ids[who]);
const cs2 = {
  key: 'steam:730',
  name: 'Counter-Strike 2',
  storeUrl: 'https://store.steampowered.com/app/730',
};

beforeAll(async () => {
  server = await createNexusServer({ dataDir, port: 0, privacy: { friendsOnlyPresence: true } });
  for (const name of ['alice', 'bob', 'carol']) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: name, displayName: name, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    cookies[name] = String(response.headers['set-cookie']).split(';')[0];
    ids[name] = response.json().user.id;
  }
  expect((await call('alice', 'POST', '/api/friends/requests', { username: 'bob' })).status).toBe(200);
  expect((await call('bob', 'POST', `/api/friends/${ids.alice}/accept`, {})).status).toBe(200);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await server?.stop();
  removeTestDirectory(dataDir);
});

test('0.57: friends see the game you play and your library; others see nothing; play time adds up', async () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  expect((await call('alice', 'PUT', '/api/games/playing', { game: cs2 })).status).toBe(200);
  expect((await seen('bob', 'alice')).playing).toMatchObject({ name: 'Counter-Strike 2', since: start });
  expect((await seen('carol', 'alice')).playing ?? null).toBeNull();

  // A report 5 minutes later adds 5 minutes; a gap of 20 minutes only counts 10 (the app may have vanished).
  clock.mockReturnValue(start + 5 * 60_000);
  await call('alice', 'PUT', '/api/games/playing', { game: cs2 });
  clock.mockReturnValue(start + 25 * 60_000);
  expect((await call('alice', 'PUT', '/api/games/playing', { game: null })).body).toEqual({ playing: null });
  expect((await seen('bob', 'alice')).playing ?? null).toBeNull();
  const library = (await call('bob', 'GET', `/api/users/${ids.alice}/games`)).body.games;
  expect(library).toEqual([
    {
      key: 'steam:730',
      name: 'Counter-Strike 2',
      storeUrl: cs2.storeUrl,
      icon: null,
      totalSeconds: 900,
      lastPlayedAt: start + 25 * 60_000,
      hidden: false,
    },
  ]);
  expect((await call('carol', 'GET', `/api/users/${ids.alice}/games`)).body.games).toEqual([]);

  // Store links only go to known stores.
  expect(
    (
      await call('alice', 'PUT', '/api/games/playing', {
        game: { ...cs2, storeUrl: 'https://evil.example/app/730' },
      })
    ).status,
  ).toBe(400);

  // Hidden: off the profile and not shown as "Playing", but still in your own list.
  expect(
    (await call('alice', 'PATCH', `/api/games/${encodeURIComponent('steam:730')}`, { hidden: true })).status,
  ).toBe(200);
  await call('alice', 'PUT', '/api/games/playing', { game: cs2 });
  expect((await seen('bob', 'alice')).playing ?? null).toBeNull();
  expect((await call('bob', 'GET', `/api/users/${ids.alice}/games`)).body.games).toEqual([]);
  expect((await call('alice', 'GET', `/api/users/${ids.alice}/games`)).body.games[0]).toMatchObject({
    hidden: true,
  });
  expect((await seen('alice', 'alice')).playing).toMatchObject({ name: 'Counter-Strike 2' });
});

test('session 1 (#24): a game can bring its icon (PNG data only); later reports keep it; new stores are allowed', async () => {
  const icon =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const stardew = {
    key: 'folder:stardew valley',
    name: 'Stardew Valley',
    storeUrl: 'https://www.gog.com/en/games?query=Stardew%20Valley',
  };
  expect((await call('alice', 'PUT', '/api/games/playing', { game: { ...stardew, icon } })).status).toBe(200);
  expect((await seen('bob', 'alice')).playing).toMatchObject({ name: 'Stardew Valley', icon });
  // A report without the icon (say, from an older app) doesn't wipe it.
  expect((await call('alice', 'PUT', '/api/games/playing', { game: stardew })).status).toBe(200);
  expect((await call('alice', 'PUT', '/api/games/playing', { game: null })).status).toBe(200);
  const library = (await call('bob', 'GET', `/api/users/${ids.alice}/games`)).body.games;
  expect(library.find((game: { key: string }) => game.key === stardew.key)).toMatchObject({ icon });
  // Only PNG data addresses: no links, no other picture types.
  for (const bad of [
    'https://evil.example/icon.png',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'data:text/html,hi',
  ])
    expect(
      (await call('alice', 'PUT', '/api/games/playing', { game: { ...stardew, icon: bad } })).status,
    ).toBe(400);
});
