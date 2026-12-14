import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, openSettingsTopic } from './firstScreens';

test('desktop opens, registers a local account, and sends a persistent message', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-desktop-'));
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
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('testuser');
    await page.getByPlaceholder('How others see you').fill('Test User');
    await page.getByPlaceholder('At least 10 characters').fill('test-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Direct messages', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await openSettingsTopic(page, 'This PC');
    await expect(page.getByRole('region', { name: 'Application updates' }).getByRole('status')).toHaveText(
      'Automatic updates work in the installed Windows app.',
    );
    await page.keyboard.press('Escape');
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Test Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await expect(page.getByText('general', { exact: true }).first()).toBeVisible();
    await page.getByPlaceholder(/^Message #/).fill('A real message from the desktop app');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText('A real message from the desktop app')).toHaveCount(1);
    await page.screenshot({ path: '../../work/nexus-desktop-preview.png', fullPage: true });
    await page.reload();
    await expect(page.getByText('A real message from the desktop app')).toHaveCount(1);
    await page.getByRole('button', { name: 'Search messages' }).click();
    await page.getByPlaceholder('Search this conversation').fill('real message');
    const searchDialog = page.getByRole('dialog');
    await searchDialog.getByRole('button', { name: /A real message from the desktop app/ }).click();
    await expect(searchDialog.locator('.search-message-detail')).toContainText(
      'A real message from the desktop app',
    );
    await searchDialog.getByRole('button', { name: 'Back to results' }).click();
    await searchDialog.getByRole('button', { name: 'Close' }).click();
    await page.route('**/api/**', (route) => route.abort());
    await page.reload();
    await expect(page.getByText('A real message from the desktop app')).toHaveCount(1);
    await page.getByPlaceholder(/^Message #/).fill('Queued while host is unavailable');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText('Queued for delivery')).toBeVisible();
    await page.unroute('**/api/**');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByText('Queued while host is unavailable')).toHaveCount(1);
    await expect(page.getByText('Queued for delivery')).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
