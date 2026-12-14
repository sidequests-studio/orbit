import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, confirmInApp } from './firstScreens';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlQ0ssAAAAASUVORK5CYII=',
  'base64',
);
const gif = Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64');

test('saved sticker inserts from the desktop picker, queues offline, and stays in sent messages after library removal', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-saved-media-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: dataDir,
      NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('savedmediatester');
    await page.getByPlaceholder('How others see you').fill('Saved Media Tester');
    await page.getByPlaceholder('At least 10 characters').fill('saved-media-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Sticker Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    await page.getByRole('button', { name: 'Saved GIFs and stickers' }).click();
    const dialog = page.getByRole('dialog', { name: 'Saved GIFs and stickers' });
    await dialog.getByRole('tab', { name: 'Stickers' }).click();
    await dialog.locator('input[type="file"]').setInputFiles({
      name: 'wave.png',
      mimeType: 'image/png',
      buffer: png,
    });
    await expect(dialog.getByRole('button', { name: 'Insert wave.png' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Insert wave.png' }).click();
    await expect(page.locator('.staged-files')).toContainText('wave.png');

    await page.route('**/api/messages/**', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    );
    await page.getByPlaceholder(/^Message #/).fill('A saved sticker');
    await page.getByRole('button', { name: 'Send message' }).click();
    const pending = page.locator('.message-main .pending-row');
    await expect(pending).toContainText('Queued for delivery');
    await expect(pending).toContainText('wave.png (sticker)');

    await page.unroute('**/api/messages/**');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(pending).toHaveCount(0, { timeout: 15_000 });
    const sent = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'A saved sticker' });
    await expect(sent.locator('.sticker-attachment img')).toBeVisible();
    await expect(sent.locator('.sticker-attachment img')).toHaveJSProperty('naturalWidth', 1);

    await page.getByRole('button', { name: 'Saved GIFs and stickers' }).click();
    await dialog.getByRole('tab', { name: 'Stickers' }).click();
    await expect(dialog.getByRole('button', { name: 'Insert wave.png' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Remove wave.png' }).click();
    await confirmInApp(page, 'Remove wave.png?', 'Remove');
    await expect(dialog.getByRole('button', { name: 'Insert wave.png' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(sent.locator('.sticker-attachment img')).toBeVisible();

    await page.getByRole('button', { name: 'Saved GIFs and stickers' }).click();
    await dialog.getByRole('tab', { name: 'GIFs' }).click();
    await dialog.locator('input[type="file"]').setInputFiles({
      name: 'small.gif',
      mimeType: 'image/gif',
      buffer: gif,
    });
    await expect(dialog.getByRole('button', { name: 'Insert small.gif' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await page.reload();
    await page.getByRole('button', { name: 'Saved GIFs and stickers' }).click();
    await dialog.getByRole('tab', { name: 'GIFs' }).click();
    await dialog.getByRole('button', { name: 'Insert small.gif' }).click();
    await expect(dialog).toBeHidden();
    await page.getByPlaceholder(/^Message #/).fill('A saved GIF');
    await expect(page.getByPlaceholder(/^Message #/)).toHaveValue('A saved GIF');
    await page.getByRole('button', { name: 'Send message' }).click();
    const gifMessage = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'A saved GIF' });
    await expect(gifMessage.locator('.image-attachment img')).toBeVisible();
    await expect(gifMessage.locator('.image-attachment img')).toHaveJSProperty('naturalWidth', 1);

    const generatedStickers = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 2;
      canvas.height = 2;
      canvas.getContext('2d')!.fillRect(0, 0, 2, 2);
      return Promise.all(
        (['image/jpeg', 'image/webp'] as const).map(async (mimeType) => {
          const blob = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob(
              (result) => (result ? resolve(result) : reject(new Error('Image encoding failed'))),
              mimeType,
            ),
          );
          return { mimeType: blob.type, bytes: [...new Uint8Array(await blob.arrayBuffer())] };
        }),
      );
    });
    await page.getByRole('button', { name: 'Saved GIFs and stickers' }).click();
    await dialog.getByRole('tab', { name: 'Stickers' }).click();
    for (const [index, item] of generatedStickers.entries()) {
      const name = index ? 'canvas.webp' : 'canvas.jpg';
      expect(item.mimeType).toBe(index ? 'image/webp' : 'image/jpeg');
      await dialog.locator('input[type="file"]').setInputFiles({
        name,
        mimeType: item.mimeType,
        buffer: Buffer.from(item.bytes),
      });
      await expect(dialog.getByRole('button', { name: `Insert ${name}` })).toBeVisible();
    }
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
