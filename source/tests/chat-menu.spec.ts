// 0.72.1 (the chat menu, design D): a direct chat's menu — the person on top with Copy username, the everyday lines,
// then Chat ›, Notifications ›, Voice and calls › (volume and two mute buttons) and Friend and privacy ›, Block last.
// Needs the built UI (`vite build`).
import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';
import { handleFirstScreens } from './firstScreens';

const openMenu = async (page: Page) => {
  const row = page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'Menu Peer' });
  await row.hover();
  await row.getByRole('button', { name: 'Options for Menu Peer' }).click();
  await expect(page.locator('.context-menu-header')).toBeVisible();
};
// Esc on the main menu closes it with any group open beside it.
const closeMenu = async (page: Page) => {
  // (Resizing the window has closed it already.)
  if (await page.locator('.context-menu').count()) {
    await page.locator('.context-menu:not(.context-menu-group) [role="menuitem"]').last().focus();
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('.context-menu')).toHaveCount(0);
};
const item = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });

test('0.72.1: a direct chat menu has the person on top and its rarer lines in groups', async () => {
  const testInfo = test.info();
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-chat-menu-'));
  let nexus: Awaited<ReturnType<typeof createNexusServer>> | undefined;
  let browser: Browser | undefined;
  try {
    nexus = await createNexusServer({ dataDir, port: 0, staticDir: resolve('dist') });
    const address = await nexus.start();
    browser = await chromium.launch({
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--mute-audio'],
    });
    const peer = await browser.newContext({ baseURL: address });
    const peerId = (
      (await (
        await peer.request.post('/api/auth/register', {
          data: {
            username: 'menupeer',
            displayName: 'Menu Peer',
            password: 'test-password-123',
            birthDate: { day: 2, month: 2, year: 1991 },
          },
        })
      ).json()) as { user: { id: string } }
    ).user.id;
    const context = await browser.newContext({ baseURL: address, viewport: { width: 1280, height: 800 } });
    const registered = await context.request.post('/api/auth/register', {
      data: {
        username: 'menuowner',
        displayName: 'Menu Owner',
        password: 'test-password-123',
        birthDate: { day: 2, month: 2, year: 1991 },
      },
    });
    const userId = ((await registered.json()) as { user: { id: string } }).user.id;
    expect((await context.request.post('/api/conversations', { data: { userIds: [peerId] } })).ok()).toBe(
      true,
    );
    await context.addInitScript((id) => localStorage.setItem(`orbit:app-welcome:${id}`, '1'), userId);
    const page = await context.newPage();
    await handleFirstScreens(page);
    await page.goto('/'); // handleFirstScreens saves the recovery key

    await openMenu(page);
    const header = page.locator('.context-menu-header');
    await expect(header).toContainText('Menu Peer');
    await expect(header).toContainText('@menupeer');
    await expect(header.getByRole('menuitem', { name: 'Copy username' })).toBeVisible();
    for (const name of [
      'Mark unread',
      'Pin to top',
      'Profile',
      'Message',
      'Chat',
      'Notifications',
      'Voice and calls',
      'Friend and privacy',
      'Block',
    ])
      await expect(item(page, name)).toBeVisible();
    // The rarer lines wait in their groups.
    await expect(page.getByRole('menuitem', { name: 'Hide conversation' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Mark as read' })).toHaveCount(0);

    // Voice and calls: the volume and the two mute buttons, side by side on one line each.
    await item(page, 'Voice and calls').hover();
    const group = page.locator('.context-menu-group');
    await expect(group).toContainText('In calls');
    await expect(group.getByRole('slider', { name: 'Call volume' })).toBeVisible();
    const muteVoice = group.getByRole('menuitemcheckbox', { name: 'Mute voice' });
    const muteSoundboard = group.getByRole('menuitemcheckbox', { name: 'Mute soundboard' });
    const [voiceBox, soundboardBox] = [await muteVoice.boundingBox(), await muteSoundboard.boundingBox()];
    // Side by side (a wrapped one would sit a whole row lower; the opening animation moves them a little).
    expect(voiceBox && soundboardBox && Math.abs(voiceBox.y - soundboardBox.y)).toBeLessThan(4);
    expect(soundboardBox?.height).toBeLessThan(40);
    await expect(group).toHaveCSS('opacity', '1'); // its opening animation has finished
    await page.screenshot({ path: testInfo.outputPath('chat-menu-voice.png') });
    await muteVoice.click();
    await expect(muteVoice).toHaveAttribute('aria-checked', 'true');
    await expect(group).toBeVisible();

    // Notifications: Mute conversation is a switch that keeps the menu open.
    await item(page, 'Notifications').hover();
    const mute = group.getByRole('menuitemcheckbox', { name: 'Mute conversation' });
    await expect(mute).toHaveAttribute('aria-checked', 'false');
    await mute.click();
    await expect(mute).toHaveAttribute('aria-checked', 'true');
    await expect(group.getByRole('menuitem', { name: 'Notification settings…' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('chat-menu-notifications.png') });

    // Friend and privacy: not friends yet, so Add friend. Its switch sits where Mute conversation sat in
    // Notifications, and stays off (the review's catch: one group's switch showed in another).
    await item(page, 'Friend and privacy').hover();
    await expect(group.getByRole('menuitem', { name: 'Add friend' })).toBeVisible();
    await expect(group.getByRole('menuitemcheckbox', { name: 'Hide my read receipts' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await closeMenu(page);

    // Both choices were kept: open again and look.
    await openMenu(page);
    await item(page, 'Voice and calls').hover();
    await expect(group.getByRole('menuitemcheckbox', { name: 'Mute voice' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await item(page, 'Notifications').hover();
    await expect(group.getByRole('menuitemcheckbox', { name: 'Mute conversation' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    // A narrow window: the group still fits on the screen.
    await closeMenu(page);
    await page.setViewportSize({ width: 420, height: 800 });
    await openMenu(page);
    await item(page, 'Voice and calls').hover();
    const narrow = await group.boundingBox();
    expect(narrow && narrow.x >= 0 && narrow.x + narrow.width <= 420).toBe(true);
    await expect(group).toHaveCSS('opacity', '1'); // its opening animation has finished
    await page.screenshot({ path: testInfo.outputPath('chat-menu-narrow.png') });

    // Chat › Hide conversation still hides it.
    await page.setViewportSize({ width: 1280, height: 800 });
    await closeMenu(page);
    await openMenu(page);
    await item(page, 'Chat').click();
    await expect(group.getByRole('menuitem', { name: 'Wallpaper and colour…' })).toBeVisible();
    await group.getByRole('menuitem', { name: 'Hide conversation' }).click();
    await expect(
      page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'Menu Peer' }),
    ).toHaveCount(0);
  } finally {
    await browser?.close();
    await nexus?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
