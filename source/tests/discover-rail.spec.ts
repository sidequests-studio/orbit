import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens, openServerDialog } from './firstScreens';

test('Discover in the rail opens and starts the nearby-server chooser', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-discover-'));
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
    await page.getByPlaceholder('Your username').fill('discoverer');
    await page.getByPlaceholder('How others see you').fill('Discoverer');
    await page.getByPlaceholder('At least 10 characters').fill('discover-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    // The server rail (and Discover on it) is there once you have a server.
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Discover Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const chooserPromise = app.waitForEvent('window');
    await page.getByRole('button', { name: 'Discover local servers' }).click();
    const chooser = await chooserPromise;
    await expect(chooser.getByRole('button', { name: 'Find nearby servers' })).toBeVisible();
    await expect(chooser.locator('#nearby-status')).toContainText('Searching nearby servers');
    await expect(chooser.getByText('Nearby listings are unverified.')).toBeVisible();
  } finally {
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
