import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  handleFirstScreens,
  openServerDialog,
  openSettingsTopic,
  waitForSettingsSaved,
} from './firstScreens';

test('underline renders as underline and safe links leave the desktop app', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-markdown-'));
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
    await page.getByPlaceholder('Your username').fill('markdowntester');
    await page.getByPlaceholder('How others see you').fill('Markdown Tester');
    await page.getByPlaceholder('At least 10 characters').fill('markdown-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Markdown Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('underlined words');
    await composer.evaluate((element: HTMLTextAreaElement) =>
      element.setSelectionRange(0, element.value.length),
    );
    await page.getByTitle('Underline').click();
    await expect(composer).toHaveValue('++underlined words++');
    await page.getByRole('button', { name: 'Send message' }).click();
    const underlined = page.locator('.message-main .message-row').filter({ hasText: 'underlined words' });
    await expect(underlined.locator('ins')).toHaveText('underlined words');

    await app.evaluate(({ shell }) => {
      const recorder = globalThis as typeof globalThis & { openedNexusLinks?: string[] };
      recorder.openedNexusLinks = [];
      shell.openExternal = async (url: string) => {
        recorder.openedNexusLinks?.push(url);
      };
    });
    await composer.fill(
      '[Example](https://example.com/path) [Local](/internal) [Unsafe](javascript:alert(1))',
    );
    await page.getByRole('button', { name: 'Send message' }).click();
    const links = page.locator('.message-main .message-row').filter({ hasText: 'Example' });
    const external = links.getByRole('link', { name: 'Example' });
    await expect(external).toHaveAttribute('target', '_blank');
    await expect(external).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(links.getByRole('link')).toHaveCount(1);
    await external.click();
    // Orbit asks before a link leaves the app.
    await page
      .getByRole('dialog', { name: 'Leaving Orbit' })
      .getByRole('button', { name: 'Open link' })
      .click();
    await expect
      .poll(() =>
        app.evaluate(() => {
          const recorder = globalThis as typeof globalThis & { openedNexusLinks?: string[] };
          return recorder.openedNexusLinks;
        }),
      )
      .toEqual(['https://example.com/path']);
    await expect(page.getByPlaceholder(/^Message #/)).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('inline spoilers reveal with the keyboard while surrounding Markdown stays visible', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-inline-spoiler-'));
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
    await page.getByPlaceholder('Your username').fill('spoilerkeyboard');
    await page.getByPlaceholder('How others see you').fill('Spoiler Keyboard');
    await page.getByPlaceholder('At least 10 characters').fill('spoiler-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Spoiler Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    await page
      .getByPlaceholder(/^Message #/)
      .fill('Visible **bold** ||hidden [safe](https://example.com)|| after');
    await page.getByRole('button', { name: 'Send message' }).click();
    // The sent row, not the one shown while sending (it's replaced, and with it what was revealed).
    const message = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Visible bold' });
    await expect(message.locator('.markdown-body strong')).toHaveText('bold');
    await expect(message).toContainText('after');
    const reveal = message.locator('.inline-spoiler > button');
    const content = message.locator('.inline-spoiler-content');
    // A hidden spoiler is blurred and left out for screen readers and the keyboard.
    await expect(content).toHaveAttribute('aria-hidden', 'true');
    await reveal.focus();
    await reveal.press('Enter');
    await expect(reveal).toHaveAttribute('aria-expanded', 'true');
    await expect(content).toBeVisible();
    await expect(content.getByRole('link', { name: 'safe' })).toHaveAttribute('href', 'https://example.com/');
    await reveal.press('Space');
    await expect(content).toHaveAttribute('aria-hidden', 'true');
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('invalid ICE settings do not change profile, and ICE credentials stay with one account', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-ice-settings-'));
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
    await page.getByPlaceholder('Your username').fill('firsticeuser');
    await page.getByPlaceholder('How others see you').fill('First ICE User');
    await page.getByPlaceholder('At least 10 characters').fill('first-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    // Settings save by themselves; bad ICE JSON stops the whole save, so the new name isn't kept either.
    await openSettingsTopic(page, 'Voice & video');
    await settings.getByLabel('ICE SERVERS (JSON)').fill('{invalid');
    await openSettingsTopic(page, 'Account');
    await settings.getByLabel('DISPLAY NAME').fill('Should Not Be Saved');
    await expect(page.getByText('ICE servers must be valid JSON.')).toBeVisible();
    await page.reload();
    await expect(page.locator('.user-panel-name strong')).toHaveText('First ICE User');

    await page.getByRole('button', { name: 'Settings' }).click();
    await openSettingsTopic(page, 'Voice & video');
    await settings
      .getByLabel('ICE SERVERS (JSON)')
      .fill('[{"urls":"turn:relay.example.org:3478","username":"first","credential":"secret"}]');
    await waitForSettingsSaved(page);
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await page.getByRole('button', { name: 'Settings' }).click();
    await settings.getByRole('button', { name: 'Log out' }).click();
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('secondiceuser');
    await page.getByPlaceholder('How others see you').fill('Second ICE User');
    await page.getByPlaceholder('At least 10 characters').fill('second-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('button', { name: 'Settings' }).click();
    await openSettingsTopic(page, 'Voice & video');
    await expect(settings.getByLabel('ICE SERVERS (JSON)')).toHaveValue('[]');
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
