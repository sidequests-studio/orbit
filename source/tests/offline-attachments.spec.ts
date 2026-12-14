import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog } from './firstScreens';

test('a file selected while offline is uploaded and sent after reconnecting', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-offline-file-'));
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
    await page.getByPlaceholder('Your username').fill('offlinefiletester');
    await page.getByPlaceholder('How others see you').fill('Offline File Tester');
    await page.getByPlaceholder('At least 10 characters').fill('offline-file-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Offline File Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await expect(page.getByRole('button', { name: 'Add media or a poll' })).toBeEnabled();

    await page.route('**/api/**', (route) => route.abort());
    await page.locator('.message-main input[type="file"]').setInputFiles({
      name: 'saved-offline.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('A file that was queued without a network.\n'),
    });
    await expect(page.getByText('Waiting to upload')).toBeVisible();
    await page.getByPlaceholder(/^Message #/).fill('Offline file delivery');
    await page.getByRole('button', { name: 'Send message' }).click();
    const pending = page.locator('.message-main .pending-row');
    await expect(pending.getByText('Queued for delivery')).toBeVisible();
    await expect(pending.getByText('saved-offline.txt')).toBeVisible();

    await page.unroute('**/api/**');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(pending).toHaveCount(0, { timeout: 15_000 });
    const sent = page.locator('.message-main .message-row').filter({ hasText: 'Offline file delivery' });
    const attachment = sent.getByRole('link', { name: /saved-offline\.txt/ });
    await expect(attachment).toBeVisible();
    // Files in an encrypted channel are opened on this device into blob: addresses the page itself may not fetch
    // (Orbit allows fetching only from its server): the text preview shows what arrived.
    await expect(sent.getByLabel('Contents of saved-offline.txt')).toContainText(
      'A file that was queued without a network.',
    );
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
