// 0.70.6: a relay for the call server's signal connection. The Android app couldn't open its websocket straight to
// the call server (on Wi-Fi and on mobile data) while it reached Orbit's own server fine, so a call that can't
// connect directly retries through here. Only LiveKit's /rtc paths, only to the configured call server, and no
// cookies or other headers of Orbit's own go along. Sound and video still go straight to the call server.
import type { IncomingMessage, Server } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';

export const LIVEKIT_RELAY_PATH = '/api/livekit';
const MAX_RELAYED = 256;
const MAX_PER_CLIENT = 8;
const MAX_VALIDATING = 32;
const MAX_URL_BYTES = 16 * 1024;
const MAX_TEXT = 2000;
const UPSTREAM_TIMEOUT_MS = 10_000;
const KEEPALIVE_MS = 30_000;
/** LiveKit pings every few seconds; a relayed connection silent this long is dead (a phone that left). */
const IDLE_MS = 2 * 60_000;
/** The browser's websocket headers that LiveKit needs; nothing else (no cookie, origin or forwarding headers). */
const FORWARDED_HEADERS = [
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
  'user-agent',
];
/** The call server's 101 headers the browser needs; nothing else (no cookies, no CORS). */
const ANSWER_HEADERS = new Set([
  'upgrade',
  'connection',
  'sec-websocket-accept',
  'sec-websocket-protocol',
  'sec-websocket-extensions',
]);

type RelayLog = (status: number | string, path: string) => void;
const isValidate = (path: string) => path.split('?')[0].endsWith('/validate');

/** The call server's path for a relay path (`/api/livekit/rtc/v1?…` → `/rtc/v1?…`), or null for anything else. */
export function upstreamPath(url: string | undefined): string | null {
  if (!url || Buffer.byteLength(url) > MAX_URL_BYTES) return null;
  // 0.81.1 (security): `//[` and the like make URL throw, and the upgrade handlers that call this run outside
  // any catch, so one unauthenticated packet ended the whole server. A target that does not parse is not ours.
  let parsed: URL;
  try {
    parsed = new URL(url, 'http://relay.invalid');
  } catch {
    return null;
  }
  if (!parsed.pathname.startsWith(`${LIVEKIT_RELAY_PATH}/rtc`)) return null;
  const rest = parsed.pathname.slice(LIVEKIT_RELAY_PATH.length);
  if (!/^\/rtc(\/v1)?(\/validate)?$/.test(rest)) return null;
  return rest + parsed.search;
}

function upstreamRequest(upstream: URL, path: string, headers: Record<string, string>) {
  const secure = upstream.protocol === 'wss:' || upstream.protocol === 'https:';
  return (secure ? httpsRequest : httpRequest)({
    host: upstream.hostname,
    port: upstream.port || (secure ? 443 : 80),
    servername: secure ? upstream.hostname : undefined,
    path,
    method: 'GET',
    headers: { ...headers, host: upstream.host },
    timeout: UPSTREAM_TIMEOUT_MS,
    agent: false, // one connection per relayed request: an upgraded socket never goes back to a pool
  });
}

const errorCode = (error: Error) => (error as NodeJS.ErrnoException).code ?? 'error';

/**
 * Passes websocket upgrades at /api/livekit/rtc… through to the call server (`upstream`: its ws:/wss: URL).
 * `clientKey` names the caller (the same key as Orbit's rate limits) for the per-caller cap.
 */
export function attachLiveKitRelay(
  server: Server,
  upstream: URL,
  log: RelayLog,
  clientKey: (req: IncomingMessage) => string,
) {
  let open = 0;
  const perClient = new Map<string, number>();
  server.on('upgrade', (req: IncomingMessage, duplex: Duplex, head: Buffer) => {
    const path = upstreamPath(req.url);
    if (!path) return; // socket.io and anything else: not ours.
    const socket = duplex as Socket;
    const client = clientKey(req);
    const mine = perClient.get(client) ?? 0;
    if (isValidate(path) || open >= MAX_RELAYED || mine >= MAX_PER_CLIENT) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    open++;
    perClient.set(client, mine + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      open--;
      const left = (perClient.get(client) ?? 1) - 1;
      if (left > 0) perClient.set(client, left);
      else perClient.delete(client);
    };
    const headers: Record<string, string> = { connection: 'Upgrade', upgrade: 'websocket' };
    for (const name of FORWARDED_HEADERS) {
      const value = req.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    const outgoing = upstreamRequest(upstream, path, headers);
    socket.on('error', () => socket.destroy());
    // Node's HTTP server keeps a half-closed connection open; a websocket has no use for one.
    socket.on('end', () => socket.destroy());
    // The browser left (also mid-handshake): the call server's side goes too.
    socket.on('close', () => {
      release();
      outgoing.destroy();
    });
    outgoing.on('timeout', () => outgoing.destroy(new Error('timeout')));
    outgoing.on('error', (error) => {
      log(errorCode(error), path);
      socket.destroy();
      release();
    });
    outgoing.on('response', (response) => {
      // Not upgraded (401, 404, …): the browser gets the same status, so LiveKit's own checks still work.
      log(response.statusCode ?? 'no status', path);
      response.resume();
      socket.end(
        `HTTP/1.1 ${response.statusCode} ${response.statusMessage ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
      release();
    });
    outgoing.on('upgrade', (response, upstreamSocket: Socket, upstreamHead: Buffer) => {
      if (socket.destroyed) {
        upstreamSocket.destroy();
        return;
      }
      log(101, path);
      upstreamSocket.setTimeout(0); // the 10 s connect limit must not cut a quiet call
      for (const end of [socket, upstreamSocket]) end.setKeepAlive(true, KEEPALIVE_MS);
      socket.setTimeout(IDLE_MS, () => socket.destroy());
      const lines = [`HTTP/1.1 101 ${response.statusMessage || 'Switching Protocols'}`];
      for (let i = 0; i < response.rawHeaders.length; i += 2)
        if (ANSWER_HEADERS.has(response.rawHeaders[i].toLowerCase()))
          lines.push(`${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}`);
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.on('error', () => socket.destroy());
      upstreamSocket.on('end', () => upstreamSocket.destroy());
      upstreamSocket.on('close', () => socket.destroy());
      socket.on('close', () => upstreamSocket.destroy());
      upstreamSocket.pipe(socket).pipe(upstreamSocket);
    });
    outgoing.end();
  });
}

let validating = 0;
/** LiveKit's "why didn't the websocket open" check (GET …/validate), passed through: its status and short text. */
export function relayValidate(
  upstream: URL,
  url: string | undefined,
): Promise<{ status: number; text: string }> {
  const path = upstreamPath(url);
  if (!path || !isValidate(path)) return Promise.resolve({ status: 404, text: 'Not found' });
  if (validating >= MAX_VALIDATING) return Promise.resolve({ status: 503, text: 'Busy' });
  validating++;
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: { status: number; text: string }) => {
      if (settled) return;
      settled = true;
      validating--;
      resolve(result);
    };
    const outgoing = upstreamRequest(upstream, path, {});
    outgoing.on('timeout', () => outgoing.destroy(new Error('timeout')));
    outgoing.on('error', () => done({ status: 502, text: 'The call server could not be reached' }));
    outgoing.on('response', (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        text += chunk;
        if (text.length >= MAX_TEXT) response.destroy(); // a short reason is all LiveKit sends
      });
      const finish = () => done({ status: response.statusCode ?? 502, text: text.slice(0, MAX_TEXT) });
      response.on('end', finish);
      response.on('close', finish);
    });
    outgoing.end();
  });
}
