import { test, expect, _electron as electron, request } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens } from './firstScreens';

test('hidden direct and group conversations can be restored after a reload', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-hidden-conversations-'));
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
    await page.getByPlaceholder('Your username').fill('hiddenowner');
    await page.getByPlaceholder('How others see you').fill('Hidden Owner');
    await page.getByPlaceholder('At least 10 characters').fill('hidden-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();

    const baseURL = new URL(page.url()).origin;
    async function createPeer(username: string, displayName: string) {
      const context = await request.newContext({ baseURL });
      try {
        const response = await context.post('/api/auth/register', {
          data: { username, displayName, password: 'peer-password-123' },
        });
        expect(response.ok()).toBeTruthy();
        // Friends first: on the PC app's own server you message friends and people you share a server with.
        expect(
          (await context.post('/api/friends/requests', { data: { username: 'hiddenowner' } })).ok(),
        ).toBeTruthy();
        return ((await response.json()) as { user: { id: string } }).user.id;
      } finally {
        await context.dispose();
      }
    }
    const firstId = await createPeer('hiddenpeerone', 'Hidden Peer One');
    const secondId = await createPeer('hiddenpeertwo', 'Hidden Peer Two');
    await page.evaluate(
      async ([first, second]) => {
        for (const id of [first, second]) {
          const accepted = await fetch(`/api/friends/${id}/accept`, { method: 'POST' });
          if (!accepted.ok) throw new Error(`Could not accept a friend request: ${accepted.status}`);
        }
        for (const userIds of [[first], [first, second]]) {
          const response = await fetch('/api/conversations', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userIds, name: userIds.length > 1 ? 'Weekend room' : undefined }),
          });
          if (!response.ok)
            throw new Error(
              `Could not create test conversation: ${response.status} ${await response.text()}`,
            );
          if (userIds.length > 1) {
            const { id } = (await response.json()) as { id: string };
            const message = await fetch(`/api/messages/conversation/${id}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ body: 'Persistent group history', clientNonce: crypto.randomUUID() }),
            });
            if (!message.ok) throw new Error('Could not create test group message');
          }
        }
      },
      [firstId, secondId] as const,
    );
    await page.reload();

    await expect(
      page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'Hidden Peer One' }),
    ).toBeVisible();

    async function hide(label: string) {
      const row = page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: label });
      await expect(row).toBeVisible();
      await row.hover();
      await row.getByRole('button', { name: `Options for ${label}` }).click();
      // 0.72.1: Hide conversation sits in the menu's Chat group.
      await page.getByRole('menuitem', { name: 'Chat', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Hide conversation' }).click();
      await expect(row).toHaveCount(0);
    }
    await hide('Weekend room');
    await hide('Hidden Peer One');
    const hidden = page.locator('.hidden-conversations');
    await expect(hidden.locator('summary')).toHaveText('Hidden conversations (2)');
    await page.reload();
    await expect(hidden.locator('summary')).toHaveText('Hidden conversations (2)');
    await hidden.locator('summary').click();
    await hidden.getByRole('button', { name: 'Restore Hidden Peer One' }).click();
    await expect(
      page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'Hidden Peer One' }),
    ).toBeVisible();
    await expect(hidden.locator('summary')).toHaveText('Hidden conversations (1)');
    await hidden.getByRole('button', { name: 'Restore Weekend room' }).click();
    await expect(
      page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'Weekend room' }),
    ).toBeVisible();
    await expect(page.getByText('Persistent group history')).toBeVisible();
    await expect(hidden).toHaveCount(0);

    await page.reload();
    await expect(
      page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'Weekend room' }),
    ).toBeVisible();
    await expect(
      page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'Hidden Peer One' }),
    ).toBeVisible();
    await expect(hidden).toHaveCount(0);
  } finally {
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
