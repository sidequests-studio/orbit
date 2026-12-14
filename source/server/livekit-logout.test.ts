import { expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomServiceClient, TokenVerifier } from 'livekit-server-sdk';
import { createNexusServer } from './index';

test('logout immediately removes a LiveKit participant whose Orbit session was revoked', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-livekit-logout-'));
  const config = {
    httpUrl: 'http://127.0.0.1:7880',
    wsUrl: 'ws://127.0.0.1:7880',
    apiKey: 'test-key',
    apiSecret: 'test-secret-long-enough-for-jwt-signing',
  };
  const listRooms = vi.spyOn(RoomServiceClient.prototype, 'listRooms').mockResolvedValue([]);
  const listParticipants = vi.spyOn(RoomServiceClient.prototype, 'listParticipants').mockResolvedValue([]);
  const removeParticipant = vi.spyOn(RoomServiceClient.prototype, 'removeParticipant').mockResolvedValue();
  const server = await createNexusServer({ dataDir, livekit: config });
  try {
    const owner = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'callowner', displayName: 'Owner', password: 'test-password-123' },
    });
    const cookie = owner.headers['set-cookie']!.toString().split(';')[0];
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/servers',
      headers: { cookie },
      payload: { name: 'Voice host' },
    });
    const voice = await server.app.inject({
      method: 'POST',
      url: `/api/servers/${created.json().id}/channels`,
      headers: { cookie },
      payload: { name: 'lounge', type: 'voice' },
    });
    const voiceId = voice.json().id as string;
    const tokenResponse = await server.app.inject({
      method: 'POST',
      url: `/api/calls/channel/${voiceId}/token`,
      headers: { cookie, host: 'localhost' },
      payload: {},
    });
    expect(tokenResponse.statusCode).toBe(200);
    const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(
      tokenResponse.json().token,
    );
    listRooms.mockResolvedValue([{ name: `nexus-channel-${voiceId}` }] as never);
    listParticipants.mockResolvedValue([{ identity: claims.sub, metadata: claims.metadata }] as never);
    const logout = await server.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie },
      payload: {},
    });
    expect(logout.statusCode).toBe(200);
    expect(removeParticipant).toHaveBeenCalledWith(`nexus-channel-${voiceId}`, claims.sub);
  } finally {
    await server.stop();
    vi.restoreAllMocks();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
