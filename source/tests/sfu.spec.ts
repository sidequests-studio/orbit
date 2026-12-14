import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { RoomServiceClient } from 'livekit-server-sdk';
import { createServer } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { startTestLiveKit } from './testLiveKit';

async function unusedPorts(count: number) {
  const ports = new Set<number>();
  while (ports.size < count) {
    const listener = createServer();
    await new Promise<void>((resolveReady) => listener.listen(0, '127.0.0.1', resolveReady));
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Could not allocate a local port');
    ports.add(address.port);
    await new Promise<void>((resolveClosed) => listener.close(() => resolveClosed()));
  }
  return [...ports];
}

async function remoteSubscribedVideos(page: Page) {
  return page.evaluate(() => {
    const room = (window as any).__sfuRoom;
    if (!room) return 0;
    return [...room.remoteParticipants.values()].filter((participant: any) =>
      [...participant.trackPublications.values()].some(
        (publication: any) =>
          publication.kind === 'video' &&
          publication.isSubscribed &&
          publication.track?.mediaStreamTrack?.readyState === 'live',
      ),
    ).length;
  });
}

test('authorized members publish and receive video through the local SFU', async () => {
  const testInfo = test.info();
  test.skip(
    process.env.NEXUS_TEST_LIVEKIT_NATIVE !== '1',
    'Requires the pinned native LiveKit server and loopback media',
  );
  const participantCount = Number(process.env.NEXUS_SFU_PARTICIPANTS ?? 5);
  if (!Number.isInteger(participantCount) || participantCount < 5 || participantCount > 8)
    throw new Error('NEXUS_SFU_PARTICIPANTS must be an integer from 5 to 8');
  const soakSeconds = Number(process.env.NEXUS_SFU_SOAK_SECONDS ?? 0);
  if (!Number.isInteger(soakSeconds) || (soakSeconds !== 0 && (soakSeconds < 60 || soakSeconds > 600)))
    throw new Error('NEXUS_SFU_SOAK_SECONDS must be 0 or an integer from 60 to 600');
  test.setTimeout(120_000 + soakSeconds * 1000);

  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-sfu-'));
  let sidecar: Awaited<ReturnType<typeof startTestLiveKit>> | undefined;
  let nexus: Awaited<ReturnType<typeof createNexusServer>> | undefined;
  let browser: Browser | undefined;
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  try {
    const [port, tcpPort, udpPort] = await unusedPorts(3);
    sidecar = await startTestLiveKit({ dataDir, port, tcpPort, udpPort, startupTimeoutMs: 20000 });
    nexus = await createNexusServer({
      dataDir,
      port: 0,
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
    for (let index = 0; index < participantCount; index += 1) {
      const context = await browser.newContext({
        baseURL: address,
        permissions: ['camera', 'microphone', 'local-network-access'],
      });
      contexts.push(context);
      const response = await context.request.post('/api/auth/register', {
        data: {
          username: index === 0 ? 'sfuowner' : `sfumember${index}`,
          displayName: index === 0 ? 'SFU Owner' : `SFU Member ${index}`,
          password: 'test-password-123',
        },
      });
      expect(response.status()).toBe(200);
    }

    const owner = contexts[0];
    const serverResponse = await owner.request.post('/api/servers', { data: { name: 'SFU test server' } });
    expect(serverResponse.status()).toBe(200);
    const serverId = ((await serverResponse.json()) as { id: string }).id;
    const channelResponse = await owner.request.post(`/api/servers/${serverId}/channels`, {
      data: { name: 'meeting', type: 'voice' },
    });
    expect(channelResponse.status()).toBe(200);
    const channelId = ((await channelResponse.json()) as { id: string }).id;
    const tokenPath = `/api/calls/channel/${channelId}/token`;
    expect((await contexts[1].request.post(tokenPath)).status()).toBe(403);
    const inviteResponse = await owner.request.post(`/api/servers/${serverId}/invites`, { data: {} });
    expect(inviteResponse.status()).toBe(200);
    const inviteCode = ((await inviteResponse.json()) as { code: string }).code;
    for (const context of contexts.slice(1)) {
      expect((await context.request.post(`/api/invites/${inviteCode}/join`, { data: {} })).status()).toBe(
        200,
      );
    }

    const roomService = new RoomServiceClient(sidecar.httpUrl, sidecar.apiKey, sidecar.apiSecret);
    const roomName = `nexus-channel-${channelId}`;
    for (const context of contexts) {
      const tokenResponse = await context.request.post(tokenPath);
      expect(tokenResponse.status()).toBe(200);
      const { url, token } = (await tokenResponse.json()) as { url: string; token: string };
      expect(url).toBe(sidecar.wsUrl);
      expect(token).toBeTruthy();

      const page = await context.newPage();
      pages.push(page);
      await page.route('**/sfu-smoke', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><title>Orbit SFU smoke</title><style>body{margin:0;display:grid;grid-template-columns:repeat(4,1fr)}video{width:100%;aspect-ratio:16/9;object-fit:contain}</style>',
        }),
      );
      await page.goto('/sfu-smoke');
      await page.addScriptTag({
        path: join(process.cwd(), 'node_modules/livekit-client/dist/livekit-client.umd.js'),
      });
      await page.evaluate(
        async ({ url, token }) => {
          const sdk = (window as any).LivekitClient;
          const room = new sdk.Room({ adaptiveStream: false, dynacast: false });
          (window as any).__sfuRoom = room;
          await room.connect(url, token);
          await room.localParticipant.setMicrophoneEnabled(true);
          await room.localParticipant.setCameraEnabled(true);
        },
        { url, token },
      );
    }

    await expect
      .poll(async () => (await roomService.listParticipants(roomName)).length, { timeout: 20000 })
      .toBe(participantCount);
    for (const page of pages) {
      await expect.poll(() => remoteSubscribedVideos(page), { timeout: 30000 }).toBe(participantCount - 1);
    }

    if (soakSeconds) {
      for (const page of pages)
        await page.evaluate(async () => {
          const room = (window as any).__sfuRoom;
          for (const participant of room.remoteParticipants.values()) {
            for (const publication of participant.videoTrackPublications.values()) {
              const element = publication.track.attach();
              element.muted = true;
              document.body.append(element);
              await element.play();
            }
          }
        });
      for (const page of pages)
        expect(
          await page.evaluate(() =>
            [...document.querySelectorAll('video')].every((video) => {
              const bounds = video.getBoundingClientRect();
              return (
                bounds.width > 0 &&
                bounds.height > 0 &&
                bounds.top >= 0 &&
                bounds.left >= 0 &&
                bounds.bottom <= innerHeight &&
                bounds.right <= innerWidth
              );
            }),
          ),
          'Every decoder must have a visible player in the test',
        ).toBe(true);
      const snapshot = () =>
        Promise.all(
          pages.map((page) =>
            page.evaluate(async () => {
              const room = (window as any).__sfuRoom;
              const result: Record<string, { bytes: number; frames: number }> = {};
              for (const participant of room.remoteParticipants.values()) {
                for (const publication of participant.trackPublications.values()) {
                  const track = publication.track;
                  if (!track) continue;
                  const report = await track.getRTCStatsReport();
                  let bytes = 0,
                    frames = 0;
                  report?.forEach((item: any) => {
                    if (item.type === 'inbound-rtp') {
                      bytes += item.bytesReceived ?? 0;
                      frames += item.framesDecoded ?? 0;
                    }
                  });
                  result[`${participant.identity}:${publication.kind}`] = { bytes, frames };
                }
              }
              return result;
            }),
          ),
        );
      let initialization: Awaited<ReturnType<typeof snapshot>> = [];
      try {
        await expect
          .poll(
            async () => {
              initialization = await snapshot();
              return initialization.every(
                (client) =>
                  Object.keys(client).length === (participantCount - 1) * 2 &&
                  Object.values(client).every((track) => track.bytes > 0),
              );
            },
            { timeout: 20_000 },
          )
          .toBe(true);
      } catch (error) {
        const diagnostics = testInfo.outputPath('media-startup.json');
        writeFileSync(diagnostics, JSON.stringify({ participantCount, initialization }, null, 2));
        await testInfo.attach('media-startup', { path: diagnostics, contentType: 'application/json' });
        console.log(
          initialization.map((client, index) => ({
            index,
            tracks: Object.keys(client).length,
            stalled: Object.entries(client)
              .filter(([, track]) => track.bytes === 0)
              .map(([key]) => key),
          })),
        );
        throw error;
      }
      const startedAt = Date.now();
      const samples = [{ elapsedMs: 0, clients: await snapshot() }];
      try {
        while (Date.now() - startedAt < soakSeconds * 1000) {
          await new Promise((resolveWait) => setTimeout(resolveWait, 10_000));
          const current = await snapshot();
          const previous = samples[samples.length - 1].clients;
          samples.push({ elapsedMs: Date.now() - startedAt, clients: current });
          for (let index = 0; index < current.length; index++) {
            expect(Object.keys(current[index]).sort()).toEqual(Object.keys(previous[index]).sort());
            for (const [key, track] of Object.entries(current[index])) {
              expect(track.bytes, `Client ${index}, ${key}: incoming media stopped`).toBeGreaterThan(
                previous[index][key].bytes,
              );
              if (key.endsWith(':video'))
                expect(track.frames, `Client ${index}, ${key}: decoded video stopped`).toBeGreaterThan(
                  previous[index][key].frames,
                );
            }
          }
          expect((await roomService.listParticipants(roomName)).length).toBe(participantCount);
        }
      } finally {
        const report = testInfo.outputPath('media-soak.json');
        writeFileSync(report, JSON.stringify({ participantCount, soakSeconds, samples }, null, 2));
        await testInfo.attach('media-soak', { path: report, contentType: 'application/json' });
      }
    }

    await pages[participantCount - 1].evaluate(async () => {
      await (window as any).__sfuRoom.disconnect();
    });
    await expect
      .poll(async () => (await roomService.listParticipants(roomName)).length, { timeout: 20000 })
      .toBe(participantCount - 1);
    await expect.poll(() => remoteSubscribedVideos(pages[0]), { timeout: 20000 }).toBe(participantCount - 2);
  } finally {
    for (const page of pages) {
      if (!page.isClosed())
        await page.evaluate(() => (window as any).__sfuRoom?.disconnect()).catch(() => undefined);
    }
    for (const context of contexts) await context.close().catch(() => undefined);
    await browser?.close();
    await nexus?.stop();
    await sidecar?.stop();
    removeTestTempDirectory(dataDir);
  }
});
