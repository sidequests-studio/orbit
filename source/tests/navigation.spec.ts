import { test, expect, _electron as electron, request } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, openRailServer, showChats } from './firstScreens';

test('server order and pinned channel and DM shortcuts persist for one account', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-navigation-'));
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
    await page.getByPlaceholder('Your username').fill('navigationowner');
    await page.getByPlaceholder('How others see you').fill('Navigation Owner');
    await page.getByPlaceholder('At least 10 characters').fill('navigation-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    for (const name of ['First Server', 'Second Server']) {
      await openServerDialog(page);
      await page.getByPlaceholder('My community').fill(name);
      await page.getByRole('button', { name: 'Create server' }).click();
      await expect(page.getByTitle(name, { exact: true })).toBeVisible();
    }

    const railServers = page.locator('.rail-servers .rail-server-item');
    await expect(railServers.nth(0).locator('.rail-icon')).toHaveAttribute('title', 'First Server');
    const orderSecond = page.getByRole('button', { name: 'Options for Second Server', exact: true });
    await orderSecond.focus();
    await page.keyboard.press('Enter');
    // The servers sit in a row along the top bar.
    await page.getByRole('menuitem', { name: 'Move left' }).press('Enter');
    await expect(railServers.nth(0).locator('.rail-icon')).toHaveAttribute('title', 'Second Server');

    const general = page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'general' });
    await general.hover();
    await page.getByRole('button', { name: 'Manage general', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Pin shortcut' }).click();
    const pinnedChannel = page.getByRole('button', { name: 'Open pinned #general · Second Server' });
    await expect(pinnedChannel).toBeVisible();
    await openRailServer(page, 'First Server');
    await pinnedChannel.click();
    await expect(page.locator('.rail-servers .rail-icon[title="Second Server"]')).toHaveClass(/active/);

    // 0.50: press and hold a server, then drag it (moving before the hold ends is a click or a scroll).
    const from = (await railServers.nth(1).boundingBox())!;
    const to = (await railServers.nth(0).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(400);
    // Near its left edge (the servers sit in a bar): dropping on the middle of a server makes a folder (0.53).
    await page.mouse.move(to.x + to.width * 0.1, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect(railServers.nth(0).locator('.rail-icon')).toHaveAttribute('title', 'First Server');

    const peer = await request.newContext({ baseURL: new URL(page.url()).origin });
    try {
      const registered = await peer.post('/api/auth/register', {
        data: { username: 'navigationpeer', displayName: 'Navigation Peer', password: 'peer-password-123' },
      });
      expect(registered.ok()).toBeTruthy();
      const peerId = ((await registered.json()) as { user: { id: string } }).user.id;
      // Friends first: on the PC app's own server you message friends and people you share a server with.
      expect((await peer.post('/api/friends/requests', { data: { username: 'navigationowner' } })).ok()).toBe(
        true,
      );
      expect(
        await page.evaluate(
          async (id) => (await fetch(`/api/friends/${id}/accept`, { method: 'POST' })).ok,
          peerId,
        ),
      ).toBe(true);
      await page.evaluate(async (id) => {
        const response = await fetch('/api/conversations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userIds: [id] }),
        });
        if (!response.ok) throw new Error('Could not create test conversation');
      }, peerId);
    } finally {
      await peer.dispose();
    }
    await page.reload();
    await expect(railServers.nth(0).locator('.rail-icon')).toHaveAttribute('title', 'First Server');
    await expect(pinnedChannel).toBeVisible();
    await showChats(page);
    const dm = page.locator('.nav-row-wrap').filter({ hasText: 'Navigation Peer' });
    await dm.hover();
    await dm.getByRole('button', { name: 'Options for Navigation Peer' }).click();
    await page.getByRole('menuitem', { name: 'Pin to top' }).click();
    // A pinned chat sits in the top bar's Chats list (0.72).
    const pinnedDm = page.getByRole('list', { name: 'Chats' }).getByTitle('Navigation Peer', { exact: true });
    await expect(pinnedDm).toBeVisible();
    const resizeDetails = page.getByRole('separator', { name: 'Resize details' });
    await resizeDetails.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(resizeDetails).toHaveAttribute('aria-valuenow', '246');
    await page.reload();
    await expect(page.getByRole('separator', { name: 'Resize details' })).toHaveAttribute(
      'aria-valuenow',
      '246',
    );
    await expect(pinnedDm).toBeVisible();

    await page.getByRole('button', { name: 'Settings' }).click();
    await page
      .getByRole('dialog', { name: 'Settings', exact: true })
      .getByRole('button', { name: 'Log out' })
      .click();
    await page.getByPlaceholder('Your username').fill('navigationpeer');
    await page.getByPlaceholder('At least 10 characters').fill('peer-password-123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('.rail-shortcuts')).toHaveCount(0);

    await page.getByRole('button', { name: 'Settings' }).click();
    await page
      .getByRole('dialog', { name: 'Settings', exact: true })
      .getByRole('button', { name: 'Log out' })
      .click();
    await page.getByPlaceholder('Your username').fill('navigationowner');
    await page.getByPlaceholder('At least 10 characters').fill('navigation-password-123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    // Signing in opens the chats (0.80): pinned chats show there, pinned channels with the servers.
    const showServers = async () => {
      const toggle = page.getByRole('button', { name: 'Show servers' });
      await expect(toggle.or(pinnedChannel).first()).toBeVisible();
      if (await toggle.isVisible()) await toggle.click();
    };
    await expect(pinnedDm).toBeVisible();
    await showServers();
    await expect(pinnedChannel).toBeVisible();

    await showChats(page);
    await dm.hover();
    await dm.getByRole('button', { name: 'Options for Navigation Peer' }).click();
    await page.getByRole('menuitem', { name: 'Unpin from top' }).click();
    await expect(pinnedDm).toHaveCount(0);
    await page.reload();
    await expect(pinnedDm).toHaveCount(0);
    await showServers();
    await expect(pinnedChannel).toBeVisible();

    const deletionStatus = await page.evaluate(async () => {
      const bootstrapResponse = await fetch('/api/bootstrap');
      if (!bootstrapResponse.ok) throw new Error('Could not load available channels');
      const bootstrap = (await bootstrapResponse.json()) as {
        servers: { name: string; channels: { id: string; name: string }[] }[];
      };
      const channel = bootstrap.servers
        .find((server) => server.name === 'Second Server')
        ?.channels.find((entry) => entry.name === 'general');
      if (!channel) throw new Error('Pinned channel is missing');
      const response = await fetch(`/api/channels/${channel.id}`, { method: 'DELETE' });
      return response.status;
    });
    expect(deletionStatus).toBe(200);
    await page.reload();
    await expect(pinnedChannel).toHaveCount(0);
    await expect(page.locator('.rail-shortcuts')).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
