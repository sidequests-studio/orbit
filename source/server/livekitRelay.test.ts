// 0.70.6: the call server relay — a websocket passes through both ways, statuses come back as they are, Orbit's
// cookies and origin stay behind, and nothing but LiveKit's /rtc paths goes through.
import { createHash } from 'node:crypto';
import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { attachLiveKitRelay, relayValidate, upstreamPath } from './livekitRelay';

const servers: Server[] = [];
const sockets = new Set<Socket>();
afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
});
const listen = async (server: Server) => {
  servers.push(server);
  server.on('connection', (socket: Socket) => sockets.add(socket));
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return (server.address() as AddressInfo).port;
};

/** A stand-in call server: upgrades /rtc/v1 (and echoes), refuses a bad pass with 401, answers validate. */
async function fakeCallServer(seen: IncomingMessage[]) {
  const server = createServer((req, res) => {
    seen.push(req);
    res
      .writeHead(req.url?.includes('bad') ? 401 : 200)
      .end(req.url?.includes('bad') ? 'invalid token' : 'success');
  });
  server.on('upgrade', (req, socket: Socket) => {
    seen.push(req);
    if (req.url?.includes('bad')) return socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n');
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSet-Cookie: lk=upstream\r\nAccess-Control-Allow-Origin: *\r\n\r\n`,
    );
    socket.on('data', (data) => socket.write(data));
  });
  return listen(server);
}

const answers: import('node:http').IncomingHttpHeaders[] = [];
function upgrade(port: number, path: string) {
  return new Promise<{ status: number; socket?: Socket }>((done, fail) => {
    const outgoing = request({
      host: '127.0.0.1',
      port,
      path,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        cookie: 'nexus_session=private',
        origin: 'https://orbit.example',
      },
    });
    outgoing.on('upgrade', (response, socket) => {
      sockets.add(socket);
      answers.push(response.headers);
      done({ status: response.statusCode!, socket });
    });
    outgoing.on('response', (response) => (response.resume(), done({ status: response.statusCode! })));
    outgoing.on('error', fail);
    outgoing.end();
  });
}

test('a websocket goes through to the call server and back, without Orbit cookies or origin', async () => {
  const seen: IncomingMessage[] = [];
  const upstream = new URL(`ws://127.0.0.1:${await fakeCallServer(seen)}`);
  const logged: string[] = [];
  const relay = createServer();
  attachLiveKitRelay(
    relay,
    upstream,
    (status, path) => logged.push(`${status} ${path}`),
    () => 'one caller',
  );
  const port = await listen(relay);

  const { status, socket } = await upgrade(port, '/api/livekit/rtc/v1?access_token=good&join_request=abc');
  expect(status).toBe(101);
  // Only the websocket's own answer headers come back: not the call server's cookie or CORS headers.
  expect(answers.at(-1)?.['sec-websocket-accept']).toBeTruthy();
  expect(answers.at(-1)?.['set-cookie']).toBeUndefined();
  expect(answers.at(-1)?.['access-control-allow-origin']).toBeUndefined();
  const echoed = new Promise<string>((done) => socket!.once('data', (data) => done(String(data))));
  socket!.write('ping');
  expect(await echoed).toBe('ping');
  socket!.destroy();
  expect(seen[0].url).toBe('/rtc/v1?access_token=good&join_request=abc');
  expect(seen[0].headers.cookie).toBeUndefined();
  expect(seen[0].headers.origin).toBeUndefined();
  expect(seen[0].headers.host).toBe(upstream.host);

  // A refused pass comes back as the same status (LiveKit reads it), and the server log has it.
  expect((await upgrade(port, '/api/livekit/rtc?access_token=bad')).status).toBe(401);
  expect(logged).toEqual(['101 /rtc/v1?access_token=good&join_request=abc', '401 /rtc?access_token=bad']);
});

test('one caller gets at most 8 relayed connections at once; a closed one frees its place', async () => {
  const upstream = new URL(`ws://127.0.0.1:${await fakeCallServer([])}`);
  const relay = createServer();
  attachLiveKitRelay(
    relay,
    upstream,
    () => undefined,
    () => 'one caller',
  );
  const port = await listen(relay);
  const open = [];
  for (let i = 0; i < 8; i++) open.push(await upgrade(port, '/api/livekit/rtc/v1?access_token=good'));
  expect(open.every((answer) => answer.status === 101)).toBe(true);
  expect((await upgrade(port, '/api/livekit/rtc/v1?access_token=good')).status).toBe(503);
  open[0].socket!.destroy();
  await expect
    .poll(async () => {
      const again = await upgrade(port, '/api/livekit/rtc/v1?access_token=good');
      again.socket?.destroy();
      return again.status;
    })
    .toBe(101);
});

test('only LiveKit /rtc paths go through; its validate check comes back as it is', async () => {
  expect(upstreamPath('/api/livekit/rtc/v1?a=1')).toBe('/rtc/v1?a=1');
  expect(upstreamPath('/api/livekit/rtc/v1/validate?a=1')).toBe('/rtc/v1/validate?a=1');
  expect(upstreamPath('/api/livekit/rtc')).toBe('/rtc');
  for (const other of [
    '/socket.io/?EIO=4',
    '/api/livekit/twirp/livekit.RoomService/ListRooms',
    '/api/livekit/rtcx',
    '/',
  ])
    expect(upstreamPath(other)).toBeNull();
  expect(upstreamPath(`/api/livekit/rtc?x=${'a'.repeat(17_000)}`)).toBeNull();
  // 0.81.1 (security): a request target URL can't parse (`//[`) is not ours, not a throw that ends the server.
  for (const broken of ['//[', '//:', '//a b']) expect(upstreamPath(broken)).toBeNull();

  const seen: IncomingMessage[] = [];
  const upstream = new URL(`ws://127.0.0.1:${await fakeCallServer(seen)}`);
  expect(await relayValidate(upstream, '/api/livekit/rtc/v1/validate?access_token=good')).toEqual({
    status: 200,
    text: 'success',
  });
  expect(await relayValidate(upstream, '/api/livekit/rtc/validate?access_token=bad')).toEqual({
    status: 401,
    text: 'invalid token',
  });
  expect((await relayValidate(upstream, '/api/livekit/rtc/v1?access_token=good')).status).toBe(404);
  expect(seen.map((req) => req.url)).toEqual([
    '/rtc/v1/validate?access_token=good',
    '/rtc/validate?access_token=bad',
  ]);
});

test('0.81.1 (security): an upgrade to a target URL cannot parse is closed and the server stays up', async () => {
  const upstream = new URL(`ws://127.0.0.1:${await fakeCallServer([])}`);
  const relay = createServer();
  attachLiveKitRelay(
    relay,
    upstream,
    () => undefined,
    () => 'one caller',
  );
  // Like Orbit's own server: an upgrade nobody claims is closed at once.
  relay.on('upgrade', (req: IncomingMessage, socket: Socket) => {
    if (!upstreamPath(req.url)) socket.destroy();
  });
  const port = await listen(relay);

  const closed = await new Promise<boolean>((done, fail) => {
    const raw = connect(port, '127.0.0.1', () =>
      raw.write(
        'GET //[ HTTP/1.1\r\nHost: orbit\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
      ),
    );
    sockets.add(raw);
    raw.on('error', fail);
    raw.on('close', () => done(true));
  });
  expect(closed).toBe(true);
  const after = await upgrade(port, '/api/livekit/rtc/v1?access_token=good');
  after.socket?.destroy();
  expect(after.status).toBe(101);
});
