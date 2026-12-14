import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';

test('a failure linking an upload rolls back the message, mentions, receipts, and claims before a nonce retry', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-message-atomicity-'));
  const host = await createNexusServer({ dataDir });
  const request = (method: 'GET' | 'POST', url: string, cookie?: string, payload?: object) =>
    host.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
  const register = async (username: string) => {
    const response = await request('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'atomic-testing-password',
    });
    expect(response.statusCode).toBe(200);
    return {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
    };
  };
  try {
    const owner = await register('atomic_owner');
    const recipient = await register('atomic_recipient');
    const conversation = await request('POST', '/api/conversations', owner.cookie, {
      userIds: [recipient.id],
    });
    expect(conversation.statusCode).toBe(200);
    const scope = `/api/messages/conversation/${conversation.json().id}`;
    const source = randomUUID();
    const filePath = join(dataDir, 'uploads', source);
    writeFileSync(filePath, 'atomic file');
    host.database.sqlite
      .prepare(
        'INSERT INTO attachments (id,owner_id,file_name,mime,size,relative_path,created_at) VALUES (?,?,?,?,?,?,?)',
      )
      .run(source, owner.id, 'atomic.txt', 'text/plain', 11, source, Date.now());
    host.database.sqlite.exec(`CREATE TRIGGER fail_attachment_claim BEFORE UPDATE OF message_id ON attachments
      WHEN NEW.message_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'simulated attachment claim failure'); END;`);
    const payload = {
      body: '@atomic_recipient',
      clientNonce: randomUUID(),
      attachmentIds: [source],
      mentionRefs: [{ kind: 'user', id: recipient.id, start: 0, end: '@atomic_recipient'.length }],
    };
    const failed = await request('POST', scope, owner.cookie, payload);
    expect(failed.statusCode).toBe(500);
    for (const table of ['messages', 'message_mentions', 'mention_alerts', 'message_receipts'])
      expect(host.database.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    expect(host.database.sqlite.prepare('SELECT message_id FROM attachments WHERE id=?').get(source)).toEqual(
      { message_id: null },
    );
    expect(existsSync(filePath)).toBe(true);
    host.database.sqlite.exec('DROP TRIGGER fail_attachment_claim');
    const retried = await request('POST', scope, owner.cookie, payload);
    expect(retried.statusCode).toBe(200);
    expect(retried.json().mentions).toHaveLength(1);
    expect(retried.json().attachments).toHaveLength(1);
    const duplicate = await request('POST', scope, owner.cookie, payload);
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().id).toBe(retried.json().id);
    expect(host.database.sqlite.prepare('SELECT count(*) AS n FROM messages').get()).toEqual({ n: 1 });
    // The stored nullable timestamp controls deletion, including Unix epoch zero.
    host.database.sqlite.prepare('UPDATE messages SET deleted_at=0 WHERE id=?').run(retried.json().id);
    expect(
      (await request('POST', `/api/messages/${retried.json().id}/reactions`, owner.cookie, { emoji: '👍' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await request('POST', `/api/messages/${retried.json().id}/pin`, owner.cookie, {})).statusCode,
    ).toBe(404);
    expect((await request('GET', `/api/attachments/${source}`, owner.cookie)).statusCode).toBe(403);
    const history = await request('GET', scope, recipient.cookie);
    expect(history.json().messages[0]).toMatchObject({ body: '', mentions: [], deletedAt: 0 });
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('a failed mention-read update rolls back the channel read marker', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-read-atomicity-'));
  const host = await createNexusServer({ dataDir });
  try {
    const registration = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'reader_owner', displayName: 'Reader Owner', password: 'reader-testing-password' },
    });
    const cookie = registration.headers['set-cookie']!.toString().split(';')[0];
    const created = await host.app.inject({
      method: 'POST',
      url: '/api/servers',
      headers: { cookie },
      payload: { name: 'Read atomicity' },
    });
    expect(created.statusCode).toBe(200);
    const bootstrap = await host.app.inject({ method: 'GET', url: '/api/bootstrap', headers: { cookie } });
    expect(bootstrap.statusCode).toBe(200);
    const channel = bootstrap
      .json()
      .servers.find((server: { id: string }) => server.id === created.json().id)
      .channels.find((channel: { type: string }) => channel.type === 'text').id as string;
    const message = await host.app.inject({
      method: 'POST',
      url: `/api/messages/channel/${channel}`,
      headers: { cookie },
      payload: { body: 'Read marker rollback', clientNonce: randomUUID() },
    });
    const userId = registration.json().user.id as string;
    host.database.sqlite
      .prepare('INSERT INTO mention_alerts (message_id,user_id,created_at) VALUES (?,?,?)')
      .run(message.json().id, userId, Date.now());
    host.database.sqlite.exec(`CREATE TRIGGER fail_mention_read BEFORE UPDATE OF read_at ON mention_alerts
      BEGIN SELECT RAISE(ABORT,'simulated mention-read failure'); END;`);
    const failed = await host.app.inject({
      method: 'POST',
      url: `/api/reads/channel/${channel}`,
      headers: { cookie },
      payload: {},
    });
    expect(failed.statusCode).toBe(500);
    expect(
      host.database.sqlite.prepare('SELECT count(*) AS n FROM user_reads WHERE user_id=?').get(userId),
    ).toEqual({ n: 0 });
    expect(
      host.database.sqlite.prepare('SELECT read_at FROM mention_alerts WHERE user_id=?').get(userId),
    ).toEqual({ read_at: null });
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
