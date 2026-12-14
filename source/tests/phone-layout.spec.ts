// 0.70 (phones, step 1): Orbit in a phone's browser — one column (the list, or what's open), Back to the list (on
// screen and the phone's own), a long press for menus, and the web app manifest that lets it go on the home screen.
// Needs the built UI (`vite build`).
import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';

const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  'base64',
);
const phone = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true };
const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const shown = (page: Page) => page.locator('.app-shell').getAttribute('data-phone');

test('0.70: a phone shows the list or what is open, with Back, long press and the home-screen manifest', async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-phone-'));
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
    const context = await browser.newContext({ baseURL: address, ...phone });
    const registered = await context.request.post('/api/auth/register', {
      data: {
        username: 'phoneowner',
        displayName: 'Phone Owner',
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

    // The manifest and its icons, as the server sends them.
    const manifest = await context.request.get('/manifest.webmanifest');
    expect(manifest.headers()['content-type']).toContain('application/manifest+json');
    const icons = ((await manifest.json()) as { icons: { src: string; purpose: string }[] }).icons;
    expect(icons.map((icon) => icon.purpose)).toContain('maskable');
    for (const icon of icons) {
      const response = await context.request.get(icon.src);
      expect(response.headers()['content-type']).toBe('image/png');
    }
    // 0.70.2: the site vouches for the Android app, so Android opens it full-screen (no address bar).
    const links = await context.request.get('/.well-known/assetlinks.json');
    expect(links.headers()['content-type']).toContain('application/json');
    const [link] = (await links.json()) as {
      target: { package_name: string; sha256_cert_fingerprints: string[] };
    }[];
    expect(link.target.package_name).toBe('studio.sidequests.orbit');
    expect(link.target.sha256_cert_fingerprints[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

    const page = await context.newPage();
    await page.goto('/');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
    await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await page.getByRole('button', { name: 'Done' }).click();

    // The list fills the phone; nothing hangs off the side.
    await page.getByRole('button', { name: 'Show servers' }).click();
    await expect.poll(() => shown(page)).toBe('list');
    await expect(page.locator('.secondary-sidebar')).toBeVisible();
    await expect(page.locator('.workspace-main')).toBeHidden();
    expect(await noSideways(page)).toBe(true);

    // Tapping the channel opens it (even though Orbit had picked it already); Back returns to the list.
    await page.locator('.secondary-sidebar').getByText('general', { exact: true }).tap();
    await expect.poll(() => shown(page)).toBe('main');
    await expect(page.locator('.secondary-sidebar')).toBeHidden();
    const words = 'sent from a phone-sized screen';
    await page.getByPlaceholder(/^Message #/).fill(words);
    await page.getByRole('button', { name: 'Send message' }).tap();
    const message = page.locator('.message-main').getByText(words);
    await expect(message).toBeVisible();
    expect(await noSideways(page)).toBe(true);
    // 0.70.1: the page is what's visible — less than the full screen (the address bar, the keyboard) — and the
    // message box stays inside it.
    await page.evaluate(() => document.documentElement.style.setProperty('--orbit-viewport-height', '560px'));
    const composerBottom = await page
      .locator('.workspace-main textarea')
      .evaluate((box) => box.getBoundingClientRect().bottom);
    expect(composerBottom).toBeLessThanOrEqual(560);
    expect(
      await page.evaluate(() => document.querySelector('.app-shell')!.getBoundingClientRect().height),
    ).toBe(560);
    await page.evaluate(() => document.documentElement.style.removeProperty('--orbit-viewport-height'));

    // A long press opens the message's menu (Reply, React…).
    const box = (await message.boundingBox())!;
    const cdp = await context.newCDPSession(page);
    const point = { x: box.x + 10, y: box.y + box.height / 2 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.waitForTimeout(900);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.getByRole('menuitem', { name: 'Reply' })).toBeVisible();
    // 0.70.7 (a tester's report): the phone's Back closes the newest thing that's open — the menu, a picture — and
    // leaves the chat open, instead of leaving Orbit.
    await page.goBack();
    await expect(page.getByRole('menuitem', { name: 'Reply' })).toBeHidden();
    expect(await shown(page)).toBe('main');
    // 0.71: swiping a message left replies to it, with one tick at the reply point (feedback: "a small haptic thing
    // for when it clicks on the reply, when I let my finger go it should reply").
    const swipe = async (from: { x: number; y: number }, dx: number) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      for (let step = 1; step <= 8; step++)
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: from.x + (dx * step) / 8, y: from.y }],
        });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await page.evaluate(() => {
      const counted = window as unknown as { ticks: number };
      counted.ticks = 0;
      navigator.vibrate = () => !!++counted.ticks;
    });
    await swipe({ x: 300, y: box.y + box.height / 2 }, -40); // not far enough: nothing
    await expect(page.locator('.composer-context')).toHaveCount(0);
    await swipe({ x: 300, y: box.y + box.height / 2 }, -130);
    await expect(page.locator('.composer-context')).toContainText('Replying to');
    expect(await page.evaluate(() => (window as unknown as { ticks: number }).ticks)).toBe(1);
    expect(await shown(page)).toBe('main');
    await page.locator('.workspace-main input[type="file"]').first().setInputFiles({
      name: 'beach.png',
      mimeType: 'image/png',
      buffer: PICTURE,
    });
    await page.getByRole('button', { name: 'Send message' }).tap();
    const picture = page.locator('.workspace-main img[src^="blob:"]').first();
    await expect(picture).toBeVisible({ timeout: 20_000 });
    await picture.tap();
    await expect(page.locator('.lightbox')).toBeVisible();
    await page.goBack();
    await expect(page.locator('.lightbox')).toBeHidden();
    expect(await shown(page)).toBe('main');
    // Closed another way (Escape here): its step is taken back too, so the next Back leaves the chat.
    await picture.tap();
    await expect(page.locator('.lightbox')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.lightbox')).toBeHidden();

    await page.getByRole('button', { name: 'Back' }).tap();
    await expect.poll(() => shown(page)).toBe('list');
    expect(
      await page.evaluate(() => (window.history.state as { orbitPhone?: boolean } | null)?.orbitPhone),
    ).toBeFalsy();
    // The phone's own Back button too.
    await page.locator('.secondary-sidebar').getByText('general', { exact: true }).tap();
    await expect.poll(() => shown(page)).toBe('main');
    await page.goBack();
    await expect.poll(() => shown(page)).toBe('list');
    expect(new URL(page.url()).pathname).toBe('/');
    // 0.71: and swiping right across the open chat ("Make a swipe right in a chat take me back").
    await page.locator('.secondary-sidebar').getByText('general', { exact: true }).tap();
    await expect.poll(() => shown(page)).toBe('main');
    await swipe({ x: 60, y: 400 }, 160);
    await expect.poll(() => shown(page)).toBe('list');

    // A desktop-sized window keeps the desktop layout.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(() => shown(page)).toBeNull();
    await expect(page.locator('.workspace-main')).toBeVisible();
    await expect(page.locator('.secondary-sidebar')).toBeVisible();
  } finally {
    await browser?.close();
    await nexus?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
