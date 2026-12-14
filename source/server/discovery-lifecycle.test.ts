import { expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from './index';
import { discoverySettingsFromEnv } from './discovery';

const settings = discoverySettingsFromEnv({
  NEXUS_DISCOVERY: '1',
  NEXUS_DISCOVERY_URL: 'https://nexus.local:3497',
  NEXUS_DISCOVERY_NAME: 'Test Orbit',
})!;

test('standalone discovery publishes only after listening and closes with the server', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-discovery-lifecycle-'));
  const stopAdvertisement = vi.fn();
  const advertiseDiscovery = vi.fn((_settings: typeof settings, _onError: (error: Error) => void) => ({
    stop: stopAdvertisement,
  }));
  const server = await createNexusServer({ dataDir, port: 0, discovery: settings, advertiseDiscovery });
  try {
    expect(advertiseDiscovery).not.toHaveBeenCalled();
    await server.start();
    expect(advertiseDiscovery).toHaveBeenCalledOnce();
    expect(advertiseDiscovery.mock.calls[0][0]).toEqual(settings);
    expect((await server.app.inject({ method: 'GET', url: '/api/bootstrap' })).statusCode).toBe(401);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
  expect(stopAdvertisement).toHaveBeenCalledOnce();
});

test('discovery failures are reported and do not stop messaging', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-discovery-failure-'));
  const onDiscoveryError = vi.fn();
  const stopAdvertisement = vi.fn();
  let signalFailure: ((error: Error) => void) | undefined;
  const advertiseDiscovery = vi.fn((_settings: typeof settings, onError: (error: Error) => void) => {
    signalFailure = onError;
    return { stop: stopAdvertisement };
  });
  const server = await createNexusServer({
    dataDir,
    port: 0,
    discovery: settings,
    advertiseDiscovery,
    onDiscoveryError,
  });
  try {
    await server.start();
    signalFailure!(new Error('mDNS socket unavailable'));
    await Promise.resolve();
    expect(onDiscoveryError).toHaveBeenCalledOnce();
    expect(stopAdvertisement).toHaveBeenCalledOnce();
    expect((await server.app.inject({ method: 'GET', url: '/api/bootstrap' })).statusCode).toBe(401);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
  expect(stopAdvertisement).toHaveBeenCalledOnce();
});

test('synchronous discovery startup failure leaves the listener available', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-discovery-start-failure-'));
  const onDiscoveryError = vi.fn();
  const server = await createNexusServer({
    dataDir,
    port: 0,
    discovery: settings,
    advertiseDiscovery: () => {
      throw new Error('No multicast interface');
    },
    onDiscoveryError,
  });
  try {
    await server.start();
    expect(onDiscoveryError).toHaveBeenCalledOnce();
    expect((await server.app.inject({ method: 'GET', url: '/api/bootstrap' })).statusCode).toBe(401);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
