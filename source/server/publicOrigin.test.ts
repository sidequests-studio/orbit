import { expect, test } from 'vitest';
import {
  isLoopbackAddress,
  publicOriginFromConfig,
  publicRequestKind,
  rateLimitClientKey,
} from './publicOrigin';

test('public origin configuration accepts only one exact HTTPS origin on loopback without TLS', () => {
  const expected = { origin: 'https://chat.example.com', host: 'chat.example.com' };
  expect(publicOriginFromConfig(expected.origin, '127.0.0.1', false)).toEqual(expected);
  for (const invalid of [
    '',
    'http://chat.example.com',
    'https://chat.example.com/',
    'https://chat.example.com/path',
    'https://chat.example.com?x=1',
    'https://user:password@chat.example.com',
    'https://localhost',
    'https://chat.localhost',
    'https://127.0.0.1',
    ' https://chat.example.com',
  ]) {
    expect(() => publicOriginFromConfig(invalid, '127.0.0.1', false)).toThrow(
      'NEXUS_PUBLIC_ORIGIN must be an exact HTTPS origin',
    );
  }
  expect(() => publicOriginFromConfig(expected.origin, '0.0.0.0', false)).toThrow(
    'requires a loopback bind without direct TLS',
  );
  expect(() => publicOriginFromConfig(expected.origin, '127.0.0.1', true)).toThrow(
    'requires a loopback bind without direct TLS',
  );
});

test('public proxy classification requires a raw loopback socket and exact Host', () => {
  const config = publicOriginFromConfig('https://chat.example.com', '127.0.0.1', false)!;
  expect(publicRequestKind(config, 'chat.example.com', '127.0.0.1')).toBe('public');
  expect(publicRequestKind(config, 'CHAT.EXAMPLE.COM', '::1')).toBe('public');
  expect(publicRequestKind(config, '127.0.0.1:3497', '127.0.0.1')).toBe('local');
  expect(publicRequestKind(config, 'chat.example.com', '203.0.113.9')).toBeNull();
  expect(publicRequestKind(config, 'evil.example.com', '127.0.0.1')).toBeNull();
  expect(publicRequestKind(config, '127.evil.example.com:3497', '127.0.0.1')).toBeNull();
  expect(isLoopbackAddress('127.evil.example.com')).toBe(false);
});

test('rate limits use the overwritten proxy address only at the public loopback boundary', () => {
  const config = publicOriginFromConfig('https://chat.example.com', '127.0.0.1', false)!;
  expect(rateLimitClientKey(config, 'chat.example.com', '127.0.0.1', '198.51.100.2')).toBe('ip:198.51.100.2');
  expect(rateLimitClientKey(config, 'chat.example.com', '127.0.0.1', '2001:db8:abcd:1::2')).toBe(
    'ip:2001:db8:abcd:1::',
  );
  expect(rateLimitClientKey(config, 'chat.example.com', '127.0.0.1', '2001:db8:abcd:1::3')).toBe(
    'ip:2001:db8:abcd:1::',
  );
  expect(rateLimitClientKey(config, 'chat.example.com', '127.0.0.1', 'bad, 198.51.100.2')).toBe(
    'ip:127.0.0.1',
  );
  expect(rateLimitClientKey(config, '127.0.0.1:3497', '127.0.0.1', '198.51.100.2')).toBe('ip:127.0.0.1');
  expect(rateLimitClientKey(config, 'chat.example.com', '203.0.113.9', '198.51.100.2')).toBe(
    'ip:203.0.113.9',
  );
  expect(rateLimitClientKey(null, 'chat.example.com', '127.0.0.1', '198.51.100.2')).toBe('ip:127.0.0.1');
});
