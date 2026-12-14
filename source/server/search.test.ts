import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';

test('search combines literal text, author, and inclusive date filters across thread replies', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-search-'));
  const server = await createNexusServer({ dataDir });
  const request = async (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    cookie?: string,
    payload?: object,
  ) => {
    const response = await server.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
    return {
      status: response.statusCode,
      body: response.json() as any,
      cookie: response.headers['set-cookie']?.toString().split(';')[0],
    };
  };
  const register = async (username: string) => {
    const response = await request('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(response.status).toBe(200);
    return { id: response.body.user.id as string, cookie: response.cookie! };
  };
  try {
    const alice = await register('searchalice');
    const bob = await register('searchbob');
    const charlie = await register('searchcharlie');
    const conversation = await request('POST', '/api/conversations', alice.cookie, { userIds: [bob.id] });
    expect(conversation.status).toBe(200);
    const scope = `/api/messages/conversation/${conversation.body.id}`;
    const send = async (body: string) => {
      const response = await request('POST', scope, alice.cookie, { body, clientNonce: randomUUID() });
      expect(response.status).toBe(200);
      return response.body.id as string;
    };
    const rootId = await send('alpha 100% ready');
    const reply = await request('POST', `/api/threads/${rootId}`, bob.cookie, {
      body: 'alpha thread reply',
      replyTo: rootId,
      clientNonce: randomUUID(),
    });
    expect(reply.status).toBe(200);
    const replyId = reply.body.id as string;
    const ordinaryId = await send('beta 100x a_ code');
    const deletedId = await send('alpha deleted');
    const stamp = server.database.sqlite.prepare('UPDATE messages SET created_at=? WHERE id=?');
    stamp.run(1000, rootId);
    stamp.run(2000, replyId);
    stamp.run(3000, ordinaryId);
    stamp.run(4000, deletedId);
    expect((await request('DELETE', `/api/messages/${deletedId}`, alice.cookie)).status).toBe(200);

    const search = (query: string, cookie = bob.cookie) => request('GET', `${scope}/search?${query}`, cookie);
    const legacy = await search('q=alpha');
    expect(legacy.status).toBe(200);
    expect(legacy.body.map((item: { id: string }) => item.id)).toEqual([replyId, rootId]);
    expect((await search('q=ALPHA')).body.map((item: { id: string }) => item.id)).toEqual([replyId, rootId]);
    expect(legacy.body[0].threadRootId).toBe(rootId);
    expect(legacy.body[0].author.id).toBe(bob.id);
    expect((await search('q=100%25')).body.map((item: { id: string }) => item.id)).toEqual([rootId]);
    expect((await search('q=a_')).body.map((item: { id: string }) => item.id)).toEqual([ordinaryId]);
    expect((await search(`q=alpha&authorId=${bob.id}`)).body.map((item: { id: string }) => item.id)).toEqual([
      replyId,
    ]);
    expect((await search(`authorId=${alice.id}`)).body.map((item: { id: string }) => item.id)).toEqual([
      ordinaryId,
      rootId,
    ]);
    expect((await search('after=2000&before=3000')).body.map((item: { id: string }) => item.id)).toEqual([
      ordinaryId,
      replyId,
    ]);
    expect((await search('after=2000&before=2000')).body.map((item: { id: string }) => item.id)).toEqual([
      replyId,
    ]);
    expect((await search('before=1500')).body.map((item: { id: string }) => item.id)).toEqual([rootId]);
    expect((await search(`q=alpha&after=2000&authorId=${bob.id}`)).body[0].id).toBe(replyId);
    expect((await search(`q=${encodeURIComponent("' OR 1=1 --")}`)).body).toEqual([]);
    const firstTextPage = await search('q=alpha&pageSize=1');
    expect(firstTextPage.status).toBe(200);
    expect(firstTextPage.body.items.map((item: { id: string }) => item.id)).toEqual([replyId]);
    expect(firstTextPage.body.hasMore).toBe(true);
    expect(firstTextPage.body.nextCursor).toBe(replyId);
    const secondTextPage = await search(`q=alpha&pageSize=1&cursor=${replyId}`);
    expect(secondTextPage.body.items.map((item: { id: string }) => item.id)).toEqual([rootId]);
    expect(secondTextPage.body.hasMore).toBe(false);
    expect(secondTextPage.body.nextCursor).toBeNull();

    for (const query of [
      '',
      'q=x',
      'q=%20%20',
      'after=-1',
      'after=1.5',
      'after=1e3',
      'after=0001',
      'after=9007199254740992',
      'before=tomorrow',
      'after=3001&before=3000',
      'authorId=not-a-uuid',
      'unexpected=true',
      'pageSize=1',
      'q=alpha&pageSize=0',
      'q=alpha&pageSize=01',
      'q=alpha&pageSize=51',
      'q=alpha&pageSize=1.5',
      `q=alpha&cursor=${replyId}`,
      'q=alpha&pageSize=1&cursor=not-a-uuid',
    ]) {
      expect((await search(query)).status, query).toBe(400);
    }
    expect((await search('q=alpha', charlie.cookie)).status).toBe(403);
    expect((await request('GET', `${scope}/search?q=alpha`)).status).toBe(401);
    const otherConversation = await request('POST', '/api/conversations', bob.cookie, {
      userIds: [charlie.id],
    });
    expect(otherConversation.status).toBe(200);
    const otherMessage = await request(
      'POST',
      `/api/messages/conversation/${otherConversation.body.id}`,
      bob.cookie,
      { body: 'alpha in another conversation', clientNonce: randomUUID() },
    );
    expect(otherMessage.status).toBe(200);
    expect((await search(`q=alpha&pageSize=1&cursor=${otherMessage.body.id}`)).status).toBe(400);
    expect((await search(`q=alpha&pageSize=1&cursor=${ordinaryId}`)).status).toBe(400);
    expect((await search(`q=alpha&pageSize=1&cursor=${deletedId}`)).status).toBe(400);

    // Search must stay bounded even when the text filter is omitted.
    const insert = server.database.sqlite.prepare(
      "INSERT INTO messages (id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'conversation',?,?,?,?)",
    );
    const insertedIds: string[] = [];
    for (let index = 0; index < 52; index++) {
      const messageId = randomUUID();
      insert.run(messageId, conversation.body.id, alice.id, `filler ${index}`, 5000 + index);
      insertedIds.push(messageId);
    }
    const bounded = await search(`authorId=${alice.id}`);
    expect(bounded.status).toBe(200);
    expect(bounded.body).toHaveLength(50);
    expect(bounded.body[0].createdAt).toBe(5051);
    expect(bounded.body.at(-1).createdAt).toBe(5002);
    // Equal timestamps must still have a stable ID tie-breaker across pages.
    stamp.run(5051, insertedIds[50]);
    const equalTimeIds = [insertedIds[50], insertedIds[51]].sort().reverse();
    const firstTiePage = await search(`authorId=${alice.id}&pageSize=1`);
    const secondTiePage = await search(
      `authorId=${alice.id}&pageSize=1&cursor=${firstTiePage.body.nextCursor}`,
    );
    expect([firstTiePage.body.items[0].id, secondTiePage.body.items[0].id]).toEqual(equalTimeIds);
    const allIds: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await search(`authorId=${alice.id}&pageSize=17${cursor ? `&cursor=${cursor}` : ''}`);
      expect(page.status).toBe(200);
      expect(page.body.items.length).toBeGreaterThan(0);
      expect(page.body.items.length).toBeLessThanOrEqual(17);
      expect(page.body.hasMore).toBe(page.body.nextCursor !== null);
      allIds.push(...page.body.items.map((item: { id: string }) => item.id));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(allIds).toHaveLength(54);
    expect(new Set(allIds).size).toBe(54);
    expect(allIds).toContain(rootId);
    expect(allIds).toContain(ordinaryId);

    // The indexed query path must see edits and stop seeing logical deletions.
    expect(
      (await request('PATCH', `/api/messages/${rootId}`, alice.cookie, { body: 'gamma revised' })).status,
    ).toBe(200);
    expect((await search('q=gamma')).body.map((item: { id: string }) => item.id)).toEqual([rootId]);
    expect((await search('q=alpha')).body.map((item: { id: string }) => item.id)).toEqual([replyId]);
    expect((await request('DELETE', `/api/messages/${rootId}`, alice.cookie)).status).toBe(200);
    expect((await search('q=gamma')).body).toEqual([]);
    expect((await search(`q=gamma&pageSize=1&cursor=${rootId}`)).status).toBe(400);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});

// 0.81.1 (security): a member could fill a chat with long messages and then search it with a crafted term; the
// synchronous scan held the whole host for seconds. A search must stay quick, and old messages must stay findable.
test('a text search stays quick in a scope stuffed with long repeating messages', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-search-bound-'));
  const server = await createNexusServer({ dataDir });
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      expect(response.statusCode).toBe(200);
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const alice = await register('stuffalice');
    const bob = await register('stuffbob');
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: alice.cookie },
      payload: { userIds: [bob.id] },
    });
    expect(created.statusCode).toBe(200);
    const conversationId = created.json().id as string;
    const insert = server.database.sqlite.prepare(
      "INSERT INTO messages (id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'conversation',?,?,?,?)",
    );
    // The oldest message is the honest one; 3,000 newer ones hold every trigram of the crafted terms.
    const needleId = randomUUID();
    insert.run(needleId, conversationId, alice.id, 'the needle is here', 1);
    server.database.sqlite.exec('BEGIN');
    for (let index = 0; index < 3000; index++)
      insert.run(randomUUID(), conversationId, alice.id, `aa!${'a'.repeat(3997)}`, 10 + index);
    server.database.sqlite.exec('COMMIT');
    const search = async (q: string) => {
      const started = performance.now();
      const response = await server.app.inject({
        method: 'GET',
        url: `/api/messages/conversation/${conversationId}/search?q=${encodeURIComponent(q)}`,
        headers: { cookie: bob.cookie },
      });
      expect(response.statusCode).toBe(200);
      return {
        ids: (response.json() as { id: string }[]).map((item) => item.id),
        ms: performance.now() - started,
      };
    };

    // One odd character used to skip the index; an all-letters term made the index itself crawl.
    const odd = await search(`${'a'.repeat(99)}!`);
    expect(odd.ids).toEqual([]);
    expect(odd.ms).toBeLessThan(400);
    const letters = await search('a'.repeat(100));
    expect(letters.ids).toHaveLength(50);
    expect(letters.ms).toBeLessThan(400);
    // Older than every candidate the exact check looks at, yet the index still finds it.
    expect((await search('NEEDLE is')).ids).toEqual([needleId]);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 60_000);
