import { afterAll, beforeAll, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from './index';
import { createMessageChangeRepository } from './persistence/messageChangeRepository';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import type { LiveMessageWindow } from '../shared/types';
const folder = mkdtempSync(join(tmpdir(), 'nexus-live-history-'));
let host: Awaited<ReturnType<typeof createNexusServer>>;
let owner = '',
  peer = '',
  outsider = '',
  ownerId = '',
  peerId = '',
  scope = '';
const send = async (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: object,
  cookie = owner,
) => host.app.inject({ method, url: '/api' + path, payload: body, headers: { cookie } });
beforeAll(async () => {
  host = await createNexusServer({ dataDir: folder });
  for (const name of ['owner', 'peer', 'outsider']) {
    const res = await send('POST', '/auth/register', {
      username: name,
      displayName: name,
      password: 'live-history-password',
    });
    expect(res.statusCode).toBe(200);
    const cookie = res.headers['set-cookie']!.toString().split(';')[0];
    if (name === 'owner') {
      owner = cookie;
      ownerId = res.json().user.id;
    }
    if (name === 'peer') {
      peer = cookie;
      peerId = res.json().user.id;
    }
    if (name === 'outsider') outsider = cookie;
  }
  scope = (await send('POST', '/conversations', { userIds: [peerId] })).json().id;
});
afterAll(async () => {
  await host.stop();
  removeTestTempDirectory(folder);
});

test('live deltas carry edits, pins, reactions, receipts and thread counts under current access', async () => {
  const path = '/messages/conversation/' + scope;
  const root = (await send('POST', path, { body: 'original', clientNonce: randomUUID() })).json();
  const initial = (await send('GET', path)).json();
  expect(initial.revision).toBeGreaterThan(0);
  await send('PATCH', '/messages/' + root.id, { body: 'updated' });
  await send('POST', '/messages/' + root.id + '/pin', {});
  await send('POST', '/messages/' + root.id + '/reactions', { emoji: '🔥' }, peer);
  await send('POST', '/receipts/conversation/' + scope + '/delivered', { messageIds: [root.id] }, peer);
  await send('POST', '/reads/conversation/' + scope, { messageIds: [root.id] }, peer);
  const reply = (
    await send('POST', '/threads/' + root.id, { body: 'reply', clientNonce: randomUUID() }, peer)
  ).json();
  const live = await send('POST', path + '/live', { since: initial.revision, after: root.id });
  expect(live.statusCode).toBe(200);
  const delta = live.json<LiveMessageWindow>();
  expect(delta.reset).toBe(false);
  expect(delta.changed.map((row) => row.id)).toEqual([root.id]);
  expect(delta.changed[0]).toMatchObject({
    body: 'updated',
    pinned: true,
    threadReplyCount: 1,
    delivery: { state: 'read' },
  });
  expect(delta.changed[0].reactions[0]).toMatchObject({ emoji: '🔥', count: 1 });
  const thread = (
    await send('POST', '/threads/' + root.id + '/live', { since: initial.revision })
  ).json<LiveMessageWindow>();
  expect(thread.newer.map((row) => row.id)).toEqual([reply.id]);
  expect(thread.root!.body).toBe('updated');
  expect((await send('POST', path + '/live', { since: 0 }, outsider)).statusCode).toBe(403);
  expect((await send('POST', '/threads/' + root.id + '/live', { since: 0 }, outsider)).statusCode).toBe(403);
  // A completely unrelated ID is reported missing without returning a private record.
  const privateServer = (await send('POST', '/servers', { name: 'Private foreign scope' })).json();
  const foreign = (
    await send('POST', '/messages/channel/' + privateServer.channelId, {
      body: 'Private record',
      clientNonce: randomUUID(),
    })
  ).json().id;
  const guarded = (
    await send('POST', path + '/live', { since: delta.revision, knownIds: [foreign], newer: false }, peer)
  ).json<LiveMessageWindow>();
  expect(guarded.missingIds).toEqual([foreign]);
  expect(guarded.changed).toEqual([]);
  expect(
    (await send('POST', path + '/live', { knownIds: Array.from({ length: 101 }, () => randomUUID()) }))
      .statusCode,
  ).toBe(400);
});

test('the durable journal is atomic, scope-local, paged and recoverable after compaction or restored backups', async () => {
  const id = randomUUID();
  const repo = createMessageChangeRepository(host.database);
  const target = { type: 'channel' as const, id: randomUUID() };
  const insert = host.database.sqlite.prepare(
    "INSERT INTO messages(id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'channel',?,?,?,?)",
  );
  insert.run(id, target.id, ownerId, 'journal', 1);
  const start = repo.revision(target);
  const edit = host.database.sqlite.prepare('UPDATE messages SET body=? WHERE id=?');
  expect(() =>
    host.database.orm.transaction(() => {
      edit.run('rolled back', id);
      throw new Error('reference failure');
    }),
  ).toThrow('reference failure');
  expect(repo.revision(target)).toBe(start);
  host.database.orm.transaction(() => {
    for (let n = 0; n < 105; n++) edit.run('edit ' + n, id);
  });
  const first = repo.page(target, start);
  expect(first).toMatchObject({ hasMore: true, reset: false, messageIds: [id] });
  expect(first.revision).toBe(start + 100);
  expect(repo.page(target, first.revision)).toMatchObject({ hasMore: false, revision: start + 105 });
  expect(repo.revision({ type: 'channel', id: randomUUID() })).toBe(0);
  expect(repo.page(target, start + 1000).reset).toBe(true);
  host.database.orm.transaction(() => {
    for (let n = 0; n < 10300; n++) edit.run('retained ' + n, id);
  });
  expect(repo.page(target, start).reset).toBe(true);
  const count = host.database.sqlite
    .prepare('SELECT count(*) AS n FROM message_changes WHERE scope_id=?')
    .get(target.id)!.n;
  expect(Number(count)).toBeLessThanOrEqual(10255);
}, 30_000);

test('catch-up bridges more than one history page and resynchronizes cached IDs explicitly', async () => {
  const path = '/messages/conversation/' + scope;
  const before = (await send('GET', path)).json();
  const tail = before.messages.at(-1).id;
  const insert = host.database.sqlite.prepare(
    "INSERT INTO messages(id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'conversation',?,?,?,?)",
  );
  const ids = Array.from({ length: 125 }, () => randomUUID()).sort();
  host.database.orm.transaction(() =>
    ids.forEach((id, n) => insert.run(id, scope, peerId, 'catch-up ' + n, Date.now() + n)),
  );
  let cursor = tail;
  const seen: string[] = [];
  for (let n = 0; n < 3; n++) {
    const res = await send('POST', path + '/live', { since: before.revision, after: cursor });
    expect(res.statusCode).toBe(200);
    const data = res.json<LiveMessageWindow>();
    expect(data.newer.length).toBeLessThanOrEqual(50);
    seen.push(...data.newer.map((row) => row.id));
    cursor = data.newer.at(-1)!.id;
    expect(data.hasMoreNewer).toBe(n < 2);
  }
  expect(seen).toEqual(ids);
  const reset = (
    await send('POST', path + '/live', { since: Number.MAX_SAFE_INTEGER, knownIds: [ids[0]], newer: false })
  ).json<LiveMessageWindow>();
  expect(reset).toMatchObject({ reset: true, newer: [] });
  expect(reset.changed[0].id).toBe(ids[0]);
});
