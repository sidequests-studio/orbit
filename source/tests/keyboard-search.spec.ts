import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog } from './firstScreens';

test('Ctrl+K navigates and Ctrl+F searches with keyboard-only result selection', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-keyboard-search-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_SPAM_COOLDOWN: 'off',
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
    await page.getByPlaceholder('Your username').fill('keyboardfinder');
    await page.getByPlaceholder('How others see you').fill('Keyboard Finder');
    await page.getByPlaceholder('At least 10 characters').fill('keyboard-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();

    await expect(page.getByRole('button', { name: 'Search messages' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+f');
    const dialog = page.getByRole('dialog', { name: 'Find your way' });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('textbox', {
        name: /^(Search chats and people|Search servers and channels|Jump to a chat, channel, server or person)$/,
      }),
    ).toBeFocused();
    await page.keyboard.press('Escape');

    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Finder Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page.getByRole('button', { name: 'Add channel', exact: true }).click();
    await page.getByPlaceholder('announcements').fill('plans');
    await page
      .getByRole('dialog', { name: 'Create channel' })
      .getByRole('button', { name: 'Create channel' })
      .click();
    await expect(page.getByRole('dialog', { name: 'Create channel' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'plans', exact: true })).toBeVisible();
    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('A searchable needle');
    await composer.press('Enter');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({ hasText: 'needle' }),
    ).toBeVisible();

    await composer.press('ControlOrMeta+k');
    const navigation = dialog.getByRole('textbox', {
      name: /^(Search chats and people|Search servers and channels|Jump to a chat, channel, server or person)$/,
    });
    await expect(navigation).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(composer).toBeFocused();
    await composer.press('ControlOrMeta+k');
    await expect(navigation).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'Quick navigation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await navigation.fill('Finder Server');
    const navigationResults = dialog.getByRole('region', { name: 'Navigation results' }).getByRole('button');
    // The server itself and its two channels (recent places first).
    await expect(navigationResults).toHaveCount(3);
    const plansAt = (await navigationResults.allInnerTexts()).findIndex((text) => text.includes('# plans'));
    expect(plansAt).toBeGreaterThanOrEqual(0);
    await navigation.press('ArrowDown');
    await expect(navigationResults.first()).toBeFocused();
    for (let step = 0; step < plansAt; step++) await page.keyboard.press('ArrowDown');
    await expect(navigationResults.nth(plansAt)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'plans', exact: true })).toBeVisible();

    await page.keyboard.press('ControlOrMeta+k');
    await navigation.fill('general');
    await navigation.press('Enter');
    await expect(page.getByRole('heading', { name: 'general', exact: true })).toBeVisible();

    await page.keyboard.press('ControlOrMeta+f');
    const messageSearch = dialog.getByRole('textbox', { name: 'Search this conversation' });
    await expect(messageSearch).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'Search messages' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await messageSearch.fill('needle');
    const messageResult = dialog.getByRole('region', { name: 'Message search results' }).getByRole('button');
    await expect(messageResult).toHaveCount(1);
    await messageSearch.press('ArrowDown');
    await expect(messageResult).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog.locator('.search-message-detail')).toContainText('A searchable needle');

    await page.keyboard.press('ControlOrMeta+k');
    await expect(dialog.locator('.search-message-detail')).toHaveCount(0);
    await expect(navigation).toBeFocused();
    await page.keyboard.press('ControlOrMeta+f');
    await expect(messageSearch).toBeFocused();
    await expect(messageSearch).toHaveValue('');

    const filters = dialog.getByRole('group', { name: 'Message search filters' });
    const author = filters.getByLabel('Author');
    const fromDate = filters.getByLabel('From date');
    const toDate = filters.getByLabel('To date');
    await author.selectOption({ label: 'Keyboard Finder (@keyboardfinder)' });
    await expect(messageResult).toHaveCount(1);
    await author.selectOption('');

    const today = await page.evaluate(() => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    });
    await fromDate.fill(today);
    await toDate.fill(today);
    await expect(messageResult).toHaveCount(1);
    await fromDate.fill('2100-01-01');
    await expect(dialog.getByText('From date must be on or before To date.')).toBeVisible();
    await toDate.fill('');
    await expect(dialog.getByText('No matching messages.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('message search loads more results and recovers when a cursor becomes stale', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-paged-search-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_SPAM_COOLDOWN: 'off',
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
    await page.getByPlaceholder('Your username').fill('pagedfinder');
    await page.getByPlaceholder('How others see you').fill('Paged Finder');
    await page.getByPlaceholder('At least 10 characters').fill('paged-finder-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Paged Search Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const channelId = await page.evaluate(async () => {
      const bootstrap = (await (await fetch('/api/bootstrap')).json()) as {
        servers: { channels: { id: string; name: string }[] }[];
      };
      const id = bootstrap.servers[0]?.channels.find((channel) => channel.name === 'general')?.id;
      if (!id) throw new Error('General channel not found');
      for (let index = 0; index < 23; index++) {
        const response = await fetch(`/api/messages/channel/${id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            body: `Paged needle ${String(index).padStart(2, '0')}`,
            clientNonce: crypto.randomUUID(),
          }),
        });
        if (!response.ok) throw new Error(`Could not create search result ${index}`);
      }
      return id;
    });

    await page.keyboard.press('ControlOrMeta+f');
    const dialog = page.getByRole('dialog', { name: 'Find your way' });
    const input = dialog.getByRole('textbox', { name: 'Search this conversation' });
    const region = dialog.getByRole('region', { name: 'Message search results' });
    const hits = region.locator('button[data-search-result]');
    const loadMore = region.getByRole('button', { name: 'Load more messages' });
    await input.fill('paged needle');
    await expect(hits).toHaveCount(20);
    await expect(loadMore).toBeVisible();

    await input.press('ArrowDown');
    await expect(hits.first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(hits.nth(19)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(loadMore).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(hits).toHaveCount(23);
    await expect(hits.nth(20)).toBeFocused();
    await expect(loadMore).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(dialog.locator('.search-message-detail')).toContainText('Paged needle');
    await dialog.getByRole('button', { name: 'Back to results' }).click();

    await input.fill('needle');
    await expect(hits).toHaveCount(20);
    await expect(loadMore).toBeVisible();
    const staleId = await page.evaluate(async (id) => {
      const pageResponse = await fetch(`/api/messages/channel/${id}/search?q=needle&pageSize=20`);
      if (!pageResponse.ok) throw new Error('Could not inspect first search page');
      const firstPage = (await pageResponse.json()) as { items: { id: string }[] };
      const lastId = firstPage.items.at(-1)?.id;
      if (!lastId) throw new Error('First search page has no cursor');
      const deleted = await fetch(`/api/messages/${lastId}`, { method: 'DELETE' });
      if (!deleted.ok) throw new Error('Could not make the search cursor stale');
      return lastId;
    }, channelId);
    // 0.80: server channels can be encrypted, so this app searches them itself, and the live update for the deletion
    // usually lands before "Load more" (the list just loses that message). When "Load more" wins, the stale cursor shows
    // "Search results changed" and starts again from the first page. Either way: every other match, once.
    await expect(async () => {
      if (await loadMore.isVisible()) await loadMore.click();
      await expect(hits).toHaveCount(22, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
    await expect(loadMore).toHaveCount(0);
    await expect(region.locator(`button[data-message-id="${staleId}"]`)).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
