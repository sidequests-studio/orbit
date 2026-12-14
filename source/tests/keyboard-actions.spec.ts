import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens, openServerDialog } from './firstScreens';

test('keyboard users can open channel menus and message actions without hover', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-keyboard-actions-'));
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
    await page.getByPlaceholder('Your username').fill('keyboardactions');
    await page.getByPlaceholder('How others see you').fill('Keyboard Actions');
    await page.getByPlaceholder('At least 10 characters').fill('keyboard-actions-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Accessible Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const channel = page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'general' });
    await channel.locator('.nav-row').focus();
    await page.keyboard.press('Tab');
    const channelMenu = channel.getByRole('button', { name: 'Manage general' });
    await expect(channelMenu).toBeFocused();
    await expect(channelMenu).toHaveCSS('opacity', '1');
    await channelMenu.press('Enter');
    await page.getByRole('menuitem', { name: 'Pin shortcut' }).press('Enter');
    await expect(
      page.getByRole('button', { name: 'Open pinned #general · Accessible Server' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Add channel' }).first().click();
    const createChannel = page.getByRole('dialog', { name: 'Create channel' });
    await createChannel.getByPlaceholder('announcements').fill('notes');
    await createChannel.getByRole('button', { name: 'Create channel' }).click();
    const generalCategory = page
      .locator('.secondary-sidebar .channel-category')
      .filter({ hasText: 'GENERAL' })
      .first();
    const channelNames = generalCategory.locator('.nav-row .nav-label');
    await expect(channelNames).toHaveText(['general', 'notes']);
    const notes = generalCategory.locator('.nav-row-wrap').filter({ hasText: 'notes' });
    await notes.locator('.nav-row').focus();
    await page.keyboard.press('Tab');
    const notesMenu = notes.getByRole('button', { name: 'Manage notes' });
    await expect(notesMenu).toBeFocused();
    await notesMenu.press('Enter');
    await page.getByRole('menuitem', { name: 'Move up' }).press('Enter');
    await expect(channelNames).toHaveText(['notes', 'general']);
    await page.reload();
    await expect(channelNames).toHaveText(['notes', 'general']);
    await notes.locator('.nav-row').focus();
    await page.keyboard.press('Tab');
    await expect(notesMenu).toBeFocused();
    await notesMenu.press('Enter');
    await page.getByRole('menuitem', { name: 'Move down' }).press('Enter');
    await expect(channelNames).toHaveText(['general', 'notes']);
    await page.reload();
    await expect(channelNames).toHaveText(['general', 'notes']);

    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('Keyboard action target');
    await composer.press('Enter');
    const message = page
      .locator('.message-main .message-row[data-message-id]')
      .filter({ hasText: 'Keyboard action target' });
    await expect(message).toBeVisible();
    // The picture comes first; Tab goes on to the name, then the message's actions.
    await message.getByRole('button', { name: 'View profile for Keyboard Actions' }).first().focus();
    const react = message.getByRole('button', { name: 'React' });
    let reachedAction = false;
    for (let step = 0; step < 8; step++) {
      await page.keyboard.press('Tab');
      if (await react.evaluate((button) => button === document.activeElement)) {
        reachedAction = true;
        break;
      }
    }
    expect(reachedAction).toBe(true);
    await expect(message.locator('.message-actions')).toHaveCSS('opacity', '1');
    await page.keyboard.press('Tab');
    await expect(message.getByRole('button', { name: 'Reply', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const more = message.getByRole('button', { name: 'More message actions' });
    await expect(more).toBeFocused();
    await more.press('Enter');
    await page.getByRole('menuitem', { name: 'Edit' }).press('Enter');
    await expect(page.getByPlaceholder(/^Message #/)).toHaveValue('Keyboard action target');
  } finally {
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
