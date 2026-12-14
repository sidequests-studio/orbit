import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createNexusServer } from './index';

// 0.67.4: the server owner and publishers delete problem reports, one at a time or all at once.
function removeTestDirectory(path: string) {
  if (dirname(resolve(path)) !== resolve(tmpdir())) throw new Error('Unsafe test directory');
  rmSync(path, { recursive: true, force: true });
}

const dataDir = mkdtempSync(join(tmpdir(), 'nexus-reports0674-'));
let server: Awaited<ReturnType<typeof createNexusServer>>;
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};
const call = async (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
  const response = await server.app.inject({ method, url, payload, headers: { cookie: cookies[who] } });
  return { status: response.statusCode, body: response.json() as any };
};
const reports = async (who: string) => (await call(who, 'GET', '/api/problem-reports')).body.reports as { id: string }[];

beforeAll(async () => {
  server = await createNexusServer({ dataDir, port: 0, owners: ['@owner'] });
  for (const name of ['owner', 'pub', 'reader', 'other']) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: name, displayName: name, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    cookies[name] = String(response.headers['set-cookie']).split(';')[0];
    ids[name] = response.json().user.id;
  }
});

afterAll(async () => {
  await server?.stop();
  removeTestDirectory(dataDir);
});

test('the owner and publishers delete one report or all of them; other readers cannot', async () => {
  for (const text of ['first', 'second', 'third'])
    expect((await call('other', 'POST', '/api/problem-reports', { text, details: {}, log: '', screenshot: null })).status).toBe(200);
  // A reader (in a group chat) who isn't a publisher can't delete.
  expect((await call('reader', 'POST', '/api/conversations', { userIds: [ids.other, ids.owner], name: 'Trio' })).status).toBe(200);
  const [one] = await reports('reader');
  expect((await call('reader', 'DELETE', `/api/problem-reports/${one.id}`)).status).toBe(403);
  expect((await call('reader', 'DELETE', '/api/problem-reports')).status).toBe(403);

  // A publisher sees the reports (no group chat needed) and deletes them.
  expect((await call('pub', 'GET', '/api/problem-reports')).status).toBe(403);
  expect((await call('owner', 'PUT', `/api/owner/accounts/${ids.pub}/publisher`, { publisher: true })).status).toBe(200);
  expect((await call('pub', 'GET', '/api/bootstrap')).body).toMatchObject({ publisher: true, problemReports: true });
  expect(await reports('pub')).toHaveLength(3);
  expect((await call('pub', 'DELETE', `/api/problem-reports/${one.id}`)).status).toBe(200);
  expect(await reports('owner')).toHaveLength(2);
  expect(await call('pub', 'DELETE', '/api/problem-reports')).toEqual({ status: 200, body: { deleted: 2 } });
  expect(await reports('owner')).toHaveLength(0);
  // The owner can too (nothing left to delete).
  expect(await call('owner', 'DELETE', '/api/problem-reports')).toEqual({ status: 200, body: { deleted: 0 } });
});
