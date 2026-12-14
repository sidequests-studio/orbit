// 0.81.1 (security): caps on a server's channels and roles (templates too), a server's sounds only for its members,
// a voice channel's user limit held as a hard cap in the call server, one seat per account in a direct (mesh) call,
// and LiveKit keeping a member who hasn't accepted the server rules to listening.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomServiceClient, TokenVerifier } from 'livekit-server-sdk';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Account = { id: string; cookie: string };
const livekit = {
  httpUrl: 'http://127.0.0.1:7880',
  wsUrl: 'ws://127.0.0.1:7880',
  apiKey: 'test-key',
  apiSecret: 'test-secret-long-enough-for-jwt-signing',
};

async function withHost(
  prefix: string,
  run: (kit: ReturnType<typeof tools>) => Promise<void>,
  withLivekit = false,
) {
  const dataDir = mkdtempSync(join(tmpdir(), `orbit-${prefix}-`));
  const server = await createNexusServer({ dataDir, port: 0, ...(withLivekit ? { livekit } : {}) });
  try {
    await run(tools(server));
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}

function tools(server: Host) {
  const call = async (who: Account, method: string, url: string, payload?: object) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: { host: 'localhost', cookie: who.cookie },
      ...(payload ? { payload } : {}),
    });
    return {
      status: response.statusCode,
      body: String(response.headers['content-type']).includes('json') ? response.json() : null,
    };
  };
  const register = async (username: string): Promise<Account> => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: 'localhost' },
      payload: { username, displayName: username, password: 'tester-password-1' },
    });
    expect(response.statusCode).toBe(200);
    return { id: response.json().user.id, cookie: String(response.headers['set-cookie']).split(';')[0] };
  };
  const newServer = async (owner: Account, payload: object = { name: 'Club' }) => {
    const created = await call(owner, 'POST', '/api/servers', payload);
    expect(created.status).toBe(200);
    return created.body.id as string;
  };
  const join = async (owner: Account, serverId: string, who: Account) => {
    const code = (await call(owner, 'POST', `/api/servers/${serverId}/invites`, {})).body.code as string;
    expect((await call(who, 'POST', `/api/invites/${code}/join`, {})).status).toBe(200);
  };
  return { server, call, register, newServer, join };
}

test(
  'a server has at most 200 channels and 100 roles, and no template starts one with more',
  () =>
    withHost('caps', async ({ server, call, register, newServer }) => {
      const owner = await register('capowner');
      const serverId = await newServer(owner);
      // It starts with #general: 199 more fit, the next is refused.
      for (let index = 1; index < 200; index++)
        expect(
          (
            await call(owner, 'POST', `/api/servers/${serverId}/channels`, {
              name: `c${index}`,
              type: 'text',
            })
          ).status,
        ).toBe(200);
      expect(
        await call(owner, 'POST', `/api/servers/${serverId}/channels`, { name: 'one-more', type: 'text' }),
      ).toEqual({
        status: 409,
        body: { error: 'A server can have up to 200 channels' },
      });
      for (let index = 0; index < 100; index++)
        expect(
          (await call(owner, 'POST', `/api/servers/${serverId}/roles`, { name: `r${index}` })).status,
        ).toBe(200);
      expect(await call(owner, 'POST', `/api/servers/${serverId}/roles`, { name: 'one-more' })).toEqual({
        status: 409,
        body: { error: 'A server can have up to 100 roles' },
      });

      // A template published before the caps can be bigger; it can't start a server.
      const big = (channels: number, roles: number) =>
        JSON.stringify({
          channels: Array.from({ length: channels }, (_, index) => ({
            name: `c${index}`,
            type: 'text',
            category: 'GENERAL',
            topic: '',
          })),
          roles: Array.from({ length: roles }, (_, index) => ({ name: `r${index}`, tempRooms: false })),
          theme: null,
        });
      const insert = server.database.sqlite.prepare(
        "INSERT INTO server_templates (id, name, description, created_by, server_id, data, created_at) VALUES (?, ?, '', ?, NULL, ?, 0)",
      );
      insert.run('old-channels', 'Old', owner.id, big(201, 1));
      insert.run('old-roles', 'Old', owner.id, big(1, 101));
      insert.run('old-fits', 'Old', owner.id, big(200, 100));
      for (const templateId of ['old-channels', 'old-roles'])
        expect((await call(owner, 'POST', '/api/servers', { name: 'Copy', templateId })).status).toBe(400);
      const copy = await newServer(owner, { name: 'Copy', templateId: 'old-fits' });
      const roles = (await call(owner, 'GET', `/api/servers/${copy}/roles`)).body as unknown[];
      expect(roles).toHaveLength(100);
    }),
  30_000,
); // 300 creates: past the 5 s default while the whole suite runs

test('a server’s sounds can be fetched only by its members; your own sounds stay open to people in your calls', () =>
  withHost('sounds', async ({ call, register, newServer, join }) => {
    const [amy, bob, cal] = await Promise.all(['soundamy', 'soundbob', 'soundcal'].map(register));
    const serverId = await newServer(amy);
    await join(amy, serverId, cal);
    const data = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(13)]).toString('base64');
    const add = (serverOf: string | null) =>
      call(amy, 'POST', '/api/sounds', { serverId: serverOf, name: 'boop', mime: 'audio/mpeg', data });
    const shared = (await add(serverId)).body as { id: string };
    const mine = (await add(null)).body as { id: string };

    expect((await call(cal, 'GET', `/api/sounds/${shared.id}`)).status).toBe(200);
    // An outsider learns nothing, as with server stickers.
    expect(await call(bob, 'GET', `/api/sounds/${shared.id}`)).toEqual({
      status: 404,
      body: { error: 'Sound not found' },
    });
    // Removed from the server: the sound goes with it.
    expect((await call(amy, 'DELETE', `/api/servers/${serverId}/members/${cal.id}`)).status).toBe(200);
    expect((await call(cal, 'GET', `/api/sounds/${shared.id}`)).status).toBe(404);
    // Someone in a DM call plays the sound Amy played there.
    expect((await call(bob, 'GET', `/api/sounds/${mine.id}`)).status).toBe(200);
  }));

test('a voice channel’s user limit is a hard cap in the call server: newest newcomers out, those in stay, staff fit', async () => {
  const listRooms = vi.spyOn(RoomServiceClient.prototype, 'listRooms').mockResolvedValue([]);
  const listParticipants = vi.spyOn(RoomServiceClient.prototype, 'listParticipants').mockResolvedValue([]);
  const removeParticipant = vi.spyOn(RoomServiceClient.prototype, 'removeParticipant').mockResolvedValue();
  try {
    await withHost(
      'voicecap',
      async ({ call, register, newServer, join }) => {
        const owner = await register('capvoiceowner');
        const serverId = await newServer(owner);
        const people = await Promise.all(['capamy', 'capben', 'capcat', 'capdan'].map(register));
        for (const who of people) await join(owner, serverId, who);
        const [amy, ben, cat, dan] = people;
        const voiceId = (
          await call(owner, 'POST', `/api/servers/${serverId}/channels`, { name: 'lounge', type: 'voice' })
        ).body.id as string;
        const roomName = `nexus-channel-${voiceId}`;
        listRooms.mockResolvedValue([{ name: roomName }] as never);
        const limit = (userLimit: number) =>
          call(owner, 'PUT', `/api/channels/${voiceId}/rules`, { userLimit });
        expect((await limit(2)).status).toBe(200);

        // Nobody is in yet, so every ticket passes the check: the race (or a ticket kept for later).
        const participant = async (who: Account, joinedAt: number) => {
          const ticket = await call(who, 'POST', `/api/calls/channel/${voiceId}/token`, {});
          expect(ticket.status).toBe(200);
          const claims = await new TokenVerifier(livekit.apiKey, livekit.apiSecret).verify(ticket.body.token);
          return { identity: claims.sub!, metadata: claims.metadata, joinedAt: BigInt(joinedAt) };
        };
        const [inAmy, inBen, inCat, inOwner, inDan] = await Promise.all([
          participant(amy, 10),
          participant(ben, 20),
          participant(cat, 30),
          participant(owner, 40),
          participant(dan, 50),
        ]);
        // A channel change looks at who is in the voice channels.
        let channels = 0;
        const reconcile = async (listed: object[]) => {
          removeParticipant.mockClear();
          listParticipants.mockResolvedValue(listed as never);
          const before = listParticipants.mock.calls.length;
          const made = await call(owner, 'POST', `/api/servers/${serverId}/channels`, {
            name: `t${++channels}`,
            type: 'text',
          });
          expect(made.status).toBe(200);
          await vi.waitFor(() => expect(listParticipants.mock.calls.length).toBeGreaterThan(before));
          await new Promise((resolve) => setTimeout(resolve, 20));
          return removeParticipant.mock.calls
            .filter(([name]) => name === roomName)
            .map(([, identity]) => identity);
        };

        // Listed out of order: the two who joined first stay, the owner always fits, Cat is one too many.
        expect(await reconcile([inCat, inOwner, inAmy, inBen])).toEqual([inCat.identity]);
        // A higher limit lets Cat back in (the owner counts toward it, as at the door).
        expect((await limit(4)).status).toBe(200);
        expect(await reconcile([inAmy, inBen, inCat, inOwner])).toEqual([]);
        // A lowered limit sends no one out who is already in; a newcomer past it is removed.
        expect((await limit(2)).status).toBe(200);
        expect(await reconcile([inAmy, inBen, inCat, inOwner, inDan])).toEqual([inDan.identity]);
        expect(await reconcile([inAmy, inBen, inCat, inOwner])).toEqual([]);
      },
      true,
    );
  } finally {
    vi.restoreAllMocks();
  }
});

test('one account holds one seat in a direct call: a newer socket takes it over, and four people still fit', () =>
  withHost('meshseat', async ({ server, call, register, newServer, join }) => {
    const owner = await register('seatowner');
    const serverId = await newServer(owner);
    const people = await Promise.all(['seatamy', 'seatben', 'seatcat', 'seatdan'].map(register));
    for (const who of people) await join(owner, serverId, who);
    const [amy, ben, cat, dan] = people;
    const voiceId = (
      await call(owner, 'POST', `/api/servers/${serverId}/channels`, { name: 'lounge', type: 'voice' })
    ).body.id as string;
    const room = { type: 'channel', id: voiceId };
    const address = await server.start();
    const sockets: Socket[] = [];
    const connectAs = async (who: Account) => {
      const socket = connect(address, { extraHeaders: { cookie: who.cookie }, transports: ['websocket'] });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', reject);
      });
      return socket;
    };
    const joinCall = (socket: Socket) => socket.emitWithAck('call:join', room);
    try {
      // Amy joins from five windows in turn: each takes the seat over from the one before.
      const amySockets: Socket[] = [];
      for (let index = 0; index < 5; index++) amySockets.push(await connectAs(amy));
      const removed = new Promise((resolve) => amySockets[0].once('call:removed', resolve));
      for (const socket of amySockets) expect(await joinCall(socket)).toHaveProperty('peers');
      expect(await removed).toEqual(room);
      const ownerSocket = await connectAs(owner);
      expect(await joinCall(ownerSocket)).toMatchObject({ peers: [amySockets[4].id] });
      for (const who of [ben, cat]) expect(await joinCall(await connectAs(who))).toHaveProperty('peers');
      // Four people are in: a fifth is refused.
      expect(await joinCall(await connectAs(dan))).toEqual({
        error: 'This room supports up to four peers. An SFU is required for larger rooms.',
      });
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  }));

test('a member who hasn’t accepted the server rules gets a listen-only call token, and accepting lets them speak', async () => {
  const listRooms = vi.spyOn(RoomServiceClient.prototype, 'listRooms').mockResolvedValue([]);
  const listParticipants = vi.spyOn(RoomServiceClient.prototype, 'listParticipants').mockResolvedValue([]);
  vi.spyOn(RoomServiceClient.prototype, 'removeParticipant').mockResolvedValue();
  const updateParticipant = vi
    .spyOn(RoomServiceClient.prototype, 'updateParticipant')
    .mockResolvedValue({} as never);
  try {
    await withHost(
      'rulesgate',
      async ({ call, register, newServer, join }) => {
        const owner = await register('gateowner');
        const amy = await register('gateamy');
        const serverId = await newServer(owner);
        await join(owner, serverId, amy);
        const voiceId = (
          await call(owner, 'POST', `/api/servers/${serverId}/channels`, { name: 'lounge', type: 'voice' })
        ).body.id as string;
        const roomName = `nexus-channel-${voiceId}`;
        const ticket = async (who: Account) => {
          const response = await call(who, 'POST', `/api/calls/channel/${voiceId}/token`, {});
          expect(response.status).toBe(200);
          return new TokenVerifier(livekit.apiKey, livekit.apiSecret).verify(response.body.token);
        };
        const early = await ticket(amy);
        expect(early.video?.canPublish).toBe(true);

        expect(
          (await call(owner, 'PUT', `/api/servers/${serverId}/rules`, { welcome: '', rules: 'Be kind.' })).status,
        ).toBe(200);
        expect((await ticket(amy)).video?.canPublish).toBe(false);
        expect((await ticket(owner)).video?.canPublish).toBe(true);

        // In the call with a token from before the rules: the call server keeps her to listening.
        listRooms.mockResolvedValue([{ name: roomName }] as never);
        listParticipants.mockResolvedValue([
          { identity: early.sub, metadata: early.metadata, joinedAt: 1n, permission: { canPublish: true } },
        ] as never);
        expect(
          (await call(owner, 'POST', `/api/servers/${serverId}/channels`, { name: 'chat2', type: 'text' })).status,
        ).toBe(200);
        await vi.waitFor(() =>
          expect(updateParticipant).toHaveBeenCalledWith(
            roomName,
            early.sub,
            undefined,
            expect.objectContaining({ canPublish: false }),
          ),
        );

        // Accepting lets her speak at once, and her next token can publish.
        listParticipants.mockResolvedValue([]);
        updateParticipant.mockClear();
        expect((await call(amy, 'POST', `/api/servers/${serverId}/rules/accept`, {})).status).toBe(200);
        expect(updateParticipant).toHaveBeenCalledWith(
          roomName,
          early.sub,
          undefined,
          expect.objectContaining({ canPublish: true }),
        );
        expect((await ticket(amy)).video?.canPublish).toBe(true);
        // Accepting again doesn't reach the call server again.
        updateParticipant.mockClear();
        expect((await call(amy, 'POST', `/api/servers/${serverId}/rules/accept`, {})).status).toBe(200);
        expect(updateParticipant).not.toHaveBeenCalled();
      },
      true,
    );
  } finally {
    vi.restoreAllMocks();
  }
});
