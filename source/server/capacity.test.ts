// Day 2 #15 (capacity test, 0.78): the start-up data lists every person from a few reads in total, instead of about
// ten reads per person (the apps fetch it again after each new message; at 2000 accounts it was the first thing to
// give way), and a new connection's list of who is online reads the viewer's friends once, not per person online.
// Everyone must still look exactly as the one-at-a-time path shows them to the same viewer.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatementSync } from 'node:sqlite';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { HOST_PRIVACY, createNexusServer } from './index';

type Account = { id: string; cookie: string };

/** How many SQLite reads `work` makes (drizzle and plain statements both end in StatementSync's get/all). */
async function countReads(work: () => Promise<unknown>) {
  const methods = ['get', 'all'] as const;
  const originals = methods.map((name) => StatementSync.prototype[name]);
  let reads = 0;
  methods.forEach((name, index) => {
    StatementSync.prototype[name] = function (this: StatementSync, ...args: never[]) {
      reads++;
      return (originals[index] as (...params: never[]) => unknown).apply(this, args);
    } as never;
  });
  try {
    await work();
  } finally {
    methods.forEach((name, index) => (StatementSync.prototype[name] = originals[index] as never));
  }
  return reads;
}

test.each([
  ['the host privacy rules', HOST_PRIVACY],
  ['no privacy rules', undefined],
])('bootstrap and presence list everyone as the viewer sees them (%s)', async (_label, privacy) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-capacity-'));
  const server = await createNexusServer({ dataDir, port: 0, privacy });
  const sockets: Socket[] = [];
  const call = async (who: Account, method: string, url: string, payload?: object) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { host: 'localhost', cookie: who.cookie },
      ...(payload ? { payload } : {}),
    });
    expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(200);
    return response.json();
  };
  const register = async (username: string): Promise<Account> => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: 'localhost' },
      payload: { username, displayName: username, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    return { id: response.json().user.id, cookie: response.headers['set-cookie']!.toString().split(';')[0] };
  };
  const befriend = async (a: Account, b: Account, username: string) => {
    await call(a, 'POST', '/api/friends/requests', { username });
    await call(b, 'POST', `/api/friends/${a.id}/accept`);
  };
  try {
    const viewer = await register('cap_viewer');
    const friend = await register('cap_friend');
    const stranger = await register('cap_stranger');
    const blocker = await register('cap_blocker');
    const hidden = await register('cap_hidden');
    await befriend(viewer, friend, 'cap_friend');
    await befriend(viewer, hidden, 'cap_hidden');
    // A badge shown everywhere, titles, and birthdays (today, shown and announced).
    const club = await call(viewer, 'POST', '/api/servers', { name: 'Club' });
    const code = (await call(viewer, 'POST', `/api/servers/${club.id}/invites`, {})).code;
    await call(friend, 'POST', `/api/invites/${code}/join`, {});
    const badge = await call(viewer, 'POST', `/api/servers/${club.id}/badges`, {
      name: 'Founder',
      emoji: '👑',
      color: '#F59F00',
    });
    await call(viewer, 'PUT', `/api/servers/${club.id}/badges/${badge.id}/holders/${friend.id}`, {});
    await call(friend, 'PATCH', `/api/me/badges/${badge.id}`, { everywhere: true });
    for (const [who, titles] of [
      [friend, ['gamer']],
      [stranger, ['night-owl', 'coder']],
    ] as const)
      await call(who, 'PUT', '/api/me/titles', { titles });
    const today = new Date();
    for (const who of [friend, stranger]) {
      await call(who, 'POST', '/api/me/birthday', {
        year: 2000,
        month: today.getMonth() + 1,
        day: today.getDate(),
      });
      await call(who, 'PATCH', '/api/me/birthday', { show: true, announce: true });
    }
    await call(blocker, 'POST', `/api/blocks/${viewer.id}`);
    await call(hidden, 'PATCH', '/api/me', { status: 'invisible' });

    const everyone = (await call(viewer, 'GET', '/api/bootstrap')).users as Record<string, unknown>[];
    const oneByOne = await call(viewer, 'GET', '/api/users?q=cap_');
    // 1.0.2: with the host rules you see yourself and your friends here; a stranger and someone who blocked you don't
    // show at all (they share no chat or community with the viewer).
    expect(everyone.map((person) => person.username)).toEqual(
      privacy
        ? ['cap_friend', 'cap_hidden', 'cap_viewer']
        : ['cap_blocker', 'cap_friend', 'cap_hidden', 'cap_stranger', 'cap_viewer'],
    );
    expect(everyone).toEqual(oneByOne);
    // The cases above really were covered.
    const byName = new Map(everyone.map((person) => [person.username, person]));
    expect(byName.get('cap_friend')).toMatchObject({
      status: 'online',
      titles: ['gamer'],
      birthdayToday: true,
    });
    expect(byName.get('cap_friend')!.badges).toHaveLength(1);
    if (privacy) {
      expect(byName.has('cap_stranger')).toBe(false);
      expect(byName.has('cap_blocker')).toBe(false);
    } else {
      expect(byName.get('cap_stranger')).toMatchObject({ status: 'online', titles: ['night-owl', 'coder'] });
      expect(byName.get('cap_stranger')!.birthdayToday).toBeUndefined();
      expect(byName.get('cap_blocker')!.status).toBe('invisible');
    }
    expect(byName.get('cap_hidden')!.status).toBe('invisible');

    // Who is online, as a new connection is told: friends (or, without the rules, anyone who didn't block you).
    const address = await server.start();
    const online = (who: Account) =>
      new Promise<string[]>((resolve, reject) => {
        const socket = connect(address, { extraHeaders: { cookie: who.cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('presence:snapshot', resolve);
        socket.once('connect_error', reject);
      });
    for (const who of [friend, stranger, blocker, hidden]) await online(who);
    expect((await online(viewer)).sort()).toEqual(
      (privacy ? [friend.id, viewer.id] : [friend.id, stranger.id, viewer.id]).sort(),
    );

    // Forty more people (straight in the database: sign-up has a rate limit) add no reads per person.
    const before = await countReads(() => call(viewer, 'GET', '/api/bootstrap'));
    const addUser = server.database.sqlite.prepare(
      'INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    for (let i = 0; i < 40; i++)
      addUser.run(randomUUID(), `cap_more_${i}`, `More ${i}`, 'unused', Date.now());
    const after = await countReads(async () => {
      // New accounts: 40 more for everyone without the rules, nobody new with them.
      expect((await call(viewer, 'GET', '/api/bootstrap')).users).toHaveLength(privacy ? 3 : 45);
    });
    expect(after - before).toBeLessThan(10);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
