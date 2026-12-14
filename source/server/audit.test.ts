import { test, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import type { AuditEvent, ScopePanelPage } from '../shared/types';

test('audit records follow committed mutations, isolate concurrent actors, hide secrets, and enforce scoped pagination', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-audit-'));
  const host = await createNexusServer({ dataDir: directory });
  const request = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    cookie: string,
    payload?: object,
  ) => host.app.inject({ method, url, payload, headers: { cookie } });
  const register = async (username: string) => {
    const response = await request('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'audit-test-password',
    });
    expect(response.statusCode).toBe(200);
    return {
      id: response.json().user.id as string,
      cookie: String(response.headers['set-cookie']).split(';')[0],
    };
  };
  try {
    const [owner, other, member] = await Promise.all(
      ['auditowner', 'auditother', 'auditmember'].map(register),
    );
    const created = await Promise.all(
      [owner, other].map((actor, index) =>
        request('POST', '/api/servers', actor.cookie, { name: `Audit ${index}` }),
      ),
    );
    const [serverId, otherId] = created.map((response) => response.json().id as string);
    const audit = async (id = serverId, cookie = owner.cookie, cursor?: string) => {
      const response = await request(
        'GET',
        `/api/servers/${id}/audit${cursor ? `?before=${cursor}` : ''}`,
        cookie,
      );
      expect(response.statusCode).toBe(200);
      return response.json() as ScopePanelPage<AuditEvent>;
    };
    for (const [index, actor] of [owner, other].entries()) {
      const page = await audit(index ? otherId : serverId, actor.cookie);
      expect(page.items).toHaveLength(3);
      expect(page.items.every((item) => item.actorId === actor.id)).toBe(true);
      expect(new Set(page.items.map((item) => item.requestId)).size).toBe(1);
    }
    expect((await request('GET', `/api/servers/${serverId}/audit`, '')).statusCode).toBe(401);
    expect((await request('GET', `/api/servers/${serverId}/audit`, other.cookie)).statusCode).toBe(403);
    const invite = await request('POST', `/api/servers/${serverId}/invites`, owner.cookie, {});
    const code = invite.json().code as string;
    expect((await request('POST', `/api/invites/${code}/join`, member.cookie, {})).statusCode).toBe(200);
    expect((await request('GET', `/api/servers/${serverId}/audit`, member.cookie)).statusCode).toBe(403);
    const joined = (await audit()).items.find(
      (item) => item.action === 'member.joined' && item.targetId === member.id,
    )!;
    expect(joined.actorId).toBe(member.id);
    expect(JSON.stringify((await audit()).items)).not.toContain(code);
    const role = await request('POST', `/api/servers/${serverId}/roles`, owner.cookie, { name: 'Trusted' });
    expect(
      (
        await request(
          'PUT',
          `/api/servers/${serverId}/roles/${role.json().id}/members/${member.id}`,
          owner.cookie,
          {},
        )
      ).statusCode,
    ).toBe(200);
    const channelId = created[0].json().channelId as string;
    expect(
      (
        await request('PUT', `/api/channels/${channelId}/permissions`, owner.cookie, {
          subjectType: 'member',
          subjectId: member.id,
          send: 'deny',
        })
      ).statusCode,
    ).toBe(200);
    const before = host.database.sqlite.prepare('SELECT COUNT(*) AS n FROM audit_events').get();
    host.database.sqlite.exec(
      "CREATE TRIGGER audit_test_failure BEFORE DELETE ON server_members BEGIN SELECT RAISE(ABORT,'test rollback'); END",
    );
    expect(
      (await request('PUT', `/api/servers/${serverId}/bans/${member.id}`, owner.cookie, { reason: 'Test' }))
        .statusCode,
    ).toBe(500);
    expect(host.database.sqlite.prepare('SELECT COUNT(*) AS n FROM audit_events').get()).toEqual(before);
    host.database.sqlite.exec('DROP TRIGGER audit_test_failure');
    expect(
      (await request('PUT', `/api/servers/${serverId}/bans/${member.id}`, owner.cookie, { reason: 'Test' }))
        .statusCode,
    ).toBe(200);
    const events = (await audit()).items;
    expect(events.some((item) => item.action === 'channel_permission.added' && item.after?.send === 0)).toBe(
      true,
    );
    expect(events.some((item) => item.action === 'role_assignment.added')).toBe(true);
    expect(events.find((item) => item.action === 'ban.added')?.after?.reason).toBe('Test');
    for (let index = 0; index < 53; index++)
      expect(
        (await request('PATCH', `/api/servers/${serverId}`, owner.cookie, { name: `Rename ${index}` }))
          .statusCode,
      ).toBe(200);
    const first = await audit();
    expect(first.items).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    const second = await audit(serverId, owner.cookie, first.nextCursor!);
    expect(second.items.every((item) => Number(item.id) < Number(first.nextCursor))).toBe(true);
    expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(
      first.items.length + second.items.length,
    );
    expect(first.items[0].before?.name).toBe('Rename 51');
    expect(first.items[0].after?.name).toBe('Rename 52');
    const foreign = (await audit(otherId, other.cookie)).items[0].id;
    expect(
      (await request('GET', `/api/servers/${serverId}/audit?before=${foreign}`, owner.cookie)).statusCode,
    ).toBe(400);
    expect(
      (await request('GET', `/api/servers/${serverId}/audit?before=999999`, owner.cookie)).statusCode,
    ).toBe(400);
    expect((await request('GET', `/api/servers/${serverId}/audit?before=1.5`, owner.cookie)).statusCode).toBe(
      400,
    );
  } finally {
    await host.stop();
    removeTestTempDirectory(directory);
  }
});
