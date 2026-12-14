import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomServiceClient, TokenVerifier } from 'livekit-server-sdk';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import type { VoiceRoomState } from '../shared/types';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type NexusServer = Awaited<ReturnType<typeof createNexusServer>>;
type Account = { id: string; cookie: string };

async function request(server: NexusServer, method: string, url: string, cookie?: string, payload?: object) {
  const response = await server.app.inject({
    method: method as 'GET',
    url,
    headers: { host: 'localhost', ...(cookie ? { cookie } : {}) },
    payload,
  });
  return { status: response.statusCode, body: response.json() as any };
}

async function register(server: NexusServer, username: string): Promise<Account> {
  const response = await server.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { host: 'localhost' },
    payload: { username, displayName: username, password: 'test-password-123' },
  });
  expect(response.statusCode).toBe(200);
  return {
    id: response.json().user.id as string,
    cookie: response.headers['set-cookie']!.toString().split(';')[0],
  };
}

/** Collects every voice event a socket receives, from the moment it connects. */
function connectRecorder(address: string, cookie: string, sockets: Socket[]) {
  const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
  sockets.push(socket);
  const states: VoiceRoomState[] = [];
  const snapshot = new Promise<VoiceRoomState[]>((resolve) => socket.once('voice:snapshot', resolve));
  socket.on('voice:state', (state: VoiceRoomState) => states.push(state));
  const connected = new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  return { socket, states, snapshot, connected };
}

function nextState(
  recorder: { socket: Socket },
  match: (state: VoiceRoomState) => boolean,
  label = 'voice:state',
) {
  return new Promise<VoiceRoomState>((resolve, reject) => {
    const onState = (state: VoiceRoomState) => {
      if (!match(state)) return;
      clearTimeout(timer);
      recorder.socket.off('voice:state', onState);
      resolve(state);
    };
    const timer = setTimeout(() => {
      recorder.socket.off('voice:state', onState);
      reject(new Error(`${label} was not delivered`));
    }, 4_000);
    recorder.socket.on('voice:state', onState);
  });
}

// Any acknowledged event proves that everything the server sent earlier on this socket has arrived.
async function roundTrip(socket: Socket) {
  expect(await socket.emitWithAck('call:join', { type: 'channel', id: 'not-a-room' })).toEqual({
    error: 'Invalid call',
  });
}

const flags = { muted: false, deafened: false, cameraOn: false, screenSharing: false };

test('voice presence reaches only people who may see the room, applies voice:self, and drops floods silently', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-voice-presence-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  try {
    const [owner, member, hidden] = await Promise.all(
      ['voiceowner', 'voicemember', 'voicehidden'].map((name) => register(server, name)),
    );
    const created = await request(server, 'POST', '/api/servers', owner.cookie, { name: 'Voice test' });
    const serverId = created.body.id as string;
    const invite = await request(server, 'POST', `/api/servers/${serverId}/invites`, owner.cookie, {});
    for (const person of [member, hidden])
      expect(
        (await request(server, 'POST', `/api/invites/${invite.body.code}/join`, person.cookie)).status,
      ).toBe(200);
    const voiceId = (
      await request(server, 'POST', `/api/servers/${serverId}/channels`, owner.cookie, {
        name: 'lounge',
        type: 'voice',
      })
    ).body.id as string;
    const permissionsUrl = `/api/channels/${voiceId}/permissions`;
    expect(
      (
        await request(server, 'PUT', permissionsUrl, owner.cookie, {
          subjectType: 'member',
          subjectId: hidden.id,
          view: 'deny',
        })
      ).status,
    ).toBe(200);
    const conversationId = (
      await request(server, 'POST', '/api/conversations', owner.cookie, { userIds: [member.id] })
    ).body.id as string;

    const address = await server.start();
    const ownerSide = connectRecorder(address, owner.cookie, sockets);
    const memberSide = connectRecorder(address, member.cookie, sockets);
    const hiddenSide = connectRecorder(address, hidden.cookie, sockets);
    await Promise.all([ownerSide.connected, memberSide.connected, hiddenSide.connected]);
    expect(await memberSide.snapshot).toEqual([]);

    // A voice channel: members who can view it see who is inside; others see nothing.
    const channelJoined = nextState(
      memberSide,
      (state) => state.id === voiceId && state.members.length === 1,
    );
    const ownerAck = await ownerSide.socket.emitWithAck('call:join', { type: 'channel', id: voiceId });
    expect(ownerAck).toEqual({ peers: [], participants: [] });
    expect(await channelJoined).toEqual({
      type: 'channel',
      id: voiceId,
      members: [{ userId: owner.id, ...flags, joinedAt: expect.any(Number) }],
    });
    await roundTrip(hiddenSide.socket);
    expect(hiddenSide.states.filter((state) => state.id === voiceId)).toEqual([]);

    // call:join acknowledges who the other peers are.
    const memberAck = await memberSide.socket.emitWithAck('call:join', { type: 'channel', id: voiceId });
    expect(memberAck).toEqual({
      peers: [ownerSide.socket.id],
      participants: [{ peerId: ownerSide.socket.id, userId: owner.id }],
    });
    await vi.waitFor(() =>
      expect(memberSide.states.at(-1)?.members.map((entry) => entry.userId)).toEqual([owner.id, member.id]),
    );

    // voice:self updates flags for present people only.
    const muted = nextState(memberSide, (state) => state.members.some((entry) => entry.muted));
    ownerSide.socket.emit('voice:self', {
      type: 'channel',
      id: voiceId,
      ...flags,
      muted: true,
      deafened: true,
    });
    expect((await muted).members[0]).toMatchObject({ userId: owner.id, muted: true, deafened: true });
    const countBefore = memberSide.states.length;
    hiddenSide.socket.emit('voice:self', { type: 'channel', id: voiceId, ...flags, cameraOn: true });
    ownerSide.socket.emit('voice:self', { type: 'channel', id: voiceId, ...flags, muted: true, extra: 1 });
    ownerSide.socket.emit('voice:self', { type: 'channel', id: voiceId, muted: 'yes' });
    await roundTrip(hiddenSide.socket);
    await roundTrip(ownerSide.socket);
    await roundTrip(memberSide.socket);
    expect(memberSide.states.length).toBe(countBefore);

    // Snapshots on connection follow the same visibility.
    const lateMember = connectRecorder(address, member.cookie, sockets);
    const lateHidden = connectRecorder(address, hidden.cookie, sockets);
    await Promise.all([lateMember.connected, lateHidden.connected]);
    expect(await lateMember.snapshot).toEqual([
      {
        type: 'channel',
        id: voiceId,
        members: [
          { userId: owner.id, ...flags, muted: true, deafened: true, joinedAt: expect.any(Number) },
          { userId: member.id, ...flags, joinedAt: expect.any(Number) },
        ],
      },
    ]);
    expect(await lateHidden.snapshot).toEqual([]);

    // Gaining or losing view of the channel sends that room's state to the person.
    const revealed = nextState(hiddenSide, (state) => state.id === voiceId);
    await request(server, 'PUT', permissionsUrl, owner.cookie, {
      subjectType: 'member',
      subjectId: hidden.id,
      view: 'inherit',
    });
    expect((await revealed).members).toHaveLength(2);
    const concealed = nextState(hiddenSide, (state) => state.id === voiceId);
    await request(server, 'PUT', permissionsUrl, owner.cookie, {
      subjectType: 'member',
      subjectId: hidden.id,
      view: 'deny',
    });
    expect(await concealed).toEqual({ type: 'channel', id: voiceId, members: [] });

    // A conversation call is visible to its members only.
    const conversationJoined = nextState(memberSide, (state) => state.id === conversationId);
    await ownerSide.socket.emitWithAck('call:join', { type: 'conversation', id: conversationId });
    expect(await conversationJoined).toMatchObject({
      type: 'conversation',
      id: conversationId,
      members: [{ userId: owner.id }],
    });
    await roundTrip(hiddenSide.socket);
    expect(hiddenSide.states.filter((state) => state.id === conversationId)).toEqual([]);
    const outsiderLate = connectRecorder(address, hidden.cookie, sockets);
    await outsiderLate.connected;
    expect(await outsiderLate.snapshot).toEqual([]);

    // Floods of voice:self and voice:sync are dropped silently and never touch the call: limiter.
    const floodStart = memberSide.states.length;
    for (let index = 0; index < 60; index++)
      ownerSide.socket.emit('voice:self', { type: 'channel', id: voiceId, ...flags, muted: index % 2 === 0 });
    for (let index = 0; index < 30; index++)
      ownerSide.socket.emit('voice:sync', { type: 'channel', id: voiceId });
    await roundTrip(ownerSide.socket);
    await roundTrip(memberSide.socket);
    const flood = memberSide.states.slice(floodStart).filter((state) => state.id === voiceId);
    expect(flood.length).toBeGreaterThan(0);
    expect(flood.length).toBeLessThanOrEqual(40);
    expect(ownerSide.socket.connected).toBe(true);

    // Leaving empties the room for everyone watching it.
    const emptied = nextState(memberSide, (state) => state.id === voiceId && state.members.length === 0);
    memberSide.socket.emit('call:leave', { type: 'channel', id: voiceId });
    ownerSide.socket.disconnect();
    expect(await emptied).toEqual({ type: 'channel', id: voiceId, members: [] });
    expect(server.database.sqlite.prepare('SELECT COUNT(*) AS n FROM conversation_calls').get()).toEqual({
      n: 1,
    });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 20_000);

test('a voice:self sent just before the server sees the join is applied when the person arrives', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-voice-pending-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  try {
    const [alice, bob] = await Promise.all(
      ['pendingalice', 'pendingbob'].map((name) => register(server, name)),
    );
    const conversationId = (
      await request(server, 'POST', '/api/conversations', alice.cookie, { userIds: [bob.id] })
    ).body.id as string;
    const address = await server.start();
    const aliceSide = connectRecorder(address, alice.cookie, sockets);
    const bobSide = connectRecorder(address, bob.cookie, sockets);
    await Promise.all([aliceSide.connected, bobSide.connected]);
    aliceSide.socket.emit('voice:self', { type: 'conversation', id: conversationId, ...flags, muted: true });
    await roundTrip(aliceSide.socket);
    await roundTrip(bobSide.socket);
    expect(bobSide.states).toEqual([]);
    const joined = nextState(bobSide, (state) => state.members.length === 1);
    await aliceSide.socket.emitWithAck('call:join', { type: 'conversation', id: conversationId });
    expect((await joined).members[0]).toMatchObject({ userId: alice.id, muted: true, deafened: false });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 15_000);

test('SFU presence follows LiveKit listings, voice:sync, and missing rooms', async () => {
  const config = {
    httpUrl: 'http://127.0.0.1:7880',
    wsUrl: 'ws://127.0.0.1:7880',
    apiKey: 'voice-presence-test-key',
    apiSecret: 'voice-presence-test-secret-long-enough-for-jwt',
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-voice-sfu-'));
  const listRooms = vi.spyOn(RoomServiceClient.prototype, 'listRooms').mockResolvedValue([]);
  const listParticipants = vi.spyOn(RoomServiceClient.prototype, 'listParticipants').mockResolvedValue([]);
  vi.spyOn(RoomServiceClient.prototype, 'removeParticipant').mockResolvedValue();
  const server = await createNexusServer({ dataDir, port: 0, livekit: config, callEndGraceMs: 200 });
  const sockets: Socket[] = [];
  try {
    const [alice, bob] = await Promise.all(['sfualice', 'sfubob'].map((name) => register(server, name)));
    const conversationId = (
      await request(server, 'POST', '/api/conversations', alice.cookie, { userIds: [bob.id] })
    ).body.id as string;
    const ticket = await request(
      server,
      'POST',
      `/api/calls/conversation/${conversationId}/token`,
      alice.cookie,
    );
    expect(ticket.status).toBe(200);
    const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(ticket.body.token);
    const roomName = `nexus-conversation-${conversationId}`;
    listRooms.mockResolvedValue([{ name: roomName }] as never);
    listParticipants.mockResolvedValue([{ identity: claims.sub, metadata: claims.metadata }] as never);

    const address = await server.start();
    const aliceSide = connectRecorder(address, alice.cookie, sockets);
    const bobSide = connectRecorder(address, bob.cookie, sockets);
    await Promise.all([aliceSide.connected, bobSide.connected]);
    const joined = nextState(bobSide, (state) => state.members.length === 1);
    aliceSide.socket.emit('voice:self', {
      type: 'conversation',
      id: conversationId,
      ...flags,
      cameraOn: true,
    });
    aliceSide.socket.emit('voice:sync', { type: 'conversation', id: conversationId });
    expect(await joined).toMatchObject({
      type: 'conversation',
      id: conversationId,
      members: [{ userId: alice.id, cameraOn: true }],
    });
    expect(listParticipants).toHaveBeenCalledWith(roomName);
    const history = await request(server, 'GET', `/api/messages/conversation/${conversationId}`, bob.cookie);
    expect(history.body.messages).toMatchObject([
      { kind: 'call', author: { id: alice.id }, call: { endedAt: null, participantIds: [alice.id] } },
    ]);

    // A room LiveKit no longer knows (404) counts as empty.
    listParticipants.mockRejectedValue(Object.assign(new Error('room not found'), { status: 404 }));
    const left = nextState(bobSide, (state) => state.members.length === 0);
    aliceSide.socket.emit('voice:sync', { type: 'conversation', id: conversationId });
    expect(await left).toEqual({ type: 'conversation', id: conversationId, members: [] });
    await vi.waitFor(
      async () => {
        const page = await request(server, 'GET', `/api/messages/conversation/${conversationId}`, bob.cookie);
        expect(page.body.messages[0].call.endedAt).toEqual(expect.any(Number));
      },
      { timeout: 4_000 },
    );
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    vi.restoreAllMocks();
    removeTestTempDirectory(dataDir);
  }
}, 20_000);
