import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, openServerDialog } from './firstScreens';

test('server admins see changes and an open moderation log updates from live events', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-audit-ui-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: join(directory, 'host'),
      NEXUS_PROFILE_DIR: join(directory, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('audituiowner');
    await page.getByPlaceholder('How others see you').fill('Audit UI Owner');
    await page.getByPlaceholder('At least 10 characters').fill('audit-ui-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Audit server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page.getByRole('button', { name: 'Server options for Audit server' }).click();
    const log = page.getByRole('region', { name: 'Moderation log' });
    await expect(log.getByText('Created the server', { exact: true })).toBeVisible();
    await page.evaluate(async () => {
      const serverId = (await (await fetch('/api/bootstrap')).json()).servers[0].id;
      const changed = await fetch(`/api/servers/${serverId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed audit server' }),
      });
      if (!changed.ok) throw new Error('Could not rename fixture server');
    });
    const event = log.locator('article').filter({ hasText: 'Updated the server' });
    await expect(event).toHaveCount(1);
    await event.getByText('Change details', { exact: true }).click();
    await expect(event).toContainText('Audit server → Renamed audit server');
    await expect(event).toContainText('Audit UI Owner');
    await page.reload();
    await page.getByRole('button', { name: 'Server options for Renamed audit server' }).click();
    await expect(
      page.getByRole('region', { name: 'Moderation log' }).getByText('Updated the server', { exact: true }),
    ).toBeVisible();
  } finally {
    await app.close();
    removeTestTempDirectory(directory);
  }
});
