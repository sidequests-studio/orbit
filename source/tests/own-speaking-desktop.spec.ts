// 0.82.2 (a tester's report, from the desktop app: "a user cant see their own outline when they're talking"): the
// desktop app itself, in a voice channel through its own call server, with a voice in its (fake) microphone
// (tests/fixtures-voice.wav, from scripts/make-test-voice.mjs; never out loud). Your tile, the call panel and your name under the
// channel get the outline.
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { createServer } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, openRailServer } from './firstScreens';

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

/** Whether `selector` (with `text` in it, if given) showed as talking at any moment in the next 4 seconds. */
async function lightsUp(page: Page, selector: string, text = '') {
  return page.evaluate(
    ([css, wanted]) =>
      new Promise<boolean>((done) => {
        const started = Date.now();
        const timer = setInterval(() => {
          const talking = [...document.querySelectorAll<HTMLElement>(css)].some(
            (element) => !wanted || element.textContent?.includes(wanted),
          );
          if (talking || Date.now() - started > 4_000) {
            clearInterval(timer);
            done(talking);
          }
        }, 40);
      }),
    [selector, text] as const,
  );
}

test('the desktop app shows your own talking outline in a voice channel', async () => {
  test.skip(process.env.NEXUS_TEST_LIVEKIT_NATIVE !== '1', 'Requires the pinned native LiveKit server');
  test.setTimeout(150_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-own-speaking-desktop-'));
  let desktop: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const [port, tcpPort, udpPort] = await unusedPorts(3);
    desktop = await electron.launch({
      args: [
        '.',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--mute-audio',
        `--use-file-for-fake-audio-capture=${resolve('tests/fixtures-voice.wav')}`,
      ],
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
    const page = await desktop.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('desktoptalker');
    await page.getByPlaceholder('How others see you').fill('Desktop Talker');
    await page.getByPlaceholder('At least 10 characters').fill('tester-password-1');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Agree and create account' }).click();
    // handleFirstScreens answers the tour and the recovery key as they come.
    await expect(page.getByRole('button', { name: 'Show servers' })).toBeVisible({ timeout: 30_000 });
    await page.addLocatorHandler(page.getByRole('dialog', { name: 'Welcome to Desktop talk' }), (dialog) =>
      dialog.getByRole('button', { name: 'Let’s go' }).click(),
    );
    await page.evaluate(async () => {
      const server = await fetch('/api/servers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Desktop talk' }),
      });
      if (!server.ok) throw new Error(`Server creation failed: ${server.status}`);
      const serverId = ((await server.json()) as { id: string }).id;
      const channel = await fetch(`/api/servers/${serverId}/channels`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'meeting', type: 'voice' }),
      });
      if (!channel.ok) throw new Error(`Voice channel creation failed: ${channel.status}`);
    });
    await openRailServer(page, 'Desktop talk');
    await page.getByRole('button', { name: 'meeting', exact: true }).click();
    await expect(page.locator('.voice-status')).toContainText('Connected to voice channel', {
      timeout: 30_000,
    });

    await expect
      .poll(() => lightsUp(page, '.call-tile[data-speaking="true"][aria-label="Desktop Talker (you)"]'), {
        timeout: 30_000,
      })
      .toBe(true);
    await expect
      .poll(() => lightsUp(page, '.voice-panel[data-speaking="true"]'), { timeout: 30_000 })
      .toBe(true);
    await expect
      .poll(() => lightsUp(page, '.voice-member.speaking', 'Desktop Talker'), { timeout: 30_000 })
      .toBe(true);
  } finally {
    await desktop?.close().catch(() => undefined);
    removeTestTempDirectory(dataDir);
  }
});
