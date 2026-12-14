import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens, openServerDialog } from './firstScreens';

test('admins can move channels across categories and rename or reorder categories', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-category-'));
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
    await page.getByPlaceholder('Your username').fill('categoryowner');
    await page.getByPlaceholder('How others see you').fill('Category Owner');
    await page.getByPlaceholder('At least 10 characters').fill('category-owner-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Organized Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const sidebar = page.locator('.secondary-sidebar');
    const generalCategory = sidebar.locator('.channel-category').filter({
      has: page.getByRole('button', { name: 'Collapse GENERAL category' }),
    });
    await expect(generalCategory).toBeVisible();
    await generalCategory.getByRole('button', { name: 'Add channel to GENERAL' }).click();
    const create = page.getByRole('dialog', { name: 'Create channel' });
    await expect(create.getByLabel('CATEGORY')).toHaveValue('GENERAL');
    await create.getByPlaceholder('announcements').fill('news');
    await create.getByLabel('CATEGORY').fill('UPDATES');
    await create.getByRole('button', { name: 'Create channel' }).click();
    await expect(create).toBeHidden();

    const updatesCategory = sidebar.locator('.channel-category').filter({
      has: page.getByRole('button', { name: 'Collapse UPDATES category' }),
    });
    await expect(updatesCategory).toBeVisible();
    await updatesCategory.getByRole('button', { name: 'Add channel to UPDATES' }).click();
    await expect(create.getByLabel('CATEGORY')).toHaveValue('UPDATES');
    await create.getByPlaceholder('announcements').fill('alerts');
    await create.getByRole('button', { name: 'Create channel' }).click();
    await expect(create).toBeHidden();

    const news = sidebar.locator('.nav-row-wrap').filter({ hasText: 'news' });
    await news.hover();
    await news.getByRole('button', { name: 'Manage news' }).click();
    await page.getByRole('menuitem', { name: 'Move to GENERAL' }).click();
    await expect(generalCategory.locator('.nav-label')).toHaveText(['general', 'news']);
    await expect(updatesCategory.locator('.nav-label')).toHaveText(['alerts']);

    await updatesCategory.getByRole('button', { name: 'Manage UPDATES category' }).click();
    await page.getByRole('menuitem', { name: 'Category permissions' }).click();
    const categoryAccess = page.getByRole('dialog', { name: 'Category permissions · UPDATES' });
    await categoryAccess.getByLabel('VIEW CHANNEL').selectOption('deny');
    await expect(categoryAccess.getByLabel('VIEW CHANNEL')).toHaveValue('deny');
    await expect(categoryAccess.getByLabel('JOIN VOICE')).toBeVisible();
    await categoryAccess.getByRole('button', { name: 'Close' }).click();
    await updatesCategory.getByRole('button', { name: 'Manage UPDATES category' }).click();
    await page.getByRole('menuitem', { name: 'Rename category' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename category' });
    await rename.getByLabel('CATEGORY NAME').fill('NOTICES');
    await rename.getByRole('button', { name: 'Save category' }).click();
    await expect(rename).toBeHidden();
    const noticesCategory = sidebar.locator('.channel-category').filter({
      has: page.getByRole('button', { name: 'Collapse NOTICES category' }),
    });
    await expect(noticesCategory).toBeVisible();

    await noticesCategory.getByRole('button', { name: 'Manage NOTICES category' }).click();
    await page.getByRole('menuitem', { name: 'Move category up' }).click();
    await expect(sidebar.locator('.channel-category .category-toggle')).toHaveText(['NOTICES', 'GENERAL']);
    await news.dragTo(noticesCategory.locator('.nav-row-wrap').filter({ hasText: 'alerts' }));
    await expect(noticesCategory.locator('.nav-label')).toHaveText(['news', 'alerts']);
    await noticesCategory.getByRole('button', { name: 'Manage NOTICES category' }).click();
    await page.getByRole('menuitem', { name: 'Category permissions' }).click();
    await expect(
      page.getByRole('dialog', { name: 'Category permissions · NOTICES' }).getByLabel('VIEW CHANNEL'),
    ).toHaveValue('deny');
    await page
      .getByRole('dialog', { name: 'Category permissions · NOTICES' })
      .getByRole('button', { name: 'Close' })
      .click();

    await news.hover();
    await news.getByRole('button', { name: 'Manage news', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Channel settings', exact: true }).click();
    const channelSettings = page.getByRole('dialog', { name: 'Channel settings · news' });
    await channelSettings
      .getByLabel('TOPIC', { exact: true })
      .fill('Project announcements and release notes');
    await channelSettings.getByRole('button', { name: 'Save channel settings' }).click();
    await expect(channelSettings).toBeHidden();
    await news.getByRole('button', { name: 'news', exact: true }).click();
    await expect(page.locator('.header-topic')).toHaveText('Project announcements and release notes');
    await page.reload();
    await expect(sidebar.locator('.channel-category .category-toggle')).toHaveText(['NOTICES', 'GENERAL']);
    await expect(noticesCategory.locator('.nav-label')).toHaveText(['news', 'alerts']);
  } finally {
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
