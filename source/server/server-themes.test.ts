import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createNexusServer } from './index';

function removeTestDirectory(path: string) {
  if (dirname(resolve(path)) !== resolve(tmpdir())) throw new Error('Unsafe test directory');
  rmSync(path, { recursive: true, force: true });
}

const dataDir = mkdtempSync(join(tmpdir(), 'nexus-server-themes-'));
let server: Awaited<ReturnType<typeof createNexusServer>>;
const cookies: Record<string, string> = {};
const call = async (who: string, method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => {
  const response = await server.app.inject({ method, url, payload, headers: { cookie: cookies[who] } });
  return {
    status: response.statusCode,
    body: response.headers['content-type']?.includes('json') ? (response.json() as any) : null,
  };
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const theme = {
  base: 'midnight',
  colors: { accent: '#ff8800', background: '#100808', panel: '#1a1010', surface: '#2a1818', text: '#fff0e8' },
  dim: 30,
  imageId: null as string | null,
  sections: { GENERAL: '#33aaff' },
  fonts: {} as Record<string, string>,
};

beforeAll(async () => {
  server = await createNexusServer({ dataDir, port: 0 });
  for (const name of ['owner', 'member', 'outsider']) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: name, displayName: name, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    cookies[name] = String(response.headers['set-cookie']).split(';')[0];
  }
});

afterAll(async () => {
  await server?.stop();
  removeTestDirectory(dataDir);
});

test('0.57: admins theme a server; members get it and its picture; others cannot change or see it', async () => {
  const made = await call('owner', 'POST', '/api/servers', { name: 'Themed' });
  expect(made.status).toBe(200);
  const serverId = made.body.id ?? made.body.server?.id;
  const invite = await call('owner', 'POST', `/api/servers/${serverId}/invites`, {});
  expect((await call('member', 'POST', `/api/invites/${invite.body.code}/join`, {})).status).toBe(200);
  const channelId = (await call('owner', 'GET', '/api/bootstrap')).body.servers[0].channels[0].id;

  // The owner uploads a picture and saves the theme with it.
  const boundary = 'orbit-test-boundary';
  const upload = await server.app.inject({
    method: 'POST',
    url: '/api/uploads',
    headers: { cookie: cookies.owner, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="bg.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      PNG,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(upload.statusCode).toBe(200);
  const imageId = upload.json().id;
  const saved = { ...theme, imageId, fonts: { [channelId]: 'serif' } };
  expect((await call('owner', 'PUT', `/api/servers/${serverId}/theme`, { theme: saved })).status).toBe(200);

  const memberView = (await call('member', 'GET', '/api/bootstrap')).body.servers.find(
    (s: any) => s.id === serverId,
  );
  expect(memberView.theme).toEqual({
    base: 'midnight',
    colors: {
      accent: '#FF8800',
      background: '#100808',
      panel: '#1A1010',
      surface: '#2A1818',
      text: '#FFF0E8',
    },
    dim: 30,
    imageUrl: `/api/attachments/${imageId}`,
    sections: { GENERAL: '#33AAFF' },
    fonts: { [channelId]: 'serif' },
  });
  expect((await call('member', 'GET', `/api/attachments/${imageId}`)).status).toBe(200);
  expect((await call('outsider', 'GET', `/api/attachments/${imageId}`)).status).toBe(403);

  // Members can't change it; nonsense colours are refused.
  expect((await call('member', 'PUT', `/api/servers/${serverId}/theme`, { theme: null })).status).toBe(403);
  expect(
    (
      await call('owner', 'PUT', `/api/servers/${serverId}/theme`, {
        theme: { ...saved, colors: { ...saved.colors, text: 'red' } },
      })
    ).status,
  ).toBe(400);

  // Removing it: gone for members, and the picture is no longer theirs to load.
  expect((await call('owner', 'PUT', `/api/servers/${serverId}/theme`, { theme: null })).status).toBe(200);
  expect(
    (await call('member', 'GET', '/api/bootstrap')).body.servers.find((s: any) => s.id === serverId).theme,
  ).toBeNull();
  // 403, or 404 once the unused picture is cleaned up — either way members can't load it any more.
  expect([403, 404]).toContain((await call('member', 'GET', `/api/attachments/${imageId}`)).status);
});
