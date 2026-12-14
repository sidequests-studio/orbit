import { test, expect, request, _electron as electron } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, openRailServer, showChats } from './firstScreens';

test('desktop notifications ignore own and updated messages, active and muted conversations', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-notifications-'));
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
    await page.getByPlaceholder('Your username').fill('noticeowner');
    await page.getByPlaceholder('How others see you').fill('Notice Owner');
    await page.getByPlaceholder('At least 10 characters').fill('notice-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Notice Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await expect(page.getByPlaceholder(/^Message #/)).toBeVisible();

    const origin = new URL(page.url()).origin;
    const registration = await peer.post(`${origin}/api/auth/register`, {
      data: {
        username: 'noticepeer',
        displayName: 'Notice Peer',
        password: 'notice-peer-password-123',
      },
    });
    expect(registration.ok()).toBeTruthy();
    const peerUser = (await registration.json()).user as { id: string };
    // Friends first: on the PC app's own server you message friends and people you share a server with.
    expect(
      (await peer.post(`${origin}/api/friends/requests`, { data: { username: 'noticeowner' } })).ok(),
    ).toBeTruthy();
    expect(
      await page.evaluate(
        async (id) => (await fetch(`/api/friends/${id}/accept`, { method: 'POST' })).ok,
        peerUser.id,
      ),
    ).toBe(true);
    const conversation = await page.evaluate(async (userId) => {
      const response = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: [userId] }),
      });
      return (await response.json()) as { id: string };
    }, peerUser.id);
    await app.evaluate(({ Notification, BrowserWindow }) => {
      const recorder = globalThis as typeof globalThis & { nexusNotifications: string[] };
      recorder.nexusNotifications = [];
      Notification.prototype.show = function () {
        recorder.nexusNotifications.push(this.body);
      };
      BrowserWindow.getAllWindows()[0].hide();
    });
    const notificationCount = () =>
      app.evaluate(
        () => (globalThis as typeof globalThis & { nexusNotifications: string[] }).nexusNotifications.length,
      );
    const sendFromPeer = async (body: string) => {
      const response = await peer.post(`${origin}/api/messages/conversation/${conversation.id}`, {
        data: { body, clientNonce: randomUUID() },
      });
      expect(response.ok()).toBeTruthy();
      return (await response.json()) as { id: string };
    };

    const first = await sendFromPeer('Inactive conversation notification');
    await expect.poll(notificationCount).toBe(1);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].show();
      BrowserWindow.getAllWindows()[0].focus();
    });
    await showChats(page);
    await page.locator('.dm-row').filter({ hasText: 'Notice Peer' }).click();
    await expect(page.getByText('Inactive conversation notification')).toBeVisible();
    await sendFromPeer('Active conversation message');
    await expect(page.getByText('Active conversation message')).toBeVisible();
    expect(await notificationCount()).toBe(1);

    const edit = await peer.patch(`${origin}/api/messages/${first.id}`, {
      data: { body: 'Edited previous message' },
    });
    expect(edit.ok()).toBeTruthy();
    await expect(page.getByText('Edited previous message')).toBeVisible();
    const reaction = await peer.post(`${origin}/api/messages/${first.id}/reactions`, {
      data: { emoji: '👍' },
    });
    expect(reaction.ok()).toBeTruthy();
    await expect(page.getByRole('button', { name: /👍 1/ })).toBeVisible();
    expect(await notificationCount()).toBe(1);

    const directMessage = page.locator('.nav-row-wrap').filter({ hasText: 'Notice Peer' });
    await directMessage.hover();
    const closeMenu = async () => {
      await page.locator('.context-menu:not(.context-menu-group) [role="menuitem"]').last().focus();
      await page.keyboard.press('Escape');
      await expect(page.locator('.context-menu')).toHaveCount(0);
    };
    // 0.72.1: Mute conversation is a switch in the chat menu's Notifications group (it keeps the menu open).
    await directMessage.getByRole('button', { name: 'Options for Notice Peer' }).click();
    await page.getByRole('menuitem', { name: 'Notifications', exact: true }).hover();
    const mute = page
      .locator('.context-menu-group')
      .getByRole('menuitemcheckbox', { name: 'Mute conversation' });
    await mute.click();
    await expect(mute).toHaveAttribute('aria-checked', 'true');
    await closeMenu();
    await directMessage.hover();
    await directMessage.getByRole('button', { name: 'Options for Notice Peer' }).click();
    await page.getByRole('menuitem', { name: 'Notifications', exact: true }).hover();
    await expect(mute).toHaveAttribute('aria-checked', 'true');
    await closeMenu();
    await openRailServer(page, 'Notice Server');
    await expect(page.getByPlaceholder(/^Message #/)).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    await sendFromPeer('Muted conversation message');
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].show();
      BrowserWindow.getAllWindows()[0].focus();
    });
    await showChats(page);
    await expect(page.getByText('Muted conversation message')).toBeVisible();
    expect(await notificationCount()).toBe(1);

    await openRailServer(page, 'Notice Server');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    await page.evaluate(async (id) => {
      await fetch(`/api/messages/conversation/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Own message', clientNonce: crypto.randomUUID() }),
      });
    }, conversation.id);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].show();
      BrowserWindow.getAllWindows()[0].focus();
    });
    await showChats(page);
    await expect(page.getByText('Own message')).toBeVisible();
    expect(await notificationCount()).toBe(1);
  } finally {
    await peer.dispose();
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
