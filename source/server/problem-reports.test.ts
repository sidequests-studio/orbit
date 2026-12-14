import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createNexusServer } from './index';

function removeTestDirectory(path: string) {
  if (dirname(resolve(path)) !== resolve(tmpdir())) throw new Error('Unsafe test directory');
  rmSync(path, { recursive: true, force: true });
}

const dataDir = mkdtempSync(join(tmpdir(), 'nexus-reports-'));
let server: Awaited<ReturnType<typeof createNexusServer>>;
const cookies: Record<string, string> = {};
const call = async (who: string, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) => {
  const response = await server.app.inject({ method, url, payload, headers: { cookie: cookies[who] } });
  return { status: response.statusCode, response };
};
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

beforeAll(async () => {
  server = await createNexusServer({ dataDir, port: 0, owners: ['@Alice'] });
  for (const name of ['alice', 'bob']) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: name, displayName: `${name} T`, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    cookies[name] = String(response.headers['set-cookie']).split(';')[0];
  }
});

afterAll(async () => {
  await server?.stop();
  removeTestDirectory(dataDir);
});

test('0.59 bug list (#13–#15): only the owner downloads reports, one or all, as .txt; the picture is named by the id', async () => {
  const sent = await call('bob', 'POST', '/api/problem-reports', {
    text: 'The call froze when Amy shared her screen.',
    details: { 'Orbit version': '0.57.6', Connection: 'desktop app, online server' },
    log: '2026-10-24T12:00:00.000Z error TypeError: x is undefined',
    screenshot: `data:image/png;base64,${PNG}`,
  });
  expect(sent.status).toBe(200);
  expect((await call('bob', 'POST', '/api/problem-reports', { text: 'No picture', details: {}, log: '', screenshot: null })).status).toBe(200);

  const boot = async (who: string) => (await call(who, 'GET', '/api/bootstrap')).response.json();
  expect((await boot('alice')).owner).toBe(true);
  expect((await boot('bob')).owner).toBe(false);
  expect((await call('bob', 'GET', '/api/problem-reports')).status).toBe(403);

  const listed = (await call('alice', 'GET', '/api/problem-reports')).response.json().reports;
  expect(listed).toHaveLength(2);
  const withPicture = listed.find((report: any) => report.picture);
  const plain = listed.find((report: any) => !report.picture);
  expect(withPicture).toMatchObject({ from: { username: 'bob', displayName: 'bob T' }, text: 'The call froze when Amy shared her screen.' });

  for (const url of [`/api/problem-reports/${withPicture.id}/download`, `/api/problem-reports/${withPicture.id}/picture`, '/api/problem-reports/download'])
    expect((await call('bob', 'GET', url)).status).toBe(403);

  const download = await call('alice', 'GET', `/api/problem-reports/${withPicture.id}/download`);
  expect(download.status).toBe(200);
  expect(download.response.headers['content-type']).toBe('text/plain; charset=utf-8');
  expect(download.response.headers['content-disposition']).toMatch(/^attachment; filename="orbit-report-[12]-bob\.txt"$/);
  const report = download.response.body;
  expect(report).toMatch(
    /^={60}\r\nREPORT #[12] of 2 \| \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC \| bob\r\n={60}\r\n# Orbit problem report\r\n/,
  );
  expect(report).toContain('- From: bob T (@bob)');
  expect(report).toContain('The call froze when Amy shared her screen.');
  expect(report).toContain('- Connection: desktop app, online server');
  expect(report).toContain(`- Picture: ${withPicture.id}.png`);
  expect(report).toContain(`- Report id: ${withPicture.id}`);
  // The app's log stays on the server.
  expect(report).not.toContain('TypeError');

  const picture = await call('alice', 'GET', `/api/problem-reports/${withPicture.id}/picture`);
  expect(picture.response.headers['content-type']).toBe('image/png');
  expect(picture.response.headers['content-disposition']).toBe(`attachment; filename="${withPicture.id}.png"`);
  expect(picture.response.rawPayload.equals(Buffer.from(PNG, 'base64'))).toBe(true);
  expect((await call('alice', 'GET', `/api/problem-reports/${plain.id}/picture`)).status).toBe(404);
  expect((await call('alice', 'GET', `/api/problem-reports/${plain.id}/download`)).response.body).toContain('- Picture: none');

  // Download all: one .txt, oldest first, numbered, each part the same as its own download.
  const everything = await call('alice', 'GET', '/api/problem-reports/download');
  expect(everything.response.headers['content-disposition']).toBe('attachment; filename="orbit-reports.txt"');
  const text = everything.response.body;
  expect(text.indexOf('REPORT #1 of 2')).toBeGreaterThanOrEqual(0);
  expect(text.indexOf('REPORT #2 of 2')).toBeGreaterThan(text.indexOf('REPORT #1 of 2'));
  for (const one of listed)
    expect(text).toContain((await call('alice', 'GET', `/api/problem-reports/${one.id}/download`)).response.body);
  expect(text).toContain('\r\n\r\n\r\n' + '='.repeat(60));

  expect((await call('bob', 'DELETE', `/api/problem-reports/${plain.id}`)).status).toBe(403);
  expect((await call('alice', 'DELETE', `/api/problem-reports/${plain.id}`)).status).toBe(200);
  expect((await call('alice', 'GET', '/api/problem-reports')).response.json().reports).toHaveLength(1);
  expect((await call('alice', 'GET', `/api/problem-reports/${withPicture.id}/download`)).response.body).toContain('REPORT #1 of 1');
});

test('0.57.6: only real PNG pictures are kept, and a report needs words', async () => {
  const notPng = Buffer.from('<html>not a picture</html>').toString('base64');
  expect(
    (await call('bob', 'POST', '/api/problem-reports', { text: 'x', details: {}, log: '', screenshot: `data:image/png;base64,${notPng}` })).status,
  ).toBe(400);
  expect((await call('bob', 'POST', '/api/problem-reports', { text: '   ', details: {}, log: '', screenshot: null })).status).toBe(400);
  expect((await call('bob', 'POST', '/api/problem-reports', { text: 'x', details: {}, log: '', screenshot: null, extra: 1 })).status).toBe(400);
});

test('0.67.2: anyone in a group chat reads and downloads the reports; only the owner deletes', async () => {
  const ids: Record<string, string> = {};
  for (const name of ['cara', 'dan', 'eve']) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: name, displayName: `${name} T`, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    cookies[name] = String(response.headers['set-cookie']).split(';')[0];
    ids[name] = (await call(name, 'GET', '/api/bootstrap')).response.json().me.id;
  }
  // The report left over from the test above (sending a new one would hit the 5-per-10-minutes limit).
  const id = (await call('alice', 'GET', '/api/problem-reports')).response.json().reports[0].id;
  // Not in a group chat: no reports, and the app is told so.
  expect((await call('cara', 'GET', '/api/problem-reports')).status).toBe(403);
  expect((await call('cara', 'GET', '/api/bootstrap')).response.json().problemReports).toBe(false);
  // A direct chat doesn't count.
  expect((await call('cara', 'POST', '/api/conversations', { userIds: [ids.dan] })).status).toBe(200);
  expect((await call('cara', 'GET', '/api/problem-reports')).status).toBe(403);
  // A group chat does, for each of its members.
  expect((await call('cara', 'POST', '/api/conversations', { userIds: [ids.dan, ids.eve], name: 'Trio' })).status).toBe(200);
  for (const who of ['cara', 'dan']) {
    expect((await call(who, 'GET', '/api/bootstrap')).response.json()).toMatchObject({ owner: false, problemReports: true });
    const listed = (await call(who, 'GET', '/api/problem-reports')).response.json().reports;
    expect(listed.some((report: { id: string }) => report.id === id)).toBe(true);
    const download = await call(who, 'GET', `/api/problem-reports/${id}/download`);
    expect(download.status).toBe(200);
    expect(download.response.body).toContain('The call froze when Amy shared her screen.');
    expect((await call(who, 'GET', `/api/problem-reports/${id}/picture`)).status).toBe(200);
    expect((await call(who, 'GET', '/api/problem-reports/download')).status).toBe(200);
    expect((await call(who, 'DELETE', `/api/problem-reports/${id}`)).status).toBe(403);
  }
  expect((await call('bob', 'GET', '/api/problem-reports')).status).toBe(403);
  expect((await call('alice', 'DELETE', `/api/problem-reports/${id}`)).status).toBe(200);
});
