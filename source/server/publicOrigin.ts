import { isIP } from 'node:net';
import { normalizeIP } from '@fastify/rate-limit';

export function isLoopbackAddress(host: string | undefined): boolean {
  if (!host) return false;
  const value = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (value === 'localhost' || value === '::1') return true;
  if (isIP(value) === 4) return Number(value.split('.')[0]) === 127;
  return isIP(value) === 6 && /^::ffff:127\./.test(value);
}

export type PublicOrigin = { origin: string; host: string };

export function publicOriginFromConfig(
  value: string | undefined,
  bindHost: string,
  hasDirectTls: boolean,
): PublicOrigin | null {
  if (value === undefined) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('NEXUS_PUBLIC_ORIGIN must be an exact HTTPS origin');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== value ||
    !parsed.hostname ||
    isLoopbackAddress(parsed.hostname) ||
    parsed.hostname.endsWith('.localhost') ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash ||
    Buffer.byteLength(value) > 200
  ) {
    throw new Error('NEXUS_PUBLIC_ORIGIN must be an exact HTTPS origin');
  }
  if (hasDirectTls || !isLoopbackAddress(bindHost)) {
    throw new Error('NEXUS_PUBLIC_ORIGIN requires a loopback bind without direct TLS');
  }
  return { origin: parsed.origin, host: parsed.host };
}

function isLocalHostHeader(host: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(`http://${host}`);
  } catch {
    return false;
  }
  return (
    parsed.host.toLowerCase() === host.toLowerCase() &&
    parsed.pathname === '/' &&
    !parsed.username &&
    !parsed.password &&
    isLoopbackAddress(parsed.hostname)
  );
}

/** Classify the socket peer and raw Host without relying on forwarded headers. */
export function publicRequestKind(
  config: PublicOrigin,
  host: string | undefined,
  remoteAddress: string | undefined,
): 'public' | 'local' | null {
  if (!host || !isLoopbackAddress(remoteAddress)) return null;
  if (host.toLowerCase() === config.host.toLowerCase()) return 'public';
  return isLocalHostHeader(host) ? 'local' : null;
}

/** Use Caddy's overwritten client address only for the configured loopback proxy. */
export function rateLimitClientKey(
  config: PublicOrigin | null,
  host: string | undefined,
  remoteAddress: string | undefined,
  proxyClientAddress: string | string[] | undefined,
): string {
  const address =
    config &&
    publicRequestKind(config, host, remoteAddress) === 'public' &&
    typeof proxyClientAddress === 'string' &&
    isIP(proxyClientAddress)
      ? proxyClientAddress
      : remoteAddress || 'unknown';
  return `ip:${isIP(address) ? normalizeIP(address) : address}`;
}
