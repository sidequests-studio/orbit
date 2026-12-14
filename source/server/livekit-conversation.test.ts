import { expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomServiceClient, TokenVerifier } from 'livekit-server-sdk';
import { createNexusServer } from './index';

const config = {
  httpUrl: 'http://127.0.0.1:7880',
  wsUrl: 'ws://127.0.0.1:7880',
  apiKey: 'conversation-test-key',
  apiSecret: 'conversation-test-secret-long-enough-for-jwt-signing',
};

test('conversation SFU tokens require membership and block-free access; leaving or blocking evicts participants', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-livekit-conversation-'));
  const listParticipants = vi.spyOn(RoomServiceClient.prototype, 'listParticipants').mockResolvedValue([]);
  const removeParticipant = vi.spyOn(RoomServiceClient.prototype, 'removeParticipant').mockResolvedValue();
  const server = await createNexusServer({ dataDir, livekit: config });
  const send = (method: 'POST' | 'DELETE', url: string, cookie?: string, payload?: object) =>
    server.app.inject({
      method,
      url,
      headers: { host: 'localhost', ...(cookie ? { cookie } : {}) },
      payload,
    });
  try {
    const accounts = await Promise.all(
      ['alice', 'bob', 'charlie', 'outsider'].map(async (username) => {
        const response = await send('POST', '/api/auth/register', undefined, {
          username: `sfu_${username}`,
          displayName: username,
          password: 'test-password-123',
        });
        expect(response.statusCode).toBe(200);
        return {
          id: response.json().user.id as string,
          cookie: response.headers['set-cookie']!.toString().split(';')[0],
        };
      }),
    );
    const [alice, bob, charlie, outsider] = accounts;
    const created = await send('POST', '/api/conversations', alice.cookie, {
      userIds: [bob.id, charlie.id],
      name: 'Private group',
    });
    expect(created.statusCode).toBe(200);
    const id = created.json().id as string;
    const tokenPath = `/api/calls/conversation/${id}/token`;
    expect((await send('POST', tokenPath, outsider.cookie, {})).statusCode).toBe(403);

    const aliceTicket = await send('POST', tokenPath, alice.cookie, {});
    const bobTicket = await send('POST', tokenPath, bob.cookie, {});
    expect(aliceTicket.statusCode).toBe(200);
    expect(bobTicket.statusCode).toBe(200);
    expect(aliceTicket.json().url).toBe(config.wsUrl);
    const aliceClaims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(
      aliceTicket.json().token,
    );
    const bobClaims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(bobTicket.json().token);
    expect(aliceClaims.video).toMatchObject({
      room: `nexus-conversation-${id}`,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
    });
    expect(aliceClaims.sub).toBe(`nexus-user-${alice.id}`);
    expect(bobClaims.sub).toBe(`nexus-user-${bob.id}`);

    // 0.50: blocking is only between the two people — a group call with them stays open...
    const direct = (await send('POST', '/api/conversations', alice.cookie, { userIds: [charlie.id] })).json()
      .id as string;
    const directPath = `/api/calls/conversation/${direct}/token`;
    const aliceDirect = await new TokenVerifier(config.apiKey, config.apiSecret).verify(
      (await send('POST', directPath, alice.cookie, {})).json().token,
    );
    listParticipants.mockResolvedValue([
      { identity: aliceDirect.sub, metadata: aliceDirect.metadata },
    ] as never);
    const blocked = await send('POST', `/api/blocks/${charlie.id}`, alice.cookie, {});
    expect(blocked.statusCode).toBe(200);
    // ...while their one-to-one call ends.
    await vi.waitFor(() => {
      expect(removeParticipant).toHaveBeenCalledWith(`nexus-conversation-${direct}`, aliceDirect.sub);
    });
    expect(removeParticipant).not.toHaveBeenCalledWith(`nexus-conversation-${id}`, expect.anything());
    expect((await send('POST', directPath, alice.cookie, {})).statusCode).toBe(403);
    expect((await send('POST', directPath, charlie.cookie, {})).statusCode).toBe(403);
    expect((await send('POST', tokenPath, alice.cookie, {})).statusCode).toBe(200);
    expect((await send('POST', tokenPath, charlie.cookie, {})).statusCode).toBe(200);
    expect((await send('POST', tokenPath, bob.cookie, {})).statusCode).toBe(200);

    await send('DELETE', `/api/blocks/${charlie.id}`, alice.cookie);
    removeParticipant.mockClear();
    listParticipants.mockResolvedValue([{ identity: bobClaims.sub, metadata: bobClaims.metadata }] as never);
    const left = await send('POST', `/api/conversations/${id}/leave`, bob.cookie, {});
    expect(left.statusCode).toBe(200);
    await vi.waitFor(() => {
      expect(removeParticipant).toHaveBeenCalledWith(`nexus-conversation-${id}`, bobClaims.sub);
    });
    expect((await send('POST', tokenPath, bob.cookie, {})).statusCode).toBe(403);
  } finally {
    await server.stop();
    vi.restoreAllMocks();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('logout reconciles conversation SFU rooms and removes a revoked session', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-livekit-conversation-logout-'));
  const listRooms = vi.spyOn(RoomServiceClient.prototype, 'listRooms').mockResolvedValue([]);
  const listParticipants = vi.spyOn(RoomServiceClient.prototype, 'listParticipants').mockResolvedValue([]);
  const removeParticipant = vi.spyOn(RoomServiceClient.prototype, 'removeParticipant').mockResolvedValue();
  const server = await createNexusServer({ dataDir, livekit: config });
  const send = (url: string, cookie?: string, payload?: object) =>
    server.app.inject({
      method: 'POST',
      url,
      headers: { host: 'localhost', ...(cookie ? { cookie } : {}) },
      payload,
    });
  try {
    const first = await send('/api/auth/register', undefined, {
      username: 'logout_first',
      displayName: 'First',
      password: 'test-password-123',
    });
    const second = await send('/api/auth/register', undefined, {
      username: 'logout_second',
      displayName: 'Second',
      password: 'test-password-123',
    });
    const firstCookie = first.headers['set-cookie']!.toString().split(';')[0];
    const created = await send('/api/conversations', firstCookie, {
      userIds: [second.json().user.id],
    });
    const id = created.json().id as string;
    const ticket = await send(`/api/calls/conversation/${id}/token`, firstCookie, {});
    expect(ticket.statusCode).toBe(200);
    const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(ticket.json().token);
    listRooms.mockResolvedValue([{ name: `nexus-conversation-${id}` }] as never);
    listParticipants.mockResolvedValue([{ identity: claims.sub, metadata: claims.metadata }] as never);
    const logout = await send('/api/auth/logout', firstCookie, {});
    expect(logout.statusCode).toBe(200);
    expect(removeParticipant).toHaveBeenCalledWith(`nexus-conversation-${id}`, claims.sub);
  } finally {
    await server.stop();
    vi.restoreAllMocks();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
