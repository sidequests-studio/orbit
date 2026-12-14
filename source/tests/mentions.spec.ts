import { test, expect, request, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens } from './firstScreens';

test('selected user mentions stay linked through offline delivery and reach the recipient', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-mentions-'));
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
  const peer = await request.newContext();
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('mentionsender');
    await page.getByPlaceholder('How others see you').fill('Mention Sender');
    await page.getByPlaceholder('At least 10 characters').fill('mention-sender-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();

    const origin = new URL(page.url()).origin;
    const registered = await peer.post(`${origin}/api/auth/register`, {
      data: {
        username: 'mentionfriend',
        displayName: 'Mention Friend',
        password: 'mention-friend-password-123',
      },
    });
    expect(registered.ok()).toBeTruthy();
    const friendId = ((await registered.json()) as { user: { id: string } }).user.id;
    // Friends first: on the PC app's own server you message friends and people you share a server with.
    expect(
      (await peer.post(`${origin}/api/friends/requests`, { data: { username: 'mentionsender' } })).ok(),
    ).toBeTruthy();
    const conversationId = await page.evaluate(async (id) => {
      const accepted = await fetch(`/api/friends/${id}/accept`, { method: 'POST' });
      if (!accepted.ok) throw new Error(`Could not accept the friend request: ${accepted.status}`);
      const response = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: [id] }),
      });
      if (!response.ok) throw new Error(`Conversation creation failed: ${response.status}`);
      return ((await response.json()) as { id: string }).id;
    }, friendId);
    await page.locator('.dm-row').filter({ hasText: 'Mention Friend' }).click();
    const composer = page.getByPlaceholder('Message conversation');
    await composer.fill('Hi @mentionfr');
    await page.getByRole('listbox', { name: 'Mention suggestions' }).getByRole('option').click();
    await expect(composer).toHaveValue('Hi @mentionfriend ');
    await page.getByRole('button', { name: 'Send message' }).click();

    const first = page.locator('.message-main .message-row').filter({ hasText: 'Hi @mentionfriend' });
    await expect(first.getByRole('button', { name: '@mentionfriend' })).toBeVisible();
    await first.getByRole('button', { name: '@mentionfriend' }).click();
    await expect(page.getByRole('dialog', { name: "Mention Friend's profile" })).toBeVisible();
    await page.keyboard.press('Escape');

    const firstFeed = await peer.get(`${origin}/api/notifications?mentions=1`);
    expect(firstFeed.ok()).toBeTruthy();
    expect(((await firstFeed.json()) as { items: { mentioned: boolean }[] }).items[0]?.mentioned).toBe(true);

    await page.context().setOffline(true);
    await composer.fill('Offline 😀 @mentionfr');
    await page.getByRole('listbox', { name: 'Mention suggestions' }).getByRole('option').click();
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.locator('.pending-row').filter({ hasText: 'Offline 😀 @mentionfriend' })).toBeVisible();
    await page.context().setOffline(false);
    await expect(page.locator('.pending-row').filter({ hasText: 'Offline 😀 @mentionfriend' })).toHaveCount(
      0,
      { timeout: 15_000 },
    );

    // Direct chats are end-to-end encrypted (0.68): the host never reads who a message mentions, only who to alert.
    await expect(
      page
        .locator('.message-main .message-row')
        .filter({ hasText: 'Offline 😀 @mentionfriend' })
        .getByRole('button', { name: '@mentionfriend' }),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const response = await peer.get(`${origin}/api/notifications?mentions=1`);
        if (!response.ok()) return [];
        const value = (await response.json()) as {
          items: { mentioned: boolean; message: { scopeId: string } }[];
        };
        return value.items.filter((item) => item.mentioned).map((item) => item.message.scopeId);
      })
      .toEqual([conversationId, conversationId]);
  } finally {
    await peer.dispose();
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
