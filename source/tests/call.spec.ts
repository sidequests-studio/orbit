import { test, expect, chromium } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { handleFirstScreens, openRailServer } from './firstScreens';

test('two clients exchange live WebRTC video on the local host', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-'));
  const server = await createNexusServer({ dataDir, staticDir: join(process.cwd(), 'dist'), port: 0 });
  const address = await server.start();
  const browser = await chromium.launch({
    channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
    headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  try {
    const a = await browser.newContext({ baseURL: address, permissions: ['camera', 'microphone'] });
    const b = await browser.newContext({ baseURL: address, permissions: ['camera', 'microphone'] });
    await a.request.post('/api/auth/register', {
      data: { username: 'alice', displayName: 'Alice', password: 'test-password-123' },
    });
    const bob = (await (
      await b.request.post('/api/auth/register', {
        data: { username: 'bob', displayName: 'Bob', password: 'test-password-123' },
      })
    ).json()) as { user: { id: string } };
    const conversationResponse = await a.request.post('/api/conversations', {
      data: { userIds: [bob.user.id] },
    });
    const conversationId = ((await conversationResponse.json()) as { id: string }).id;
    await b.request.patch(`/api/conversations/${conversationId}`, { data: { hidden: true } });
    await b.request.post('/api/servers', { data: { name: 'Bob server' } });
    const pageA = await a.newPage(),
      pageB = await b.newPage(),
      pageBSecondTab = await b.newPage();
    for (const page of [pageA, pageB, pageBSecondTab]) await handleFirstScreens(page);
    await Promise.all([pageA.goto('/'), pageB.goto('/'), pageBSecondTab.goto('/')]);
    await expect(pageA.getByRole('button', { name: 'Start video call' })).toBeVisible();
    await expect(pageA.locator('[aria-label="Connected to host"]')).toBeAttached();
    await expect(pageB.locator('[aria-label="Connected to host"]')).toBeAttached();
    await expect(pageBSecondTab.locator('[aria-label="Connected to host"]')).toBeAttached();
    await openRailServer(pageB, 'Bob server');
    await expect(pageB.locator('.secondary-sidebar')).toContainText('Bob server');
    await pageA.getByRole('button', { name: 'Mute', exact: true }).click();
    await expect(pageA.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
    await pageA.getByRole('button', { name: 'Start video call' }).click();
    const ringing = (page: typeof pageB) => page.getByRole('alert').filter({ hasText: 'Alice is calling' });
    await expect(ringing(pageB)).toContainText('Video call');
    await expect(ringing(pageBSecondTab)).toContainText('Video call');
    await ringing(pageB).getByRole('button', { name: 'Join' }).click();
    await expect(pageB.locator('.secondary-sidebar')).toContainText('DIRECT MESSAGES');
    await expect(pageA.getByText('2 participant(s)')).toBeVisible({ timeout: 30_000 });
    await expect(pageB.getByText('2 participant(s)')).toBeVisible({ timeout: 15_000 });
    // The other tab stops ringing once this one is in the call.
    await expect(ringing(pageBSecondTab)).toHaveCount(0, { timeout: 15_000 });
    await expect(pageA.locator('.voice-status')).toContainText('Connected to call');
    await expect(pageA.locator('.call-summary')).toContainText('Connected to call');
    const localAudioEnabled = await pageA
      .locator('.video-tile video')
      .first()
      .evaluate((element: HTMLVideoElement) =>
        (element.srcObject as MediaStream)?.getAudioTracks().some((track) => track.enabled),
      );
    expect(localAudioEnabled).toBe(false);
    await pageA.locator('.user-panel').getByRole('button', { name: 'Unmute', exact: true }).click();
    const unmutedAudioEnabled = await pageA
      .locator('.video-tile video')
      .first()
      .evaluate((element: HTMLVideoElement) =>
        (element.srcObject as MediaStream)?.getAudioTracks().some((track) => track.enabled),
      );
    expect(unmutedAudioEnabled).toBe(true);
    const remoteHasVideo = await pageA
      .locator('.video-tile video')
      .nth(1)
      .evaluate((element: HTMLVideoElement) => !!(element.srcObject as MediaStream)?.getVideoTracks().length);
    expect(remoteHasVideo).toBe(true);
    await pageA.getByRole('button', { name: 'Turn camera off' }).click();
    await expect(pageA.getByRole('button', { name: 'Turn camera on' })).toBeVisible();
    await expect
      .poll(() =>
        pageA
          .locator('.video-tile')
          .filter({ hasText: 'Alice (you)' })
          .locator('video')
          .evaluate(
            (element: HTMLVideoElement) =>
              (element.srcObject as MediaStream)
                .getVideoTracks()
                .filter((track) => track.readyState === 'live').length,
          ),
      )
      .toBe(0);
    await pageA.getByRole('button', { name: 'Turn camera on' }).click();
    await expect(pageA.getByRole('button', { name: 'Turn camera off' })).toBeEnabled();
    await expect
      .poll(() =>
        pageA
          .locator('.video-tile')
          .filter({ hasText: 'Alice (you)' })
          .locator('video')
          .evaluate(
            (element: HTMLVideoElement) =>
              (element.srcObject as MediaStream)
                .getVideoTracks()
                .filter((track) => track.readyState === 'live').length,
          ),
      )
      .toBeGreaterThan(0);
    await Promise.all(
      [pageA, pageB].map((page, index) =>
        page.evaluate(async (includeAudio) => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 16;
          canvas.style.cssText = 'position:fixed;left:-1000px;top:-1000px';
          document.body.append(canvas);
          canvas.getContext('2d')?.fillRect(0, 0, 16, 16);
          const display = canvas.captureStream(5);
          if (includeAudio) {
            const microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
            const audioTrack = microphone.getAudioTracks()[0];
            display.addTrack(audioTrack);
            (window as Window & { __testScreenAudioTrack?: MediaStreamTrack }).__testScreenAudioTrack =
              audioTrack;
          }
          Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
            configurable: true,
            value: async () => display,
          });
        }, index === 0),
      ),
    );
    await Promise.all([
      pageA.getByRole('button', { name: 'Share screen' }).click(),
      pageB.getByRole('button', { name: 'Share screen' }).click(),
    ]);
    await expect(pageA.getByText('Bob screen', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await expect(pageB.getByText('Alice screen', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await expect(pageA.locator('.call-screen-audio-note')).toHaveCount(0);
    await expect(pageB.locator('.call-screen-audio-note')).toContainText('No screen audio was captured');
    await pageA.evaluate(() => {
      const track = (window as Window & { __testScreenAudioTrack?: MediaStreamTrack }).__testScreenAudioTrack;
      if (!track) throw new Error('Missing test screen audio track');
      track.stop();
      // A real capture source emits ended; stop() alone does not emit it.
      track.dispatchEvent(new Event('ended'));
    });
    await expect(pageA.locator('.call-screen-audio-note')).toContainText('No screen audio was captured');
    const localScreenVideoLive = await pageA
      .locator('.video-tile')
      .filter({ has: pageA.getByText('Your screen', { exact: true }) })
      .locator('video')
      .evaluate((element: HTMLVideoElement) =>
        (element.srcObject as MediaStream).getVideoTracks().some((track) => track.readyState === 'live'),
      );
    expect(localScreenVideoLive).toBe(true);
    await expect(pageA.locator('.call-error')).toHaveCount(0);
    await expect(pageB.locator('.call-error')).toHaveCount(0);
    // Connection details is in the call's More options; it opens with the numbers showing.
    await pageA.locator('.call-view').getByRole('button', { name: 'More options' }).click();
    await pageA.getByRole('menuitem', { name: 'Connection details' }).click();
    const connectionDetails = pageA.locator('.call-stats');
    await expect(connectionDetails).toContainText('Connected');
    await expect(
      connectionDetails
        .locator('dd')
        .filter({ hasText: /\d+(?:\.\d+)? kbps/ })
        .first(),
    ).toBeVisible({
      timeout: 15_000,
    });
    await a.setOffline(true);
    await expect(pageA.locator('.voice-status')).toContainText('Reconnecting…', { timeout: 10_000 });
    await expect(pageA.locator('.call-summary')).toContainText('Reconnecting…');
    await expect(pageA.locator('.voice-status')).toHaveClass(/reconnecting/);
    // The theme's amber (--amber, #ffb650).
    await expect(pageA.locator('.call-summary .live-dot')).toHaveCSS('background-color', 'rgb(255, 182, 80)');
    await a.setOffline(false);
    await expect(pageA.locator('.voice-status')).toContainText('Connected to call', { timeout: 20_000 });
    await expect(pageA.locator('.call-summary')).toContainText('Connected to call');
    await expect(pageA.locator('.voice-status')).not.toHaveClass(/reconnecting/);
    await a.close();
    await b.close();
  } finally {
    await browser.close();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
