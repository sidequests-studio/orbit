// 1.0.2: with the host rules a new account shows to nobody: people see each other once they're friends (or a request
// is on its way), share a chat or a community; a new chat is only with friends.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import type { Bootstrap } from '../shared/types';
import { createNexusServer, HOST_PRIVACY } from './index';

type Person = { id: string; cookie: string; name: string };

test('a new account is seen by nobody until a friend request, and chats start only between friends', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-hidden-'));
  const host = await createNexusServer({ dataDir, privacy: HOST_PRIVACY });
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { host: 'localhost', cookie }, payload });
  const register = async (name: string): Promise<Person> => {
    const response = await call('POST', '/api/auth/register', '', {
      username: name,
      displayName: name,
      password: 'test-password-123',
    });
    return {
      id: response.json().user.id,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
      name,
    };
  };
  const seenBy = async (person: Person) =>
    (await call('GET', '/api/bootstrap', person.cookie))
      .json<Bootstrap>()
      .users.map((user) => user.username)
      .sort();
  const start = (from: Person, to: Person) =>
    call('POST', '/api/conversations', from.cookie, { userIds: [to.id] });
  try {
    const [owner, newbie, mate] = await Promise.all(['ha_owner', 'ha_newbie', 'ha_mate'].map(register));

    // Nobody sees the new accounts, not even through the account search.
    expect(await seenBy(owner)).toEqual(['ha_owner']);
    expect(await seenBy(newbie)).toEqual(['ha_newbie']);
    expect((await call('GET', '/api/users?q=ha_', owner.cookie)).json()).toHaveLength(1);
    expect((await start(owner, newbie)).statusCode).toBe(403);

    // A friend request (by full username) shows the two to each other; once accepted they can talk.
    await call('POST', '/api/friends/requests', owner.cookie, { username: 'ha_newbie' });
    expect(await seenBy(owner)).toEqual(['ha_newbie', 'ha_owner']);
    expect(await seenBy(newbie)).toEqual(['ha_newbie', 'ha_owner']);
    expect((await start(owner, newbie)).statusCode).toBe(403);
    expect((await call('POST', `/api/friends/${owner.id}/accept`, newbie.cookie)).statusCode).toBe(200);
    const chat = await start(owner, newbie);
    expect(chat.statusCode, chat.body).toBe(200);

    // Unfriended: the chat they have still opens, and they still see each other through it.
    expect((await call('DELETE', `/api/friends/${newbie.id}`, owner.cookie)).statusCode).toBe(200);
    expect((await start(owner, newbie)).json().id).toBe(chat.json().id);
    expect(await seenBy(newbie)).toEqual(['ha_newbie', 'ha_owner']);

    // Joining a community shows its members to each other, but a chat still needs a friendship.
    const server = (await call('POST', '/api/servers', owner.cookie, { name: 'Club' })).json();
    const invite = (await call('POST', `/api/servers/${server.id}/invites`, owner.cookie)).json();
    await call('POST', `/api/invites/${invite.code}/join`, mate.cookie);
    expect(await seenBy(mate)).toEqual(['ha_mate', 'ha_owner']);
    expect((await start(mate, owner)).statusCode).toBe(403);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
