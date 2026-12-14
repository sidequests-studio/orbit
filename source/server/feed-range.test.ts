import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import type { Message, NotificationPage, ScopePanelPage, SharedFileItem } from '../shared/types';

test('feed boundaries match their authoritative ordering, including multiple files and edited mentions', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nexus-feed-range-'));
  const host = await createNexusServer({ dataDir: folder });
  const req = async (method: 'GET' | 'POST' | 'PATCH', path: string, cookie = '', payload?: object) =>
    host.app.inject({ method, url: '/api' + path, headers: { cookie }, payload });
  try {
    const actor = await req('POST', '/auth/register', '', {
      username: 'rangeactor',
      displayName: 'Range Actor',
      password: 'range-password-123',
    });
    const peer = await req('POST', '/auth/register', '', {
      username: 'rangepeer',
      displayName: 'Range Peer',
      password: 'range-password-123',
    });
    const cookie = actor.headers['set-cookie']!.toString().split(';')[0],
      peerCookie = peer.headers['set-cookie']!.toString().split(';')[0];
    const actorId = actor.json().user.id,
      peerId = peer.json().user.id;
    const scope = (await req('POST', '/conversations', cookie, { userIds: [peerId] })).json().id;
    const insert = host.database.sqlite.prepare(
      "INSERT INTO messages(id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'conversation',?,?,?,?)",
    );
    const attach = host.database.sqlite.prepare(
      'INSERT INTO attachments(id,owner_id,message_id,file_name,mime,size,relative_path,created_at) VALUES (?,?,?,?,?,?,?,?)',
    );
    const start = Date.now() - 10000;
    const ids = Array.from({ length: 90 }, () => randomUUID()).sort();
    host.database.orm.transaction(() =>
      ids.forEach((id, n) => {
        insert.run(id, scope, peerId, 'Range item ' + n, start + n);
        for (let a = 0; a < 2; a++) {
          const file = randomUUID();
          attach.run(file, peerId, id, 'range.txt', 'text/plain', 1, file, start + n);
        }
      }),
    );
    const base = '/messages/conversation/' + scope;
    const feed = (await req('GET', '/notifications', cookie)).json<NotificationPage>();
    const tail = feed.items.at(-1)!.message;
    expect(feed.rangeEnd).toEqual({ time: tail.createdAt, ids: [tail.id] });
    const activity = (await req('GET', base + '/activity', cookie)).json<ScopePanelPage<Message>>();
    expect(activity.rangeEnd).toEqual({
      time: activity.items.at(-1)!.createdAt,
      ids: [activity.items.at(-1)!.id],
    });
    const search = (await req('GET', base + '/search?q=Range&pageSize=20', cookie)).json<
      ScopePanelPage<Message>
    >();
    expect(search.rangeEnd).toEqual({ time: search.items.at(-1)!.createdAt, ids: [search.items.at(-1)!.id] });
    const files = (await req('GET', base + '/files', cookie)).json<ScopePanelPage<SharedFileItem>>();
    const last = files.items.at(-1)!;
    expect(files.rangeEnd).toEqual({
      time: last.message.createdAt,
      ids: [last.message.id, last.attachment.id],
    });
    const oldId = ids[0];
    const body = 'Range @rangeactor';
    expect(
      (
        await req('PATCH', '/messages/' + oldId, peerCookie, {
          body,
          mentionRefs: [{ kind: 'user', id: actorId, start: 6, end: 17 }],
        })
      ).statusCode,
    ).toBe(200);
    const mentions = (await req('GET', '/notifications?mentions=1', cookie)).json<NotificationPage>();
    expect(mentions.items[0].message.id).toBe(oldId);
    const alert = host.database.sqlite
      .prepare('SELECT created_at FROM mention_alerts WHERE message_id=? AND user_id=?')
      .get(oldId, actorId)!;
    expect(mentions.rangeEnd).toEqual({ time: alert.created_at, ids: [oldId] });
    expect(mentions.rangeEnd!.time).toBeGreaterThan(mentions.items[0].message.createdAt);
  } finally {
    await host.stop();
    removeTestTempDirectory(folder);
  }
});
