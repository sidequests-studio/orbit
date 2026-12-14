// 0.68.4: end-to-end encryption, part 4 — a server channel's messages and its voice channel's calls, in two real
// browsers through the native LiveKit server. Needs NEXUS_TEST_LIVEKIT_NATIVE=1 and the built UI (`vite build`).
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
        return (
          !!video?.videoWidth &&
          (stream?.getVideoTracks().some((track) => track.readyState === 'live') ?? false)
        );
      }),
    name,
  );
}

test('0.68.4: a server channel message and a voice-channel call are end-to-end encrypted', async () => {
  test.skip(
    process.env.NEXUS_TEST_LIVEKIT_NATIVE !== '1',
    'Requires the pinned native LiveKit server and built UI',
  );
  test.setTimeout(150_000);

  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-channel-'));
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
    const userIds: string[] = [];
    for (const username of ['sealowner', 'sealfriend']) {
      const context = await browser.newContext({
        baseURL: address,
        permissions: ['camera', 'microphone', 'local-network-access'],
      });
      contexts.push(context);
      const response = await context.request.post('/api/auth/register', {
        data: {
          username,
          displayName: username,
          password: 'test-password-123',
          birthDate: { day: 2, month: 2, year: 1991 },
        },
      });
      expect(response.status()).toBe(200);
      const userId = ((await response.json()) as { user: { id: string } }).user.id;
      await context.addInitScript((id) => localStorage.setItem(`orbit:app-welcome:${id}`, '1'), userId);
      userIds.push(userId);
    }
    const owner = contexts[0].request;
    const serverId = (
      (await (await owner.post('/api/servers', { data: { name: 'Sealed UI server' } })).json()) as {
        id: string;
      }
    ).id;
    for (const [name, type] of [
      ['plans', 'text'],
      ['talk', 'voice'],
    ])
      expect((await owner.post(`/api/servers/${serverId}/channels`, { data: { name, type } })).status()).toBe(
        200,
      );
    const { code } = (await (await owner.post(`/api/servers/${serverId}/invites`, { data: {} })).json()) as {
      code: string;
    };
    expect((await contexts[1].request.post(`/api/invites/${code}/join`, { data: {} })).status()).toBe(200);

    // The server's welcome screen (first visit) would cover the channels.
    for (const [index, context] of contexts.entries())
      await context.addInitScript(
        (key) => localStorage.setItem(key, '1'),
        `orbit:server-welcome:${userIds[index]}:${serverId}`,
      );
    const pages = await Promise.all(
      contexts.map(async (context) => {
        const page = await context.newPage();
        await page.goto(address);
        return page;
      }),
    );
    for (const page of pages) await expect(page.getByLabel('Connected to host')).toBeAttached();
    for (const page of pages) await saveRecoveryKey(page);
    for (const page of pages) {
      await page.getByRole('button', { name: 'Show servers' }).click();
      await page.getByTitle('Sealed UI server', { exact: true }).click();
      await page.getByRole('button', { name: 'plans', exact: true }).click();
    }

    // A message in the channel: sealed on the owner's PC, opened on the friend's, never readable on the host.
    const secret = 'the spare key is under the third flowerpot';
    await pages[0].getByPlaceholder(/^Message #/).fill(secret);
    await pages[0].getByRole('button', { name: 'Send message' }).click();
    await expect(pages[1].locator('.message-main').getByText(secret)).toBeVisible({ timeout: 20_000 });
    const db = new DatabaseSync(join(dataDir, 'nexus.db'), { readOnly: true });
    try {
      expect(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE body LIKE '%flowerpot%'").get()).toEqual({
        n: 0,
      });
      expect((db.prepare('SELECT COUNT(*) AS n FROM message_e2ee').get() as { n: number }).n).toBeGreaterThan(
        0,
      );
    } finally {
      db.close();
    }

    // The voice channel: both join, the call is sealed with the voice channel's own key, and both see one code.
    for (const page of pages) {
      await page.getByRole('button', { name: 'talk', exact: true }).click();
      await expect(page.locator('.voice-status')).toContainText('Connected to voice channel', {
        timeout: 20_000,
      });
    }
    await pages[0].getByRole('button', { name: 'Start video call' }).click();
    await expect.poll(() => hasRemoteVideo(pages[1], 'sealowner'), { timeout: 30_000 }).toBe(true);
    await expect(pages[0].locator('.call-e2ee')).toContainText(/\d{4} \d{4}/);
    await expect(pages[1].locator('.call-e2ee')).toHaveText(await pages[0].locator('.call-e2ee').innerText());
    await pages[0].locator('.voice-status').getByRole('button', { name: 'Leave' }).click();
    await expect(pages[0].locator('.voice-status')).toHaveCount(0);
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    await browser?.close();
    await nexus?.stop();
    await sidecar?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// 0.80 (found by the Mac tour): someone who joins a server after its channel's first message reads that message —
// their app asks for the key, and the owner's app, which handed keys out moments before, answers straight away.
test('0.80: someone who joins a server later reads its channel messages from before', async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-latecomer-'));
  let nexus: Awaited<ReturnType<typeof createNexusServer>> | undefined;
  let browser: Browser | undefined;
  try {
    nexus = await createNexusServer({
      dataDir,
      port: 0,
      staticDir: resolve('dist'),
      livekit: {
        httpUrl: 'http://127.0.0.1:7880',
        wsUrl: 'ws://127.0.0.1:7880',
        apiKey: 'latecomer-test-key',
        apiSecret: 'latecomer-test-secret-long-enough-for-jwt-signing',
      },
    });
    const address = await nexus.start();
    browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
    const open = async (username: string) => {
      const context = await browser!.newContext({ baseURL: address });
      context.setDefaultTimeout(15_000);
      const response = await context.request.post('/api/auth/register', {
        data: {
          username,
          displayName: username,
          password: 'test-password-123',
          birthDate: { day: 2, month: 2, year: 1991 },
        },
      });
      expect(response.status()).toBe(200);
      const userId = ((await response.json()) as { user: { id: string } }).user.id;
      await context.addInitScript((id) => localStorage.setItem(`orbit:app-welcome:${id}`, '1'), userId);
      return { context, userId };
    };
    /** The first Orbit of an account makes its keys (and shows the recovery key once). */
    const firstOpen = async (page: Page) => {
      await page.goto('/');
      await expect(page.getByLabel('Connected to host')).toBeAttached();
      await saveRecoveryKey(page);
    };
    const showChannel = async (page: Page, serverId: string, userId: string) => {
      await page.evaluate(
        ([key]) => localStorage.setItem(key, '1'),
        [`orbit:server-welcome:${userId}:${serverId}`],
      );
      await page.goto('/');
      await expect(page.getByLabel('Connected to host')).toBeAttached();
      await page.getByRole('button', { name: 'Show servers' }).click();
      await page.getByTitle('Early server', { exact: true }).click();
      // /^plans/: with something unread, its name says so.
      await page
        .getByRole('button', { name: /^plans/ })
        .first()
        .click();
    };
    const owner = await open('earlyowner');
    const serverId = (
      (await (
        await owner.context.request.post('/api/servers', { data: { name: 'Early server' } })
      ).json()) as {
        id: string;
      }
    ).id;
    expect(
      (
        await owner.context.request.post(`/api/servers/${serverId}/channels`, {
          data: { name: 'plans', type: 'text' },
        })
      ).status(),
    ).toBe(200);
    const ownerPage = await owner.context.newPage();
    await firstOpen(ownerPage);
    await showChannel(ownerPage, serverId, owner.userId);
    const before = 'sent before the latecomer joined';
    await ownerPage.getByPlaceholder(/^Message #/).fill(before);
    await ownerPage.getByRole('button', { name: 'Send message' }).click();
    await expect(ownerPage.locator('.message-main').getByText(before)).toBeVisible();

    // The latecomer has used Orbit before (their keys exist before they join; new keys would make the owner's app
    // pass on everything anyway).
    const late = await open('latecomer');
    const latePage = await late.context.newPage();
    await firstOpen(latePage);
    const { code } = (await (
      await owner.context.request.post(`/api/servers/${serverId}/invites`, { data: {} })
    ).json()) as { code: string };
    expect((await late.context.request.post(`/api/invites/${code}/join`, { data: {} })).status()).toBe(200);
    await showChannel(latePage, serverId, late.userId);
    await expect(latePage.locator('.message-main').getByText(before)).toBeVisible({ timeout: 20_000 });
  } finally {
    await browser?.close();
    await nexus?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
