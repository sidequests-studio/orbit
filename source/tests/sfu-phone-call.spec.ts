// 0.70.5: an encrypted direct call between two phones (Android Chrome, the phone layout, touch) through the pinned
// LiveKit — the APK's path. Feedback: "i need calls to work" (the phone said "The call disconnected for an unknown
// reason"). Needs the pinned native LiveKit server and the built UI, like tests/sfu-conversation.spec.ts.
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { RoomServiceClient } from 'livekit-server-sdk';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';
import { startTestLiveKit } from './testLiveKit';

const phone = {
  viewport: { width: 375, height: 812 },
  hasTouch: true,
  isMobile: true,
  userAgent:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36',
};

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

// 0.70.6: and when the phones can't open the call server's websocket (as the user's Android app couldn't, on Wi-Fi
// and on mobile data, while LiveKit's https check got through), the call goes through Orbit's own server.
for (const directBlocked of [false, true])
  test(
    directBlocked
      ? 'two phones that cannot reach the call server websocket join through the Orbit server relay'
      : 'two phones join an encrypted direct call through the SFU and stay in it',
    async () => phoneCall(directBlocked),
  );

async function phoneCall(directBlocked: boolean) {
  test.skip(
    process.env.NEXUS_TEST_LIVEKIT_NATIVE !== '1',
    'Requires the pinned native LiveKit server and built UI',
  );
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-sfu-phone-'));
  let sidecar: Awaited<ReturnType<typeof startTestLiveKit>> | undefined;
  let nexus: Awaited<ReturnType<typeof createNexusServer>> | undefined;
  let browser: Browser | undefined;
  const contexts: BrowserContext[] = [];
  const problems: string[] = [];
  try {
    const [port, tcpPort, udpPort, nowhere] = await unusedPorts(4);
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
      // The fake microphone beeps: never out loud.
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
    });
    let secondId = '';
    for (const [index, username] of ['phonecaller', 'phonefriend'].entries()) {
      const context = await browser.newContext({
        baseURL: address,
        ...phone,
        permissions: ['camera', 'microphone', 'local-network-access'],
      });
      contexts.push(context);
      // 0.71.1: which tones Web Audio plays (the caller's ringback is 440 + 480 Hz).
      await context.addInitScript(() => {
        const tones: number[] = [];
        (window as unknown as { tones: number[] }).tones = tones;
        const create = BaseAudioContext.prototype.createOscillator;
        BaseAudioContext.prototype.createOscillator = function (this: BaseAudioContext) {
          const oscillator = create.call(this);
          const set = oscillator.frequency.setValueAtTime.bind(oscillator.frequency);
          oscillator.frequency.setValueAtTime = (value: number, at: number) => (
            tones.push(value),
            set(value, at)
          );
          return oscillator;
        };
      });
      if (directBlocked)
        // The call server's own websocket fails to open (a port nothing listens on); its https check still answers.
        await context.addInitScript(
          ([callServerPort, closedPort]) => {
            const Native = window.WebSocket;
            window.WebSocket = class extends Native {
              constructor(url: string | URL, protocols?: string | string[]) {
                const direct = String(url).includes(`:${callServerPort}/rtc`);
                super(direct ? `ws://127.0.0.1:${closedPort}/rtc` : url, protocols);
              }
            };
          },
          [port, nowhere] as const,
        );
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
      if (index === 1) secondId = userId;
      await context.addInitScript((id) => localStorage.setItem(`orbit:app-welcome:${id}`, '1'), userId);
    }
    const created = await contexts[0].request.post('/api/conversations', { data: { userIds: [secondId] } });
    expect(created.status()).toBe(200);
    const conversationId = ((await created.json()) as { id: string }).id;
    const pages: Page[] = await Promise.all(
      contexts.map(async (context, index) => {
        const page = await context.newPage();
        page.on('console', (message) => {
          if (['error', 'warning'].includes(message.type()))
            problems.push(`phone ${index + 1}: ${message.text()}`);
        });
        await page.goto(address);
        return page;
      }),
    );
    for (const page of pages) await expect(page.getByLabel('Connected to host')).toBeAttached();
    for (const page of pages) {
      await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
      await page.getByRole('button', { name: 'Done' }).click();
    }
    // A phone shows the list first: tap the chat, then call.
    await pages[0].locator('.secondary-sidebar').getByText('phonefriend', { exact: true }).tap();
    await pages[0].getByRole('button', { name: 'Start voice call' }).tap();
    const ringing = pages[1].getByRole('alert').filter({ hasText: 'phonecaller is calling' });
    // 0.71.1: the caller hears it ring while the friend is being rung (feedback: "add a ringtone for when im calling
    // someone"), and it stops once they join.
    const ringbacks = () =>
      pages[0].evaluate(
        () => (window as unknown as { tones: number[] }).tones.filter((hz) => hz === 440).length,
      );
    await expect.poll(ringbacks, { timeout: 10_000 }).toBeGreaterThan(0);
    await ringing.getByRole('button', { name: 'Join' }).tap();
    const roomService = new RoomServiceClient(sidecar.httpUrl, sidecar.apiKey, sidecar.apiSecret);
    const inRoom = () =>
      roomService.listParticipants(`nexus-conversation-${conversationId}`).then((list) => list.length);
    await expect.poll(inRoom, { timeout: 20_000 }).toBe(2);
    for (const page of pages) await expect(page.locator('.call-summary')).toContainText('2 participant(s)');
    // 0.71: a phone picks where the call plays (feedback: "switch from speaker to connected headphones to the top
    // ear speaker").
    await pages[0].getByRole('button', { name: 'Audio', exact: true }).tap();
    await expect(pages[0].getByText('Play the call through')).toBeVisible();
    await expect(pages[0].getByRole('menuitemcheckbox', { name: 'Automatic' })).toBeVisible();
    await pages[0].keyboard.press('Escape');
    // Still in the call a while later, with no "disconnected" message on either phone — and no more ringing.
    const rungBeforeAnswer = await ringbacks();
    await pages[0].waitForTimeout(15_000);
    expect(await ringbacks()).toBe(rungBeforeAnswer);
    expect(await inRoom()).toBe(2);
    for (const page of pages) await expect(page.getByText(/call disconnected|couldn.t join/i)).toHaveCount(0);
  } finally {
    if (problems.length) console.log(problems.join('\n'));
    for (const context of contexts) await context.close().catch(() => undefined);
    await browser?.close();
    await nexus?.stop();
    await sidecar?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}
