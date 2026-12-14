// 0.81.1 (security): direction overrides and isolates (U+202A–U+202E, U+2066–U+2069) in a file or a name flipped the
// text after them: 'Invoice<U+202E>fdp.exe' showed as 'Invoiceexe.pdf', 'Mod<U+202E> nimda' as 'Modadmin '. They're dropped where
// names come in; right-to-left letters (Arabic, Hebrew) are kept as they are.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

const RLO = '\u202e';
const RLI = '\u2067';
const PDI = '\u2069';

test('0.81.1 (security): uploads and names lose direction overrides; Arabic and Hebrew stay', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nexus-bidi-names-'));
  const host = await createNexusServer({ dataDir: folder, port: 0 });
  try {
    const address = await host.start();
    const send = (
      method: 'POST' | 'PATCH' | 'PUT',
      url: string,
      cookie: string | undefined,
      payload: object,
    ) => host.app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
    const register = async (username: string, displayName: string) => {
      const reply = await send('POST', '/api/auth/register', undefined, {
        username,
        displayName,
        password: 'bidi-names-password',
      });
      expect(reply.statusCode).toBe(200);
      const cookie = String(reply.headers['set-cookie']).split(';')[0];
      return {
        id: reply.json().user.id as string,
        displayName: reply.json().user.displayName as string,
        cookie,
      };
    };
    const mod = await register('bidimod', `Mod${RLO} nimda`);
    expect(mod.displayName).toBe('Mod nimda');
    const bo = await register('bidibo', 'Bo');

    // A plain upload's name is cleaned as an encrypted chat's file name is.
    const form = new FormData();
    form.append('file', new Blob(['MZ'], { type: 'application/octet-stream' }), `Invoice_2026${RLO}fdp.exe`);
    const uploaded = await fetch(address + '/api/uploads', {
      method: 'POST',
      headers: { cookie: mod.cookie, Connection: 'close' },
      body: form,
    });
    expect(uploaded.status).toBe(200);
    expect(((await uploaded.json()) as { name: string }).name).toBe('Invoice_2026fdp.exe');

    // Display names: overrides and isolates go, right-to-left words stay; nothing left but them is still too short.
    const renamed = await send('PATCH', '/api/me', mod.cookie, {
      displayName: `${RLI}שלום עליכם${PDI} مرحبا`,
    });
    expect(renamed.statusCode).toBe(200);
    expect(JSON.stringify(renamed.json())).toContain('"שלום עליכם مرحبا"');
    expect((await send('PATCH', '/api/me', mod.cookie, { displayName: `${RLO}${PDI}` })).statusCode).toBe(
      400,
    );

    // Server, group chat and nickname names.
    const server = await send('POST', '/api/servers', mod.cookie, { name: `Team${RLO} pleh` });
    expect(server.statusCode).toBe(200);
    const serverId = server.json().id as string;
    const nameOf = (table: 'servers' | 'conversations', id: string) =>
      (host.database.sqlite.prepare(`SELECT name FROM ${table} WHERE id=?`).get(id) as { name: string }).name;
    expect(nameOf('servers', serverId)).toBe('Team pleh');
    const changed = await send('PATCH', `/api/servers/${serverId}`, mod.cookie, { name: `Crew${RLO} ffats` });
    expect(changed.statusCode).toBe(200);
    expect(nameOf('servers', serverId)).toBe('Crew ffats');
    const cy = await register('bidicy', 'Cy');
    for (const friend of [bo, cy]) {
      const username = friend === bo ? 'bidibo' : 'bidicy';
      expect((await send('POST', '/api/friends/requests', mod.cookie, { username })).statusCode).toBe(200);
      expect((await send('POST', `/api/friends/${mod.id}/accept`, friend.cookie, {})).statusCode).toBe(200);
    }
    const group = await send('POST', '/api/conversations', mod.cookie, {
      userIds: [bo.id, cy.id],
      name: `Plans${RLO}2026`,
    });
    expect(group.statusCode).toBe(200);
    const groupId = group.json().id as string;
    expect(nameOf('conversations', groupId)).toBe('Plans2026');
    const renamedGroup = await send('PATCH', `/api/conversations/${groupId}`, mod.cookie, {
      name: `Trip${RLI}2027`,
    });
    expect(renamedGroup.statusCode).toBe(200);
    expect(nameOf('conversations', groupId)).toBe('Trip2027');
    const nickname = await send('PUT', `/api/nicknames/server/${serverId}/${mod.id}`, mod.cookie, {
      nickname: `Boss${RLO} nimda`,
    });
    expect(nickname.statusCode).toBe(200);
    expect(nickname.json().nickname).toBe('Boss nimda');
  } finally {
    await host.stop();
    removeTestTempDirectory(folder);
  }
});
