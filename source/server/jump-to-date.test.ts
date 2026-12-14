// 0.81 (Day 1, gap day): "Jump to date" — the first message of a chat on or after a time.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

test('jump to date: the first message on or after a time, none after the last, refused for a chat you cannot read', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-jump-to-date-'));
  const server = await createNexusServer({ dataDir });
  const request = async (path: string, cookie?: string, method: 'GET' | 'POST' = 'GET', payload?: object) => {
    const response = await server.app.inject({
      method,
      url: path,
      headers: cookie ? { cookie } : {},
      payload,
    });
    return { status: response.statusCode, body: response.json(), cookie: response.headers['set-cookie'] };
  };
  const register = async (username: string) => {
    const result = await request('/api/auth/register', undefined, 'POST', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.status).toBe(200);
    return { id: result.body.user.id as string, cookie: result.cookie!.toString().split(';')[0] };
  };
  try {
    const amy = await register('jumpamy');
    const ben = await register('jumpben');
    const outsider = await register('jumpout');
    expect((await request('/api/bootstrap', amy.cookie)).body.features).toContain('jump-to-date');
    const chat = await request('/api/conversations', amy.cookie, 'POST', { userIds: [ben.id] });
    const chatId = chat.body.id as string;
    const insert = server.database.sqlite.prepare(
      'INSERT INTO messages (id,scope_type,scope_id,author_id,body,thread_root_id,created_at,deleted_at) VALUES (?,?,?,?,?,?,?,?)',
    );
    const day = (n: number) => Date.UTC(2026, 0, n);
    const add = (at: number, options: { threadRoot?: string; deleted?: boolean } = {}) => {
      const id = randomUUID();
      insert.run(
        id,
        'conversation',
        chatId,
        amy.id,
        'hi',
        options.threadRoot ?? null,
        at,
        options.deleted ? at : null,
      );
      return id;
    };
    const first = add(day(1) + 3_600_000);
    add(day(3), { deleted: true }); // deleted ones are skipped
    add(day(3) + 1, { threadRoot: first }); // so are thread replies
    const third = add(day(3) + 7_200_000);
    const last = add(day(5));
    const at = (time: number, cookie = ben.cookie) =>
      request(`/api/messages/conversation/${chatId}/at?time=${time}`, cookie);

    expect((await at(0)).body).toEqual({ id: first });
    expect((await at(day(1))).body).toEqual({ id: first });
    expect((await at(day(2))).body).toEqual({ id: third });
    expect((await at(day(3))).body).toEqual({ id: third });
    expect((await at(day(5))).body).toEqual({ id: last }); // "on" the time counts
    expect((await at(day(5) + 1)).body).toEqual({ id: null }); // nothing after the last message

    // Someone outside the chat is refused, and so is nobody signed in; a bad time is a bad request.
    expect((await at(day(1), outsider.cookie)).status).toBe(403);
    expect((await at(day(1), '')).status).toBe(401);
    expect((await request(`/api/messages/conversation/${chatId}/at?time=yesterday`, ben.cookie)).status).toBe(
      400,
    );
    expect((await request(`/api/messages/conversation/${chatId}/at`, ben.cookie)).status).toBe(400);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
