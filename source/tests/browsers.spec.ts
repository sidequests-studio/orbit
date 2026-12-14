// 0.71.3 (Day 2 item 9, the browser check-up): the website's core flows in Chrome, Edge and Firefox — encrypted
// messages, dropping a file into a chat, a desktop notification, and an encrypted voice call. Feedback: "start with
// steps 1 and 2" (2: "Test calls, screen sharing, notifications, sounds and dropping files in Chrome, Edge and
// Firefox"). Needs the built interface. Chrome is Playwright's Chromium (Chrome for Testing), Firefox Playwright's
// Firefox (`playwright install chromium firefox`); Edge is the installed one. Sound stays off in all three.
import {
  test,
  expect,
  chromium,
  firefox,
  webkit,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';

const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  'base64',
);
const CHROMIUM_ARGS = [
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--mute-audio',
];
const BROWSERS: { name: string; launch: () => Promise<Browser>; permissions: string[]; records: boolean }[] =
  [
    {
      name: 'Chrome',
      launch: () => chromium.launch({ headless: true, args: CHROMIUM_ARGS }),
      permissions: ['camera', 'microphone'],
      records: true,
    },
    {
      name: 'Edge',
      launch: () => chromium.launch({ channel: 'msedge', headless: true, args: CHROMIUM_ARGS }),
      permissions: ['camera', 'microphone'],
      records: true,
    },
    {
      name: 'Firefox',
      launch: () =>
        firefox.launch({
          // ORBIT_TEST_FIREFOX: an official Firefox (driven over WebDriver BiDi) — on Windows, Playwright's own Firefox
          // can't start from inside a sandboxed app (its AppData writes are redirected, Firefox's loader
          // doesn't follow). Without it, Playwright's Firefox (Linux, CI).
          ...(process.env.ORBIT_TEST_FIREFOX
            ? { channel: 'moz-firefox', executablePath: process.env.ORBIT_TEST_FIREFOX }
            : {}),
          headless: true,
          firefoxUserPrefs: {
            'media.navigator.streams.fake': true,
            'media.navigator.permission.disabled': true,
            // Never out loud.
            'media.volume_scale': '0.0',
            'media.autoplay.default': 0,
          },
        }),
      permissions: [],
      // No way to save straight to a file in Firefox: the website doesn't offer recording there.
      records: false,
    },
    // 0.80: Safari's engine (WebKit) — on a Mac (GitHub's, .github/workflows/apple.yml) or ORBIT_TEST_WEBKIT=1.
    ...(process.platform === 'darwin' || process.env.ORBIT_TEST_WEBKIT === '1'
      ? [{ name: 'Safari', launch: () => webkit.launch({ headless: true }), permissions: [], records: false }]
      : []),
  ];

for (const target of BROWSERS)
  test(`${target.name}: messages, a dropped file, a notification and an encrypted call`, async () => {
    // On Windows, Playwright's own Firefox can't start from inside a sandboxed app (see above): an installed one only.
    test.skip(
      target.name === 'Firefox' && process.platform === 'win32' && !process.env.ORBIT_TEST_FIREFOX,
      'Firefox on Windows needs ORBIT_TEST_FIREFOX (an installed Firefox)',
    );
    test.setTimeout(150_000);
    const dataDir = mkdtempSync(join(tmpdir(), 'orbit-browsers-'));
    const server = await createNexusServer({ dataDir, staticDir: resolve('dist'), port: 0 });
    const address = await server.start();
    let browser: Browser | undefined;
    const errors: string[] = [];
    // 0.80: what each browser said (warnings and errors) and each stage, written as it happens: a run that runs out
    // of time still shows where it was.
    const said = (line: string) =>
      appendFileSync(
        test.info().outputPath('browser-console.txt'),
        `${new Date().toISOString().slice(11, 19)} ${line}\n`,
      );
    try {
      browser = await target.launch();
      const people: { context: BrowserContext; page: Page; id: string }[] = [];
      for (const [username, displayName] of [
        ['anna', 'Anna'],
        ['ben', 'Ben'],
      ]) {
        const context = await browser.newContext({ baseURL: address, permissions: target.permissions });
        await context.addInitScript(() => {
          // Notifications: allowed, and recorded instead of shown.
          const shown: { title: string; body?: string; helper?: boolean }[] = [];
          (window as unknown as { shown: typeof shown }).shown = shown;
          class Recorded {
            static permission = 'granted';
            static requestPermission = async () => 'granted';
            constructor(title: string, options?: { body?: string }) {
              shown.push({ title, body: options?.body });
            }
            close() {}
          }
          Object.defineProperty(window, 'Notification', { value: Recorded, configurable: true });
          // 0.71.3: with the page's helper running, they go through it (the only way on Android's Chrome).
          if ('ServiceWorkerRegistration' in window)
            ServiceWorkerRegistration.prototype.showNotification = async (title, options) => {
              shown.push({ title, body: options?.body, helper: true });
            };
        });
        const page = await context.newPage();
        page.on('pageerror', (error) =>
          errors.push(
            `${username}: ${error.message} @ ${(error.stack ?? '').split('\n').slice(0, 3).join(' | ')}`,
          ),
        );
        page.on('console', (message) => {
          if (message.type() === 'error' || message.type() === 'warning')
            said(`${username} ${message.type()}: ${message.text()}`);
        });
        // The live connection and refused requests, for a browser that stays "Host offline".
        const where = (url: string) => url.split('?')[0];
        page.on('websocket', (socket) => {
          said(`${username} websocket opened: ${where(socket.url())}`);
          socket.on('socketerror', (error) => said(`${username} websocket error: ${error}`));
          socket.on('close', () => said(`${username} websocket closed`));
        });
        page.on('requestfailed', (request) =>
          said(
            `${username} failed: ${request.method()} ${where(request.url())} ${request.failure()?.errorText}`,
          ),
        );
        page.on('response', (response) => {
          if (response.url().includes('/socket.io/') && response.status() >= 400)
            said(`${username} http ${response.status()}: ${where(response.url())}`);
        });
        // 0.80: signed up by the browser itself, as a person does, so the browser keeps the sign-in cookie the way it
        // would for real (Safari's engine on a Mac didn't use one handed over by the test for the live connection).
        await page.goto('/');
        const id = await page.evaluate(
          async ([name, display]) => {
            const response = await fetch('/api/auth/register', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                username: name,
                displayName: display,
                password: 'test-password-123',
                birthDate: { day: 2, month: 2, year: 1991 },
              }),
            });
            if (!response.ok) throw new Error(`sign-up: ${response.status}`);
            const userId = ((await response.json()) as { user: { id: string } }).user.id;
            localStorage.setItem(`orbit:app-welcome:${userId}`, '1');
            return userId;
          },
          [username, displayName],
        );
        people.push({ context, page, id });
      }
      const [anna, ben] = people;
      expect(
        await anna.page.evaluate(
          async (userId) =>
            (
              await fetch('/api/conversations', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userIds: [userId] }),
              })
            ).ok,
          ben.id,
        ),
      ).toBe(true);
      for (const person of people) {
        await person.page.goto('/');
        // Hidden once connected: found in the page itself (Safari's engine leaves hidden ones out of getByLabel).
        await expect(person.page.locator('[aria-label="Connected to host"]')).toBeAttached({
          timeout: 20_000,
        });
        await person.page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
        await person.page.getByRole('button', { name: 'Done' }).click();
      }

      said('— an encrypted message');
      // An encrypted message, both ways.
      await anna.page.locator('.secondary-sidebar').getByText('Ben', { exact: true }).click();
      // Typed key by key, as a person types (Playwright's fill() doesn't reach React over Firefox's WebDriver BiDi).
      await anna.page.getByPlaceholder(/^Message /).pressSequentially(`hello from ${target.name}`);
      await anna.page.getByRole('button', { name: 'Send message' }).click();
      await ben.page.locator('.secondary-sidebar').getByText('Anna', { exact: true }).click();
      await expect(ben.page.locator('.message-main').getByText(`hello from ${target.name}`)).toBeVisible({
        timeout: 20_000,
      });

      said('— a dropped picture');
      // A picture dropped into the chat goes out encrypted and shows on the other side.
      await anna.page.evaluate(
        (bytes) => {
          const file = new File([new Uint8Array(bytes)], 'dropped.png', { type: 'image/png' });
          const transfer = new DataTransfer();
          transfer.items.add(file);
          const area = document.querySelector('.message-area')!;
          for (const type of ['dragenter', 'dragover', 'drop'])
            area.dispatchEvent(
              new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }),
            );
        },
        [...PICTURE],
      );
      await anna.page.getByRole('button', { name: 'Send message' }).click();
      await expect(ben.page.locator('.message-main img[src^="blob:"]').first()).toBeVisible({
        timeout: 20_000,
      });

      said('— a notification');
      // A message while Ben's window isn't in front: a desktop notification.
      await ben.page.evaluate(() => {
        document.hasFocus = () => false;
      });
      await anna.page.getByPlaceholder(/^Message /).pressSequentially('are you there?');
      await anna.page.getByRole('button', { name: 'Send message' }).click();
      await expect
        .poll(
          () =>
            ben.page.evaluate(() =>
              (window as unknown as { shown: { title: string }[] }).shown.map((n) => n.title),
            ),
          {
            timeout: 15_000,
          },
        )
        .toContain('Anna');
      await ben.page.evaluate(() => {
        document.hasFocus = () => true;
      });

      said('— a voice call');
      // An encrypted voice call: both are in it, with the same safety code, and stay in it.
      await anna.page.getByRole('button', { name: 'Start voice call' }).click();
      const ringing = ben.page.getByRole('alert').filter({ hasText: /Anna/ });
      await ringing.getByRole('button', { name: /^(Join|Accept)$/ }).click();
      for (const person of people)
        await expect(person.page.locator('.call-summary')).toContainText('2 participant(s)', {
          timeout: 30_000,
        });
      const code = (page: Page) =>
        page
          .locator('.call-summary')
          .evaluate((element) => /code ([\d ]+)/.exec(element.textContent ?? '')?.[1]?.trim());
      await expect.poll(() => code(anna.page), { timeout: 15_000 }).toMatch(/\d/);
      expect(await code(ben.page)).toBe(await code(anna.page));
      await anna.page.waitForTimeout(5_000);
      for (const person of people) {
        await expect(person.page.locator('.call-summary')).toContainText('2 participant(s)');
        await expect(person.page.getByText(/call disconnected|couldn.t join/i)).toHaveCount(0);
      }
      // Recording with someone else in the call (0.71.3): the save dialog opens on the click — a browser refuses it
      // later — and recording starts once Ben allows it, well after that click.
      if (target.records) {
        await anna.page.evaluate(() => {
          const record = window as unknown as { pickerRefused: boolean; savedBytes: number };
          record.pickerRefused = false;
          record.savedBytes = 0;
          Object.defineProperty(window, 'showSaveFilePicker', {
            configurable: true,
            value: async () => {
              if (!navigator.userActivation.isActive) {
                record.pickerRefused = true;
                throw new DOMException(
                  'Must be handling a user gesture to show a file picker.',
                  'SecurityError',
                );
              }
              return {
                name: 'browser-call.webm',
                createWritable: async () => ({
                  write: async (chunk: Blob) => {
                    record.savedBytes += chunk.size;
                  },
                  close: async () => {},
                  abort: async () => {},
                }),
              };
            },
          });
        });
        const recording = anna.page.getByRole('region', { name: 'Call recording' });
        await anna.page.locator('.call-view').getByRole('button', { name: 'More options' }).click();
        await anna.page.getByRole('menuitem', { name: 'Ask everyone to record' }).click();
        const asked = ben.page.getByText('wants to record this call');
        await expect(asked).toBeVisible({ timeout: 15_000 });
        // Longer than a click counts for (5 s in Chrome).
        await ben.page.waitForTimeout(6_000);
        await ben.page.getByRole('button', { name: 'Allow recording' }).click();
        await expect(recording.getByRole('button', { name: /Stop recording · 0:02/ })).toBeVisible({
          timeout: 15_000,
        });
        await recording.getByRole('button', { name: /Stop recording/ }).click();
        await expect(anna.page.getByText('Saved recording: browser-call.webm')).toBeVisible({
          timeout: 15_000,
        });
        const result = await anna.page.evaluate(() => {
          const { pickerRefused, savedBytes } = window as unknown as {
            pickerRefused: boolean;
            savedBytes: number;
          };
          return { pickerRefused, savedBytes };
        });
        expect(result.pickerRefused).toBe(false);
        expect(result.savedBytes).toBeGreaterThan(1000);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser?.close();
      await server.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
