import { test, expect, request, _electron as electron } from '@playwright/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { removeTestTempDirectory } from './safeCleanup';
import {
  handleFirstScreens,
  openServerDialog,
  openSettingsTopic,
  waitForSettingsSaved,
} from './firstScreens';

test('closing hides the window, preserves unread messages, sends native notifications and flushes the offline queue', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-background-'));
  const packaged = process.env.NEXUS_TEST_PACKAGED_BACKGROUND === '1';
  const app = await electron.launch({
    ...(packaged ? { executablePath: resolve('release/win-unpacked/Orbit.exe'), args: [] } : { args: ['.'] }),
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: join(directory, 'host'),
      NEXUS_PROFILE_DIR: join(directory, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  const peer = await request.newContext();
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('trayowner');
    await page.getByPlaceholder('How others see you').fill('Tray Owner');
    await page.getByPlaceholder('At least 10 characters').fill('background-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Background server');
    await page.getByRole('button', { name: 'Create server' }).click();
    const origin = new URL(page.url()).origin;
    const bootstrap = await page.evaluate(async () => (await fetch('/api/bootstrap')).json());
    const serverId = bootstrap.servers[0].id as string;
    const channelId = bootstrap.servers[0].channels[0].id as string;
    const ownerId = bootstrap.me.id as string;
    // 0.80: server channels are end-to-end encrypted once someone sends there from an app, and this peer is only an
    // API client (it can't seal): it writes in a second channel nobody has written in yet.
    const quiet = await page.evaluate(
      async (id) =>
        (
          await (
            await fetch(`/api/servers/${id}/channels`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'quiet', type: 'text' }),
            })
          ).json()
        ).id as string,
      serverId,
    );
    const unreadInQuiet = () =>
      page.evaluate(
        async (id) =>
          (await (await fetch('/api/bootstrap')).json()).servers[0].channels.find(
            (channel: { id: string }) => channel.id === id,
          ).unread as number,
        quiet,
      );
    expect(
      (
        await peer.post(`${origin}/api/auth/register`, {
          data: { username: 'traypeer', displayName: 'Tray Peer', password: 'background-password' },
        })
      ).ok(),
    ).toBe(true);
    const invite = await page.evaluate(
      async (id) =>
        (await (await fetch(`/api/servers/${id}/invites`, { method: 'POST' })).json()).code as string,
      serverId,
    );
    expect((await peer.post(`${origin}/api/invites/${invite}/join`, { data: {} })).ok()).toBe(true);
    await app.evaluate(({ Notification }) => {
      const state = globalThis as typeof globalThis & { nexusNoticeCount: number };
      state.nexusNoticeCount = 0;
      Notification.prototype.show = function () {
        state.nexusNoticeCount++;
      };
    });
    await page.route('**/api/messages/channel/*', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    );
    await page.getByPlaceholder(/^Message #/).fill('Queued before closing');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText('Queued for delivery')).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()))
      .toBe(false);
    expect(page.isClosed()).toBe(false);
    await page.unroute('**/api/messages/channel/*');
    await expect
      .poll(
        async () => {
          const result = await peer.get(`${origin}/api/messages/channel/${channelId}`);
          // Sealed: the host (and this peer) see only that the owner's message arrived.
          return (await result.json()).messages.filter(
            (item: { author: { id: string } }) => item.author.id === ownerId,
          ).length;
        },
        { timeout: 15000 },
      )
      .toBe(1);
    expect(
      (
        await peer.post(`${origin}/api/messages/channel/${quiet}`, {
          data: { body: 'Arrived while hidden', clientNonce: randomUUID() },
        })
      ).ok(),
    ).toBe(true);
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as typeof globalThis & { nexusNoticeCount: number }).nexusNoticeCount),
      )
      .toBe(1);
    await expect.poll(unreadInQuiet).toBe(1);
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.show();
      win.focus();
    });
    await page.getByRole('button', { name: /^quiet/ }).click(); // its name carries the unread badge
    await expect(page.getByText('Arrived while hidden')).toBeVisible();
    await expect.poll(unreadInQuiet).toBe(0);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await openSettingsTopic(page, 'This PC');
    const settings = page.getByRole('region', { name: 'Desktop behavior' });
    await expect(settings.getByLabel('Keep running when I close the window')).toBeChecked();
    const startup = settings.getByLabel('Start Orbit when I sign in to Windows');
    if (packaged) {
      await app.evaluate(({ app }) => {
        const state = globalThis as typeof globalThis & { nexusLoginCalls: unknown[] };
        state.nexusLoginCalls = [];
        app.setLoginItemSettings = (options) => {
          state.nexusLoginCalls.push(options);
        };
      });
      await expect(startup).toBeEnabled();
      await startup.check();
      await expect
        .poll(
          () =>
            JSON.parse(readFileSync(join(directory, 'profile', 'desktop-preferences.json'), 'utf8')).startup,
        )
        .toBe(true);
      await startup.uncheck();
      await expect
        .poll(
          () =>
            JSON.parse(readFileSync(join(directory, 'profile', 'desktop-preferences.json'), 'utf8')).startup,
        )
        .toBe(false);
      const calls = await app.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              nexusLoginCalls: { openAtLogin: boolean; args: string[]; path: string }[];
            }
          ).nexusLoginCalls,
      );
      expect(calls.map((call) => call.openAtLogin)).toEqual([true, false]);
      expect(
        calls.every((call) => call.args.join() === '--nexus-background' && call.path.endsWith('Orbit.exe')),
      ).toBe(true);
    } else await expect(startup).toBeDisabled();
    await settings.getByLabel('Keep running when I close the window').uncheck();
    // Settings save themselves a moment after a change.
    await waitForSettingsSaved(page);
    await expect
      .poll(
        () =>
          JSON.parse(readFileSync(join(directory, 'profile', 'desktop-preferences.json'), 'utf8')).background,
      )
      .toBe(false);
    expect((await page.evaluate(() => window.nexusDesktop!.getState())).background).toBe(false);
  } finally {
    await peer.dispose();
    await app.close();
    removeTestTempDirectory(directory);
  }
});
