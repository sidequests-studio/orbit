import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens, openServerDialog, openSettingsTopic, closeSettings } from './firstScreens';

test('activity status saves, appears in profiles, survives restart, and clears', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-activity-status-'));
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
    await page.getByPlaceholder('Your username').fill('activityowner');
    await page.getByPlaceholder('How others see you').fill('Activity Owner');
    await page.getByPlaceholder('At least 10 characters').fill('activity-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.getByRole('button', { name: 'Settings' }).click();
    let settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'Account');
    await settings.getByLabel('ACTIVITY STATUS', { exact: true }).fill('Building Orbit');
    await settings.getByLabel('ACTIVITY EXPIRES').selectOption('hour');
    await closeSettings(page);
    await expect(page.locator('.user-panel-name')).toContainText('Building Orbit');

    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Activity Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await expect(page.locator('.member-activity')).toContainText('Building Orbit');
    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('Status message');
    await composer.press('Enter');
    await page.getByRole('button', { name: 'View profile for Activity Owner' }).first().click();
    let profile = page.getByRole('dialog', { name: "Activity Owner's profile" });
    await expect(profile.getByText('Building Orbit')).toBeVisible();
    await profile.getByRole('button', { name: 'Close' }).click();

    await page.reload();
    await expect(page.locator('.user-panel-name')).toContainText('Building Orbit');
    await page.getByRole('button', { name: 'Settings' }).click();
    settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'Account');
    await expect(settings.getByLabel('ACTIVITY STATUS', { exact: true })).toHaveValue('Building Orbit');
    await expect(settings.getByText(/Current activity expires/)).toBeVisible();
    await settings.getByLabel('ACTIVITY STATUS', { exact: true }).fill('');
    await closeSettings(page);
    await expect(page.locator('.user-panel-name')).not.toContainText('Building Orbit');
    await page.getByRole('button', { name: 'View profile for Activity Owner' }).first().click();
    profile = page.getByRole('dialog', { name: "Activity Owner's profile" });
    await expect(profile.getByText('Building Orbit')).toHaveCount(0);
  } finally {
    await app.close();
    if (resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)) {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
});
