import { afterAll, beforeAll, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Server as SocketServer, Socket as ServerSocket } from 'socket.io';
import { io as connect, type Socket } from 'socket.io-client';
import { createNexusServer } from './index';
import { createWhiteboards } from './whiteboards';

function removeTestDirectory(path: string) {
  if (dirname(resolve(path)) !== resolve(tmpdir())) throw new Error('Unsafe test directory');
  rmSync(path, { recursive: true, force: true });
}

const dataDir = mkdtempSync(join(tmpdir(), 'nexus-whiteboards-'));
let server: Awaited<ReturnType<typeof createNexusServer>>;
let address = '';
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};
const sockets: Record<string, Socket> = {};
const call = async (who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
  const response = await server.app.inject({ method, url, payload, headers: { cookie: cookies[who] } });
  return response.json() as any;
};
const next = <T>(socket: Socket, name: string, ms = 3000, wanted: (value: T) => boolean = () => true) =>
  new Promise<T | null>((done) => {
    const timer = setTimeout(() => (socket.off(name, on), done(null)), ms);
    const on = (value: T) => {
      if (!wanted(value)) return;
      clearTimeout(timer);
      socket.off(name, on);
      done(value);
    };
    socket.on(name, on);
  });
const joinBoard = (socket: Socket, scope: object) =>
  new Promise<any>((done) => {
    const timer = setTimeout(() => done(null), 1500);
    socket.emit('board:join', scope, (value: unknown) => (clearTimeout(timer), done(value)));
  });
const stroke = (id: string, points: [number, number][]) => ({
  id,
  color: '#2563EB',
  size: 6,
  tool: 'pen',
  points,
});

beforeAll(async () => {
  server = await createNexusServer({ dataDir, port: 0 });
  for (const name of ['owner', 'member', 'outsider']) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: name, displayName: name, password: 'test-password-123' },
    });
    expect(response.statusCode).toBe(200);
    cookies[name] = String(response.headers['set-cookie']).split(';')[0];
    ids[name] = response.json().user.id;
  }
  address = await server.start();
  for (const name of ['owner', 'member', 'outsider']) {
    sockets[name] = connect(address, { extraHeaders: { cookie: cookies[name] }, transports: ['websocket'] });
    await new Promise<void>(
      (done, fail) => (
        sockets[name].once('connect', () => done()),
        sockets[name].once('connect_error', fail)
      ),
    );
  }
});

afterAll(async () => {
  for (const socket of Object.values(sockets)) socket.disconnect();
  await server?.stop();
  removeTestDirectory(dataDir);
});

test('0.67.4: whiteboards — everyone in the chat draws without asking; lines reach everyone; outsiders stay out', async () => {
  const made = await call('owner', 'POST', '/api/servers', { name: 'Boards' });
  const serverId = made.id ?? made.server?.id;
  const invite = await call('owner', 'POST', `/api/servers/${serverId}/invites`, {});
  await call('member', 'POST', `/api/invites/${invite.code}/join`, {});
  const channelId = (await call('owner', 'GET', '/api/bootstrap')).servers[0].channels[0].id;
  const scope = { type: 'channel', id: channelId };

  expect(await joinBoard(sockets.owner, scope)).toMatchObject({ moderator: true, strokes: [], open: true });
  // An app from before 0.67.4 decides from `drawers`, so whoever joins is on it.
  expect(await joinBoard(sockets.member, scope)).toMatchObject({
    moderator: false,
    open: true,
    drawers: [ids.owner, ids.member],
    requests: [],
  });
  expect(await joinBoard(sockets.outsider, scope)).toBeNull();
  // An outsider's line goes nowhere.
  const outsiderLine = next(sockets.owner, 'board:points', 600);
  sockets.outsider.emit('board:points', { ...scope, stroke: stroke('outsider01', [[0.1, 0.1]]) });
  expect(await outsiderLine).toBeNull();

  // The member's line reaches the owner straight away (no asking), chunk by chunk, and a late joiner gets the whole line.
  const first = next<any>(sockets.owner, 'board:points');
  sockets.member.emit('board:points', {
    ...scope,
    stroke: stroke('memberline2', [
      [0.2, 0.2],
      [0.3, 0.3],
    ]),
  });
  expect((await first)?.stroke).toMatchObject({
    id: 'memberline2',
    points: [
      [0.2, 0.2],
      [0.3, 0.3],
    ],
    // Session 1 (#27): the host says who drew it.
    by: ids.member,
  });
  const second = next<any>(sockets.owner, 'board:points');
  sockets.member.emit('board:points', { ...scope, stroke: stroke('memberline2', [[0.4, 0.4]]) });
  await second;
  // Nobody can add to someone else's line by reusing its id (not even a moderator).
  const hijack = next(sockets.member, 'board:points', 600);
  sockets.owner.emit('board:points', { ...scope, stroke: stroke('memberline2', [[0.9, 0.9]]) });
  expect(await hijack).toBeNull();
  sockets.owner.emit('board:leave', scope);
  const again = await joinBoard(sockets.owner, scope);
  expect(again.strokes).toEqual([
    {
      ...stroke('memberline2', [
        [0.2, 0.2],
        [0.3, 0.3],
        [0.4, 0.4],
      ]),
      by: ids.member,
    },
  ]);

  // Points outside the board are refused; only moderators clear.
  const outside = next(sockets.owner, 'board:points', 600);
  sockets.member.emit('board:points', { ...scope, stroke: stroke('memberline3', [[2, 2]]) });
  expect(await outside).toBeNull();
  const notCleared = next(sockets.owner, 'board:strokes', 600);
  sockets.member.emit('board:clear', scope);
  expect(await notCleared).toBeNull();
  const cleared = next<any>(sockets.member, 'board:strokes');
  sockets.owner.emit('board:clear', scope);
  expect(await cleared).toMatchObject({ strokes: [] });
});

test('0.68.5: someone removed from a server stops getting its whiteboards straight away', async () => {
  const made = await call('owner', 'POST', '/api/servers', { name: 'Boards two' });
  const serverId = made.id ?? made.server?.id;
  const invite = await call('owner', 'POST', `/api/servers/${serverId}/invites`, {});
  await call('member', 'POST', `/api/invites/${invite.code}/join`, {});
  const servers = (await call('owner', 'GET', '/api/bootstrap')).servers as {
    id: string;
    channels: { id: string }[];
  }[];
  const scope = { type: 'channel', id: servers.find((entry) => entry.id === serverId)!.channels[0].id };
  expect(await joinBoard(sockets.owner, scope)).toMatchObject({ moderator: true });
  expect(await joinBoard(sockets.member, scope)).toMatchObject({ open: true });
  const before = next(sockets.member, 'board:points');
  sockets.owner.emit('board:points', { ...scope, stroke: stroke('beforeline1', [[0.1, 0.1]]) });
  expect(await before).not.toBeNull();

  const removed = await server.app.inject({
    method: 'DELETE',
    url: `/api/servers/${serverId}/members/${ids.member}`,
    headers: { cookie: cookies.owner },
  });
  expect(removed.statusCode).toBe(200);
  // Before 0.68.5 the board kept sending to them until they reconnected.
  const after = next(sockets.member, 'board:points', 800);
  sockets.owner.emit('board:points', { ...scope, stroke: stroke('afterline01', [[0.2, 0.2]]) });
  expect(await after).toBeNull();
});

test('0.81.1 (security): a timeout or a read-only channel stops drawing; the board can still be watched', async () => {
  const made = await call('owner', 'POST', '/api/servers', { name: 'Boards three' });
  const serverId = made.id as string;
  const invite = await call('owner', 'POST', `/api/servers/${serverId}/invites`, {});
  await call('member', 'POST', `/api/invites/${invite.code}/join`, {});
  const scope = { type: 'channel', id: made.channelId as string };
  await call('owner', 'PUT', `/api/servers/${serverId}/timeouts/${ids.member}`, { minutes: 60 });
  expect(await joinBoard(sockets.owner, scope)).toMatchObject({ moderator: true, open: true });
  // Timed out: the board opens to watch, not to draw (and an app from before 0.67.4 isn't told they may draw).
  expect(await joinBoard(sockets.member, scope)).toMatchObject({ moderator: false, open: false, drawers: [ids.owner] });
  const muted = next(sockets.owner, 'board:points', 600);
  sockets.member.emit('board:points', { ...scope, stroke: stroke('mutedline1', [[0.1, 0.1]]) });
  expect(await muted).toBeNull();
  const asked = next(sockets.owner, 'board:people', 600);
  sockets.member.emit('board:request', scope);
  expect(await asked).toBeNull();

  // The timeout over, they draw again.
  await call('owner', 'DELETE', `/api/servers/${serverId}/timeouts/${ids.member}`);
  const back = next<any>(sockets.owner, 'board:points');
  sockets.member.emit('board:points', { ...scope, stroke: stroke('backline01', [[0.2, 0.2]]) });
  expect((await back)?.stroke).toMatchObject({ id: 'backline01', by: ids.member });

  // A read-only channel: only its owners and admins draw on its board.
  await call('owner', 'PUT', `/api/channels/${scope.id}/mode`, { readOnly: true });
  const readOnly = next(sockets.owner, 'board:points', 600);
  sockets.member.emit('board:points', { ...scope, stroke: stroke('readonly01', [[0.3, 0.3]]) });
  expect(await readOnly).toBeNull();
  const staff = next<any>(sockets.member, 'board:points');
  sockets.owner.emit('board:points', { ...scope, stroke: stroke('staffline1', [[0.4, 0.4]]) });
  expect((await staff)?.stroke).toMatchObject({ id: 'staffline1', by: ids.owner });
});

test("0.81.1 (security): a block stops drawing on, clearing and loading the direct chat's board", async () => {
  await call('owner', 'POST', '/api/friends/requests', { username: 'member' });
  await call('member', 'POST', `/api/friends/${ids.owner}/accept`);
  const dm = await call('owner', 'POST', '/api/conversations', { userIds: [ids.member] });
  const scope = { type: 'conversation', id: dm.id as string };
  expect(await joinBoard(sockets.owner, scope)).toMatchObject({ moderator: true, open: true });
  expect(await joinBoard(sockets.member, scope)).toMatchObject({ moderator: true, open: true });
  const drawn = next(sockets.member, 'board:points');
  sockets.owner.emit('board:points', { ...scope, stroke: stroke('ownerline1', [[0.1, 0.1]]) });
  expect(await drawn).not.toBeNull();

  await call('owner', 'POST', `/api/blocks/${ids.member}`);
  try {
    sockets.member.emit('board:leave', scope);
    expect(await joinBoard(sockets.member, scope)).toMatchObject({ moderator: false, open: false });
    const points = next(sockets.owner, 'board:points', 600);
    sockets.member.emit('board:points', { ...scope, stroke: stroke('blocked001', [[0.2, 0.2]]) });
    expect(await points).toBeNull();
    // Both people in a DM moderate its board, but not once one of them is blocked.
    const wiped = next(sockets.owner, 'board:strokes', 600);
    sockets.member.emit('board:clear', scope);
    sockets.member.emit('board:load', { ...scope, strokes: [stroke('loadline01', [[0.5, 0.5]])] });
    expect(await wiped).toBeNull();
    sockets.owner.emit('board:leave', scope);
    expect((await joinBoard(sockets.owner, scope)).strokes).toMatchObject([{ id: 'ownerline1', by: ids.owner }]);
  } finally {
    await call('owner', 'DELETE', `/api/blocks/${ids.member}`);
  }
});


/** A board host with no real connections: one fake socket whose rooms are tracked, to test what's kept in memory. */
function fakeBoards() {
  const rooms = new Map<string, Set<string>>();
  const fakeIo = { to: () => ({ emit() {} }), sockets: { adapter: { rooms } } } as unknown as SocketServer;
  const boards = createWhiteboards(fakeIo, { access: () => true, moderator: () => false, mayDraw: () => true });
  const handlers: Record<string, (raw: unknown, reply?: (value: any) => void) => void> = {};
  const fakeSocket = {
    on: (name: string, handler: (typeof handlers)[string]) => (handlers[name] = handler),
    join: (name: string) => rooms.set(name, new Set(['socket-1'])),
    leave: (name: string) => rooms.delete(name),
    to: () => ({ emit() {} }),
  } as unknown as ServerSocket;
  boards.attach(fakeSocket, randomUUID());
  const open = (scope: object) => {
    let state: any = null;
    handlers['board:join'](scope, (value) => (state = value));
    return state;
  };
  const draw = (scope: object, id: string, count: number) =>
    handlers['board:points']({
      ...scope,
      stroke: stroke(id, Array.from({ length: count }, () => [0.5, 0.5] as [number, number])),
    });
  const leave = (scope: object) => handlers['board:leave'](scope);
  return { boards, rooms, open, draw, leave };
}

test('0.81.1 (security): a board nobody has had open for 10 minutes is dropped; an open one is kept', () => {
  const { boards, open, draw, leave } = fakeBoards();
  try {
    const kept = { type: 'channel', id: randomUUID() };
    const left = { type: 'channel', id: randomUUID() };
    open(kept);
    open(left);
    draw(kept, 'keptline01', 3);
    draw(left, 'leftline01', 3);
    leave(left);
    const start = Date.now();
    boards.sweep(start);
    boards.sweep(start + 9 * 60_000);
    // Opening it again starts the 10 minutes over.
    expect(open(left).strokes).toHaveLength(1);
    leave(left);
    boards.sweep(start + 10 * 60_000);
    boards.sweep(start + 19 * 60_000);
    expect(open(left).strokes).toHaveLength(1);
    leave(left);
    boards.sweep(start + 20 * 60_000);
    boards.sweep(start + 30 * 60_000);
    expect(open(left).strokes).toEqual([]);
    expect(open(kept).strokes).toHaveLength(1);
  } finally {
    boards.close();
  }
});

test('0.81.1 (security): the points on all boards together are capped', () => {
  const { boards, open, draw } = fakeBoards();
  try {
    // Ten full boards: 2,000,000 points.
    for (let index = 0; index < 10; index++) {
      const scope = { type: 'channel', id: randomUUID() };
      open(scope);
      for (let chunk = 0; chunk < 500; chunk++) draw(scope, `full${index}x${chunk}`, 400);
      expect(open(scope).strokes).toHaveLength(500);
    }
    const another = { type: 'channel', id: randomUUID() };
    open(another);
    draw(another, 'onemore001', 1);
    expect(open(another).strokes).toEqual([]);
  } finally {
    boards.close();
  }
}, 30_000);

test('0.81.1 (security): at most 500 boards are kept; past that a new one opens empty, to watch only', () => {
  const { boards, rooms, open, draw } = fakeBoards();
  try {
    for (let count = 0; count < 500; count++) open({ type: 'conversation', id: randomUUID() });
    const tooMany = { type: 'conversation', id: randomUUID() };
    expect(open(tooMany)).toMatchObject({ strokes: [], open: false, moderator: false });
    expect(rooms.has(`board:conversation:${tooMany.id}`)).toBe(false);
    draw(tooMany, 'toomany001', 1);
    expect(open(tooMany).strokes).toEqual([]);
  } finally {
    boards.close();
  }
});
