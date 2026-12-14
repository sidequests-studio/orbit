import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { handleFirstScreens } from './firstScreens';

async function unusedPorts(count: number) {
  const ports = new Set<number>();
  while (ports.size < count) {
    const listener = createServer();
    await new Promise<void>((ready) => listener.listen(0, '127.0.0.1', ready));
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Could not allocate a test port');
    ports.add(address.port);
    await new Promise<void>((closed) => listener.close(() => closed()));
  }
  return [...ports];
}

function remotePartition(origin: string) {
  return `persist:nexus-remote-${createHash('sha256').update(origin).digest('hex').slice(0, 24)}`;
}

test('first-run chooser selects local, saves the choice, and keeps failed remote attempts on local', async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-connection-ui-'));
  const [port, tcpPort, udpPort, unreachablePort] = await unusedPorts(4);
  const env = {
    ...process.env,
    NEXUS_DATA_DIR: dataDir,
    NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
    NEXUS_DESKTOP_CONNECTION: '',
    NEXUS_LIVEKIT_PORT: String(port),
    NEXUS_LIVEKIT_TCP_PORT: String(tcpPort),
    NEXUS_LIVEKIT_UDP_PORT: String(udpPort),
    NEXUS_LOG_LEVEL: 'error',
  };
  let app = await electron.launch({ args: ['.'], env });
  try {
    const chooser = await app.firstWindow();
    await handleFirstScreens(chooser);
    await expect(chooser.getByRole('heading', { name: 'Connect to Orbit' })).toBeVisible();
    const chooserClosed = chooser.waitForEvent('close');
    await chooser.getByRole('button', { name: 'Use this computer' }).click();
    await chooserClosed;
    await expect.poll(() => app.windows().length).toBe(1);
    const local = app.windows()[0];
    await expect(local.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    const localOrigin = new URL(local.url()).origin;
    expect(new URL(localOrigin).port).toBe('3497');
    await local.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('nexus-origin-persistence-test', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('markers');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('markers', 'readwrite');
        transaction.objectStore('markers').put('retained', 'restart');
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    });
    expect(JSON.parse(readFileSync(join(dataDir, 'profile', 'connection-choice.json'), 'utf8'))).toEqual({
      version: 1,
      mode: 'local',
    });

    // No menu bar since 0.68: Settings, the sign-in screen and the tray open the chooser the same way.
    await local.evaluate(() =>
      (
        window as Window & { nexusDesktop?: { chooseConnection?: () => Promise<void> } }
      ).nexusDesktop?.chooseConnection?.(),
    );
    await expect.poll(() => app.windows().length).toBe(2);
    const reopened = app.windows().find((window) => window.url().startsWith('file:'));
    expect(reopened).toBeDefined();
    await reopened!.getByLabel('Server address').fill('http://unsafe.example');
    await reopened!.getByRole('button', { name: 'Connect to server' }).click();
    await expect(reopened!.getByRole('alert')).toContainText('Enter an HTTPS address');
    await expect(local.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await reopened!.getByLabel('Server address').fill(`https://127.0.0.1:${unreachablePort}`);
    await reopened!.getByRole('button', { name: 'Connect to server' }).click();
    await expect(reopened!.getByRole('alert')).toContainText('trusted certificate');
    await expect(local.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();

    await app.close();
    app = await electron.launch({ args: ['.'], env });
    const resumed = await app.firstWindow();
    await handleFirstScreens(resumed);
    await expect(resumed.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    expect(new URL(resumed.url()).origin).toBe(localOrigin);
    expect(
      await resumed.evaluate(async () => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('nexus-origin-persistence-test', 1);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const value = await new Promise((resolve, reject) => {
          const transaction = database.transaction('markers');
          const request = transaction.objectStore('markers').get('restart');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        database.close();
        return value;
      }),
    ).toBe('retained');
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('saved unreachable remote server returns to chooser; separate remote origins have separate cookies', async () => {
  test.setTimeout(45_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-remote-choice-'));
  const profileDir = join(dataDir, 'profile');
  mkdirSync(profileDir);
  const [unreachablePort, port, tcpPort, udpPort] = await unusedPorts(4);
  writeFileSync(
    join(profileDir, 'connection-choice.json'),
    JSON.stringify({ version: 1, mode: 'remote', url: `https://127.0.0.1:${unreachablePort}` }),
  );
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DATA_DIR: dataDir,
      NEXUS_PROFILE_DIR: profileDir,
      NEXUS_DESKTOP_CONNECTION: '',
      NEXUS_PORT: '0',
      NEXUS_LIVEKIT_PORT: String(port),
      NEXUS_LIVEKIT_TCP_PORT: String(tcpPort),
      NEXUS_LIVEKIT_UDP_PORT: String(udpPort),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    const chooser = await app.firstWindow();
    await handleFirstScreens(chooser);
    await expect(chooser.getByRole('heading', { name: 'Connect to Orbit' })).toBeVisible();
    await expect(chooser.getByRole('alert')).toContainText('trusted certificate');
    await chooser.getByRole('button', { name: 'Find nearby servers' }).click();
    // The real 10-second search first: its updates replace the list (other Orbit test apps on this PC show up in it).
    await expect(chooser.getByRole('button', { name: 'Find nearby servers' })).toBeEnabled({
      timeout: 20_000,
    });
    await app.evaluate(({ BrowserWindow }, url) => {
      const window = BrowserWindow.getAllWindows().find((candidate) =>
        candidate.webContents.getURL().startsWith('file:'),
      );
      window?.webContents.send('nexus-connection:nearby', [{ name: 'Nearby test host', url }]);
    }, `https://127.0.0.1:${unreachablePort}`);
    await expect(chooser.getByRole('button', { name: /Nearby test host/ })).toBeVisible();
    await chooser.getByRole('button', { name: /Nearby test host/ }).click();
    await expect(chooser.getByLabel('Server address')).toHaveValue(`https://127.0.0.1:${unreachablePort}`);
    await expect(chooser.getByRole('alert')).toBeEmpty();
    await expect(chooser.getByRole('heading', { name: 'Connect to Orbit' })).toBeVisible();
    await chooser.getByRole('button', { name: 'Connect to server' }).click();
    await expect(chooser.getByRole('alert')).toContainText('trusted certificate');
    const cookies = await app.evaluate(
      async ({ session }, partitions) => {
        const first = session.fromPartition(partitions.first);
        const second = session.fromPartition(partitions.second);
        await first.cookies.set({ url: 'https://one.example', name: 'nexus-test', value: 'isolated' });
        return {
          first: (await first.cookies.get({ name: 'nexus-test' })).length,
          second: (await second.cookies.get({ name: 'nexus-test' })).length,
          local: (await session.defaultSession.cookies.get({ name: 'nexus-test' })).length,
        };
      },
      {
        first: remotePartition('https://one.example'),
        second: remotePartition('https://two.example'),
      },
    );
    expect(cookies).toEqual({ first: 1, second: 0, local: 0 });
    const chooserClosed = chooser.waitForEvent('close');
    await chooser.getByRole('button', { name: 'Use this computer' }).click();
    await chooserClosed;
    await expect.poll(() => app.windows().length).toBe(1);
    await expect(app.windows()[0].getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
