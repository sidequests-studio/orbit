// 0.70.3: a picture in an encrypted chat opens for the other person — in a phone-sized browser, and again after a
// reload (when the service worker downloads it). The user saw "This file couldn't be downloaded" on a PC and a phone.
// Needs the built UI (`vite build`).
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';

// A 2 × 2 PNG.
const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  'base64',
);

/** The picture shown from its opened (blob:) address, not the "couldn't be downloaded" box. */
async function showsPicture(page: Page) {
  const failure = page.locator('.sealed-status[role="alert"]');
  if (await failure.count()) return `failed: ${await failure.first().innerText()}`;
  return (await page.locator('.message-main img[src^="blob:"]').count()) > 0 ? 'shown' : 'not yet';
}

test('0.70.3: an encrypted picture opens for the other person, on a phone too, also after a reload', async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-pictures-'));
  const nexus = await createNexusServer({ dataDir, port: 0, staticDir: resolve('dist') });
  let browser: Browser | undefined;
  const contexts: BrowserContext[] = [];
  try {
    const address = await nexus.start();
    browser = await chromium.launch({
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--mute-audio'],
    });
    const ids: string[] = [];
    for (const [username, phone] of [
      ['picsender', false],
      ['picphone', true],
    ] as const) {
      const context = await browser.newContext({
        baseURL: address,
        ...(phone ? { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true } : {}),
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
      const id = ((await response.json()) as { user: { id: string } }).user.id;
      ids.push(id);
      await context.addInitScript((userId) => localStorage.setItem(`orbit:app-welcome:${userId}`, '1'), id);
    }
    expect(
      (await contexts[0].request.post('/api/conversations', { data: { userIds: [ids[1]] } })).status(),
    ).toBe(200);
    const [sender, phone] = await Promise.all(
      contexts.map(async (context) => {
        const page = await context.newPage();
        await page.goto('/');
        await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
        await page.getByRole('button', { name: 'Done' }).click();
        return page;
      }),
    );

    await sender.locator('.message-main input[type="file"]').setInputFiles({
      name: 'holiday.png',
      mimeType: 'image/png',
      buffer: PICTURE,
    });
    await sender.getByRole('button', { name: 'Send message' }).click();
    await expect.poll(() => showsPicture(sender), { timeout: 20_000 }).toBe('shown');

    // The phone opens the chat from its list.
    await phone.locator('.secondary-sidebar').getByText('picsender', { exact: true }).first().tap();
    await expect.poll(() => showsPicture(phone), { timeout: 20_000 }).toBe('shown');
    // Again after a reload: now the service worker is in charge of the page and downloads the file.
    await phone.reload();
    await expect.poll(() => phone.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await phone.locator('.secondary-sidebar').getByText('picsender', { exact: true }).first().tap();
    await expect.poll(() => showsPicture(phone), { timeout: 20_000 }).toBe('shown');

    // And the other way: a picture sent from the phone opens on the other side. "+" → Media asks for photos and
    // videos only (a phone opens its gallery for that); Files asks for any file.
    const pick = async (item: 'Media' | 'Files') => {
      await phone.getByRole('button', { name: 'Add media or a poll' }).tap();
      const [chooser] = await Promise.all([
        phone.waitForEvent('filechooser'),
        phone.getByRole('menuitem', { name: new RegExp(`^${item}`) }).tap(),
      ]);
      return chooser;
    };
    const files = await pick('Files');
    expect(await files.element().getAttribute('accept')).toBe('');
    await files.setFiles([]);
    const media = await pick('Media');
    expect(await media.element().getAttribute('accept')).toBe('image/*,video/*');
    expect(media.isMultiple()).toBe(true);
    await media.setFiles({ name: 'from-phone.png', mimeType: 'image/png', buffer: PICTURE });
    await phone.getByRole('button', { name: 'Send message' }).tap();
    await expect(sender.locator('.message-main img[src^="blob:"]')).toHaveCount(2, { timeout: 20_000 });
    expect(await showsPicture(sender)).toBe('shown');
  } finally {
    await browser?.close();
    await nexus.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
