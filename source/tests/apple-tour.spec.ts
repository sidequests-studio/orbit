// 0.80: a tour of what a person does in Orbit, against a server with a voice server, with
// a friend in Chrome on the other side. Two tours:
//  - the desktop app — on GitHub's Mac the built Orbit.app (ORBIT_PACKAGED_APP), elsewhere `electron .` — signed in
//    to an HTTPS server like the online one;
//  - the iPhone app's engine: Safari's WebKit at an iPhone's size and touch (ORBIT_TOUR_PHONE_ENGINE=webkit; on a PC
//    without WebKit, Chrome stands in).
// Every area is tried even when an earlier one failed, with a screenshot of both sides after each, so one run on the
// Mac shows everything (test-results/…/NN-area-me.png). Run with ORBIT_TOUR=1 (it needs the voice server:
// tests/testLiveKit.ts) and the built interface (`pnpm build`).
import {
  test,
  expect,
  chromium,
  webkit,
  devices,
  _electron as electron,
  type Browser,
  type BrowserContext,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { createHash, X509Certificate } from 'node:crypto';
import { connect, createServer } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';
import { startTestLiveKit } from './testLiveKit';
import { BIRTH_DATE, passFirstScreens } from './firstScreens';
import { removeTestTempDirectory } from './safeCleanup';

test.skip(process.env.ORBIT_TOUR !== '1', 'The tour of everything (Mac app, iPhone): ORBIT_TOUR=1');

const FAKE_MEDIA = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'];
const ME = 'Tour Tester';
const FRIEND = 'Tour Friend';
const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  'base64',
);

async function freePorts(count: number) {
  const ports = new Set<number>();
  while (ports.size < count) {
    const listener = createServer();
    await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
    const address = listener.address();
    if (address && typeof address !== 'string') ports.add(address.port);
    await new Promise<void>((done) => listener.close(() => done()));
  }
  return [...ports];
}

/** An Orbit server with a voice server; https (as the online server) when `tls`. */
async function startHost(dataDir: string, tls: boolean, network = false) {
  const [port, signal, tcp, udp] = await freePorts(4);
  const livekit = await startTestLiveKit({
    dataDir,
    port: signal,
    tcpPort: tcp,
    udpPort: udp,
    startupTimeoutMs: 30_000,
    network,
  });
  const cert = readFileSync(resolve('tests/fixtures/trusted-ui-test.crt'));
  const key = readFileSync(resolve('tests/fixtures/trusted-ui-test.key'));
  const origin = `${tls ? 'https' : 'http'}://127.0.0.1:${port}`;
  // Like the online server, an HTTPS Orbit hands out a wss:// address for its voice server (a TLS front for it).
  const [voicePort] = tls ? await freePorts(1) : [0];
  const voiceFront = tls
    ? createTlsServer({ key, cert }, (socket) => {
        const upstream = connect(signal, '127.0.0.1');
        const close = () => {
          socket.destroy();
          upstream.destroy();
        };
        socket.on('error', close);
        upstream.on('error', close);
        socket.pipe(upstream).pipe(socket);
      })
    : undefined;
  if (voiceFront) await new Promise<void>((done) => voiceFront.listen(voicePort, '127.0.0.1', done));
  const nexus = await createNexusServer({
    dataDir,
    port,
    staticDir: resolve('dist'),
    ...(tls ? { tls: { key, cert } } : {}),
    livekit: {
      httpUrl: livekit.httpUrl,
      wsUrl: tls ? `wss://127.0.0.1:${voicePort}` : livekit.wsUrl,
      apiKey: livekit.apiKey,
      apiSecret: livekit.apiSecret,
    },
  });
  await nexus.start();
  const stop = async () => {
    await nexus.stop().catch(() => undefined);
    voiceFront?.close();
    await livekit.stop().catch(() => undefined);
  };
  return { origin, nexus, livekit, cert, stop };
}

/** The friend: a Chrome window with a pretend camera and microphone. */
async function startFriend(origin: string) {
  const browser = await chromium.launch({
    channel: process.env.ORBIT_E2E_CHANNEL ?? process.env.NEXUS_TEST_BROWSER ?? 'chrome',
    headless: true,
    args: FAKE_MEDIA,
  });
  const context = await browser.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    permissions: ['camera', 'microphone'],
    viewport: { width: 1280, height: 800 },
  });
  const registered = await context.request.post('/api/auth/register', {
    data: {
      username: 'tourfriend',
      displayName: FRIEND,
      password: 'tour-friend-password',
      birthDate: BIRTH_DATE,
    },
  });
  expect(registered.ok()).toBe(true);
  const page = await context.newPage();
  recordConsole(page, 'friend');
  await page.goto('/');
  await passFirstScreens(page);
  return { browser, context, page };
}

/** Errors and warnings a page logs, into console-<who>.log beside the screenshots. */
function recordConsole(page: Page, who: string) {
  // 0.80: a server greets you ("Welcome to …", Let's go) a moment after it opens, on a slow Mac after the tour has
  // moved on: whenever it covers what the tour clicks next, it is answered first.
  const greeting = page
    .getByRole('dialog', { name: /^Welcome to / })
    .getByRole('button', { name: /^Let.s go$/ });
  void page.addLocatorHandler(greeting, (button) => button.click());
  const file = test.info().outputPath(`console-${who}.log`);
  // Tokens out of what is kept: the logs are in the Mac run's downloadable results.
  const write = (line: string) =>
    appendFileSync(
      file,
      `${new Date().toISOString().slice(11, 19)} ${line.replace(/(access_token=)[^&'"\s]+/g, '$1…')}\n`,
    );
  page.on('console', (message) => {
    if (process.env.ORBIT_TOUR_ALL_CONSOLE === '1' || ['error', 'warning'].includes(message.type()))
      write(`${message.type()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => write(`pageerror: ${error.message}`));
  // Without the query: it can carry a call's token.
  const where = (url: string) => url.split('?')[0];
  page.on('response', (response) => {
    if (response.status() >= 400)
      write(`http ${response.status()}: ${response.request().method()} ${where(response.url())}`);
  });
  page.on('requestfailed', (request) =>
    write(`failed: ${request.method()} ${where(request.url())} (${request.failure()?.errorText})`),
  );
  // 0.80: the live connection too (Safari's engine on GitHub's Mac sometimes stayed "Host offline").
  page.on('websocket', (socket) => {
    const path = where(socket.url());
    write(`websocket opened: ${path}`);
    socket.on('socketerror', (error) => write(`websocket error: ${path} ${error}`));
    socket.on('close', () => write(`websocket closed: ${path}`));
  });
}

/** Runs each area even after one failed; screenshots of both sides after each. */
function tourRunner(sides: () => { me: Page; friend: Page }) {
  const problems: string[] = [];
  const done: string[] = [];
  let step = 0;
  const snap = async (name: string) => {
    const label = `${String(++step).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
    const { me, friend } = sides();
    await me.screenshot({ path: test.info().outputPath(`${label}-me.png`) }).catch(() => undefined);
    await friend.screenshot({ path: test.info().outputPath(`${label}-friend.png`) }).catch(() => undefined);
  };
  // Written after every area, so even a run that ran out of time says what happened.
  const save = () =>
    writeFileSync(test.info().outputPath('tour-summary.json'), JSON.stringify({ done, problems }, null, 2));
  // ORBIT_TOUR_ONLY=<regex>: only the areas it names (to look at one again quickly).
  const only = process.env.ORBIT_TOUR_ONLY ? new RegExp(process.env.ORBIT_TOUR_ONLY) : null;
  const area = async (name: string, run: () => Promise<void>) => {
    if (only && !only.test(name)) return;
    await test.step(name, async () => {
      for (const page of [sides().me, sides().friend]) page.setDefaultTimeout(15_000);
      try {
        await run();
        done.push(name);
        await snap(name);
      } catch (error) {
        problems.push(
          `${name}: ${(error instanceof Error ? error.message : String(error)).split('\n').slice(0, 6).join(' ')}`,
        );
        await snap(`${name}-FAILED`);
        // Close whatever the failed step left open.
        for (const page of [sides().me, sides().friend])
          await page.keyboard.press('Escape').catch(() => undefined);
      }
      save();
    });
  };
  const finish = () => {
    save();
    expect(problems, `Problems:\n${problems.join('\n')}`).toEqual([]);
  };
  return { area, snap, finish };
}

const shell = (page: Page) => page.locator('.app-shell');
const isPhone = async (page: Page) => (await shell(page).getAttribute('data-phone')) !== null;

/** On a phone, Back until the list shows (the server rail and the chats). */
async function showList(page: Page) {
  for (let tries = 0; tries < 3 && (await shell(page).getAttribute('data-phone')) === 'main'; tries++)
    await page.getByRole('button', { name: 'Back' }).first().click();
}

/** The rail's switch between the chats and the servers ("Show chats" / "Show servers"). */
async function mode(page: Page, wanted: 'chats' | 'servers') {
  await showList(page);
  const toggle = page.getByRole('button', { name: wanted === 'chats' ? 'Show chats' : 'Show servers' });
  if (await toggle.isVisible()) await toggle.click();
}

async function openDirectMessage(page: Page, name: string) {
  await mode(page, 'chats');
  await page
    .locator('.secondary-sidebar')
    .getByRole('button', { name: new RegExp(name) })
    .first()
    .click();
  await expect(page.getByPlaceholder(/^Message /)).toBeVisible();
}

/** A server greets you once ("Welcome to …", Let's go). */
async function welcomeToServer(page: Page) {
  await page
    .getByRole('button', { name: /^Let.s go$/ })
    .click({ timeout: 3000 })
    .catch(() => undefined);
}

async function openChannel(page: Page, server: string, channel: string) {
  await mode(page, 'servers');
  // force: the icon of a server with something new keeps gently moving.
  await page.getByTitle(server, { exact: true }).first().click({ force: true });
  await welcomeToServer(page);
  await showList(page);
  await page
    .locator('.secondary-sidebar')
    .getByRole('button', { name: channel, exact: true })
    .first()
    .click();
}

async function send(page: Page, text: string) {
  const box = page.getByPlaceholder(/^Message /);
  await box.fill(text);
  // 0.80: once, on a busy Intel Mac, Safari's engine left the box empty after a fill (Send stayed off and every
  // later area failed): noted in the results, then typed again.
  if (
    !(await expect(box)
      .toHaveValue(text, { timeout: 3_000 })
      .then(
        () => true,
        () => false,
      ))
  ) {
    test.info().annotations.push({ type: 'retyped', description: `the message box dropped "${text}"` });
    await box.fill(text);
  }
  await page.getByRole('button', { name: 'Send message' }).click();
}

const row = (page: Page, text: string | RegExp) =>
  page.locator('.message-main .message-row[data-message-id]:not(.pending-row)').filter({ hasText: text });

async function messageMenu(page: Page, text: string, item: string | RegExp) {
  await row(page, text).last().click({ button: 'right' });
  await page
    .getByRole('menuitem', { name: item, exact: typeof item === 'string' })
    .first()
    .click();
}

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const response = await fetch(path, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return response.json();
    },
    { method, path, body },
  ) as Promise<T>;
}

/** The app's own recent log (what "Report a problem" would send), into problem-log-<who>.txt. */
async function saveProblemLog(page: Page, who: string) {
  await showList(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  // The Help topic on Settings' first page (a loose /^Help/ also finds the "Helper" title under Badges).
  await page
    .getByRole('dialog', { name: 'Settings' })
    .getByRole('navigation', { name: 'Settings topics' })
    .getByRole('button', { name: /^Help/ })
    .click();
  await page.getByRole('button', { name: 'Report a problem…', exact: true }).click();
  const report = page.getByRole('dialog', { name: 'Report a problem' });
  writeFileSync(
    test.info().outputPath(`problem-log-${who}.txt`),
    (await report.locator('.report-extras pre').textContent()) ?? '',
  );
  // Cancel, as a person taps it (an iPhone has no Escape key).
  await report.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(report).toHaveCount(0);
}

async function hasRemoteMedia(page: Page, name: string, kind: 'audio' | 'video') {
  return page.evaluate(
    ({ name, kind }) =>
      [...document.querySelectorAll<HTMLElement>('.video-tile')].some((tile) => {
        if (tile.querySelector('span')?.textContent?.trim() !== name) return false;
        const stream = tile.querySelector('video')?.srcObject as MediaStream | null;
        const tracks = kind === 'audio' ? stream?.getAudioTracks() : stream?.getVideoTracks();
        return tracks?.some((track) => track.readyState === 'live') ?? false;
      }),
    { name, kind },
  );
}

const tile = (page: Page, name: string) =>
  page
    .locator('.video-tile')
    .filter({ has: page.locator('.call-tile-name', { hasText: new RegExp(`^${name}$`) }) });

/** Everything both tours do once "me" is signed in and the friend's Chrome is open. */
async function everyArea(
  area: (name: string, run: () => Promise<void>) => Promise<void>,
  me: Page,
  friend: Page,
  options: {
    phone: boolean;
    shareScreen: (me: Page) => Promise<void>;
    snap: (name: string) => Promise<void>;
  },
) {
  const meId = (await api<{ me: { id: string } }>(me, 'GET', '/api/bootstrap')).me.id;
  await friend.request.post('/api/conversations', { data: { userIds: [meId] } });

  await area('texts: send, receive, reply', async () => {
    await openDirectMessage(me, FRIEND);
    await send(me, 'Hello from the tour 👋');
    await expect(row(me, 'Hello from the tour')).toBeVisible();
    await openDirectMessage(friend, ME);
    await expect(row(friend, 'Hello from the tour 👋')).toBeVisible({ timeout: 20_000 });
    await send(friend, 'Hi back from Chrome');
    await expect(row(me, 'Hi back from Chrome')).toBeVisible({ timeout: 20_000 });
  });

  await area('texts: edit, react, delete', async () => {
    await messageMenu(me, 'Hello from the tour', 'Edit message');
    const box = me.getByPlaceholder(/^Message /);
    await box.fill('Hello from the tour (edited)');
    await box.press('Enter');
    await expect(row(friend, 'Hello from the tour (edited)')).toBeVisible({ timeout: 20_000 });
    // The menu's React tile opens a row of quick reactions.
    await messageMenu(me, 'Hi back from Chrome', 'React');
    const quick = me.locator('button[data-emoji]').first();
    const emoji = (await quick.textContent())!.trim();
    await quick.click();
    await expect(row(friend, 'Hi back from Chrome').locator('.reactions')).toContainText(emoji, {
      timeout: 20_000,
    });
    await send(me, 'This one goes away');
    await expect(row(friend, 'This one goes away')).toBeVisible({ timeout: 20_000 });
    await messageMenu(me, 'This one goes away', 'Delete message');
    const confirm = me.getByRole('dialog').getByRole('button', { name: /^Delete/ });
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    await expect(row(friend, 'This one goes away')).toHaveCount(0, { timeout: 20_000 });
  });

  await area('commands: /shrug, /me, /tableflip, /spoiler', async () => {
    for (const command of ['/shrug perhaps', '/me waves', '/tableflip Oops', '/spoiler secret answer']) {
      await send(me, command);
      await expect(me.getByPlaceholder(/^Message /)).toHaveValue('');
    }
    await expect(row(me, 'perhaps').locator('code')).toHaveText('¯\\_(ツ)_/¯');
    await expect(row(me, 'waves').locator('em')).toHaveText('waves');
    await expect(row(me, 'Oops (╯°□°）╯︵ ┻━┻')).toBeVisible();
    await expect(row(friend, 'perhaps')).toBeVisible({ timeout: 20_000 });
    await expect(friend.locator('.message-main .message-spoiler').last()).toBeVisible();
  });

  await area('a picture', async () => {
    await me.locator('.workspace-main input[type="file"]').first().setInputFiles({
      name: 'beach.png',
      mimeType: 'image/png',
      buffer: PICTURE,
    });
    await me.getByRole('button', { name: 'Send message' }).click();
    await expect(friend.locator('.workspace-main img[src^="blob:"]').first()).toBeVisible({
      timeout: 30_000,
    });
  });

  await area('servers: create one, a text and a voice channel, invite', async () => {
    await mode(me, 'servers');
    const name = me.getByPlaceholder('My community');
    if (!(await name.isVisible())) await me.getByRole('button', { name: 'Create or join server' }).click();
    await me.getByPlaceholder('My community').fill('Tour server');
    await me.getByRole('button', { name: 'Create server' }).click();
    await welcomeToServer(me);
    await openChannel(me, 'Tour server', 'general');
    await send(me, 'First message in general');
    await expect(row(me, 'First message in general')).toBeVisible();
    await showList(me);
    await me.getByRole('button', { name: 'Add channel', exact: true }).first().click();
    const dialog = me.getByRole('dialog', { name: 'Create channel' });
    await dialog.getByPlaceholder('announcements').fill('lounge');
    await dialog.locator('select').first().selectOption('voice');
    await dialog.getByRole('button', { name: 'Create channel' }).click();
    await expect(dialog).toBeHidden();
    await expect(me.getByRole('button', { name: 'lounge', exact: true })).toBeVisible();
    const server = (
      await api<{ servers: { id: string; name: string }[] }>(me, 'GET', '/api/bootstrap')
    ).servers.find((item) => item.name === 'Tour server')!;
    const { code } = await api<{ code: string }>(me, 'POST', `/api/servers/${server.id}/invites`, {});
    expect((await friend.request.post(`/api/invites/${code}/join`, { data: {} })).ok()).toBe(true);
    await friend.reload();
    await openChannel(friend, 'Tour server', 'general');
    await expect(row(friend, 'First message in general')).toBeVisible({ timeout: 30_000 });
    await send(friend, 'Friend says hi in general');
    // On a phone the channel list is showing (after Add channel).
    await openChannel(me, 'Tour server', 'general');
    await expect(row(me, 'Friend says hi in general')).toBeVisible({ timeout: 20_000 });
  });

  const controls = (page: Page) => page.locator('.call-controls');
  await area('voice channel: join, hear each other', async () => {
    // The friend (Chrome) first: when only the app can't connect, the problem is the app's, not the voice server's.
    for (const page of [friend, me]) {
      // Opening a voice channel joins it; its page offers Join voice until the call is up (pressing it then is fine).
      await openChannel(page, 'Tour server', 'lounge');
      await page
        .getByRole('button', { name: 'Join voice' })
        .click({ timeout: 3000 })
        .catch(() => undefined);
      await expect(page.locator('.voice-status')).toContainText('Connected to voice channel', {
        timeout: 30_000,
      });
    }
    await expect(me.locator('.call-summary')).toContainText('2 participant(s)', { timeout: 20_000 });
    await expect.poll(() => hasRemoteMedia(friend, ME, 'audio'), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => hasRemoteMedia(me, FRIEND, 'audio'), { timeout: 20_000 }).toBe(true);
  });

  await area('voice channel: mute and unmute', async () => {
    await controls(me).getByRole('button', { name: 'Mute', exact: true }).click();
    await expect(controls(me).getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
    await expect(tile(friend, ME).getByRole('img', { name: 'Muted' })).toBeVisible({ timeout: 15_000 });
    await controls(me).getByRole('button', { name: 'Unmute', exact: true }).click();
    await expect(tile(friend, ME).getByRole('img', { name: 'Muted' })).toHaveCount(0, { timeout: 15_000 });
  });

  await area('voice channel: deafen and undeafen', async () => {
    await controls(me).getByRole('button', { name: 'Deafen', exact: true }).click();
    await expect(controls(me).getByRole('button', { name: 'Undeafen', exact: true })).toBeVisible();
    await expect(tile(friend, ME).getByRole('img', { name: 'Deafened' })).toBeVisible({ timeout: 15_000 });
    await controls(me).getByRole('button', { name: 'Undeafen', exact: true }).click();
    await expect(tile(friend, ME).getByRole('img', { name: 'Deafened' })).toHaveCount(0, { timeout: 15_000 });
  });

  await area('voice channel: camera on and off', async () => {
    await controls(me).getByRole('button', { name: 'Turn camera on' }).click();
    await expect.poll(() => hasRemoteMedia(friend, ME, 'video'), { timeout: 20_000 }).toBe(true);
    await controls(me).getByRole('button', { name: 'Turn camera off' }).click();
    await expect(controls(me).getByRole('button', { name: 'Turn camera on' })).toBeVisible();
  });

  await area('voice channel: screen share', async () => {
    if (
      options.phone &&
      (await me.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches))
    ) {
      // A phone's browser and the iPhone app can't share a screen: no button, nothing half-working.
      await expect(controls(me).getByRole('button', { name: 'Share screen' })).toHaveCount(0);
      return;
    }
    await options.shareScreen(me);
    const shared = friend.locator('.video-tile').filter({ has: friend.getByText(`${ME} screen`) });
    await expect(shared).toBeVisible({ timeout: 20_000 });
    await controls(me).getByRole('button', { name: 'Stop sharing' }).click();
    await expect(shared).toHaveCount(0, { timeout: 20_000 });
  });

  await area('voice channel: leave', async () => {
    await controls(me).getByRole('button', { name: 'Leave' }).click();
    await expect(me.locator('.voice-status')).toHaveCount(0);
    await expect(friend.locator('.call-summary')).toContainText('1 participant(s)', { timeout: 20_000 });
    await controls(friend).getByRole('button', { name: 'Leave' }).click();
  });

  await area('call: ring, answer, mute, hang up', async () => {
    await openDirectMessage(me, FRIEND);
    await me.getByRole('button', { name: 'Start voice call' }).click();
    // The friend has the chat open: the call shows in it ("… started a call", Join) as well as ringing.
    await expect(friend.getByRole('button', { name: /^(Join|Accept)$/ }).last()).toBeVisible({
      timeout: 20_000,
    });
    await friend
      .getByRole('button', { name: /^(Join|Accept)$/ })
      .last()
      .click();
    await expect(me.getByText('2 participant(s)')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => hasRemoteMedia(me, FRIEND, 'audio'), { timeout: 20_000 }).toBe(true);
    await controls(me).getByRole('button', { name: 'Mute', exact: true }).click();
    await expect(tile(friend, ME).getByRole('img', { name: 'Muted' })).toBeVisible({ timeout: 15_000 });
    await controls(me).getByRole('button', { name: 'Unmute', exact: true }).click();
    await controls(me).getByRole('button', { name: 'Leave' }).click();
    await expect(me.locator('.voice-status')).toHaveCount(0);
    // The one left stays (Orbit hangs up for them after 3 minutes alone), and sees they're alone.
    await expect(friend.locator('.call-summary')).toContainText('1 participant(s)', { timeout: 20_000 });
    await controls(friend).getByRole('button', { name: 'Leave' }).click();
    await expect(friend.locator('.voice-status')).toHaveCount(0);
  });

  await area('search: jump to a chat or channel (Cmd+K on a Mac, Ctrl+K elsewhere)', async () => {
    const jump = me.getByRole('dialog');
    if (options.phone) {
      await showList(me);
      await me
        .getByRole('button', { name: /Search chats/ })
        .first()
        .click();
    } else {
      await me.keyboard.press('ControlOrMeta+K');
    }
    await jump
      .getByRole('textbox')
      .or(jump.getByRole('searchbox'))
      .or(jump.getByRole('combobox'))
      .first()
      .fill(options.phone ? 'Tour' : 'general');
    await expect(jump.locator('button[data-search-result]').first()).toBeVisible();
    await me.keyboard.press('Escape');
    await expect(jump).toHaveCount(0);
  });

  await area('settings: every section', async () => {
    let opened = 0;
    for (const card of [
      'Account',
      'Look & feel',
      'Notifications',
      'Privacy & safety',
      'Voice & video',
      // 0.80.2: named for the device (This Mac on a Mac, This phone on an iPhone).
      'This (PC|Mac|phone|iPhone)',
      'Help',
    ]) {
      await showList(me);
      await me.getByRole('button', { name: 'Settings', exact: true }).first().click();
      const dialog = me.getByRole('dialog', { name: 'Settings' });
      await expect(dialog).toBeVisible();
      // Its topic on Settings' first page (a loose match also finds hidden buttons further in), once the topics are
      // there: they fill in a moment after the first open (Account, the first, was skipped on a slow Mac).
      const topics = dialog.getByRole('navigation', { name: 'Settings topics' });
      await expect(topics.getByRole('button', { name: /^Help/ })).toBeVisible();
      const button = topics.getByRole('button', { name: new RegExp(`^${card.replace('&', '\\&')}`) });
      if (await button.isVisible()) {
        await button.click();
        await me.waitForTimeout(400);
        await options.snap(`settings ${card}`);
        opened++;
      }
      await me.keyboard.press('Escape');
      if (await dialog.isVisible()) await me.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
    expect(opened).toBeGreaterThanOrEqual(6);
  });

  await area("the app's own problem log (saved for reading)", async () => {
    await saveProblemLog(me, 'me');
    await saveProblemLog(friend, 'friend');
  });
}

test("the desktop app (on GitHub's Mac: the built Orbit.app): everything a person does", async () => {
  test.setTimeout(420_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-tour-desktop-'));
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  let friendSide: Awaited<ReturnType<typeof startFriend>> | undefined;
  let app: ElectronApplication | undefined;
  let me: Page | undefined;
  try {
    host = await startHost(join(dataDir, 'host'), true);
    friendSide = await startFriend(host.origin);
    // As someone who already said Allow to this server's "use your microphone?": on a first call Chrome hides this
    // computer's address until then, and the test's voice server on 127.0.0.1 (unlike the online one) is only reached
    // from it.
    mkdirSync(join(dataDir, 'profile'), { recursive: true });
    writeFileSync(join(dataDir, 'profile', 'media-consent.json'), JSON.stringify({ [host.origin]: true }));
    const packaged = process.env.ORBIT_PACKAGED_APP;
    app = await electron.launch({
      ...(packaged ? { executablePath: packaged, args: FAKE_MEDIA } : { args: ['.', ...FAKE_MEDIA] }),
      env: {
        ...process.env,
        NEXUS_DESKTOP_CONNECTION: '',
        NEXUS_PORT: '0',
        NEXUS_DATA_DIR: join(dataDir, 'app-data'),
        NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
        NEXUS_LOG_LEVEL: 'error',
        // An idle test machine would get "Out orbiting somewhere?" over everything after 10 minutes.
        ORBIT_TEST_ACTIVE: '1',
      },
    });
    // The app's own output (its main process), beside the screenshots.
    for (const stream of [app.process().stdout, app.process().stderr])
      stream?.on('data', (chunk: Buffer) => appendFileSync(test.info().outputPath('app-main.log'), chunk));
    // Every permission the app refuses, into app-main.log (a call that never connects shows why).
    await app.evaluate(({ session }) => {
      const proto = Object.getPrototypeOf(session.defaultSession);
      for (const name of ['setPermissionRequestHandler', 'setPermissionCheckHandler'] as const) {
        const original = proto[name];
        proto[name] = function (this: unknown, handler: ((...args: unknown[]) => unknown) | null) {
          if (!handler) return original.call(this, handler);
          return original.call(this, (...args: unknown[]) => {
            if (name === 'setPermissionCheckHandler') {
              const allowed = handler(...args);
              if (!allowed)
                console.log(`[tour] permission check refused: ${String(args[1])} from ${String(args[2])}`);
              return allowed;
            }
            const callback = args[2] as (granted: boolean) => void;
            return handler(
              args[0],
              args[1],
              (granted: boolean) => {
                if (!granted) console.log(`[tour] permission refused: ${String(args[1])}`);
                callback(granted);
              },
              args[3],
            );
          });
        };
      }
    });
    // Trust the test server's certificate (the online server's is trusted by the system), and answer the
    // app's own "Allow the microphone and camera for this server?" with Allow.
    const fingerprint =
      'sha256/' + createHash('sha256').update(new X509Certificate(host.cert).raw).digest('base64');
    const partition = `persist:nexus-remote-${createHash('sha256').update(host.origin).digest('hex').slice(0, 24)}`;
    await app.evaluate(
      ({ session, dialog }, fixture) => {
        session.fromPartition(fixture.partition).setCertificateVerifyProc((request, callback) => {
          callback(
            request.hostname === '127.0.0.1' && request.certificate.fingerprint === fixture.fingerprint
              ? 0
              : -3,
          );
        });
        dialog.showMessageBox = (async () => ({
          response: 0,
          checkboxChecked: false,
        })) as typeof dialog.showMessageBox;
      },
      { partition, fingerprint },
    );
    const chooser = await app.firstWindow();
    const runner = tourRunner(() => ({ me: me ?? chooser, friend: friendSide!.page }));

    await runner.area('connect to the server', async () => {
      await chooser.getByLabel('Server address').fill(host!.origin);
      await chooser.getByRole('button', { name: 'Connect to server' }).click();
      await expect
        .poll(() => app!.windows().some((window) => window.url().startsWith(host!.origin)), {
          timeout: 30_000,
        })
        .toBe(true);
      me = app!.windows().find((window) => window.url().startsWith(host!.origin))!;
      recordConsole(me, 'me');
      await expect(me.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible({ timeout: 30_000 });
    });
    if (!me) return runner.finish();

    await runner.area('sign up', async () => {
      await me!.getByRole('button', { name: 'New here? Create an account' }).click();
      await me!.getByPlaceholder('Your username').fill('tourtester');
      await me!.getByPlaceholder('How others see you').fill(ME);
      await me!.getByPlaceholder('At least 10 characters').fill('tour-tester-password');
      await me!.getByRole('combobox', { name: 'Day' }).selectOption('2');
      await me!.getByRole('combobox', { name: 'Month' }).selectOption('2');
      await me!.getByRole('combobox', { name: 'Year' }).selectOption('1991');
      await me!.getByRole('button', { name: 'Create account' }).click();
      await passFirstScreens(me!);
    });

    await runner.area("the window: Mac title bar and menus, or the app's own on Windows", async () => {
      const roles = await app!.evaluate(({ Menu }) =>
        (Menu.getApplicationMenu()?.items ?? []).map((item) => String(item.role ?? '').toLowerCase()),
      );
      if (process.platform === 'darwin') {
        expect(roles).toEqual(expect.arrayContaining(['appmenu', 'editmenu', 'windowmenu']));
        await expect(me!.locator('.title-bar.desktop')).toHaveCount(0);
        await expect(me!.getByRole('button', { name: 'Minimize' })).toHaveCount(0);
      } else {
        expect(roles).toEqual([]);
        await expect(me!.getByRole('button', { name: 'Minimize' }).first()).toBeVisible();
      }
    });

    await everyArea(runner.area, me, friendSide.page, {
      snap: runner.snap,
      phone: false,
      shareScreen: async (page) => {
        await page.locator('.call-controls').getByRole('button', { name: 'Share screen' }).click();
        // The first screen in the app's own picker (on a Mac, macOS asks for Screen Recording first).
        await page.getByRole('radiogroup', { name: 'Screens' }).getByRole('radio').first().click();
        await page.getByRole('button', { name: 'Go live' }).click();
      },
    });
    runner.finish();
  } finally {
    await app?.close().catch(() => undefined);
    await friendSide?.browser.close().catch(() => undefined);
    await host?.stop();
    try {
      removeTestTempDirectory(dataDir);
    } catch {
      // Windows: a process that just quit can still hold a file for a moment.
    }
  }
});

test("the iPhone app's engine (Safari's WebKit, iPhone size and touch): everything a person does", async () => {
  test.setTimeout(420_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-tour-phone-'));
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  let friendSide: Awaited<ReturnType<typeof startFriend>> | undefined;
  let phoneBrowser: Browser | undefined;
  let me: Page | undefined;
  try {
    const engine =
      process.env.ORBIT_TOUR_PHONE_ENGINE ?? (process.platform === 'darwin' ? 'webkit' : 'chromium');
    // Safari's engine reaches the voice server on the Mac's own address, as a phone reaches the online one.
    host = await startHost(join(dataDir, 'host'), false, engine === 'webkit');
    friendSide = await startFriend(host.origin);
    const iPhone = devices['iPhone 15'];
    phoneBrowser =
      engine === 'webkit'
        ? await webkit.launch({ headless: true })
        : await chromium.launch({
            channel: process.env.ORBIT_E2E_CHANNEL ?? process.env.NEXUS_TEST_BROWSER ?? 'chrome',
            headless: true,
            args: FAKE_MEDIA,
          });
    const { defaultBrowserType: _engine, ...phoneOptions } = iPhone;
    let phoneContext: BrowserContext;
    try {
      phoneContext = await phoneBrowser.newContext({
        ...phoneOptions,
        baseURL: host.origin,
        permissions: ['camera', 'microphone'],
      });
    } catch {
      phoneContext = await phoneBrowser.newContext({ ...phoneOptions, baseURL: host.origin });
    }
    // As the iPhone app: no screen capture there (iOS doesn't give it to apps' web views).
    await phoneContext.addInitScript(() => {
      if (navigator.mediaDevices)
        Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: undefined });
    });
    me = await phoneContext.newPage();
    recordConsole(me, 'me');
    const runner = tourRunner(() => ({ me: me!, friend: friendSide!.page }));
    test.info().annotations.push({ type: 'engine', description: engine });

    await runner.area('open Orbit', async () => {
      await me!.goto('/');
      await expect(me!.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible({ timeout: 30_000 });
    });

    await runner.area('sign up', async () => {
      await me!.getByRole('button', { name: 'New here? Create an account' }).click();
      await me!.getByPlaceholder('Your username').fill('tourtester');
      await me!.getByPlaceholder('How others see you').fill(ME);
      await me!.getByPlaceholder('At least 10 characters').fill('tour-tester-password');
      await me!.getByRole('combobox', { name: 'Day' }).selectOption('2');
      await me!.getByRole('combobox', { name: 'Month' }).selectOption('2');
      await me!.getByRole('combobox', { name: 'Year' }).selectOption('1991');
      await me!.getByRole('button', { name: 'Create account' }).click();
      await passFirstScreens(me!);
      expect(await isPhone(me!)).toBe(true);
      expect(await me!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    await everyArea(runner.area, me, friendSide.page, {
      snap: runner.snap,
      phone: true,
      shareScreen: async (page) => {
        await page.locator('.call-controls').getByRole('button', { name: 'Share screen' }).click();
      },
    });

    await runner.area('nothing hangs off the side of the screen', async () => {
      expect(await me!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
    runner.finish();
  } finally {
    await phoneBrowser?.close().catch(() => undefined);
    await friendSide?.browser.close().catch(() => undefined);
    await host?.stop();
    try {
      removeTestTempDirectory(dataDir);
    } catch {
      // Windows: a process that just quit can still hold a file for a moment.
    }
  }
});
