// 0.75.0 (feedback: "i can't share my screen", then "Yes, build it"): sharing the phone's screen from Orbit's Android
// app. The app captures the screen and sends JPEG frames (ScreenCapture.java); here a stand-in app sends pink frames,
// and the other person in the call must see pink. Then the app ends the share (Android's own Stop sharing).
import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { startTestLiveKit } from './testLiveKit';

async function unusedPort() {
  const listener = createServer();
  await new Promise<void>((ready) => listener.listen(0, '127.0.0.1', ready));
  const address = listener.address();
  await new Promise<void>((closed) => listener.close(() => closed()));
  if (!address || typeof address === 'string') throw new Error('Could not allocate a local port');
  return address.port;
}

/** Orbit's Android app as the page sees it: the bridge, and a screen that is all pink. */
function standInApp() {
  type Message = { type: string; id?: string };
  const app = {
    onmessage: null as ((event: { data: string | ArrayBuffer }) => void) | null,
    postMessage(text: string) {
      const message = JSON.parse(text) as Message;
      const reply = (answer: object) =>
        setTimeout(() => app.onmessage?.({ data: JSON.stringify(answer) }), 20);
      const state = window as unknown as {
        shareTimer?: number;
        endShare?: () => void;
        shareStopped?: string;
      };
      if (message.type === 'push') reply({ type: 'push', subscription: null });
      if (message.type === 'screen-start') {
        reply({ type: 'screen-started', id: message.id });
        const canvas = new OffscreenCanvas(360, 800);
        const context = canvas.getContext('2d')!;
        state.shareTimer = window.setInterval(async () => {
          context.fillStyle = 'rgb(230, 20, 200)';
          context.fillRect(0, 0, 360, 800);
          const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
          app.onmessage?.({ data: await jpeg.arrayBuffer() });
        }, 100);
        state.endShare = () => {
          window.clearInterval(state.shareTimer);
          reply({ type: 'screen-ended', id: message.id });
        };
      }
      if (message.type === 'screen-stop') {
        window.clearInterval(state.shareTimer);
        state.shareStopped = message.id;
      }
    },
  };
  (window as unknown as { OrbitAndroid: typeof app }).OrbitAndroid = app;
}

async function openOrbit(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Skip all' }).click();
  await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
  await page.getByRole('button', { name: 'Done' }).click();
}

test('the phone app shares its screen in a direct call, and the other person sees it', async () => {
  await shareFromPhone(false);
});

test('… and through the call server (LiveKit), as in voice channels', async () => {
  test.skip(process.env.NEXUS_TEST_LIVEKIT_NATIVE !== '1', 'Requires the pinned native LiveKit server');
  await shareFromPhone(true);
});

async function shareFromPhone(throughServer: boolean) {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-phone-share-'));
  let sidecar:
    { httpUrl: string; wsUrl: string; apiKey: string; apiSecret: string; stop(): Promise<void> } | undefined;
  if (throughServer) {
    const [port, tcpPort, udpPort] = [await unusedPort(), await unusedPort(), await unusedPort()];
    sidecar = await startTestLiveKit({ dataDir, port, tcpPort, udpPort, startupTimeoutMs: 20000 });
  }
  const server = await createNexusServer({
    dataDir,
    staticDir: join(process.cwd(), 'dist'),
    port: 0,
    ...(sidecar && {
      livekit: {
        httpUrl: sidecar.httpUrl,
        wsUrl: sidecar.wsUrl,
        apiKey: sidecar.apiKey,
        apiSecret: sidecar.apiSecret,
      },
    }),
  });
  const address = await server.start();
  let browser: Browser | undefined;
  const permissions = throughServer ? ['microphone', 'local-network-access'] : ['microphone'];
  try {
    browser = await chromium.launch({
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      // The fake microphone beeps: never out loud. Headless Edge's graphics-card H.264 sends encrypted frames LiveKit's
      // other side never puts together (a plain browser share too, 7 Dec): the processor's encoder instead.
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--mute-audio',
        '--disable-accelerated-video-encode',
      ],
    });
    const plain = await browser.newPage();
    const userAgent = await plain.evaluate(() => navigator.userAgent);
    await plain.close();
    const phone = await browser.newContext({
      baseURL: address,
      permissions,
      userAgent: `${userAgent} OrbitAndroid/0.75.0`,
    });
    await phone.addInitScript(standInApp);
    const friend = await browser.newContext({ baseURL: address, permissions });
    const birthDate = { day: 2, month: 2, year: 1991 };
    await phone.request.post('/api/auth/register', {
      data: { username: 'ana', displayName: 'Ana', password: 'test-password-123', birthDate },
    });
    const ben = (await (
      await friend.request.post('/api/auth/register', {
        data: { username: 'ben', displayName: 'Ben', password: 'test-password-123', birthDate },
      })
    ).json()) as { user: { id: string } };
    await phone.request.post('/api/conversations', { data: { userIds: [ben.user.id] } });

    const ana = await phone.newPage();
    const benPage = await friend.newPage();
    await openOrbit(benPage);
    await openOrbit(ana);
    await ana.getByRole('button', { name: 'Start voice call' }).click();
    await expect(benPage.getByText('Ana is calling')).toBeVisible();
    await benPage.getByRole('button', { name: 'Join', exact: true }).last().click(); // the call card's, under the chat's
    await expect(ana.getByText('2 participant(s)')).toBeVisible({ timeout: 15_000 });

    await ana.getByRole('button', { name: 'Share screen' }).click();
    const shared = benPage.locator('.video-tile').filter({ has: benPage.getByText('Ana screen') });
    await expect(shared).toBeVisible({ timeout: 15_000 });
    await shared.getByRole('button', { name: 'Watch screen' }).click();
    // What Ben's video shows, in the middle: the phone's pink, upright like a phone.
    await expect
      .poll(
        () =>
          shared.locator('video').evaluate((video: HTMLVideoElement) => {
            if (!video.videoWidth) return null;
            const canvas = document.createElement('canvas');
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const context = canvas.getContext('2d')!;
            context.drawImage(video, 0, 0);
            const [r, g] = context.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
            return { pink: r > 190 && g < 70, portrait: video.videoHeight > video.videoWidth };
          }),
        { timeout: 15_000 },
      )
      .toEqual({ pink: true, portrait: true });
    await expect(ana.locator('.call-error')).toHaveCount(0);
    await expect(ana.locator('.call-screen-audio-note')).toHaveCount(0);

    // Android's own Stop sharing (or the notification's): the share ends for Ben too.
    await ana.evaluate(() => (window as unknown as { endShare: () => void }).endShare());
    await expect(shared).toHaveCount(0, { timeout: 15_000 });

    // Stop sharing in Orbit tells the app to stop capturing.
    await ana.getByRole('button', { name: 'Share screen' }).click();
    await expect(shared).toBeVisible({ timeout: 15_000 });
    await ana.getByRole('button', { name: 'Stop sharing' }).first().click();
    await expect
      .poll(() => ana.evaluate(() => (window as unknown as { shareStopped?: string }).shareStopped))
      .toBeTruthy();
    await expect(shared).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await browser?.close();
    await server.stop();
    await sidecar?.stop();
    removeTestTempDirectory(dataDir);
  }
}
