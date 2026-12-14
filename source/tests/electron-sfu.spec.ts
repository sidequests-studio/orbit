import { test, expect, _electron as electron, chromium, type Page } from '@playwright/test';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openRailServer } from './firstScreens';

async function unusedPorts(count: number) {
  const ports = new Set<number>();
  while (ports.size < count) {
    const listener = createServer();
    await new Promise<void>((ready) => listener.listen(0, '127.0.0.1', ready));
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Could not allocate a local test port');
    ports.add(address.port);
    await new Promise<void>((closed) => listener.close(() => closed()));
  }
  return [...ports];
}

async function hasRemoteTrack(page: Page, name: string, kind: 'audio' | 'video') {
  return page.evaluate(
    ({ remoteName, trackKind }) =>
      [...document.querySelectorAll<HTMLElement>('.video-tile')].some((tile) => {
        if (tile.innerText.trim() !== remoteName) return false;
        const stream = tile.querySelector('video')?.srcObject as MediaStream | null;
        return (
          stream?.getTracks().some((track) => track.kind === trackKind && track.readyState === 'live') ??
          false
        );
      }),
    { remoteName: name, trackKind: kind },
  );
}

test('Electron and Chrome exchange live media through the local SFU', async () => {
  test.skip(
    process.env.NEXUS_TEST_LIVEKIT_NATIVE !== '1',
    'Requires the pinned Windows LiveKit binary and built Orbit app',
  );
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-electron-sfu-'));
  let desktop: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const [port, tcpPort, udpPort] = await unusedPorts(3);
    desktop = await electron.launch({
      args: ['.', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
      env: {
        ...process.env,
        NEXUS_DESKTOP_CONNECTION: 'local',
        NEXUS_PORT: '0',
        NEXUS_DATA_DIR: dataDir,
        NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
        NEXUS_HOST: '127.0.0.1',
        NEXUS_LIVEKIT_PORT: String(port),
        NEXUS_LIVEKIT_TCP_PORT: String(tcpPort),
        NEXUS_LIVEKIT_UDP_PORT: String(udpPort),
        NEXUS_LOG_LEVEL: 'error',
      },
    });
    const desktopPage = await desktop.firstWindow();
    await handleFirstScreens(desktopPage);
    await desktopPage.getByRole('button', { name: 'New here? Create an account' }).click();
    await desktopPage.getByPlaceholder('Your username').fill('electronvoiceowner');
    await desktopPage.getByPlaceholder('How others see you').fill('Electron Voice Owner');
    await desktopPage.getByPlaceholder('At least 10 characters').fill('test-password-123');
    await desktopPage.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await desktopPage.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await desktopPage.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await desktopPage.getByRole('button', { name: 'Create account' }).click();
    await expect(desktopPage.getByRole('button', { name: 'Show servers' })).toBeVisible({ timeout: 30_000 });
    const bootstrap = await desktopPage.evaluate(
      async () => (await (await fetch('/api/bootstrap')).json()) as { calling: { sfuAvailable: boolean } },
    );
    expect(bootstrap.calling.sfuAvailable).toBe(true);
    const baseURL = new URL(desktopPage.url()).origin;

    const { channelId, inviteCode } = await desktopPage.evaluate(async () => {
      const server = await fetch('/api/servers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Electron voice server' }),
      });
      if (!server.ok) throw new Error(`Server creation failed: ${server.status}`);
      const serverId = ((await server.json()) as { id: string }).id;
      const channel = await fetch(`/api/servers/${serverId}/channels`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'meeting', type: 'voice' }),
      });
      if (!channel.ok) throw new Error(`Voice channel creation failed: ${channel.status}`);
      const channelId = ((await channel.json()) as { id: string }).id;
      const invite = await fetch(`/api/servers/${serverId}/invites`, { method: 'POST' });
      if (!invite.ok) throw new Error(`Invite creation failed: ${invite.status}`);
      const inviteCode = ((await invite.json()) as { code: string }).code;
      return { channelId, inviteCode };
    });

    browser = await chromium.launch({
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    });
    const chromeContext = await browser.newContext({
      baseURL,
      permissions: ['camera', 'microphone', 'local-network-access'],
    });
    const registered = await chromeContext.request.post('/api/auth/register', {
      data: {
        username: 'chromevoicemember',
        displayName: 'Chrome Voice Member',
        password: 'test-password-123',
      },
    });
    expect(registered.status()).toBe(200);
    expect((await chromeContext.request.post(`/api/invites/${inviteCode}/join`, { data: {} })).status()).toBe(
      200,
    );

    await desktopPage.reload();
    await openRailServer(desktopPage, 'Electron voice server');
    await desktopPage.getByRole('button', { name: 'meeting', exact: true }).click();
    await expect(desktopPage.locator('.voice-status')).toContainText('Connected to voice channel', {
      timeout: 20000,
    });
    await desktopPage.getByRole('button', { name: 'Start video call' }).click();
    await expect(desktopPage.locator('.voice-status')).toContainText('Connected to voice channel', {
      timeout: 20000,
    });

    const chromePage = await chromeContext.newPage();
    await handleFirstScreens(chromePage);
    await chromePage.goto(baseURL);
    await openRailServer(chromePage, 'Electron voice server');
    await chromePage.getByRole('button', { name: 'meeting', exact: true }).click();
    await expect(chromePage.locator('.voice-status')).toContainText('Connected to voice channel', {
      timeout: 20000,
    });
    await expect
      .poll(() => hasRemoteTrack(chromePage, 'Electron Voice Owner', 'video'), { timeout: 20000 })
      .toBe(true);
    await chromePage.getByRole('button', { name: 'Start video call' }).click();
    try {
      await expect
        .poll(() => hasRemoteTrack(desktopPage, 'Chrome Voice Member', 'video'), { timeout: 20000 })
        .toBe(true);
    } catch (error) {
      console.log(
        'Desktop media diagnostic',
        JSON.stringify(
          await desktopPage.evaluate(() => ({
            tiles: [...document.querySelectorAll<HTMLElement>('.video-tile')].map((tile) => ({
              text: tile.innerText,
              tracks: (tile.querySelector('video')?.srcObject as MediaStream | null)
                ?.getTracks()
                .map((track) => ({ kind: track.kind, state: track.readyState, enabled: track.enabled })),
            })),
            errors: [...document.querySelectorAll<HTMLElement>('.call-error,.toast')].map(
              (node) => node.innerText,
            ),
          })),
        ),
      );
      console.log(
        'Chrome media diagnostic',
        JSON.stringify(
          await chromePage.evaluate(() => ({
            tiles: [...document.querySelectorAll<HTMLElement>('.video-tile')].map((tile) => ({
              text: tile.innerText,
              tracks: (tile.querySelector('video')?.srcObject as MediaStream | null)
                ?.getTracks()
                .map((track) => ({ kind: track.kind, state: track.readyState, enabled: track.enabled })),
            })),
            errors: [...document.querySelectorAll<HTMLElement>('.call-error,.toast')].map(
              (node) => node.innerText,
            ),
          })),
        ),
      );
      throw error;
    }
    await expect
      .poll(() => hasRemoteTrack(desktopPage, 'Chrome Voice Member', 'audio'), { timeout: 20000 })
      .toBe(true);
    expect(channelId).toBeTruthy();
  } finally {
    await browser?.close();
    await desktop?.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
