import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openSettingsTopic } from './firstScreens';

test('downloaded-file cache limit is visible, applied, and retained for this account', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-cache-settings-'));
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
    await page.getByPlaceholder('Your username').fill('cachetester');
    await page.getByPlaceholder('How others see you').fill('Cache Tester');
    await page.getByPlaceholder('At least 10 characters').fill('cache-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'This PC');
    const limit = settings.getByLabel('DOWNLOADED FILE CACHE (MiB, 0–512)');
    await expect(limit).toHaveValue('100');
    await expect(settings.getByText('0 cached files · 0.0 MiB used')).toBeVisible();

    await limit.fill('513');
    await expect(
      settings.getByText('Enter a whole number from 0 to 512 MiB for the file cache.', { exact: true }),
    ).toBeVisible();
    await limit.fill('7');
    await expect(settings.getByText('Cache limit applied.')).toBeVisible();

    await settings.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Settings' }).click();
    await openSettingsTopic(page, 'This PC');
    await expect(limit).toHaveValue('7');
    await limit.fill('0');
    await expect(settings.getByText('Downloaded file cache cleared and disabled.')).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
