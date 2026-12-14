// 0.80.3: a phone held sideways (wider than 700 px but under 500 px tall, touch only) gets the phone's one column —
// it used to get the desktop's title bar, top bar and two columns in a strip of screen. A short desktop window
// (a mouse) keeps the desktop layout. Needs the built UI (`vite build`).
import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';

const sideways = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true };
const shown = (page: Page) => page.locator('.app-shell').getAttribute('data-phone');
const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('0.80.3: a phone held sideways shows one column; a short desktop window does not', async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-landscape-'));
  let nexus: Awaited<ReturnType<typeof createNexusServer>> | undefined;
  let browser: Browser | undefined;
  try {
    nexus = await createNexusServer({ dataDir, port: 0, staticDir: resolve('dist') });
    const address = await nexus.start();
    browser = await chromium.launch({
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--mute-audio'],
    });
    const context = await browser.newContext({ baseURL: address, ...sideways });
    const registered = await context.request.post('/api/auth/register', {
      data: {
        username: 'sideways',
        displayName: 'Sideways',
        password: 'test-password-123',
        birthDate: { day: 2, month: 2, year: 1991 },
      },
    });
    expect(registered.status()).toBe(200);
    const userId = ((await registered.json()) as { user: { id: string } }).user.id;
    const serverId = (
      (await (await context.request.post('/api/servers', { data: { name: 'Pocket server' } })).json()) as {
        id: string;
      }
    ).id;
    await context.addInitScript(
      ([id, server]) => {
        localStorage.setItem(`orbit:app-welcome:${id}`, '1');
        localStorage.setItem(`orbit:server-welcome:${id}:${server}`, '1');
      },
      [userId, serverId] as const,
    );

    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await page.getByRole('button', { name: 'Done' }).click();

    // The list fills the screen: no desktop title bar, nothing hanging off the side.
    await page.getByRole('button', { name: 'Show servers' }).click();
    await expect.poll(() => shown(page)).toBe('list');
    await expect(page.locator('.workspace-main')).toBeHidden();
    await expect(page.locator('.app-shell > .title-bar')).toBeHidden();
    const listWidth = await page
      .locator('.secondary-sidebar')
      .evaluate((list) => list.getBoundingClientRect().width);
    expect(listWidth).toBeGreaterThan(800);
    expect(await noSideways(page)).toBe(true);

    // A channel takes the whole screen; the message box sits inside it.
    await page.locator('.secondary-sidebar').getByText('general', { exact: true }).tap();
    await expect.poll(() => shown(page)).toBe('main');
    await expect(page.locator('.secondary-sidebar')).toBeHidden();
    await page.getByPlaceholder(/^Message #/).fill('sent sideways');
    await page.getByRole('button', { name: 'Send message' }).tap();
    await expect(page.locator('.message-main').getByText('sent sideways')).toBeVisible();
    const composerBottom = await page
      .locator('.workspace-main textarea')
      .evaluate((box) => box.getBoundingClientRect().bottom);
    expect(composerBottom).toBeLessThanOrEqual(390);
    expect(await noSideways(page)).toBe(true);

    // Turned upright again: still the phone's column.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => shown(page)).toBe('main');

    // A desktop window just as short (a mouse, not a finger) keeps the desktop's columns.
    const desktop = await browser.newContext({ baseURL: address, viewport: { width: 844, height: 390 } });
    await desktop.request.post('/api/auth/login', {
      data: { username: 'sideways', password: 'test-password-123' },
    });
    await desktop.addInitScript(
      ([id, server]) => {
        localStorage.setItem(`orbit:app-welcome:${id}`, '1');
        localStorage.setItem(`orbit:server-welcome:${id}:${server}`, '1');
      },
      [userId, serverId] as const,
    );
    const onDesktop = await desktop.newPage();
    await onDesktop.goto('/');
    await expect(onDesktop.locator('.app-shell')).toBeVisible();
    expect(await shown(onDesktop)).toBeNull();
  } finally {
    await browser?.close();
    await nexus?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
