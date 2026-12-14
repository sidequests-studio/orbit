import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

// 0.81.1 (security): checking where a mention sits ran the Markdown parser over the whole body, and crafted
// Markdown made one 4000-character message hold the server's only thread for ~0.4 s.
test('crafted Markdown with a mention is sent and edited without stalling the server', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-mention-budget-'));
  const server = await createNexusServer({ dataDir });
  const send = async (method: string, url: string, cookie?: string, payload?: object) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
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
    const result = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.status).toBe(200);
    return { id: result.body.user.id as string, cookie: result.cookie! };
  };
  try {
    const alice = await register('budgetalice');
    const bob = await register('budgetbob');
    const created = await send('POST', '/api/servers', alice.cookie, { name: 'Parse budget' });
    expect(created.status).toBe(200);
    const invite = await send('POST', `/api/servers/${created.body.id}/invites`, alice.cookie, {});
    expect((await send('POST', `/api/invites/${invite.body.code}/join`, bob.cookie, {})).status).toBe(200);
    const url = `/api/messages/channel/${created.body.channelId}`;
    const name = '@budgetbob';
    const crafted = (marker: string) => `${marker.repeat(1300)} ${name}`;
    const ref = (body: string) => ({
      kind: 'user',
      id: bob.id,
      start: body.length - name.length,
      end: body.length,
    });

    const startedAt = performance.now();
    const ids: string[] = [];
    for (let index = 0; index < 4; index++) {
      const body = crafted('- >');
      const sent = await send('POST', url, alice.cookie, {
        body,
        mentionRefs: [ref(body)],
        clientNonce: randomUUID(),
      });
      expect(sent.status).toBe(200);
      expect(sent.body.mentions).toEqual([]);
      ids.push(sent.body.id);
    }
    const editBody = crafted('>- ');
    const edited = await send('PATCH', `/api/messages/${ids[0]}`, alice.cookie, {
      body: editBody,
      mentionRefs: [ref(editBody)],
    });
    expect(edited.status).toBe(200);
    // Whole-body parsing took ~0.3-0.4 s for each of these five.
    expect(performance.now() - startedAt).toBeLessThan(1000);

    // A mention in a normal paragraph of a long message still pings.
    const long = `${'Plain words fill this paragraph so the message is long enough. '.repeat(20)}\n\nThanks ${name}!`;
    const start = long.indexOf(name);
    const honest = await send('POST', url, alice.cookie, {
      body: long,
      mentionRefs: [{ kind: 'user', id: bob.id, start, end: start + name.length }],
      clientNonce: randomUUID(),
    });
    expect(honest.status).toBe(200);
    expect(honest.body.mentions).toMatchObject([{ id: bob.id, label: name }]);
    expect(
      server.database.sqlite
        .prepare('SELECT COUNT(*) AS n FROM mention_alerts WHERE message_id=?')
        .get(honest.body.id),
    ).toEqual({ n: 1 });
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}, 30_000);
