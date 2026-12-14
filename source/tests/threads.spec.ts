import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, openThread } from './firstScreens';

test('thread replies persist and queued thread replies sync after reconnecting', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-threads-'));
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
    await page.getByPlaceholder('Your username').fill('threadtester');
    await page.getByPlaceholder('How others see you').fill('Thread Tester');
    await page.getByPlaceholder('At least 10 characters').fill('thread-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Thread Test Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page.getByPlaceholder(/^Message #/).fill('Root discussion');
    await page.getByRole('button', { name: 'Send message' }).click();

    const root = page.locator('.message-main .message-row').filter({ hasText: 'Root discussion' });
    await openThread(root);
    const thread = page.getByRole('complementary', { name: 'Thread', exact: true });
    await expect(thread).toBeVisible();
    await thread.getByPlaceholder('Reply in thread').fill('First threaded reply');
    await thread.getByRole('button', { name: 'Send message' }).click();
    await expect(thread.getByText('First threaded reply')).toHaveCount(1);
    await expect(root.getByText('1 reply')).toBeVisible();
    await expect(page.locator('.message-main').getByText('First threaded reply')).toHaveCount(0);
    await page.screenshot({ path: '../../work/nexus-threads-preview.png', fullPage: true });

    await page.reload();
    const reloadedRoot = page.locator('.message-main .message-row').filter({ hasText: 'Root discussion' });
    await expect(reloadedRoot.getByText('1 reply')).toBeVisible();
    await openThread(reloadedRoot);
    await expect(thread.getByText('First threaded reply')).toHaveCount(1);

    await page.route('**/api/**', (route) => route.abort());
    await page.reload();
    const offlineRoot = page.locator('.message-main .message-row').filter({ hasText: 'Root discussion' });
    await openThread(offlineRoot);
    await expect(thread.getByText('First threaded reply')).toHaveCount(1);
    await expect(thread.getByText('Host unavailable. Showing saved replies only.')).toBeVisible();
    await thread.getByPlaceholder('Reply in thread').fill('Reply queued while offline');
    await thread.getByRole('button', { name: 'Send message' }).click();
    await expect(thread.getByText('Queued for delivery')).toBeVisible();

    await page.unroute('**/api/**');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(thread.getByText('Reply queued while offline')).toHaveCount(1);
    await expect(thread.getByText('Queued for delivery')).toHaveCount(0, { timeout: 15_000 });
    await expect(offlineRoot.getByText('2 replies')).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
