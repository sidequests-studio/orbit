import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, openServerDialog, openThread } from './firstScreens';

test('full emoji search inserts text, reactions toggle, and code formatting removes mention identities', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-emoji-ui-'));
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
    await page.getByPlaceholder('Your username').fill('emoji_tester');
    await page.getByPlaceholder('How others see you').fill('Emoji Tester');
    await page.getByPlaceholder('At least 10 characters').fill('emoji-testing-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Emoji Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('Animal ');
    await page.getByRole('button', { name: 'Emoji', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Emoji picker' });
    await picker.getByRole('searchbox', { name: 'Search emoji' }).fill('elephant');
    await picker.getByRole('button', { name: 'Insert elephant emoji', exact: true }).click();
    await expect(composer).toHaveValue('Animal 🐘');
    await composer.press('Enter');
    const message = page
      .locator('.message-main .message-row[data-message-id]')
      .filter({ hasText: 'Animal 🐘' });
    await expect(message).toBeVisible();
    await message.hover();
    await message.getByRole('button', { name: 'React', exact: true }).click();
    const reactions = page.getByRole('dialog', { name: 'Choose a reaction' });
    await reactions.getByRole('searchbox', { name: 'Search emoji' }).fill('flag jordan');
    await reactions.getByRole('button', { name: 'React with flag: Jordan emoji', exact: true }).click();
    await expect(reactions).toBeHidden();
    await expect(message.locator('.reactions button')).toContainText('🇯🇴');
    await message.hover();
    await message.getByRole('button', { name: 'React', exact: true }).click();
    await reactions.getByRole('searchbox', { name: 'Search emoji' }).fill('flag jordan');
    await expect(
      reactions.getByRole('button', { name: 'React with flag: Jordan emoji', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await reactions.getByRole('button', { name: 'React with flag: Jordan emoji', exact: true }).click();
    await expect(message.locator('.reactions button')).toHaveCount(0);
    await composer.fill('@emoji');
    await page
      .getByRole('listbox', { name: 'Mention suggestions' })
      .getByRole('option', { name: /Emoji Tester/ })
      .click();
    await composer.press('ControlOrMeta+A');
    await page.getByRole('button', { name: 'Inline code', exact: true }).click();
    await composer.press('Enter');
    const codeMessage = page
      .locator('.message-main .message-row[data-message-id]')
      .filter({ has: page.locator('code', { hasText: '@emoji_tester' }) });
    await expect(codeMessage).toBeVisible();
    await expect(codeMessage.locator('.message-mention')).toHaveCount(0);
    await composer.fill('/code const color = "blue";');
    await composer.press('Enter');
    await expect(page.locator('.message-main pre code').filter({ hasText: 'const color' })).toBeVisible();
    await openThread(message);
    const thread = page.getByRole('complementary', { name: 'Thread', exact: true });
    await thread.getByPlaceholder('Reply in thread').fill('Thread reaction target');
    await thread.getByPlaceholder('Reply in thread').press('Enter');
    const reply = thread
      .locator('.message-row[data-message-id]')
      .filter({ hasText: 'Thread reaction target' });
    await reply.hover();
    await reply.getByRole('button', { name: 'React', exact: true }).click();
    await reactions.getByRole('searchbox', { name: 'Search emoji' }).fill('elephant');
    await reactions.getByRole('button', { name: 'React with elephant emoji', exact: true }).click();
    await expect(reply.locator('.reactions button')).toContainText('🐘');
  } finally {
    await app.close();
    removeTestTempDirectory(dataDir);
  }
});
