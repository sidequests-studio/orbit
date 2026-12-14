import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { expect, test } from 'vitest';
import { createNexusServer } from './index';

test('shutdown closes a request that never finishes sending its body', async () => {
  const tempRoot = realpathSync(tmpdir());
  const dataDir = mkdtempSync(join(tempRoot, 'nexus-shutdown-'));
  const resolved = realpathSync(dataDir);
  if (!resolved.toLowerCase().startsWith(`${tempRoot}${sep}`.toLowerCase())) {
    throw new Error('Shutdown test data is outside the temporary directory');
  }
  const server = await createNexusServer({ dataDir, port: 0 });
  let stopped = false;
  const requestSeen = new Promise<void>((resolve) => {
    server.app.server.once('request', () => resolve());
  });
  const address = new URL(await server.start());
  const socket = createConnection({ host: '127.0.0.1', port: Number(address.port) });
  socket.on('error', () => {});
  try {
    await once(socket, 'connect');
    socket.write(
      'POST /api/auth/register HTTP/1.1\r\n' +
        `Host: 127.0.0.1:${address.port}\r\n` +
        'Content-Type: application/json\r\n' +
        'Content-Length: 1000000\r\n' +
        'Connection: keep-alive\r\n\r\n' +
        '{"username":"partial',
    );
    await requestSeen;
    const startedAt = Date.now();
    const safety = setTimeout(() => socket.destroy(), 9_000);
    try {
      await server.stop();
      stopped = true;
    } finally {
      clearTimeout(safety);
    }
    expect(Date.now() - startedAt).toBeLessThan(8_000);
  } finally {
    socket.destroy();
    if (!stopped) await server.stop();
    rmSync(resolved, { recursive: true, force: true });
  }
}, 15_000);
