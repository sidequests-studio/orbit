// 0.81 (release): Download my data — your own data, never a hash, secret, token, message text or anyone's notes.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import { hotp, totpStep } from './totp';

test('the file holds your own data and no hashes, secrets, tokens or message text; once per 10 minutes', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-data-export-'));
  const host = await createNexusServer({ dataDir, registrationMode: 'open' });
  const sql = host.database.sqlite;
  const send = (method: 'GET' | 'POST' | 'PUT', url: string, cookie?: string, payload?: object) =>
    host.app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  const register = async (username: string) => {
    const reply = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: `${username} name`,
      password: 'tester-password-1',
    });
    return { id: reply.json().user.id as string, cookie: String(reply.headers['set-cookie']).split(';')[0] };
  };
  try {
    const amy = await register('exp_amy');
    const ben = await register('exp_ben');
    const cat = await register('exp_cat');
    await send('POST', '/api/friends/requests', amy.cookie, { username: 'exp_ben' });
    await send('POST', `/api/friends/${amy.id}/accept`, ben.cookie);
    await send('POST', `/api/blocks/${cat.id}`, amy.cookie);
    await send('PUT', `/api/users/${ben.id}/note`, amy.cookie, { note: 'lends good books' });
    await send('PUT', `/api/users/${amy.id}/note`, ben.cookie, { note: 'ben-only private thought' });
    const server = (await send('POST', '/api/servers', amy.cookie, { name: 'Amy place' })).json();
    const role = (
      await send('POST', `/api/servers/${server.id}/roles`, amy.cookie, { name: 'Gardeners' })
    ).json();
    await send('PUT', `/api/servers/${server.id}/roles/${role.id}/members/${amy.id}`, amy.cookie);
    const channel = (await send('GET', '/api/bootstrap', amy.cookie))
      .json()
      .servers.find((entry: { id: string }) => entry.id === server.id)
      .channels.find((entry: { type: string }) => entry.type === 'text');
    const chat = (await send('POST', '/api/conversations', amy.cookie, { userIds: [ben.id] })).json();
    const write = (type: string, id: string, body: string) =>
      send('POST', `/api/messages/${type}/${id}`, amy.cookie, {
        body,
        clientNonce: randomUUID(),
        mentionRefs: [],
      });
    const sent = [
      (await write('conversation', chat.id, 'hello secret text one')).json().id,
      (await write('conversation', chat.id, 'hello secret text two')).json().id,
    ];
    await write('channel', channel.id, 'channel words');
    expect(
      (
        await send('POST', '/api/scheduled', amy.cookie, {
          scopeType: 'conversation',
          scopeId: chat.id,
          body: 'later words',
          sendAt: Date.now() + 3_600_000,
        })
      ).statusCode,
    ).toBe(200);
    await send('POST', '/api/account/recovery', amy.cookie, {
      currentPassword: 'tester-password-1',
      proof: randomBytes(32).toString('hex'),
    });
    const setup = (
      await send('POST', '/api/account/two-step/setup', amy.cookie, { password: 'tester-password-1' })
    ).json();
    const { secret } = sql.prepare('SELECT secret FROM two_step WHERE user_id=?').get(amy.id) as {
      secret: string;
    };
    await send('POST', '/api/account/two-step/enable', amy.cookie, {
      code: hotp(Buffer.from(secret, 'hex'), totpStep(Date.now())),
    });

    expect((await send('POST', '/api/account/export', undefined, {})).statusCode).toBe(401);
    const reply = await send('POST', '/api/account/export', amy.cookie, {});
    expect(reply.statusCode).toBe(200);
    const file = reply.json();
    expect(file.about.join(' ')).toContain('Encrypted chats can be read only on your own devices');
    expect(file.account).toMatchObject({ id: amy.id, username: 'exp_amy', twoStepSignIn: true });
    expect(file.friends).toEqual([
      expect.objectContaining({
        id: ben.id,
        username: 'exp_ben',
        displayName: 'exp_ben name',
        state: 'friends',
      }),
    ]);
    expect(file.blocked).toEqual([{ id: cat.id, username: 'exp_cat', displayName: 'exp_cat name' }]);
    expect(file.servers).toEqual([
      expect.objectContaining({
        id: server.id,
        name: 'Amy place',
        owner: true,
        role: 'owner',
        roles: ['Gardeners'],
      }),
    ]);
    expect(file.privateNotes).toEqual([
      expect.objectContaining({ about: expect.objectContaining({ id: ben.id }), note: 'lends good books' }),
    ]);
    expect(file.scheduledMessages).toEqual([
      expect.objectContaining({ chatType: 'conversation', chatId: chat.id }),
    ]);
    expect(file.signedInDevices.length).toBeGreaterThan(0);
    const dm = file.chats.find((entry: { id: string }) => entry.id === chat.id);
    expect(dm).toMatchObject({ type: 'conversation', messagesYouWrote: 2 });
    expect(dm.messages.map((message: { id: string }) => message.id)).toEqual(sent);
    expect(file.chats.find((entry: { id: string }) => entry.id === channel.id)).toMatchObject({
      type: 'channel',
      serverId: server.id,
      messagesYouWrote: 1,
    });

    const text = reply.body;
    const amyRow = sql
      .prepare('SELECT password_hash AS p, recovery_hash AS r FROM users WHERE id=?')
      .get(amy.id) as {
      p: string;
      r: string;
    };
    const tokenHashes = (sql.prepare('SELECT token_hash AS t FROM sessions').all() as { t: string }[]).map(
      (row) => row.t,
    );
    const backupHashes = (
      sql.prepare('SELECT code_hash AS c FROM two_step_backup_codes').all() as { c: string }[]
    ).map((row) => row.c);
    for (const hidden of [
      amyRow.p,
      amyRow.r,
      secret,
      setup.secret,
      amy.cookie.split('=')[1],
      ...tokenHashes,
      ...backupHashes,
      'hello secret text',
      'channel words',
      'later words',
      'ben-only private thought',
    ])
      expect(text).not.toContain(hidden);
    expect(text).not.toMatch(/"[a-z_]*(password|hash|secret|token|pin)[a-z_]*"\s*:/i);

    const again = await send('POST', '/api/account/export', amy.cookie, {});
    expect(again.statusCode).toBe(429);
    expect(again.json().error).toContain('once every 10 minutes');
    // Someone else's limit is their own. Ben hid the chat behind his PIN, so his file leaves it out.
    expect((await send('PUT', '/api/hidden-chats/pin', ben.cookie, { pin: '2468' })).statusCode).toBe(200);
    sql
      .prepare('UPDATE conversation_members SET hidden=1 WHERE conversation_id=? AND user_id=?')
      .run(chat.id, ben.id);
    const bens = await send('POST', '/api/account/export', ben.cookie, {});
    expect(bens.statusCode).toBe(200);
    expect(bens.body).not.toContain(chat.id);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
