import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, openSettingsTopic, openSettingsHome } from './firstScreens';

test('a user changes their password, saves a recovery code, and resets a forgotten password', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-account-security-ui-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: join(dataDir, 'host'),
      NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('securityowner');
    await page.getByPlaceholder('How others see you').fill('Security Owner');
    await page.getByPlaceholder('At least 10 characters').fill('original-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await openSettingsTopic(page, 'Account');
    const security = page.getByRole('region', { name: 'Account security' });
    await security.getByLabel('CURRENT PASSWORD', { exact: true }).fill('original-password');
    await security.getByLabel('NEW PASSWORD', { exact: true }).fill('replacement-password');
    await security.getByLabel('CONFIRM NEW PASSWORD').fill('replacement-password');
    await security.getByRole('button', { name: 'Change password' }).click();
    await expect(security.getByRole('status')).toContainText('Password changed');
    await expect(page.locator('[aria-label="Connected to host"]')).toBeAttached();
    await security.getByLabel('CURRENT PASSWORD', { exact: true }).fill('replacement-password');
    await security.getByRole('button', { name: 'Create recovery code' }).click();
    const code = await security.locator('code').textContent();
    expect(code).toMatch(/^NX-(?:[A-F0-9]{8}-){7}[A-F0-9]{8}$/);
    await openSettingsHome(page);
    await page
      .getByRole('dialog', { name: 'Settings', exact: true })
      .getByRole('button', { name: 'Log out', exact: true })
      .click();
    await page.getByRole('button', { name: 'Forgot password?' }).click();
    await page.getByLabel('USERNAME', { exact: true }).fill('securityowner');
    await page.getByLabel('RECOVERY CODE').fill(code!);
    await page.getByLabel('NEW PASSWORD', { exact: true }).fill('recovered-password');
    await page.getByRole('button', { name: 'Reset password' }).click();
    await expect(page.getByRole('status')).toContainText('Password reset');
    await page.getByLabel('PASSWORD', { exact: true }).fill('recovered-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await openSettingsTopic(page, 'Account');
    await expect(page.getByRole('region', { name: 'Account security' })).toContainText(
      'No recovery code has been created.',
    );
  } finally {
    await app.close();
    removeTestTempDirectory(dataDir);
  }
});
