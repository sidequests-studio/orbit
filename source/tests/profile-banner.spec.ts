import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens, openServerDialog, openSettingsTopic, closeSettings } from './firstScreens';

test('profile banner can be uploaded, viewed after restart, and removed', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-banner-'));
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
    await page.getByPlaceholder('Your username').fill('bannerowner');
    await page.getByPlaceholder('How others see you').fill('Banner Owner');
    await page.getByPlaceholder('At least 10 characters').fill('banner-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.getByRole('button', { name: 'Settings' }).click();
    let settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'Account');
    await expect(settings.getByText('No banner yet')).toBeVisible();
    await settings.locator('.settings-banner-actions input[type="file"]').setInputFiles({
      name: 'banner.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await page
      .getByRole('dialog', { name: 'Crop your banner' })
      .getByRole('button', { name: 'Use this picture' })
      .click();
    const banner = settings.getByRole('img', { name: 'Your profile banner' });
    await expect(banner).toBeVisible();
    await expect
      .poll(() => banner.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    await settings.locator('.settings-profile input[type="file"]').setInputFiles({
      name: 'avatar.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await page
      .getByRole('dialog', { name: 'Crop your profile picture' })
      .getByRole('button', { name: 'Use this picture' })
      .click();
    await expect(settings.locator('.settings-profile img')).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: 'Settings' }).click();
    settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'Account');
    await expect(settings.getByRole('img', { name: 'Your profile banner' })).toBeVisible();
    await settings.locator('textarea[maxlength="300"]').fill('I like building software.');
    await closeSettings(page);
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Profile Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('Profile message');
    await composer.press('Enter');
    await page.getByRole('button', { name: 'View profile for Banner Owner' }).first().click();
    const profile = page.getByRole('dialog', { name: "Banner Owner's profile" });
    // The card's banner is decorative (the dialog is named for the person).
    await expect(profile.locator('.profile-card-banner img')).toBeVisible();
    await expect(profile.getByText('I like building software.')).toBeVisible();
    await profile.getByRole('button', { name: 'Close profile' }).click();

    await page.getByRole('button', { name: 'Settings' }).click();
    settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'Account');
    await settings.getByRole('button', { name: 'Remove banner' }).click();
    await expect(settings.getByText('No banner yet')).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Settings' }).click();
    await openSettingsTopic(page, 'Account');
    await expect(
      page.getByRole('dialog', { name: 'Settings', exact: true }).getByText('No banner yet'),
    ).toBeVisible();
  } finally {
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
