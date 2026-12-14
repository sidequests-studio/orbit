// 0.66 (Day 1, old plan #16): temporary profile pictures.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

test('a temporary picture shows, then the normal one comes back and the temporary file is let go', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-temp-avatar-'));
  const server = await createNexusServer({ dataDir });
  try {
    const registered = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'tempamy', displayName: 'tempamy', password: 'test-password-123' },
    });
    const cookie = registered.headers['set-cookie']!.toString().split(';')[0];
    const me = (payload: object) =>
      server.app.inject({ method: 'PATCH', url: '/api/me', headers: { cookie }, payload });
    const upload = async () => {
      const boundary = `nexus-${randomUUID()}`;
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/uploads',
        headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="p.png"\r\nContent-Type: image/png\r\n\r\n12345678\r\n--${boundary}--\r\n`,
        ),
      });
      expect(response.statusCode).toBe(200);
      return response.json().id as string;
    };
    const file = (id: string) =>
      server.app.inject({ method: 'GET', url: `/api/attachments/${id}`, headers: { cookie } });

    const normal = await upload();
    expect((await me({ avatarId: normal })).json().avatarUntil).toBeUndefined();

    // Rejected: a time without a picture; ending and changing at once.
    expect((await me({ avatarFor: 60_000 })).statusCode).toBe(400);
    expect((await me({ avatarId: normal, endTemporaryAvatar: true })).statusCode).toBe(400);

    const party = await upload();
    const before = Date.now();
    const temporary = (await me({ avatarId: party, avatarFor: 3_600_000 })).json();
    expect(temporary.avatarUrl).toBe(`/api/attachments/${party}`);
    expect(temporary.avatarUntil).toBeGreaterThanOrEqual(before + 3_600_000);
    expect((await file(normal)).statusCode).toBe(200); // the normal picture waits, it isn't deleted

    // A second temporary picture keeps the same normal one waiting and lets the first go.
    const second = await upload();
    expect((await me({ avatarId: second, avatarFor: 60_000 })).json().avatarUrl).toBe(
      `/api/attachments/${second}`,
    );
    expect((await file(party)).statusCode).toBe(404);

    // Ending it early brings the normal one back.
    expect((await me({ endTemporaryAvatar: true })).statusCode).toBe(200);
    const profile = (await me({})).json();
    expect(profile.avatarUrl).toBe(`/api/attachments/${normal}`);
    expect(profile.avatarUntil).toBeUndefined();
    expect((await file(second)).statusCode).toBe(404);

    // Running out: the timer puts the normal picture back by itself.
    const third = await upload();
    await me({ avatarId: third, avatarFor: 60_000 });
    server.database.sqlite.prepare('UPDATE users SET avatar_return_at=?').run(Date.now() - 1);
    await me({ activityText: 'x', activityExpiresAt: Date.now() + 60_000 }); // re-arms the shared timer
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await me({})).json().avatarUrl).toBe(`/api/attachments/${normal}`);
    expect((await file(third)).statusCode).toBe(404);

    // A normal change while a temporary one shows lets the waiting picture go.
    const fourth = await upload();
    await me({ avatarId: fourth, avatarFor: 60_000 });
    const fresh = await upload();
    const changed = (await me({ avatarId: fresh })).json();
    expect(changed.avatarUntil).toBeUndefined();
    expect((await file(normal)).statusCode).toBe(404);
    expect((await file(fourth)).statusCode).toBe(404);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('server templates: publish a server, preview it, start a new one from it; ready-made ones too', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-templates-'));
  const server = await createNexusServer({ dataDir });
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      return response.headers['set-cookie']!.toString().split(';')[0];
    };
    const owner = await register('tplowner');
    const other = await register('tplother');
    const call = (cookie: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
      server.app.inject({ method, url, headers: { cookie }, payload });

    const made = (await call(owner, 'POST', '/api/servers', { name: 'Original' })).json();
    await call(owner, 'POST', `/api/servers/${made.id}/channels`, {
      name: 'Lobby',
      type: 'voice',
      category: 'VOICE',
    });
    const art = (
      await call(owner, 'POST', `/api/servers/${made.id}/channels`, {
        name: 'art',
        type: 'text',
        category: 'FUN',
      })
    ).json();
    await call(owner, 'POST', `/api/servers/${made.id}/roles`, { name: 'Mods' });
    const colors = {
      accent: '#112233',
      background: '#000000',
      panel: '#111111',
      surface: '#222222',
      text: '#FFFFFF',
    };
    expect(
      (
        await call(owner, 'PUT', `/api/servers/${made.id}/theme`, {
          theme: {
            base: 'midnight',
            colors,
            dim: 30,
            imageId: null,
            sections: { FUN: '#FF0000' },
            fonts: { [art.id]: 'hand' },
          },
        })
      ).statusCode,
    ).toBe(200);

    // Only the owner publishes.
    expect((await call(other, 'PUT', `/api/servers/${made.id}/template`, { name: 'Nope' })).statusCode).toBe(
      403,
    );
    const published = (
      await call(owner, 'PUT', `/api/servers/${made.id}/template`, { name: 'My layout', description: 'Ours' })
    ).json();
    expect(published.serverId).toBe(made.id);
    expect(published.channels.map((c: { name: string }) => c.name)).toEqual(['general', 'Lobby', 'art']);
    expect(published.roles).toEqual([{ name: 'Mods', tempRooms: false }]);
    expect(published.theme.fonts).toEqual({ '2': 'hand' });
    // Publishing again updates the same template.
    const again = (
      await call(owner, 'PUT', `/api/servers/${made.id}/template`, { name: 'My layout 2' })
    ).json();
    expect(again.id).toBe(published.id);

    // Everyone sees it (without its server), next to the ready-made ones.
    const seen = (await call(other, 'GET', '/api/server-templates')).json();
    const mine = seen.find((t: { id: string }) => t.id === published.id);
    expect(mine.name).toBe('My layout 2');
    expect(mine.serverId).toBeUndefined();
    expect(seen.filter((t: { builtIn: boolean }) => t.builtIn).length).toBe(3);

    // Start a new server from it: channels, sections, roles and theme (fonts on the new channels).
    const copy = (
      await call(other, 'POST', '/api/servers', { name: 'Copy', templateId: published.id })
    ).json();
    const boot = (await call(other, 'GET', '/api/bootstrap')).json();
    const copied = boot.servers.find((s: { id: string }) => s.id === copy.id);
    const names = copied.channels.map((c: { name: string; category: string }) => `${c.category}/${c.name}`);
    expect(names).toEqual(expect.arrayContaining(['GENERAL/general', 'VOICE/Lobby', 'FUN/art']));
    expect(copied.roles.map((r: { name: string }) => r.name)).toEqual(['Mods']);
    const newArt = copied.channels.find((c: { name: string }) => c.name === 'art');
    expect(copied.theme.fonts).toEqual({ [newArt.id]: 'hand' });
    expect(copied.theme.sections).toEqual({ FUN: '#FF0000' });
    expect(copy.channelId).toBe(copied.channels.find((c: { name: string }) => c.name === 'general').id);

    // A ready-made one whose first channel is text; an unknown template fails.
    const study = (
      await call(other, 'POST', '/api/servers', { name: 'Class', templateId: 'ready-study' })
    ).json();
    expect(study.channelId).toBeTruthy();
    expect((await call(other, 'POST', '/api/servers', { name: 'Xy', templateId: 'nope' })).statusCode).toBe(
      404,
    );

    // Only its publisher removes it.
    expect((await call(other, 'DELETE', `/api/server-templates/${published.id}`)).statusCode).toBe(403);
    expect((await call(owner, 'DELETE', `/api/server-templates/${published.id}`)).statusCode).toBe(200);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
