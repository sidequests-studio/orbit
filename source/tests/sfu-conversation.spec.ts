import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { RoomServiceClient } from 'livekit-server-sdk';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';
import { startTestLiveKit } from './testLiveKit';

async function unusedPorts(count: number) {
  const ports = new Set<number>();
  while (ports.size < count) {
    const listener = createServer();
    await new Promise<void>((ready) => listener.listen(0, '127.0.0.1', ready));
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Could not allocate a local port');
    ports.add(address.port);
    await new Promise<void>((closed) => listener.close(() => closed()));
  }
  return [...ports];
}

/** 0.68: a new account's first app makes its encryption keys and shows the recovery key once. */
async function saveRecoveryKey(page: Page) {
  await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
  await page.getByRole('button', { name: 'Done' }).click();
}

async function hasRemoteVideo(page: Page, name: string) {
  return page.evaluate(
    (remoteName) =>
      [...document.querySelectorAll<HTMLElement>('.video-tile')].some((tile) => {
        if (tile.innerText.trim() !== remoteName) return false;
        const video = tile.querySelector('video');
        const stream = video?.srcObject as MediaStream | null;
        // A picture, not just a track: 0.68.3 frames are sealed, and frames that don't open never show one.
        return (
          !!video?.videoWidth &&
          (stream?.getVideoTracks().some((track) => track.readyState === 'live') ?? false)
        );
      }),
    name,
  );
}

test('two friends join a direct call through the SFU and receive video', async () => {
  test.skip(
    process.env.NEXUS_TEST_LIVEKIT_NATIVE !== '1',
    'Requires the pinned native LiveKit server and built UI',
  );
  test.setTimeout(120_000);

  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-sfu-conversation-'));
  let sidecar: Awaited<ReturnType<typeof startTestLiveKit>> | undefined;
  let nexus: Awaited<ReturnType<typeof createNexusServer>> | undefined;
  let browser: Browser | undefined;
  const contexts: BrowserContext[] = [];
  try {
    const [port, tcpPort, udpPort] = await unusedPorts(3);
    sidecar = await startTestLiveKit({ dataDir, port, tcpPort, udpPort, startupTimeoutMs: 20000 });
    nexus = await createNexusServer({
      dataDir,
      port: 0,
      staticDir: resolve('dist'),
      livekit: {
        httpUrl: sidecar.httpUrl,
        wsUrl: sidecar.wsUrl,
        apiKey: sidecar.apiKey,
        apiSecret: sidecar.apiSecret,
      },
    });
    const address = await nexus.start();
    browser = await chromium.launch({
      // NEXUS_TEST_BROWSER=msedge on a PC without Chrome. The fake microphone beeps: never out loud.
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
    });
    let secondId = '';
    for (const [index, username] of ['directcaller', 'directfriend'].entries()) {
      const context = await browser.newContext({
        baseURL: address,
        permissions: ['camera', 'microphone', 'local-network-access'],
      });
      contexts.push(context);
      const response = await context.request.post('/api/auth/register', {
        // With a birthday, as the sign-up screen sends it (without one Orbit asks for it first).
        data: {
          username,
          displayName: username,
          password: 'test-password-123',
          birthDate: { day: 2, month: 2, year: 1991 },
        },
      });
      expect(response.status()).toBe(200);
      const userId = ((await response.json()) as { user: { id: string } }).user.id;
      if (index === 1) secondId = userId;
      // The welcome tour (accounts made this week) would cover the call buttons.
      await context.addInitScript((id) => localStorage.setItem(`orbit:app-welcome:${id}`, '1'), userId);
    }
    const created = await contexts[0].request.post('/api/conversations', {
      data: { userIds: [secondId] },
    });
    expect(created.status()).toBe(200);
    const conversationId = ((await created.json()) as { id: string }).id;
    const pages = await Promise.all(
      contexts.map(async (context) => {
        const page = await context.newPage();
        await page.goto(address);
        return page;
      }),
    );
    const roomService = new RoomServiceClient(sidecar.httpUrl, sidecar.apiKey, sidecar.apiSecret);
    for (const page of pages) await expect(page.getByLabel('Connected to host')).toBeAttached();
    for (const page of pages) await saveRecoveryKey(page);
    await pages[0].getByRole('button', { name: 'Start video call' }).click();
    const ringing = pages[1].getByRole('alert').filter({ hasText: 'directcaller is calling' });
    await expect(ringing).toContainText('Video call');
    await ringing.getByRole('button', { name: 'Join' }).click();
    await expect
      .poll(async () => (await roomService.listParticipants(`nexus-conversation-${conversationId}`)).length, {
        timeout: 20_000,
      })
      .toBe(2);
    for (const [index, page] of pages.entries()) {
      await expect(page.locator('.call-summary')).toContainText('2 participant(s)');
      await expect
        .poll(() => hasRemoteVideo(page, index === 0 ? 'directfriend' : 'directcaller'), { timeout: 20_000 })
        .toBe(true);
    }
    // 0.68.3: the video above arrived end-to-end encrypted (LiveKit relayed sealed frames); both see the same code.
    await expect(pages[0].locator('.call-e2ee')).toContainText(/\d{4} \d{4}/);
    await expect(pages[1].locator('.call-e2ee')).toHaveText(await pages[0].locator('.call-e2ee').innerText());
    await pages[0].getByRole('button', { name: 'Turn camera off' }).click();
    await expect(pages[0].getByRole('button', { name: 'Turn camera on' })).toBeVisible();
    await expect.poll(() => hasRemoteVideo(pages[1], 'directcaller'), { timeout: 20_000 }).toBe(false);
    await pages[0].getByRole('button', { name: 'Turn camera on' }).click();
    await expect(pages[0].getByRole('button', { name: 'Turn camera off' })).toBeVisible();
    await expect.poll(() => hasRemoteVideo(pages[1], 'directcaller'), { timeout: 20_000 }).toBe(true);
    await pages[0].locator('.call-view').getByRole('button', { name: 'More options' }).click();
    await pages[0].getByRole('menuitem', { name: 'Connection details' }).click();
    const details = pages[0].getByRole('dialog', { name: 'Connection details' });
    const participantStats = details.getByRole('region', { name: 'Media from directfriend' });
    await expect(participantStats).toContainText('Media arrives through the call server');
    const incomingRate = participantStats.getByText('Incoming media').locator('..').locator('dd');
    await expect.poll(() => incomingRate.innerText(), { timeout: 20_000 }).not.toBe('Unavailable');
    await pages[0].keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    await pages[0].evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16;
      canvas.getContext('2d')?.fillRect(0, 0, 16, 16);
      document.body.append(canvas);
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        configurable: true,
        value: async () => canvas.captureStream(5),
      });
    });
    await pages[0].getByRole('button', { name: 'Share screen' }).click();
    await expect(pages[0].locator('.call-screen-audio-note')).toContainText('No screen audio was captured', {
      timeout: 20_000,
    });
    await expect(pages[1].getByText('directcaller screen')).toBeVisible({ timeout: 20_000 });
    await pages[0].getByRole('button', { name: 'Stop sharing' }).click();
    await expect(pages[0].locator('.call-screen-audio-note')).toHaveCount(0);
    await pages[0].locator('.call-controls').getByRole('button', { name: 'Leave' }).click();
    await expect
      .poll(async () => (await roomService.listParticipants(`nexus-conversation-${conversationId}`)).length, {
        timeout: 20_000,
      })
      .toBe(1);
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    await browser?.close();
    await nexus?.stop();
    await sidecar?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
