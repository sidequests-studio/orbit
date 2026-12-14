// 0.76 (Day 2 item 10): a server's word and link filter — the check members' apps run, and where it's kept.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { cleanFilter, filterRefusal } from '../shared/messageFilter';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

const words = (...list: string[]) => ({ words: list, blockLinks: false, allowedSites: [] });

test('blocked words match whole words in any case, phrases across spaces, and * endings', () => {
  const filter = words('spam*', 'bad word', 'café');
  expect(filterRefusal('SPAMMER here', filter)).toContain('“SPAMMER”');
  expect(filterRefusal('a Bad   Word', filter)).toContain('Bad   Word');
  expect(filterRefusal('the CAFÉ', filter)).not.toBeNull();
  expect(filterRefusal('antispam, badwords and cafés', filter)).toBeNull();
  expect(filterRefusal('anything', undefined)).toBeNull();
  // Characters that mean something in a pattern are plain text.
  expect(filterRefusal('a+b', words('a+b'))).not.toBeNull();
  expect(filterRefusal('aab', words('a+b'))).toBeNull();
  // An edge that isn't a letter needs no word boundary.
  expect(filterRefusal('a$$$', words('$$$'))).not.toBeNull();
  expect(filterRefusal('c++x', words('c++'))).not.toBeNull();
});

test('with links blocked, only allowed sites, their subdomains and this Orbit get through', () => {
  const filter = { words: [], blockLinks: true, allowedSites: ['youtube.com'] };
  expect(filterRefusal('see https://evil.example/x', filter)).toBe(
    'This server only allows links to youtube.com.',
  );
  expect(filterRefusal('go to www.evil.example', filter)).not.toBeNull();
  expect(filterRefusal('https://youtube.com.evil.example', filter)).not.toBeNull();
  expect(filterRefusal('https://youtube.com@evil.example', filter)).not.toBeNull();
  expect(filterRefusal('https://WWW.YouTube.com/watch?v=1 and https://m.youtube.com.', filter)).toBeNull();
  expect(filterRefusal('https://orbit.example/invite/abc', filter, 'https://orbit.example')).toBeNull();
  expect(filterRefusal('no links, just example.com and a:b', filter)).toBeNull();
  // Markdown around an allowed link is fine.
  expect(filterRefusal('**https://youtube.com** and ~~www.youtube.com~~', filter)).toBeNull();
  expect(filterRefusal('**https://evil.example**', filter)).not.toBeNull();
  expect(filterRefusal('ftp://x.example', { ...filter, allowedSites: [] })).toBe(
    "This server doesn't allow links.",
  );
});

test('saved filters are tidied: lowercase, no repeats or empties, sites as hostnames', () => {
  expect(
    cleanFilter({
      words: ['Spam*', ' spam* ', '  bad   word ', '', '*'],
      blockLinks: true,
      allowedSites: [
        'https://www.YouTube.com/watch',
        'youtube.com',
        'not a site',
        'docs.example.org:443',
        '*.github.com',
      ],
    }),
  ).toEqual({
    words: ['spam*', 'bad word'],
    blockLinks: true,
    allowedSites: ['youtube.com', 'docs.example.org', 'github.com'],
  });
});

test('owners and admins set the filter; members get it with the server to check their messages', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-filter-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { host: 'localhost' },
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const call = async (
      who: { cookie: string },
      method: 'GET' | 'PUT' | 'POST',
      url: string,
      payload?: object,
    ) => {
      const response = await server.app.inject({
        method,
        url,
        headers: { host: 'localhost', cookie: who.cookie },
        payload,
      });
      return { status: response.statusCode, body: response.json() };
    };
    const [owner, amy] = await Promise.all(['wf_owner', 'wf_amy'].map(register));
    const created = (await call(owner, 'POST', '/api/servers', { name: 'Club' })).body as { id: string };
    const code = (await call(owner, 'POST', `/api/servers/${created.id}/invites`, {})).body.code;
    expect((await call(amy, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
    const filterOf = async (who: { cookie: string }) =>
      (await call(who, 'GET', '/api/bootstrap')).body.servers.find((s: { id: string }) => s.id === created.id)
        .filter;
    const put = (who: { cookie: string }, filter: object) =>
      call(who, 'PUT', `/api/servers/${created.id}/filter`, filter);

    expect(await filterOf(amy)).toBeUndefined();
    const set = { words: ['Spam*'], blockLinks: true, allowedSites: ['https://www.youtube.com/'] };
    expect((await put(amy, set)).status).toBe(403);
    const saved = await put(owner, set);
    expect(saved).toEqual({
      status: 200,
      body: { words: ['spam*'], blockLinks: true, allowedSites: ['youtube.com'] },
    });
    expect(await filterOf(amy)).toEqual(saved.body);
    const log = (await call(owner, 'GET', `/api/servers/${created.id}/audit`)).body;
    expect(JSON.stringify(log)).toContain('filter.updated');

    // Turned off, it's gone from the server again; overlong words are refused.
    await put(owner, { words: [], blockLinks: false, allowedSites: [] });
    expect(await filterOf(amy)).toBeUndefined();
    expect((await put(owner, { words: ['x'.repeat(61)], blockLinks: false, allowedSites: [] })).status).toBe(
      400,
    );
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
