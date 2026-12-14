import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';

async function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-server-storage-'));
  const host = await createNexusServer({ dataDir });
  const register = async (username: string) => {
    const response = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        username,
        displayName: username,
        password: 'server-storage-password',
      },
    });
    expect(response.statusCode).toBe(200);
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  const request = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    cookie: string,
    payload?: object,
  ) => host.app.inject({ method, url, headers: { cookie }, payload });
  return {
    host,
    dataDir,
    register,
    request,
    close: async () => {
      await host.stop();
      removeTestTempDirectory(dataDir);
    },
  };
}

test('a failed default-channel insert leaves no partial server or owner membership', async () => {
  const f = await fixture();
  try {
    const owner = await f.register('server_atomic_owner');
    f.host.database.sqlite.exec(
      `CREATE TRIGGER fail_default_channel BEFORE INSERT ON channels BEGIN SELECT RAISE(ABORT,'simulated channel failure'); END;`,
    );
    expect(
      (await f.request('POST', '/api/servers', owner.cookie, { name: 'Atomic server' })).statusCode,
    ).toBe(500);
    for (const table of ['servers', 'server_members', 'channels'])
      expect(f.host.database.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    f.host.database.sqlite.exec('DROP TRIGGER fail_default_channel');
    expect(
      (await f.request('POST', '/api/servers', owner.cookie, { name: 'Atomic server' })).statusCode,
    ).toBe(200);
    for (const table of ['servers', 'server_members', 'channels'])
      expect(f.host.database.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 1 });
  } finally {
    await f.close();
  }
});

test('a shutdown-hook error still closes storage and preserves the reported error', async () => {
  const f = await fixture();
  try {
    f.host.app.addHook('onClose', async () => {
      throw new Error('simulated shutdown-hook failure');
    });
    await expect(f.host.stop()).rejects.toThrow('simulated shutdown-hook failure');
    expect(f.host.database.sqlite.isOpen).toBe(false);
  } finally {
    if (f.host.database.sqlite.isOpen) await f.host.stop().catch(() => undefined);
    removeTestTempDirectory(f.dataDir);
  }
});

test('invite usage and membership roll back together and the last available use has one winner', async () => {
  const f = await fixture();
  try {
    const owner = await f.register('invite_atomic_owner');
    const peer = await f.register('invite_atomic_peer');
    const late = await f.register('invite_atomic_late');
    const created = await f.request('POST', '/api/servers', owner.cookie, { name: 'Invite atomicity' });
    expect(created.statusCode).toBe(200);
    const id = created.json().id as string;
    const invite = await f.request('POST', `/api/servers/${id}/invites`, owner.cookie, {});
    expect(invite.statusCode).toBe(200);
    const code = invite.json().code as string;
    f.host.database.sqlite.prepare('UPDATE server_invites SET max_uses=1 WHERE code=?').run(code);
    f.host.database.sqlite.exec(
      `CREATE TRIGGER fail_invite_usage BEFORE UPDATE OF uses ON server_invites BEGIN SELECT RAISE(ABORT,'simulated usage failure'); END;`,
    );
    expect((await f.request('POST', `/api/invites/${code}/join`, peer.cookie, {})).statusCode).toBe(500);
    expect(f.host.database.sqlite.prepare('SELECT uses FROM server_invites WHERE code=?').get(code)).toEqual({
      uses: 0,
    });
    expect(
      f.host.database.sqlite
        .prepare('SELECT 1 FROM server_members WHERE server_id=? AND user_id=?')
        .get(id, peer.id),
    ).toBeUndefined();
    f.host.database.sqlite.exec('DROP TRIGGER fail_invite_usage');
    const results = await Promise.all(
      [peer, late].map((actor) => f.request('POST', `/api/invites/${code}/join`, actor.cookie, {})),
    );
    expect(results.map((response) => response.statusCode).sort()).toEqual([200, 404]);
    expect(f.host.database.sqlite.prepare('SELECT uses FROM server_invites WHERE code=?').get(code)).toEqual({
      uses: 1,
    });
    expect(
      f.host.database.sqlite.prepare('SELECT COUNT(*) AS n FROM server_members WHERE server_id=?').get(id),
    ).toEqual({ n: 2 });
  } finally {
    await f.close();
  }
});

test('a failed ban restores membership, roles, and member permissions before a successful retry', async () => {
  const f = await fixture();
  try {
    const owner = await f.register('ban_atomic_owner');
    const peer = await f.register('ban_atomic_peer');
    const created = await f.request('POST', '/api/servers', owner.cookie, { name: 'Ban atomicity' });
    expect(created.statusCode).toBe(200);
    const id = created.json().id as string;
    const invite = await f.request('POST', `/api/servers/${id}/invites`, owner.cookie, {});
    expect(invite.statusCode).toBe(200);
    const code = invite.json().code as string;
    expect((await f.request('POST', `/api/invites/${code}/join`, peer.cookie, {})).statusCode).toBe(200);
    const channel = await f.request('POST', `/api/servers/${id}/channels`, owner.cookie, {
      name: 'private',
      type: 'text',
      private: true,
    });
    expect(channel.statusCode).toBe(200);
    const channelId = channel.json().id as string;
    const role = await f.request('POST', `/api/servers/${id}/roles`, owner.cookie, { name: 'Trusted' });
    expect(role.statusCode).toBe(200);
    const roleId = role.json().id as string;
    expect(
      (await f.request('PUT', `/api/servers/${id}/roles/${roleId}/members/${peer.id}`, owner.cookie, {}))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await f.request('PUT', `/api/channels/${channelId}/permissions`, owner.cookie, {
          subjectType: 'member',
          subjectId: peer.id,
          view: 'allow',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await f.request('PUT', `/api/servers/${id}/category-permissions?category=GENERAL`, owner.cookie, {
          subjectType: 'member',
          subjectId: peer.id,
          send: 'allow',
        })
      ).statusCode,
    ).toBe(200);
    expect((await f.request('GET', `/api/messages/channel/${channelId}`, peer.cookie)).statusCode).toBe(200);
    f.host.database.sqlite.exec(
      `CREATE TRIGGER fail_member_removal BEFORE DELETE ON server_members BEGIN SELECT RAISE(ABORT,'simulated removal failure'); END;`,
    );
    expect(
      (await f.request('PUT', `/api/servers/${id}/bans/${peer.id}`, owner.cookie, { reason: 'Testing' }))
        .statusCode,
    ).toBe(500);
    expect(f.host.database.sqlite.prepare('SELECT COUNT(*) AS n FROM server_bans').get()).toEqual({ n: 0 });
    expect(
      f.host.database.sqlite
        .prepare('SELECT role FROM server_members WHERE server_id=? AND user_id=?')
        .get(id, peer.id),
    ).toEqual({ role: 'member' });
    expect(
      f.host.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM server_role_members WHERE role_id=? AND user_id=?')
        .get(roleId, peer.id),
    ).toEqual({ n: 1 });
    for (const table of ['channel_overrides', 'category_overrides'])
      expect(
        f.host.database.sqlite
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE subject_type='member' AND subject_id=?`)
          .get(peer.id),
      ).toEqual({ n: 1 });
    expect((await f.request('GET', `/api/messages/channel/${channelId}`, peer.cookie)).statusCode).toBe(200);
    f.host.database.sqlite.exec('DROP TRIGGER fail_member_removal');
    expect(
      (await f.request('PUT', `/api/servers/${id}/bans/${peer.id}`, owner.cookie, { reason: 'Testing' }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await f.request('PUT', `/api/servers/${id}/bans/${peer.id}`, owner.cookie, {
          reason: 'Ignored duplicate',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      f.host.database.sqlite
        .prepare('SELECT reason FROM server_bans WHERE server_id=? AND user_id=?')
        .get(id, peer.id),
    ).toEqual({ reason: 'Testing' });
    expect(
      f.host.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM server_role_members WHERE role_id=? AND user_id=?')
        .get(roleId, peer.id),
    ).toEqual({ n: 0 });
    for (const table of ['channel_overrides', 'category_overrides'])
      expect(
        f.host.database.sqlite
          .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE subject_type='member' AND subject_id=?`)
          .get(peer.id),
      ).toEqual({ n: 0 });
    expect((await f.request('GET', `/api/messages/channel/${channelId}`, peer.cookie)).statusCode).toBe(403);
    expect((await f.request('POST', `/api/invites/${code}/join`, peer.cookie, {})).statusCode).toBe(403);
  } finally {
    await f.close();
  }
});
