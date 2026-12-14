import Bonjour from 'bonjour-service';
import { hostname } from 'node:os';

export type DiscoverySettings = { url: string; name: string; port: number };

function isLoopback(host: string) {
  const normalized = host
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '::1' ||
    normalized === '::' ||
    normalized.startsWith('::ffff:') ||
    /^127\./.test(normalized) ||
    normalized === '0.0.0.0'
  );
}

export function discoverySettingsFromEnv(env: NodeJS.ProcessEnv): DiscoverySettings | null {
  if (env.NEXUS_DISCOVERY !== '1') return null;
  let url: URL;
  try {
    url = new URL(env.NEXUS_DISCOVERY_URL || '');
  } catch {
    throw new Error('NEXUS_DISCOVERY_URL must be a trusted HTTPS origin reachable on the LAN');
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    isLoopback(url.hostname.toLowerCase()) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    Buffer.byteLength(url.origin) > 200
  ) {
    throw new Error('NEXUS_DISCOVERY_URL must be a trusted HTTPS origin reachable on the LAN');
  }
  const name = (env.NEXUS_DISCOVERY_NAME || `Orbit on ${hostname()}`).trim();
  if (
    !name ||
    name.length > 60 ||
    [...name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  ) {
    throw new Error('NEXUS_DISCOVERY_NAME must be 1-60 printable characters');
  }
  return { url: url.origin, name, port: Number(url.port || 443) };
}

export function advertiseNexusServer(
  settings: DiscoverySettings,
  onError: (error: Error) => void,
  createBonjour: (callback: (error: Error) => void) => Pick<Bonjour, 'publish' | 'destroy'> = (callback) =>
    new Bonjour({}, callback),
) {
  const bonjour = createBonjour(onError);
  try {
    bonjour.publish({
      name: settings.name,
      type: 'nexus',
      protocol: 'tcp',
      port: settings.port,
      txt: { version: '1', url: settings.url },
      disableIPv6: true,
    });
  } catch (error) {
    bonjour.destroy();
    throw error;
  }
  let stopped = false;
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      bonjour.destroy();
    },
  };
}
