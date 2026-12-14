// 0.81 (release): scheduled server events — who may make, change and cancel them, what's checked, "Interested", and
// the host telling interested people once when one starts, when one is cancelled, and clearing past ones.
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import type { ServerEvent, ServerEventAlert } from '../shared/serverEvents';
import { createNexusServer } from './index';

type Account = { id: string; cookie: string };
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

async function host(prefix: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `nexus-events-${prefix}-`));
  const pushed: string[] = [];
  const server = await createNexusServer({
    dataDir,
    port: 0,
    pushEndpointAllowed: (endpoint) => endpoint.startsWith('https://push.test/'),
    pushFetch: async (input) => {
      pushed.push(String(input));
      return new Response(null, { status: 201 });
    },
  });
  const sockets: Socket[] = [];
  const call = async (who: Account, method: string, url: string, payload?: unknown) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { host: 'localhost', cookie: who.cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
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
  const owner = await register(`${prefix}_owner`);
  const club = (await call(owner, 'POST', '/api/servers', { name: 'Club' })).body as {
    id: string;
    channelId: string;
  };
  const voice = (
    await call(owner, 'POST', `/api/servers/${club.id}/channels`, { name: 'talk', type: 'voice' })
  ).body.id as string;
  const member = async (username: string) => {
    const who = await register(username);
    const code = (await call(owner, 'POST', `/api/servers/${club.id}/invites`, {})).body.code as string;
    expect((await call(who, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
    return who;
  };
  const events = (who: Account) => call(who, 'GET', `/api/servers/${club.id}/events`);
  const create = (who: Account, payload: object) =>
    call(who, 'POST', `/api/servers/${club.id}/events`, payload);
  const interest = (who: Account, eventId: string, interested: boolean) =>
    call(who, 'PUT', `/api/servers/${club.id}/events/${eventId}/interest`, { interested });
  /** A phone that gets this account's pushes. */
  const phone = async (who: Account, name: string) => {
    const keys = createECDH('prime256v1');
    keys.generateKeys();
    const endpoint = `https://push.test/${name}`;
    const subscription = {
      endpoint,
      keys: {
        p256dh: keys.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
      rules: {},
    };
    expect((await call(who, 'PUT', '/api/push/subscription', subscription)).status).toBe(200);
    return endpoint;
  };
  /** Orbit open on a PC: the alerts it receives. */
  const online = async (who: Account) => {
    const address = server.app.server.listening ? null : await server.start();
    const origin = address ?? `http://127.0.0.1:${(server.app.server.address() as { port: number }).port}`;
    const alerts: ServerEventAlert[] = [];
    const socket = connect(origin, { extraHeaders: { cookie: who.cookie }, transports: ['websocket'] });
    sockets.push(socket);
    socket.on('server-event:alert', (alert: ServerEventAlert) => alerts.push(alert));
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });
    return alerts;
  };
  const done = async () => {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  };
  return { server, call, owner, club, voice, member, events, create, interest, phone, online, pushed, done };
}

const soon = (offset = HOUR) => Date.now() + offset;

test('owners, admins and roles with "Can make events" plan events; what they save is checked', async () => {
  const ctx = await host('rules');
  try {
    const amy = await ctx.member('rules_amy');
    const ben = await ctx.member('rules_ben');
    const outsider = await (async () => {
      const response = await ctx.server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { host: 'localhost' },
        payload: { username: 'rules_out', displayName: 'out', password: 'test-password-123' },
      });
      return {
        id: response.json().user.id,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    })();
    const party = {
      title: 'Game night',
      description: 'Bring snacks',
      startsAt: soon(),
      channelId: ctx.voice,
    };

    // A member without the role can't; someone outside the server can't even look.
    expect((await ctx.create(amy, party)).status).toBe(403);
    expect((await ctx.events(outsider)).status).toBe(403);

    // Checked: lengths, a start ahead and within a year, an end after it, one voice channel of this server or a place.
    const text = ctx.club.channelId;
    const elsewhere = (await ctx.call(ctx.owner, 'POST', '/api/servers', { name: 'Other' })).body
      .id as string;
    const otherVoice = (
      await ctx.call(ctx.owner, 'POST', `/api/servers/${elsewhere}/channels`, { name: 'v', type: 'voice' })
    ).body.id as string;
    for (const wrong of [
      { ...party, title: 'x'.repeat(101) },
      { ...party, title: '   ' },
      { ...party, description: 'x'.repeat(1001) },
      { ...party, startsAt: Date.now() - 1000 },
      { ...party, startsAt: Date.now() + 367 * DAY },
      { ...party, endsAt: party.startsAt - 1 },
      { ...party, channelId: text },
      { ...party, channelId: otherVoice },
      { ...party, channelId: null },
      { ...party, place: 'The park' },
      { ...party, channelId: null, place: 'x'.repeat(101) },
      { ...party, extra: true },
    ])
      expect((await ctx.create(ctx.owner, wrong)).status).toBe(400);

    const made = await ctx.create(ctx.owner, party);
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({
      title: 'Game night',
      description: 'Bring snacks',
      channelId: ctx.voice,
      place: null,
      endsAt: null,
      createdBy: ctx.owner.id,
      interestedIds: [],
    });
    const outside = await ctx.create(ctx.owner, {
      title: 'Picnic',
      startsAt: soon(2 * HOUR),
      endsAt: soon(4 * HOUR),
      place: '  The park  ',
    });
    expect(outside.body).toMatchObject({ place: 'The park', channelId: null, description: '' });

    // "Can make events": a role an admin ticks lets its members plan events.
    const planners = (
      await ctx.call(ctx.owner, 'POST', `/api/servers/${ctx.club.id}/roles`, { name: 'Planners' })
    ).body.id as string;
    expect(
      (await ctx.call(ctx.owner, 'PATCH', `/api/servers/${ctx.club.id}/roles/${planners}`, { events: true }))
        .body,
    ).toMatchObject({ events: true });
    expect(
      (await ctx.call(amy, 'PATCH', `/api/servers/${ctx.club.id}/roles/${planners}`, { events: true }))
        .status,
    ).toBe(403);
    await ctx.call(ctx.owner, 'PUT', `/api/servers/${ctx.club.id}/roles/${planners}/members/${amy.id}`);
    const amys = await ctx.create(amy, { ...party, title: 'Amy’s quiz' });
    expect(amys.status).toBe(200);

    // Changing and cancelling: whoever made it, owners and admins — nobody else.
    const url = `/api/servers/${ctx.club.id}/events/${amys.body.id}`;
    const edit = { title: 'Amy’s big quiz', startsAt: amys.body.startsAt, channelId: ctx.voice };
    expect((await ctx.call(ben, 'PUT', url, edit)).status).toBe(403);
    expect((await ctx.call(ben, 'DELETE', url)).status).toBe(403);
    expect((await ctx.call(amy, 'PUT', url, edit)).body.title).toBe('Amy’s big quiz');
    const ownersEvent = `/api/servers/${ctx.club.id}/events/${made.body.id}`;
    expect((await ctx.call(amy, 'PUT', ownersEvent, party)).status).toBe(403);
    // 0.81.1 (security): once the role is gone, Amy can't move (re-announce) or cancel even her own event.
    const unassign = `/api/servers/${ctx.club.id}/roles/${planners}/members/${amy.id}`;
    expect((await ctx.call(ctx.owner, 'DELETE', unassign)).status).toBe(200);
    expect((await ctx.call(amy, 'PUT', url, { ...edit, startsAt: soon(3 * HOUR) })).status).toBe(403);
    expect((await ctx.call(amy, 'DELETE', url)).status).toBe(403);
    expect((await ctx.call(ctx.owner, 'PUT', url, { ...edit, title: 'Quiz' })).body.title).toBe('Quiz');
    expect((await ctx.call(ctx.owner, 'DELETE', url)).status).toBe(200);
    expect((await ctx.call(ctx.owner, 'DELETE', url)).status).toBe(404);

    // Everyone in the server sees the list, by start.
    expect(((await ctx.events(ben)).body as ServerEvent[]).map((event) => event.title)).toEqual([
      'Game night',
      'Picnic',
    ]);
  } finally {
    await ctx.done();
  }
});

test('Interested is each member’s own toggle, and only members still in the server count', async () => {
  const ctx = await host('interest');
  try {
    const amy = await ctx.member('interest_amy');
    const ben = await ctx.member('interest_ben');
    const event = (await ctx.create(ctx.owner, { title: 'Movie', startsAt: soon(), channelId: ctx.voice }))
      .body;
    expect((await ctx.interest(amy, event.id, true)).body.interestedIds).toEqual([amy.id]);
    expect((await ctx.interest(amy, event.id, true)).body.interestedIds).toEqual([amy.id]);
    expect((await ctx.interest(ben, event.id, true)).body.interestedIds).toEqual([amy.id, ben.id]);
    expect((await ctx.interest(amy, event.id, false)).body.interestedIds).toEqual([ben.id]);
    // Ben leaves the server.
    expect((await ctx.call(ben, 'DELETE', `/api/servers/${ctx.club.id}/members/${ben.id}`)).status).toBe(200);
    const after = ((await ctx.events(ctx.owner)).body as ServerEvent[])[0];
    expect(after.interestedIds).not.toContain(ben.id);
    expect((await ctx.interest(ben, event.id, true)).status).toBe(403);
  } finally {
    await ctx.done();
  }
});

test('the host tells interested people once when an event starts, and when one is cancelled', async () => {
  const ctx = await host('alerts');
  try {
    const amy = await ctx.member('alerts_amy');
    const ben = await ctx.member('alerts_ben');
    const cat = await ctx.member('alerts_cat');
    const startsAt = soon();
    const event = (await ctx.create(ctx.owner, { title: 'Raid', startsAt, channelId: ctx.voice })).body;
    await ctx.interest(amy, event.id, true);
    await ctx.interest(ben, event.id, true);
    const amyAlerts = await ctx.online(amy);
    const bensPhone = await ctx.phone(ben, 'ben');
    const catsPhone = await ctx.phone(cat, 'cat');

    ctx.server.runEventSweep(startsAt - 1000);
    ctx.server.runEventSweep(startsAt + 1000);
    await vi.waitFor(() => expect(amyAlerts).toHaveLength(1));
    expect(amyAlerts[0]).toMatchObject({
      kind: 'started',
      eventId: event.id,
      title: 'Raid',
      serverName: 'Club',
    });
    await vi.waitFor(() => expect(ctx.pushed).toEqual([bensPhone]));

    // Once: the next sweeps (and a restart's) say nothing more.
    ctx.server.runEventSweep(startsAt + 60_000);
    ctx.server.runEventSweep(startsAt + 90_000);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(amyAlerts).toHaveLength(1);
    expect(ctx.pushed).not.toContain(catsPhone);
    expect(ctx.pushed).toHaveLength(1);

    // A start moved later is announced again when it comes (a phone hears one per event within a few seconds).
    const later = soon(5 * HOUR);
    const moved = await ctx.call(ctx.owner, 'PUT', `/api/servers/${ctx.club.id}/events/${event.id}`, {
      title: 'Raid',
      startsAt: later,
      channelId: ctx.voice,
    });
    expect(moved.status).toBe(200);
    ctx.server.runEventSweep(later + 1000);
    await vi.waitFor(() => expect(amyAlerts).toHaveLength(2));

    // Cancelling tells them too (it's still on), and the event is gone.
    await ctx.call(ctx.owner, 'DELETE', `/api/servers/${ctx.club.id}/events/${event.id}`);
    await vi.waitFor(() => expect(amyAlerts).toHaveLength(3));
    expect(amyAlerts[2]).toMatchObject({ kind: 'cancelled', eventId: event.id });
    await vi.waitFor(() => expect(ctx.pushed).toEqual([bensPhone, bensPhone]));
    expect((await ctx.events(amy)).body).toEqual([]);

    // After a long downtime, an event that's already over isn't announced as starting.
    const missed = (
      await ctx.create(ctx.owner, {
        title: 'Missed',
        startsAt: soon(),
        endsAt: soon(2 * HOUR),
        place: 'Park',
      })
    ).body;
    await ctx.interest(amy, missed.id, true);
    ctx.server.runEventSweep(missed.endsAt + 1000);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(amyAlerts).toHaveLength(3);
  } finally {
    await ctx.done();
  }
});

test('past events stay a week, then the host removes them', async () => {
  const ctx = await host('past');
  try {
    const startsAt = soon();
    const event = (await ctx.create(ctx.owner, { title: 'Talk', startsAt, place: 'Hall' }))
      .body as ServerEvent;
    const plain = (await ctx.create(ctx.owner, { title: 'Later', startsAt: soon(3 * DAY), place: 'Hall' }))
      .body as ServerEvent;
    // No end: "Happening now" for two hours, then past; still listed until a week after that.
    ctx.server.runEventSweep(startsAt + 1000);
    ctx.server.runEventSweep(startsAt + 2 * HOUR + 6 * DAY);
    expect(((await ctx.events(ctx.owner)).body as ServerEvent[]).map((entry) => entry.id)).toEqual([
      event.id,
      plain.id,
    ]);
    ctx.server.runEventSweep(startsAt + 2 * HOUR + 7 * DAY + 1000);
    expect(((await ctx.events(ctx.owner)).body as ServerEvent[]).map((entry) => entry.id)).toEqual([
      plain.id,
    ]);
  } finally {
    await ctx.done();
  }
});
