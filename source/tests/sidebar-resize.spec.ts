import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens, openServerDialog } from './firstScreens';

test('channel sidebar resizes with keyboard and pointer, persists, and yields room to messages', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-sidebar-resize-'));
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
    await page.getByPlaceholder('Your username').fill('sidebarowner');
    await page.getByPlaceholder('How others see you').fill('Sidebar Owner');
    await page.getByPlaceholder('At least 10 characters').fill('sidebar-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    // Room for every column, so the sidebar shows its own width (a small screen squeezes it a little).
    await page.setViewportSize({ width: 1600, height: 900 });

    const separator = page.getByRole('separator', { name: 'Resize channel sidebar' });
    await expect(separator).toHaveAttribute('aria-valuenow', '258');
    await separator.focus();
    await page.keyboard.press('ArrowRight');
    await expect(separator).toHaveAttribute('aria-valuenow', '268');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(separator).toHaveAttribute('aria-valuenow', '298');
    await page.keyboard.press('Home');
    await expect(separator).toHaveAttribute('aria-valuenow', '190');
    await page.keyboard.press('End');
    await expect(separator).toHaveAttribute('aria-valuenow', '390');

    const grip = await separator.boundingBox();
    expect(grip).not.toBeNull();
    const sidebar = await page.locator('.secondary-sidebar').boundingBox();
    expect(sidebar).not.toBeNull();
    expect(grip!.x).toBeGreaterThanOrEqual(sidebar!.x + sidebar!.width - 10);
    await page.mouse.move(grip!.x + grip!.width / 2, grip!.y + grip!.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip!.x + grip!.width / 2 - 60, grip!.y + grip!.height / 2, {
      steps: 4,
    });
    await page.mouse.up();
    await expect(separator).toHaveAttribute('aria-valuenow', '330');
    await page.reload();
    await expect(separator).toHaveAttribute('aria-valuenow', '330');

    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    await expect(separator).toHaveCount(0);
    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    await expect(separator).toHaveAttribute('aria-valuenow', '330');

    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Sidebar Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page.locator('.secondary-sidebar .nav-row').filter({ hasText: 'general' }).click();
    await page.setViewportSize({ width: 900, height: 700 });
    await expect(page.locator('.details-sidebar')).toBeVisible();
    await expect
      .poll(() =>
        page.locator('.workspace-main').evaluate((element) => element.getBoundingClientRect().width),
      )
      .toBeGreaterThanOrEqual(320);
    await expect
      .poll(async () => {
        const shown = Number(await separator.getAttribute('aria-valuenow'));
        const actual = await page
          .locator('.secondary-sidebar')
          .evaluate((element) => Math.round(element.getBoundingClientRect().width));
        return Math.abs(shown - actual);
      })
      .toBe(0);

    await page.setViewportSize({ width: 1200, height: 700 });
    await expect(separator).toHaveAttribute('aria-valuenow', '330');
    await page.setViewportSize({ width: 800, height: 700 });
    await expect(page.locator('.details-sidebar')).toHaveCount(0);
    const detailsToggle = page.locator('.conversation-header button[title="Toggle details"]');
    await expect(detailsToggle).toHaveAttribute('aria-expanded', 'false');
    await detailsToggle.click();
    const detailsDrawer = page.getByRole('dialog', { name: 'Conversation details' });
    await expect(detailsDrawer).toBeVisible();
    await expect(detailsToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(detailsDrawer.getByRole('tab', { name: 'Members' })).toBeVisible();
    await expect(detailsDrawer.getByRole('tab', { name: 'Activity' })).toBeVisible();
    await expect(detailsDrawer.getByRole('button', { name: 'Close details' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(detailsDrawer).toHaveCount(0);
    await expect(detailsToggle).toBeFocused();
    await detailsToggle.click();
    await detailsDrawer.getByRole('button', { name: 'Close details' }).click();
    await expect(detailsDrawer).toHaveCount(0);
    await expect(detailsToggle).toBeFocused();
    await separator.focus();
    await page.keyboard.press('End');
    await expect(separator).toHaveAttribute('aria-valuenow', '390');
    await expect
      .poll(() =>
        page.locator('.workspace-main').evaluate((element) => element.getBoundingClientRect().width),
      )
      .toBeGreaterThanOrEqual(320);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page
      .getByRole('dialog', { name: 'Settings', exact: true })
      .getByRole('button', { name: 'Log out' })
      .click();
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('sidebarguest');
    await page.getByPlaceholder('How others see you').fill('Sidebar Guest');
    await page.getByPlaceholder('At least 10 characters').fill('sidebar-guest-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(separator).toHaveAttribute('aria-valuenow', '258');

    await page.getByRole('button', { name: 'Settings' }).click();
    await page
      .getByRole('dialog', { name: 'Settings', exact: true })
      .getByRole('button', { name: 'Log out' })
      .click();
    await page.getByPlaceholder('Your username').fill('sidebarowner');
    await page.getByPlaceholder('At least 10 characters').fill('sidebar-password-123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(separator).toHaveAttribute('aria-valuenow', '390');
  } finally {
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
