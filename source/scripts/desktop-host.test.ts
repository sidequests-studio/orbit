import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { desktopBindHost } = require('../electron/desktop-host.cjs');

describe('Electron desktop bind address', () => {
  it('defaults to loopback and accepts only the exact loopback address used by the app window', () => {
    expect(desktopBindHost(undefined)).toBe('127.0.0.1');
    expect(desktopBindHost('127.0.0.1')).toBe('127.0.0.1');
  });

  it.each(['0.0.0.0', '::', '::1', 'localhost', '192.168.1.5', ''])(
    'refuses %s and directs remote hosting to HTTPS',
    (host) => {
      expect(() => desktopBindHost(host)).toThrow('standalone Node server with trusted HTTPS');
    },
  );
});
