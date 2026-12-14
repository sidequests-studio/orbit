// 0.81.1 (security): soundboard sounds, personal emoji and server stickers live in the database, yet they fill the
// same disk as uploads — so they count toward both upload quotas, a deleted server takes its sounds along, and one
// account can own only so many servers.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Account = { id: string; cookie: string; password: string };
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
/** An MP3-looking sound of exactly `size` bytes. */
const sound = (size: number) =>
  Buffer.concat([Buffer.from('ID3'), Buffer.alloc(size - 3)]).toString('base64');

const kit = (server: Host) => {
  const call = async (who: Account | null, method: string, url: string, payload?: object) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: who ? { cookie: who.cookie } : {},
      ...(payload ? { payload } : {}),
    });
    return {
      status: response.statusCode,
      body: String(response.headers['content-type']).includes('json') ? response.json() : null,
    };
  };
  const register = async (username: string): Promise<Account> => {
    const password = 'tester-password-1';
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username, displayName: username, password },
    });
    expect(response.statusCode).toBe(200);
    return {
      id: response.json().user.id,
      cookie: String(response.headers['set-cookie']).split(';')[0],
      password,
    };
  };
  const newServer = async (who: Account, name = 'Club') => {
    const created = await call(who, 'POST', '/api/servers', { name });
    expect(created.status).toBe(200);
    return created.body.id as string;
  };
  const addSound = (who: Account, serverId: string | null, size: number) =>
    call(who, 'POST', '/api/sounds', { serverId, name: 'boop', mime: 'audio/mpeg', data: sound(size) });
  return { call, register, newServer, addSound };
};

const withHost = async (
  run: (server: Host, dataDir: string) => Promise<void>,
  uploadQuotas?: { accountBytes: number; hostBytes: number },
) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-blob-quota-'));
  const server = await createNexusServer({ dataDir, registrationMode: 'open', uploadQuotas });
  try {
    await run(server, dataDir);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
};

test('sounds, emoji and stickers count toward the account and host upload quotas', () =>
  withHost(
    async (server) => {
      const { call, register, newServer, addSound } = kit(server);
      const amy = await register('bq_amy');
      const bob = await register('bq_bob');
      const club = await newServer(amy);
      expect((await addSound(amy, club, 60)).status).toBe(200);
      // Amy has 40 of her 100 bytes left: no second sound, emoji or sticker past that.
      expect((await addSound(amy, club, 60)).status).toBe(413);
      expect(
        (await call(amy, 'POST', '/api/emoji', { name: 'wave', mime: 'image/png', data: PNG })).status,
      ).toBe(413);
      expect(
        (
          await call(amy, 'POST', `/api/servers/${club}/stickers`, {
            name: 'wave',
            mime: 'image/png',
            data: PNG,
          })
        ).status,
      ).toBe(413);
      expect((await addSound(amy, null, 40)).status).toBe(200);
      // The host has 180: Bob’s 60 fit (160 in all), his next 40 don’t, though his own 100 would.
      expect((await addSound(bob, null, 60)).status).toBe(200);
      expect((await addSound(bob, null, 40)).status).toBe(507);
      // Removing a sound gives the space back.
      const mine = (await call(bob, 'GET', '/api/sounds')).body as { id: string }[];
      expect((await call(bob, 'DELETE', `/api/sounds/${mine[0].id}`)).status).toBe(200);
      expect((await addSound(bob, null, 40)).status).toBe(200);
    },
    { accountBytes: 100, hostBytes: 180 },
  ));

test('deleting a server removes its sounds, and sounds of servers already gone are cleared at start', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-blob-quota-'));
  try {
    const first = await createNexusServer({ dataDir, registrationMode: 'open' });
    try {
      const { call, register, newServer, addSound } = kit(first);
      const amy = await register('bq_del');
      const club = await newServer(amy);
      const added = await addSound(amy, club, 64);
      expect(added.status).toBe(200);
      expect((await call(amy, 'GET', `/api/sounds/${added.body.id}`)).status).toBe(200);
      expect((await call(amy, 'DELETE', `/api/servers/${club}`, { password: amy.password })).status).toBe(
        200,
      );
      expect((await call(amy, 'GET', `/api/sounds/${added.body.id}`)).status).toBe(404);
      // One left behind by an older version.
      first.database.sqlite
        .prepare(
          "INSERT INTO sounds (id, owner_type, owner_id, created_by, name, emoji, mime, data, created_at) VALUES ('00000000000000aa', 'server', ?, NULL, 'old', '', 'audio/mpeg', ?, 0)",
        )
        .run(club, Buffer.from(sound(64), 'base64'));
    } finally {
      await first.stop();
    }
    const second = await createNexusServer({ dataDir, registrationMode: 'open' });
    try {
      expect(second.database.sqlite.prepare('SELECT COUNT(*) AS n FROM sounds').get()).toEqual({ n: 0 });
    } finally {
      await second.stop();
    }
  } finally {
    removeTestTempDirectory(dataDir);
  }
});

test('one account can own 100 servers at most', () =>
  withHost(async (server) => {
    const { call, register, newServer } = kit(server);
    const amy = await register('bq_many');
    const ids: string[] = [];
    for (let at = 0; at < 100; at++) ids.push(await newServer(amy, `Club ${at}`));
    expect((await call(amy, 'POST', '/api/servers', { name: 'One more' })).status).toBe(403);
    // Deleting one makes room again.
    expect((await call(amy, 'DELETE', `/api/servers/${ids[0]}`, { password: amy.password })).status).toBe(
      200,
    );
    await newServer(amy, 'One more');
  }));
