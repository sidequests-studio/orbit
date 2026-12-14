import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';

const require = createRequire(import.meta.url);
const { discoveredServer, scanNearbyServers } = require('../electron/nearby-servers.cjs');

function advertised(name: string, url: string) {
  return {
    name,
    type: 'nexus',
    protocol: 'tcp',
    port: 3497,
    fqdn: `${name}._nexus._tcp.local`,
    txt: { version: '1', url },
  };
}

describe('nearby Orbit server discovery', () => {
  it('accepts only a printable name and strict HTTPS TXT origin', () => {
    expect(discoveredServer(advertised('Team server', 'https://nexus.example/'))).toEqual({
      name: 'Team server',
      url: 'https://nexus.example',
    });
    for (const candidate of [
      advertised('Wrong transport', 'http://nexus.example'),
      advertised('Injected\nname', 'https://nexus.example'),
      advertised('Reversed\u202eeman', 'https://nexus.example'),
      advertised('Credentials', 'https://user:password@nexus.example'),
      advertised('Hidden token', 'https://nexus.example/?token=secret'),
      {
        ...advertised('Wrong version', 'https://nexus.example'),
        txt: { version: '2', url: 'https://nexus.example' },
      },
      { ...advertised('Wrong type', 'https://nexus.example'), type: 'other' },
    ]) {
      expect(discoveredServer(candidate)).toBeNull();
    }
  });

  it('deduplicates, caps results, and stops the multicast socket after the scan window', () => {
    vi.useFakeTimers();
    try {
      const browser = Object.assign(new EventEmitter(), { services: [], stop: vi.fn() });
      const destroy = vi.fn();
      const find = vi.fn(() => browser);
      const BonjourClass = class {
        find = find;
        destroy = destroy;
      };
      const onUpdate = vi.fn();
      const onDone = vi.fn();
      const onError = vi.fn();
      const scan = scanNearbyServers({ onUpdate, onDone, onError, BonjourClass, timeoutMs: 1000 });
      expect(find).toHaveBeenCalledWith({ type: 'nexus', protocol: 'tcp' });
      browser.emit('up', advertised('One', 'https://one.example'));
      browser.emit('up', advertised('Alias', 'https://one.example'));
      for (let index = 0; index < 25; index++) {
        browser.emit('up', advertised(`Extra ${index}`, `https://host-${index}.example`));
      }
      browser.emit('txt-update', advertised('Overflow', 'https://overflow.example'));
      expect(onUpdate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(150);
      expect(onUpdate.mock.lastCall?.[0]).toHaveLength(19);
      expect(onUpdate).toHaveBeenCalledTimes(1);
      for (let index = 0; index < 100; index++) {
        browser.emit('txt-update', advertised('One', 'https://one.example'));
      }
      vi.advanceTimersByTime(150);
      expect(onUpdate).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(700);
      expect(browser.stop).toHaveBeenCalledTimes(1);
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
      scan.stop();
      expect(destroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
