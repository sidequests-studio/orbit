import { expect, test, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { accessibleAccent, defaultAccentColors } from '../client/appearance';
import { handleFirstScreens, openSettingsTopic, closeSettings } from './firstScreens';

test('an accent from the swatches previews, survives restart, and returns to the theme default', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-appearance-ui-'));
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
    await page.getByPlaceholder('Your username').fill('appearanceowner');
    await page.getByPlaceholder('How others see you').fill('Appearance Owner');
    await page.getByPlaceholder('At least 10 characters').fill('appearance-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.getByRole('button', { name: 'Settings' }).click();
    let settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'Look & feel');
    // Look & feel opens on Simple; the theme list is under Everything.
    await settings
      .getByRole('group', { name: 'How much to show' })
      .getByRole('button', { name: 'Everything' })
      .click();
    await settings
      .locator('label.field', { has: page.getByText('THEME', { exact: true }) })
      .locator('select')
      .selectOption('light');
    // Session 1 (#18): accents are picked from solid swatches, not a free colour picker.
    await settings.getByRole('radio', { name: 'Orange #FB923C' }).click();
    await expect(settings.getByRole('radio', { name: 'Orange #FB923C' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    const expected = accessibleAccent('light', '#FB923C')!.accent;
    const previewAccent = await settings
      .locator('.look-preview')
      .evaluate((element) => getComputedStyle(element).getPropertyValue('--accent').trim());
    expect(previewAccent).toBe(expected);
    await closeSettings(page);
    await expect(page.locator('.app-shell').first()).toHaveClass(/theme-light/);
    await expect(page.locator('.app-shell').first()).toHaveCSS('--accent', expected);

    await page.reload();
    await expect(page.locator('.app-shell').first()).toHaveCSS('--accent', expected);
    await page.getByRole('button', { name: 'Settings' }).click();
    settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'Look & feel');
    // Look & feel opens on Simple; the theme list is under Everything.
    await settings
      .getByRole('group', { name: 'How much to show' })
      .getByRole('button', { name: 'Everything' })
      .click();
    expect(await settings.evaluate((element) => element.parentElement?.classList.contains('app-shell'))).toBe(
      true,
    );
    await expect(settings).toHaveCSS('--accent', expected);
    await expect(settings).toHaveCSS('background-color', 'color(srgb 0.964706 0.968627 0.976471 / 0.94)');
    await expect(settings.getByRole('radio', { name: 'Orange #FB923C' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await settings.getByRole('radio', { name: 'Theme default' }).click();
    await expect(settings.getByRole('radio', { name: 'Theme default' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await closeSettings(page);
    await expect(page.locator('.app-shell').first()).toHaveCSS('--accent', defaultAccentColors.light);
  } finally {
    await app.close();
    if (dirname(resolve(dataDir)) === resolve(tmpdir())) rmSync(dataDir, { recursive: true, force: true });
  }
});
