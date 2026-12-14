import { describe, expect, it, vi } from 'vitest';
import type Bonjour from 'bonjour-service';
import { advertiseNexusServer, discoverySettingsFromEnv } from './discovery';

describe('opt-in LAN discovery', () => {
  it('stays off by default and rejects unsafe advertised origins', () => {
    expect(discoverySettingsFromEnv({})).toBeNull();
    for (const candidate of [
      'http://nexus.local:3497',
      'https://127.0.0.1:3497',
      'https://localhost:3497',
      'https://localhost.:3497',
      'https://chat.localhost.:3497',
      'https://[::ffff:127.0.0.1]:3497',
      'https://[::]:3497',
      'https://user:pass@nexus.local:3497',
      'https://nexus.local:3497/path',
      'https://nexus.local:3497/?token=secret',
    ]) {
      expect(() =>
        discoverySettingsFromEnv({ NEXUS_DISCOVERY: '1', NEXUS_DISCOVERY_URL: candidate }),
      ).toThrow('trusted HTTPS origin');
    }
  });

  it('publishes only a public HTTPS origin and stops without touching other services', () => {
    const settings = discoverySettingsFromEnv({
      NEXUS_DISCOVERY: '1',
      NEXUS_DISCOVERY_URL: 'https://nexus.local:3497',
      NEXUS_DISCOVERY_NAME: 'Home Orbit',
    });
    expect(settings).toEqual({ url: 'https://nexus.local:3497', name: 'Home Orbit', port: 3497 });
    const publish = vi.fn();
    const destroy = vi.fn();
    const factory = vi.fn(() => ({ publish, destroy }) as unknown as Pick<Bonjour, 'publish' | 'destroy'>);
    const server = advertiseNexusServer(settings!, vi.fn(), factory);
    expect(publish).toHaveBeenCalledWith({
      name: 'Home Orbit',
      type: 'nexus',
      protocol: 'tcp',
      port: 3497,
      txt: { version: '1', url: 'https://nexus.local:3497' },
      disableIPv6: true,
    });
    server.stop();
    server.stop();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
