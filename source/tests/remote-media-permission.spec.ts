import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function unusedPorts(count: number) {
  const ports: number[] = [];
  for (let index = 0; index < count; index++) {
    const listener = createServer();
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Could not allocate test port');
    ports.push(address.port);
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
  return ports;
}

test('Electron asks before allowing a remote-style media request', async () => {
  test.setTimeout(45_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-electron-media-permission-'));
  const [signalPort, tcpPort, udpPort] = await unusedPorts(3);
  const app = await electron.launch({
    args: ['.', '--use-fake-device-for-media-stream'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: dataDir,
      NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
      NEXUS_LIVEKIT_PORT: String(signalPort),
      NEXUS_LIVEKIT_TCP_PORT: String(tcpPort),
      NEXUS_LIVEKIT_UDP_PORT: String(udpPort),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      const { createRemoteMediaPermissionPrompt } = process.mainModule!.require(
        `${process.cwd()}/electron/remote-media-permission.cjs`,
      );
      const win = BrowserWindow.getAllWindows()[0];
      const webContents = win.webContents;
      const origin = new URL(webContents.getURL()).origin;
      const webSession = webContents.session;
      (globalThis as typeof globalThis & { nexusMediaPrompts: number }).nexusMediaPrompts = 0;
      const prompt = createRemoteMediaPermissionPrompt({
        win,
        webContents,
        origin,
        sameOrigin: (url: string, target: string) => {
          try {
            return new URL(url).origin === target;
          } catch {
            return false;
          }
        },
        dialog: {
          showMessageBox: async () => {
            (globalThis as typeof globalThis & { nexusMediaPrompts: number }).nexusMediaPrompts++;
            return { response: 0 };
          },
        },
      });
      webSession.setPermissionCheckHandler((_contents, permission) => permission !== 'media');
      webSession.setPermissionRequestHandler((contents, permission, callback, details) => {
        if (permission !== 'media') return callback(false);
        void prompt(contents, callback, details);
      });
    });

    const media = await page.evaluate(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      const tracks = stream.getTracks().map((track) => ({ kind: track.kind, state: track.readyState }));
      stream.getTracks().forEach((track) => track.stop());
      return tracks;
    });
    expect(media).toEqual(
      expect.arrayContaining([
        { kind: 'audio', state: 'live' },
        { kind: 'video', state: 'live' },
      ]),
    );
    expect(
      await app.evaluate(
        () => (globalThis as typeof globalThis & { nexusMediaPrompts: number }).nexusMediaPrompts,
      ),
    ).toBeGreaterThan(0);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
