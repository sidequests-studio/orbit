// 0.82.2 (a tester's report: "a user cant see their own outline when they're talking"): in a call, your own tile, your
// name under the voice channel and the call panel get the talking outline while you talk — peer to peer and through
// the call server. The voice is tests/fixtures-voice.wav (made by scripts/make-test-voice.mjs; a beep or a steady tone is
// removed by the browser's noise suppression, so it wouldn't count as talking), never out loud (--mute-audio).
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';
import { startTestLiveKit } from './testLiveKit';
import { openRailServer } from './firstScreens';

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
const ownTile = (name: string) => `.call-tile[data-speaking="true"][aria-label="${name} (you)"]`;

for (const engine of ['peer to peer', 'call server', 'voice channel'] as const) {
  test(`your own talking outline shows in a call (${engine})`, async () => {
    test.skip(
      engine !== 'peer to peer' && process.env.NEXUS_TEST_LIVEKIT_NATIVE !== '1',
      'Requires the pinned native LiveKit server',
    );
    test.setTimeout(150_000);
    const dataDir = mkdtempSync(join(tmpdir(), 'nexus-own-speaking-'));
    let sidecar: Awaited<ReturnType<typeof startTestLiveKit>> | undefined;
    let nexus: Awaited<ReturnType<typeof createNexusServer>> | undefined;
    let browser: Browser | undefined;
    const contexts: BrowserContext[] = [];
    try {
      if (engine !== 'peer to peer') {
        const [port, tcpPort, udpPort] = await unusedPorts(3);
        sidecar = await startTestLiveKit({ dataDir, port, tcpPort, udpPort, startupTimeoutMs: 20000 });
      }
      nexus = await createNexusServer({
        dataDir,
        port: 0,
        staticDir: resolve('dist'),
        ...(sidecar
          ? {
              livekit: {
                httpUrl: sidecar.httpUrl,
                wsUrl: sidecar.wsUrl,
                apiKey: sidecar.apiKey,
                apiSecret: sidecar.apiSecret,
              },
            }
          : {}),
      });
      const address = await nexus.start();
      browser = await chromium.launch({
        channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
        headless: true,
        args: [
          '--use-fake-device-for-media-stream',
          '--use-fake-ui-for-media-stream',
          '--mute-audio',
          `--use-file-for-fake-audio-capture=${resolve('tests/fixtures-voice.wav')}`,
        ],
      });
      const ids: string[] = [];
      for (const username of ['speakcaller', 'speakfriend']) {
        const context = await browser.newContext({
          baseURL: address,
          permissions: ['camera', 'microphone', 'local-network-access'],
        });
        contexts.push(context);
        const response = await context.request.post('/api/auth/register', {
          data: {
            username,
            displayName: username,
            password: 'tester-password-1',
            birthDate: { day: 2, month: 2, year: 1991 },
          },
        });
        expect(response.status()).toBe(200);
        const id = ((await response.json()) as { user: { id: string } }).user.id;
        ids.push(id);
        await context.addInitScript((userId) => localStorage.setItem(`orbit:app-welcome:${userId}`, '1'), id);
      }
      if (engine === 'voice channel') {
        const created = await contexts[0].request.post('/api/servers', { data: { name: 'Talk server' } });
        const serverId = ((await created.json()) as { id: string }).id;
        expect(
          (
            await contexts[0].request.post(`/api/servers/${serverId}/channels`, {
              data: { name: 'meeting', type: 'voice' },
            })
          ).status(),
        ).toBe(200);
        const invite = await contexts[0].request.post(`/api/servers/${serverId}/invites`, { data: {} });
        const code = ((await invite.json()) as { code: string }).code;
        expect((await contexts[1].request.post(`/api/invites/${code}/join`, { data: {} })).status()).toBe(
          200,
        );
      } else {
        const conversation = await contexts[0].request.post('/api/conversations', {
          data: { userIds: [ids[1]] },
        });
        expect(conversation.status()).toBe(200);
      }
      const pages = await Promise.all(
        contexts.map(async (context) => {
          const page = await context.newPage();
          // The server's welcome (its first opening, which may come before the recovery key) covers what's under it.
          await page.addLocatorHandler(
            page.getByRole('dialog', { name: 'Welcome to Talk server' }),
            (dialog) => dialog.getByRole('button', { name: 'Let’s go' }).click(),
          );
          await page.goto(address);
          await page.getByRole('checkbox', { name: /saved my recovery key/ }).check({ timeout: 30_000 });
          await page.getByRole('button', { name: 'Done' }).click({ timeout: 10_000 });
          return page;
        }),
      );
      if (engine === 'voice channel') {
        for (const page of pages) {
          await openRailServer(page, 'Talk server');
          await page.getByRole('button', { name: 'meeting', exact: true }).click();
          await expect(page.locator('.voice-status')).toContainText('Connected to voice channel', {
            timeout: 15_000,
          });
        }
      } else {
        await pages[0].getByRole('button', { name: 'Start voice call' }).click();
        await pages[1]
          .getByRole('alert')
          .filter({ hasText: 'speakcaller is calling' })
          .getByRole('button', { name: 'Join' })
          .click();
      }
      for (const page of pages)
        await expect(page.locator('.call-summary')).toContainText('2 participant(s)', { timeout: 30_000 });

      for (const [page, name] of [
        [pages[0], 'speakcaller'],
        [pages[1], 'speakfriend'],
      ] as const) {
        await expect.poll(() => lightsUp(page, ownTile(name)), { timeout: 30_000 }).toBe(true);
        await expect
          .poll(() => lightsUp(page, '.voice-panel[data-speaking="true"]'), { timeout: 30_000 })
          .toBe(true);
        if (engine === 'voice channel')
          await expect
            .poll(() => lightsUp(page, '.voice-member.speaking', name), { timeout: 30_000 })
            .toBe(true);
      }
      // And the other person's outline, as you see it.
      await expect
        .poll(() => lightsUp(pages[0], '.call-tile[data-speaking="true"][aria-label="speakfriend"]'), {
          timeout: 30_000,
        })
        .toBe(true);
    } finally {
      for (const context of contexts) await context.close().catch(() => undefined);
      await browser?.close();
      await nexus?.stop();
      await sidecar?.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
}
