import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { RoomServiceClient } from 'livekit-server-sdk';
import { createServer } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { startTestLiveKit } from './testLiveKit';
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

async function hasRemoteAudio(page: Page, name: string) {
  return page.evaluate(
    (remoteName) =>
      [...document.querySelectorAll<HTMLElement>('.video-tile')].some((tile) => {
        if (tile.innerText.trim() !== remoteName) return false;
        const stream = tile.querySelector('video')?.srcObject as MediaStream | null;
        return stream?.getAudioTracks().some((track) => track.readyState === 'live') ?? false;
      }),
    name,
  );
}

async function hasRemoteVideo(page: Page, name: string) {
  return page.evaluate(
    (remoteName) =>
      [...document.querySelectorAll<HTMLElement>('.video-tile')].some((tile) => {
        if (tile.innerText.trim() !== remoteName) return false;
        const stream = tile.querySelector('video')?.srcObject as MediaStream | null;
        return stream?.getVideoTracks().some((track) => track.readyState === 'live') ?? false;
      }),
    name,
  );
}

test('members join a voice channel through Orbit UI and receive audio and video', async () => {
  test.skip(
    process.env.NEXUS_TEST_LIVEKIT_NATIVE !== '1',
    'Requires the pinned native LiveKit server and built UI',
  );
  const participantCount = Number(process.env.NEXUS_SFU_UI_PARTICIPANTS ?? 2);
  if (!Number.isInteger(participantCount) || participantCount < 2 || participantCount > 8)
    throw new Error('NEXUS_SFU_UI_PARTICIPANTS must be an integer from 2 to 8');
  const memberName = (index: number) =>
    index === 0 ? 'Voice Owner' : participantCount === 2 ? 'Voice Member' : `Voice Member ${index}`;
  test.setTimeout(120_000);

  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-sfu-ui-'));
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
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    });

    for (const [index, username] of Array.from({ length: participantCount }, (_, index) =>
      index === 0 ? 'voiceowner' : `voicemember${index}`,
    ).entries()) {
      const context = await browser.newContext({
        baseURL: address,
        permissions: ['camera', 'microphone', 'local-network-access'],
      });
      contexts.push(context);
      const registered = await context.request.post('/api/auth/register', {
        data: {
          username,
          displayName: memberName(index),
          password: 'test-password-123',
        },
      });
      expect(registered.status()).toBe(200);
    }

    const owner = contexts[0];
    const created = await owner.request.post('/api/servers', { data: { name: 'Voice UI server' } });
    expect(created.status()).toBe(200);
    const serverId = ((await created.json()) as { id: string }).id;
    const channel = await owner.request.post(`/api/servers/${serverId}/channels`, {
      data: { name: 'meeting', type: 'voice' },
    });
    expect(channel.status()).toBe(200);
    const channelId = ((await channel.json()) as { id: string }).id;
    const invite = await owner.request.post(`/api/servers/${serverId}/invites`, { data: {} });
    expect(invite.status()).toBe(200);
    const code = ((await invite.json()) as { code: string }).code;
    for (const context of contexts.slice(1))
      expect((await context.request.post(`/api/invites/${code}/join`, { data: {} })).status()).toBe(200);

    const pages = await Promise.all(
      contexts.map(async (context) => {
        const page = await context.newPage();
        await handleFirstScreens(page);
        await page.goto(address);
        await openRailServer(page, 'Voice UI server');
        return page;
      }),
    );
    const roomService = new RoomServiceClient(sidecar.httpUrl, sidecar.apiKey, sidecar.apiSecret);
    for (const page of pages) {
      await page.getByRole('button', { name: 'meeting', exact: true }).click();
      await expect(page.locator('.voice-status')).toContainText('Connected to voice channel', {
        timeout: 15000,
      });
    }
    await expect
      .poll(async () => (await roomService.listParticipants(`nexus-channel-${channelId}`)).length, {
        timeout: 20000,
      })
      .toBe(participantCount);
    for (const [index, page] of pages.entries()) {
      await expect(page.locator('.call-summary')).toContainText(`${participantCount} participant(s)`);
      await expect
        .poll(() => hasRemoteAudio(page, index === 0 ? memberName(1) : memberName(0)), {
          timeout: 15000,
        })
        .toBe(true);
    }

    await pages[0].getByRole('button', { name: 'Start video call' }).click();
    await expect(pages[0].locator('.voice-status')).toContainText('Connected to voice channel');
    await expect.poll(() => hasRemoteVideo(pages[1], 'Voice Owner'), { timeout: 20000 }).toBe(true);

    if (participantCount > 2) {
      for (const page of pages.slice(1)) await page.getByRole('button', { name: 'Start video call' }).click();
      for (const [index, page] of pages.entries()) {
        const peerNames = Array.from({ length: participantCount }, (_, peer) => peer)
          .filter((peer) => peer !== index)
          .map(memberName);
        await expect
          .poll(
            () =>
              page.evaluate(
                (names) =>
                  names.every((name) => {
                    const tile = [...document.querySelectorAll<HTMLElement>('.video-tile')].find(
                      (element) => element.querySelector('span')?.textContent === name,
                    );
                    const stream = tile?.querySelector('video')?.srcObject as MediaStream | null;
                    return (
                      stream?.getAudioTracks().some((track) => track.readyState === 'live') &&
                      stream?.getVideoTracks().some((track) => track.readyState === 'live')
                    );
                  }),
                peerNames,
              ),
            { timeout: 30_000 },
          )
          .toBe(true);
      }
    }

    await pages[0].locator('.voice-status').getByRole('button', { name: 'Leave' }).click();
    await expect(pages[0].locator('.voice-status')).toHaveCount(0);
    await expect
      .poll(async () => (await roomService.listParticipants(`nexus-channel-${channelId}`)).length, {
        timeout: 20000,
      })
      .toBe(participantCount - 1);
    await expect(pages[1].locator('.call-summary')).toContainText(`${participantCount - 1} participant(s)`);
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    await browser?.close();
    await nexus?.stop();
    await sidecar?.stop();
    removeTestTempDirectory(dataDir);
  }
});
