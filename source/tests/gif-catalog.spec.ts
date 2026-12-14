import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, openServerDialog, confirmInApp } from './firstScreens';

test('desktop GIF picker searches, imports, sends and forwards with persistent attribution', async () => {
  test.setTimeout(90_000);
  const directory = mkdtempSync(join(tmpdir(), 'nexus-gif-desktop-'));
  const fixture = Buffer.from(
    '47494638396101000100800000000000ffffff2c00000000010001000002024401003b',
    'hex',
  );
  const metadata = {
    query: {
      pages: [
        {
          pageid: 123,
          title: 'File:Cat.gif',
          imageinfo: [
            {
              mime: 'image/gif',
              width: 1,
              height: 1,
              size: fixture.length,
              url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Cat.gif?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original',
              descriptionurl: 'https://commons.wikimedia.org/wiki/File:Cat.gif',
              extmetadata: {
                Artist: { value: 'Alice' },
                Credit: { value: 'Own work' },
                LicenseShortName: { value: 'CC BY-SA 4.0' },
                LicenseUrl: { value: 'http://creativecommons.org/licenses/by-sa/4.0/' },
                AttributionRequired: { value: 'true' },
              },
            },
          ],
        },
      ],
    },
  };
  // This temporary main-process harness substitutes Wikimedia only. All UI, host,
  // authentication, image validation, imports, database writes and forwarding are real.
  const bootstrap = join(directory, 'gif-desktop.cjs');
  writeFileSync(
    bootstrap,
    `const originalFetch=globalThis.fetch;
globalThis.fetch=async (url,init)=>{
  if(String(url).startsWith('https://commons.wikimedia.org/w/api.php')) return Response.json(${JSON.stringify(metadata)});
  if(String(url).startsWith('https://upload.wikimedia.org/wikipedia/commons/')) return new Response(Buffer.from(${JSON.stringify(fixture.toString('base64'))},'base64'),{headers:{'content-type':'image/gif'}});
  return originalFetch(url,init);
};
require(${JSON.stringify(resolve('electron/main.cjs'))});`,
  );
  const app = await electron.launch({
    args: [bootstrap],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: join(directory, 'host'),
      NEXUS_PROFILE_DIR: join(directory, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('gifdesktop');
    await page.getByPlaceholder('How others see you').fill('GIF Desktop');
    await page.getByPlaceholder('At least 10 characters').fill('gif-desktop-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('GIF Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page.getByRole('button', { name: 'Saved GIFs and stickers' }).click();
    const dialog = page.getByRole('dialog', { name: 'Saved GIFs and stickers' });
    await dialog.getByRole('button', { name: 'Search online' }).click();
    await dialog.getByLabel('Search GIFs', { exact: true }).fill('cats');
    await dialog.getByLabel('Search GIFs', { exact: true }).press('Enter');
    await expect(dialog.locator('.gif-catalog-card img')).toHaveJSProperty('naturalWidth', 1);
    await expect(dialog.getByRole('link', { name: 'Source', exact: true })).toHaveAttribute(
      'href',
      'https://commons.wikimedia.org/wiki/File:Cat.gif',
    );
    await page.screenshot({ path: 'work/gif-catalog-search.png' });
    await dialog.getByRole('button', { name: 'Save GIF', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Insert Cat.gif' })).toBeVisible();
    await expect(dialog.locator('.saved-media-card .gif-attribution')).toContainText('Alice');
    await page.screenshot({ path: 'work/gif-catalog-picker.png' });
    await dialog.getByRole('button', { name: 'Insert Cat.gif' }).click();
    await page.getByPlaceholder(/^Message #/).fill('Catalog GIF');
    await page.getByRole('button', { name: 'Send message' }).click();
    const sent = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Catalog GIF' })
      .first();
    await expect(sent.locator('.image-attachment img')).toHaveJSProperty('naturalWidth', 1);
    await expect(sent.locator('.gif-attribution')).toContainText('Alice');
    await sent.hover();
    await sent.getByRole('button', { name: 'More message actions', exact: true }).click();
    // 0.72.1: Forward is in the menu's Share group.
    await page.getByRole('menuitem', { name: 'Share', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Forward', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Forward message' })
      .getByRole('button', { name: '# general · GIF Server' })
      .click();
    const messages = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Catalog GIF' });
    await expect(messages).toHaveCount(2);
    await expect(messages.last().locator('.gif-attribution')).toContainText('CC BY-SA 4.0');
    await page.getByRole('button', { name: 'Saved GIFs and stickers' }).click();
    await dialog.getByRole('button', { name: 'Remove Cat.gif' }).click();
    await confirmInApp(page, 'Remove Cat.gif?', 'Remove');
    await expect(dialog.getByRole('button', { name: 'Insert Cat.gif' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.reload();
    await expect(messages).toHaveCount(2);
    await expect(messages.last().locator('.gif-attribution')).toContainText('Alice');
    await expect(messages.last().locator('.image-attachment img')).toHaveJSProperty('naturalWidth', 1);
    await page.screenshot({ path: 'work/gif-catalog-sent.png' });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeTestTempDirectory(directory);
  }
});
