import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, openThread } from './firstScreens';
import { COMPOSER_COMMANDS } from '../client/composerFormatting';

test('composer suggests people and channels and runs local slash commands', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-composer-'));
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
    await page.getByPlaceholder('Your username').fill('composertester');
    await page.getByPlaceholder('How others see you').fill('Composer Tester');
    await page.getByPlaceholder('At least 10 characters').fill('composer-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Composer Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page.getByRole('button', { name: 'Add channel', exact: true }).click();
    await page.getByPlaceholder('announcements').fill('development');
    await page
      .getByRole('dialog', { name: 'Create channel' })
      .getByRole('button', { name: 'Create channel' })
      .click();
    await expect(page.getByRole('dialog', { name: 'Create channel' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'development', exact: true })).toBeVisible();

    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('Hello @comp');
    const mentions = page.getByRole('listbox', { name: 'Mention suggestions' });
    await expect(mentions.getByRole('option', { name: /Composer Tester/ })).toBeVisible();
    await composer.press('ArrowDown');
    await composer.press('Enter');
    await expect(composer).toHaveValue('Hello @composertester ');

    await composer.fill('Check #');
    await expect(mentions.getByRole('option')).toHaveCount(2);
    await composer.press('ArrowDown');
    await composer.press('Enter');
    await expect(composer).toHaveValue('Check #development ');

    const emojiSuggestions = page.getByRole('listbox', { name: 'Emoji suggestions' });
    await composer.fill('Launch :roc');
    await expect(emojiSuggestions.getByRole('option', { name: ':rocket:' })).toBeVisible();
    await composer.press('Tab');
    await expect(composer).toHaveValue('Launch 🚀 ');
    await composer.fill('No :thumb');
    await expect(emojiSuggestions.getByRole('option', { name: ':thumbs_down:' })).toBeVisible();
    await composer.press('ArrowDown');
    await composer.press('Enter');
    await expect(composer).toHaveValue('No 👎 ');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({ hasText: 'No 👎' }),
    ).toHaveCount(0);
    await composer.fill('https://example.test');
    await expect(emojiSuggestions).toHaveCount(0);

    await composer.fill('/ta');
    const commands = page.getByRole('listbox', { name: 'Commands' });
    await expect(commands.getByRole('option', { name: /tableflip/ })).toBeVisible();
    await composer.press('Enter');
    await expect(composer).toHaveValue('/tableflip ');
    await composer.type('Oops');
    await composer.press('Enter');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({ hasText: 'Oops (╯°□°）╯︵ ┻━┻' }),
    ).toBeVisible();

    await composer.fill('/help');
    await composer.press('Enter');
    await expect(composer).toHaveValue('');
    // /help lists every other command in a dialog; the Commands button lists them all.
    const help = page.getByRole('dialog', { name: 'Commands and formatting' });
    await expect(help.getByRole('listitem')).toHaveCount(COMPOSER_COMMANDS.length - 1);
    await help.getByRole('button', { name: 'Got it' }).click();
    await page.getByRole('button', { name: 'Commands' }).click();
    await expect(commands.getByRole('option')).toHaveCount(COMPOSER_COMMANDS.length);
    await composer.press('Escape');

    await composer.fill('/me waves');
    await composer.press('Enter');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({ hasText: 'waves' }).locator('em'),
    ).toHaveText('waves');

    await composer.fill('/shrug perhaps');
    await composer.press('Enter');
    await expect(
      page
        .locator('.message-main .message-row:not(.pending-row)')
        .filter({ hasText: 'perhaps' })
        .locator('code'),
    ).toHaveText('¯\\_(ツ)_/¯');

    await composer.fill('/unflip fixed');
    await composer.press('Enter');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({ hasText: 'fixed' }),
    ).toContainText('┬─┬ ノ( ゜-゜ノ)');

    await composer.fill('/spoiler secret answer');
    await composer.press('Enter');
    const spoiler = page.locator('.message-main .message-spoiler').last();
    // Blurred, and left out for screen readers and the keyboard, until revealed.
    await expect(spoiler.locator('.message-spoiler-content')).toHaveAttribute('aria-hidden', 'true');
    await spoiler.getByRole('button', { name: 'Reveal spoiler' }).focus();
    await page.keyboard.press('Enter');
    await expect(spoiler.locator('.message-spoiler-content')).toHaveText('secret answer');
    await expect(spoiler.locator('.message-spoiler-content')).toBeVisible();

    await composer.fill('/spoiler hidden || exposed tail');
    await composer.press('Enter');
    await expect(page.locator('.toast')).toHaveText(
      'Spoiler text cannot contain ||. Remove it and try again.',
    );
    await expect(composer).toHaveValue('/spoiler hidden || exposed tail');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({ hasText: 'exposed tail' }),
    ).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Up edits the last eligible message and Escape cancels without saving', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-edit-shortcut-'));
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
    await page.getByPlaceholder('Your username').fill('editshortcuts');
    await page.getByPlaceholder('How others see you').fill('Edit Shortcuts');
    await page.getByPlaceholder('At least 10 characters').fill('edit-shortcuts-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Editing Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('Editable text');
    await composer.press('Enter');
    const original = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Editable text' });
    await expect(original).toBeVisible();

    await page.locator('.message-main input[type="file"]').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Attachment without message text'),
    });
    await expect(page.locator('.message-main .staged-files')).toContainText('notes.txt');
    await page.locator('.message-main').getByRole('button', { name: 'Send message' }).click();
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({ hasText: 'notes.txt' }),
    ).toBeVisible();

    await composer.fill('Unsent draft');
    await composer.press('ArrowUp');
    await expect(composer).toHaveValue('Unsent draft');
    await expect(page.locator('.message-main .composer-context')).toHaveCount(0);
    await composer.fill('');

    await composer.evaluate((element) => {
      element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      element.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowUp', isComposing: true }),
      );
      element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    await expect(page.locator('.message-main .composer-context')).toHaveCount(0);

    await composer.press('ArrowUp');
    await expect(page.locator('.message-main .composer-context')).toContainText('Editing your message');
    await expect(composer).toHaveValue('Editable text');
    await composer.fill('Temporary change');
    await composer.press('Escape');
    await expect(page.locator('.message-main .composer-context')).toHaveCount(0);
    await expect(composer).toHaveValue('');
    await expect(original).toBeVisible();

    await composer.press('ArrowUp');
    await composer.fill('Edited first line');
    await composer.press('Shift+Enter');
    await composer.type('edited second line');
    await expect(composer).toHaveValue('Edited first line\nedited second line');
    await composer.press('Enter');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({
        hasText: 'Edited first line',
      }),
    ).toContainText('edited second line');
    await expect(page.locator('.message-main .edited-label')).toHaveAttribute('data-label', '(edited)');

    const edited = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Edited first line' });
    await page.locator('.message-main input[type="file"]').setInputFiles({
      name: 'next-message.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Attachment staged before editing'),
    });
    await expect(page.locator('.message-main .staged-files')).toContainText('next-message.txt');
    await edited.hover();
    await edited.getByRole('button', { name: 'More message actions' }).click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    await expect(page.locator('.message-main .composer-staged-notice')).toHaveText(
      'Attachments stay staged for your next message.',
    );
    await composer.fill('Edited with staged attachment');
    await composer.press('Enter');
    await expect(page.locator('.message-main .staged-files')).toContainText('next-message.txt');
    await page.locator('.message-main').getByRole('button', { name: 'Send message' }).click();
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({ hasText: 'next-message.txt' }),
    ).toBeVisible();

    const editedAgain = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Edited with staged attachment' });
    await openThread(editedAgain);
    const thread = page.getByRole('complementary', { name: 'Thread', exact: true });
    const replyComposer = thread.getByPlaceholder('Reply in thread');
    await replyComposer.fill('Thread reply to edit');
    await replyComposer.press('Enter');
    await expect(
      thread.locator('.message-row:not(.pending-row)').filter({ hasText: 'Thread reply to edit' }),
    ).toBeVisible();
    await replyComposer.press('ArrowUp');
    await expect(replyComposer).toHaveValue('Thread reply to edit');
    await replyComposer.press('Escape');
    await expect(replyComposer).toHaveValue('');
    await expect(thread.getByText('Thread reply to edit')).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('rapid Enter presses send one message', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-submit-once-'));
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
    await page.getByPlaceholder('Your username').fill('submitonce');
    await page.getByPlaceholder('How others see you').fill('Submit Once');
    await page.getByPlaceholder('At least 10 characters').fill('submit-once-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Submit Once Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('Once only marker');
    await composer.evaluate((element) => {
      for (let index = 0; index < 2; index++)
        element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const sent = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Once only marker' });
    await expect(sent).toHaveCount(1);
    await expect(page.locator('.message-main .pending-row')).toHaveCount(0);
    await page.waitForTimeout(250);
    const stored = await page.evaluate(async () => {
      const bootstrap = (await (await fetch('/api/bootstrap')).json()) as {
        servers: { channels: { id: string; name: string }[] }[];
      };
      const channelId = bootstrap.servers[0]?.channels.find((item) => item.name === 'general')?.id;
      if (!channelId) throw new Error('General channel not found');
      // The channel is end-to-end encrypted, so the host can't search it: it holds just this one message.
      const response = await fetch(`/api/messages/channel/${channelId}`);
      if (!response.ok) throw new Error('Could not check saved messages');
      return ((await response.json()) as { messages: { id: string }[] }).messages;
    });
    expect(stored).toHaveLength(1);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('composer locks its draft and controls while a slow edit is saving', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-slow-edit-'));
  let releasePatch = () => {};
  const patchGate = new Promise<void>((resolve) => {
    releasePatch = resolve;
  });
  let patchReached = () => {};
  const interceptedPatch = new Promise<void>((resolve) => {
    patchReached = resolve;
  });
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
    await page.getByPlaceholder('Your username').fill('slowedit');
    await page.getByPlaceholder('How others see you').fill('Slow Edit');
    await page.getByPlaceholder('At least 10 characters').fill('slow-edit-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Slow Edit Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('Original slow edit');
    await composer.press('Enter');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({
        hasText: 'Original slow edit',
      }),
    ).toBeVisible();
    await composer.press('ArrowUp');
    await expect(composer).toHaveValue('Original slow edit');

    await page.route('**/api/messages/*', async (route) => {
      if (route.request().method() === 'PATCH') {
        patchReached();
        await patchGate;
      }
      await route.continue();
    });
    await composer.fill('Saved after delay');
    await composer.press('Enter');
    await interceptedPatch;
    const shell = page.locator('.message-main .composer-shell');
    await expect(shell).toHaveAttribute('aria-busy', 'true');
    await expect(composer).not.toBeEditable();
    await expect(composer).toHaveValue('Saved after delay');
    await expect(shell.getByRole('button', { name: 'Send message' })).toBeDisabled();
    await expect(shell.getByRole('button', { name: 'Add media or a poll' })).toBeDisabled();
    await expect(shell.getByRole('button', { name: 'Commands' })).toBeDisabled();
    await expect(shell.getByRole('status').filter({ hasText: 'Saving…' })).toHaveText('Saving…');

    releasePatch();
    await expect(shell).toHaveAttribute('aria-busy', 'false');
    await expect(composer).toBeEditable();
    await expect(composer).toHaveValue('');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({
        hasText: 'Saved after delay',
      }),
    ).toBeVisible();
  } finally {
    releasePatch();
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
