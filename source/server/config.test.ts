import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createNexusServer, livekitConfigFromEnv } from './index';

test('standalone LiveKit requires a complete configuration without exposing secrets in errors', () => {
  expect(livekitConfigFromEnv({})).toBeUndefined();
  const partial = {
    NEXUS_LIVEKIT_HTTP_URL: 'http://127.0.0.1:7880',
    NEXUS_LIVEKIT_API_SECRET: 'a-private-secret',
  };
  expect(() => livekitConfigFromEnv(partial)).toThrow(/requires all of/);
  try {
    livekitConfigFromEnv(partial);
  } catch (error) {
    expect(String(error)).not.toContain('a-private-secret');
  }
  expect(
    livekitConfigFromEnv({
      ...partial,
      NEXUS_LIVEKIT_WS_URL: 'ws://127.0.0.1:7880',
      NEXUS_LIVEKIT_API_KEY: 'key',
    }),
  ).toEqual({
    httpUrl: 'http://127.0.0.1:7880',
    wsUrl: 'ws://127.0.0.1:7880',
    apiKey: 'key',
    apiSecret: 'a-private-secret',
  });
});

test('0.70.3: the page may ask the call server why a call could not connect', async () => {
  // LiveKit checks a failed connection over https at its websocket's address; the page blocked that, so every
  // failure (refused, not found, …) read "couldn't join" — and on a phone the real reason never showed.
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-csp-'));
  const service = await createNexusServer({
    dataDir,
    livekit: {
      httpUrl: 'https://voice-api.example.test',
      wsUrl: 'wss://voice.example.test:7443',
      apiKey: 'key',
      apiSecret: 'test-secret-long-enough-for-jwt-signing',
    },
  });
  try {
    const policy = String(
      (await service.app.inject({ url: '/api/health' })).headers['content-security-policy'],
    );
    expect(policy).toContain("connect-src 'self' ws: wss: https://voice.example.test:7443;");
  } finally {
    await service.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('nonlocal LiveKit signaling and API endpoints require encrypted transport', async () => {
  const base = { apiKey: 'key', apiSecret: 'a-private-secret' };
  for (const endpoints of [
    { httpUrl: 'http://voice.example.test', wsUrl: 'wss://voice.example.test' },
    { httpUrl: 'https://voice.example.test', wsUrl: 'ws://voice.example.test' },
    { httpUrl: 'http://127.0.0.1.evil.test', wsUrl: 'wss://voice.example.test' },
  ]) {
    await expect(createNexusServer({ livekit: { ...base, ...endpoints } })).rejects.toThrow(
      'Invalid LiveKit configuration',
    );
  }
});
