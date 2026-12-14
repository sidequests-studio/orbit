import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('history jumps to exact root messages and thread replies with authorized two-way paging', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-history-window-'));
  const server = await createNexusServer({ dataDir });
  const request = async (method: 'GET' | 'POST', path: string, cookie?: string, payload?: object) => {
    const response = await server.app.inject({
      method,
      url: path,
      headers: cookie ? { cookie } : {},
      payload,
    });
    return {
      status: response.statusCode,
      body: response.json() as any,
      cookie: response.headers['set-cookie']?.toString().split(';')[0],
    };
  };
  const register = async (username: string) => {
    const result = await request('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.status).toBe(200);
    return { id: result.body.user.id as string, cookie: result.cookie! };
  };
  try {
    const alice = await register('windowalice');
    const bob = await register('windowbob');
    const outsider = await register('windowoutsider');
    const conversation = await request('POST', '/api/conversations', alice.cookie, {
      userIds: [bob.id],
    });
    const conversationId = conversation.body.id as string;
    const scope = `/api/messages/conversation/${conversationId}`;
    const root = await request('POST', scope, alice.cookie, {
      body: 'Thread root',
      clientNonce: randomUUID(),
    });
    expect(root.status).toBe(200);
    const rootId = root.body.id as string;
    const sql = server.database.sqlite;
    const insert = sql.prepare(
      'INSERT INTO messages (id,scope_type,scope_id,author_id,body,thread_root_id,created_at) VALUES (?,?,?,?,?,?,?)',
    );
    const sameTime = Date.now() + 1000;
    for (let index = 0; index < 120; index++)
      insert.run(
        randomUUID(),
        'conversation',
        conversationId,
        alice.id,
        `Root message ${index}`,
        null,
        sameTime,
      );
    for (let index = 0; index < 90; index++)
      insert.run(randomUUID(), 'conversation', conversationId, alice.id, `Reply ${index}`, rootId, sameTime);
    const rootIds = sql
      .prepare(
        'SELECT id FROM messages WHERE scope_type=? AND scope_id=? AND thread_root_id IS NULL ORDER BY created_at ASC,id ASC',
      )
      .all('conversation', conversationId)
      .map((row: any) => row.id as string);
    const replyIds = sql
      .prepare('SELECT id FROM messages WHERE thread_root_id=? ORDER BY created_at ASC,id ASC')
      .all(rootId)
      .map((row: any) => row.id as string);
    const rootTarget = rootIds[65];
    const around = await request('GET', `${scope}?around=${rootTarget}`, bob.cookie);
    expect(around.status).toBe(200);
    const windowIds = around.body.messages.map((item: { id: string }) => item.id);
    expect(windowIds).toHaveLength(50);
    expect(windowIds).toEqual(rootIds.slice(40, 90));
    expect(windowIds[25]).toBe(rootTarget);
    expect(around.body).toMatchObject({ hasMoreBefore: true, hasMoreAfter: true, hasMore: true });
    const older = await request('GET', `${scope}?before=${windowIds[0]}`, bob.cookie);
    expect(older.status).toBe(200);
    expect(older.body.messages.map((item: { id: string }) => item.id)).toEqual(rootIds.slice(0, 40));
    expect(older.body).toMatchObject({ hasMore: false, hasMoreBefore: false, hasMoreAfter: true });
    const newer = await request('GET', `${scope}?after=${windowIds.at(-1)}`, bob.cookie);
    expect(newer.status).toBe(200);
    expect(newer.body.messages.map((item: { id: string }) => item.id)).toEqual(rootIds.slice(90));
    expect(newer.body).toMatchObject({ hasMore: false, hasMoreBefore: true, hasMoreAfter: false });
    const latest = await request('GET', scope, bob.cookie);
    expect(latest.body.messages.map((item: { id: string }) => item.id)).toEqual(rootIds.slice(-50));
    expect(latest.body).toMatchObject({ hasMore: true, hasMoreBefore: true, hasMoreAfter: false });
    const nearBeginning = await request('GET', `${scope}?around=${rootIds[1]}`, bob.cookie);
    expect(nearBeginning.body.messages.map((item: { id: string }) => item.id)).toEqual(rootIds.slice(0, 50));
    expect(nearBeginning.body).toMatchObject({ hasMoreBefore: false, hasMoreAfter: true });
    const nearEnd = await request('GET', `${scope}?around=${rootIds.at(-2)}`, bob.cookie);
    expect(nearEnd.body.messages.map((item: { id: string }) => item.id)).toEqual(rootIds.slice(-50));
    expect(nearEnd.body).toMatchObject({ hasMoreBefore: true, hasMoreAfter: false });
    const forwardPage = await request('GET', `${scope}?after=${rootIds[1]}`, bob.cookie);
    expect(forwardPage.body.messages.map((item: { id: string }) => item.id)).toEqual(rootIds.slice(2, 52));
    expect(forwardPage.body).toMatchObject({ hasMore: true, hasMoreAfter: true });

    const threadScope = `/api/threads/${rootId}`;
    const replyTarget = replyIds[45];
    const threadAround = await request('GET', `${threadScope}?around=${replyTarget}`, bob.cookie);
    expect(threadAround.status).toBe(200);
    expect(threadAround.body.root.id).toBe(rootId);
    const threadWindowIds = threadAround.body.messages.map((item: { id: string }) => item.id);
    expect(threadWindowIds).toEqual(replyIds.slice(20, 70));
    expect(threadWindowIds[25]).toBe(replyTarget);
    expect(threadAround.body).toMatchObject({ hasMoreBefore: true, hasMoreAfter: true });
    const olderReplies = await request('GET', `${threadScope}?before=${threadWindowIds[0]}`, bob.cookie);
    expect(olderReplies.body.messages.map((item: { id: string }) => item.id)).toEqual(replyIds.slice(0, 20));
    const newerReplies = await request('GET', `${threadScope}?after=${threadWindowIds.at(-1)}`, bob.cookie);
    expect(newerReplies.body.messages.map((item: { id: string }) => item.id)).toEqual(replyIds.slice(70));

    const unrelated = await request('POST', '/api/conversations', alice.cookie, {
      userIds: [outsider.id],
    });
    const unrelatedMessage = await request(
      'POST',
      `/api/messages/conversation/${unrelated.body.id}`,
      alice.cookie,
      { body: 'Different conversation', clientNonce: randomUUID() },
    );
    for (const cursor of [randomUUID(), unrelatedMessage.body.id, replyTarget]) {
      expect((await request('GET', `${scope}?around=${cursor}`, bob.cookie)).status).toBe(400);
      expect((await request('GET', `${scope}?after=${cursor}`, bob.cookie)).status).toBe(400);
    }
    expect((await request('GET', `${threadScope}?around=${rootTarget}`, bob.cookie)).status).toBe(400);
    expect((await request('GET', `${threadScope}?after=${rootTarget}`, bob.cookie)).status).toBe(400);
    expect((await request('GET', `${scope}?before=${rootId}&around=${rootTarget}`, bob.cookie)).status).toBe(
      400,
    );
    expect(
      (await request('GET', `${threadScope}?after=${replyTarget}&around=${replyTarget}`, bob.cookie)).status,
    ).toBe(400);
    expect((await request('GET', `${scope}?around=${rootTarget}`, outsider.cookie)).status).toBe(403);
    expect((await request('GET', `${scope}?around=${rootTarget}`)).status).toBe(401);
    expect(
      (
        await request(
          'GET',
          `/api/messages/conversation/${unrelated.body.id}?around=${rootTarget}`,
          bob.cookie,
        )
      ).status,
    ).toBe(403);
  } finally {
    await server.stop();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
