// 0.80: the voice server (LiveKit) for the voice tests. On Windows: the pinned one the desktop app ships
// (electron/livekit-sidecar.cjs). Elsewhere — GitHub's Mac (.github/workflows/apple.yml) — the `livekit-server`
// Homebrew installs, or ORBIT_TEST_LIVEKIT_BIN (1.1, GitHub's Ubuntu: the pinned Linux one), with the same settings.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sidecar = require('../electron/livekit-sidecar.cjs') as {
  startLocalLiveKit: (options: LiveKitOptions) => Promise<TestLiveKit>;
  renderLiveKitConfig: (
    options: LiveKitOptions,
    credentials: { apiKey: string; apiSecret: string },
  ) => string;
};

export type LiveKitOptions = {
  dataDir: string;
  port: number;
  tcpPort: number;
  udpPort: number;
  startupTimeoutMs?: number;
  /**
   * Also on this computer's network address, which it gives callers (not on Windows). Safari's engine hides its own
   * address until the microphone is in use — and Orbit connects a call before that — so it can't reach a voice server
   * that is only on 127.0.0.1 (the online one, on a real address, it reaches either way).
   */
  network?: boolean;
};
export type TestLiveKit = {
  httpUrl: string;
  wsUrl: string;
  apiKey: string;
  apiSecret: string;
  stop: () => Promise<unknown>;
};

export async function startTestLiveKit(options: LiveKitOptions): Promise<TestLiveKit> {
  if (process.platform === 'win32') return sidecar.startLocalLiveKit(options);
  const credentials = {
    apiKey: `nexus_${randomBytes(16).toString('hex')}`,
    apiSecret: randomBytes(32).toString('hex'),
  };
  const directory = join(options.dataDir, 'livekit-test');
  mkdirSync(directory, { recursive: true });
  const config = join(directory, 'livekit.yaml');
  const address = options.network ? lanAddress() : undefined;
  const network = address ? { bindHost: '0.0.0.0', allowLan: true, advertisedIp: address } : {};
  writeFileSync(config, sidecar.renderLiveKitConfig({ ...options, ...network }, credentials), { mode: 0o600 });
  const child = spawn(process.env.ORBIT_TEST_LIVEKIT_BIN || 'livekit-server', ['--config', config], {
    stdio: 'ignore',
  });
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
  let running = true;
  void exited.then(() => (running = false));
  const httpUrl = `http://127.0.0.1:${options.port}`;
  const stop = async () => {
    if (!running) return;
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
    if (running) child.kill('SIGKILL');
  };
  const deadline = Date.now() + (options.startupTimeoutMs ?? 15_000);
  while (running && Date.now() < deadline) {
    const ok = await fetch(`${httpUrl}/`, { signal: AbortSignal.timeout(1000) })
      .then((response) => response.ok)
      .catch(() => false);
    if (ok) return { httpUrl, wsUrl: `ws://127.0.0.1:${options.port}`, ...credentials, stop };
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  await stop();
  throw new Error('The test voice server (livekit-server) did not start; on a Mac: brew install livekit');
}

/** This computer's first IPv4 network address, if it has one. */
function lanAddress() {
  for (const entries of Object.values(networkInterfaces()))
    for (const entry of entries ?? []) if (entry.family === 'IPv4' && !entry.internal) return entry.address;
  return undefined;
}
