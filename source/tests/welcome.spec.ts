// 0.73 (Day 2 item 11, the welcome for new people): an invite link for someone without an account — the page shows
// the server, they make an account there and are offered to join it; then the first steps and the empty chat list.
// Needs the built UI (`vite build`).
import { test, expect, chromium, type Browser } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';

const birthDate = { day: 2, month: 2, year: 1991 };

test('0.73: an invite link brings a new person in, and the first steps show what to do', async () => {
  test.setTimeout(90_000);
  const testInfo = test.info();
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-welcome-'));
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
    // Someone makes a server and an invite.
    const owner = await browser.newContext({ baseURL: address });
    const registered = await owner.request.post('/api/auth/register', {
      data: {
        username: 'welcomeowner',
        displayName: 'Welcome Owner',
        password: 'test-password-123',
        birthDate,
      },
    });
    expect(registered.ok()).toBe(true);
    const server = (await (
      await owner.request.post('/api/servers', { data: { name: 'Welcome Club' } })
    ).json()) as {
      id: string;
    };
    const invite = (await (await owner.request.post(`/api/servers/${server.id}/invites`)).json()) as {
      code: string;
    };

    // A new person opens the link: the page says where it leads, and the address is the app's own again.
    const context = await browser.newContext({ baseURL: address, viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`/invite/${invite.code}`);
    const banner = page.getByRole('region', { name: 'Invitation to Welcome Club' });
    await expect(banner).toContainText('1 member');
    await expect(page).toHaveURL(`${address}/`);
    await page.waitForTimeout(800); // the page fades in
    await page.screenshot({ path: testInfo.outputPath('invite-page.png') });

    // They make an account right there…
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('newcomer');
    await page.getByPlaceholder('How others see you').fill('New Comer');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByPlaceholder('At least 10 characters').fill('test-password-123');
    await page.getByRole('button', { name: 'Create account' }).click();
    // …save their recovery key, and are offered to join it (the tour waits for next time); the server opens with its welcome.
    await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await page.getByRole('button', { name: 'Done' }).click();
    const join = page.getByRole('dialog', { name: 'Join Welcome Club?' });
    await expect(join).toContainText('1 member');
    await page.screenshot({ path: testInfo.outputPath('join-offer.png') });
    await join.getByRole('button', { name: 'Join server' }).click();
    await page
      .getByRole('dialog', { name: 'Welcome to Welcome Club' })
      .getByRole('button', { name: 'Let’s go' })
      .click();
    await expect(page.locator('.secondary-sidebar')).toContainText('Welcome Club');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The first steps, in chat mode: the server is done, a friend and a hello are still to do.
    await page.getByRole('button', { name: 'Show chats' }).click();
    const steps = page.getByRole('region', { name: 'Get started' });
    await expect(steps.getByRole('listitem').filter({ hasText: 'Make or join a server' })).toContainText(
      'Done',
    );
    await expect(steps.getByRole('button', { name: 'Add friend' })).toBeVisible();
    await expect(steps.getByRole('button', { name: 'New message' })).toBeVisible();
    await expect(steps).toContainText('2 to go.');
    await expect(page.locator('.secondary-sidebar')).toContainText('No chats yet.');
    await page.screenshot({ path: testInfo.outputPath('get-started.png') });
    // Add friend opens Friends; hidden, the steps give way to the usual empty screen for good.
    await steps.getByRole('button', { name: 'Add friend' }).click();
    await expect(steps).toBeHidden();
    // On the next start the tour held back for the invite comes.
    await page.reload();
    await page.getByRole('button', { name: 'Skip all' }).click();
    await page.getByRole('button', { name: 'Hide these steps' }).click();
    await expect(page.getByRole('heading', { name: 'Find your people' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Find your people' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Get started' })).toHaveCount(0);
  } finally {
    await browser?.close();
    await nexus?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('0.73: Switch account sits beside Log out in the PC app, and opens the account list', async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-switch-'));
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
    const context = await browser.newContext({ baseURL: address, viewport: { width: 1280, height: 800 } });
    const registered = await context.request.post('/api/auth/register', {
      data: { username: 'switcher', displayName: 'Switcher', password: 'test-password-123', birthDate },
    });
    const { user } = (await registered.json()) as { user: { id: string } };
    // The PC app's account list, as its preload gives it (two accounts on this server).
    await context.addInitScript(
      ({ id, url }) => {
        localStorage.setItem(`orbit:app-welcome:${id}`, '1');
        const calls: unknown[] = [];
        (window as unknown as { switchCalls: unknown[] }).switchCalls = calls;
        (window as unknown as { nexusDesktop: unknown }).nexusDesktop = {
          getState: async () => ({
            background: false,
            startup: false,
            startupSupported: false,
            visible: true,
          }),
          accounts: {
            remember: async () => undefined,
            list: async () => ({
              accounts: [
                { url, slot: 0, name: 'Switcher' },
                { url, slot: 1, name: 'Second Me' },
              ],
              active: { url, slot: 0 },
            }),
            switchTo: async (value: unknown) => void calls.push(value),
          },
        };
      },
      { id: user.id, url: address },
    );
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog');
    const switchButton = settings.getByRole('button', { name: 'Switch account' });
    const logOut = settings.getByRole('button', { name: 'Log out' });
    await expect(switchButton).toBeVisible();
    await page.waitForTimeout(600); // the dialog opens with a small rise
    await logOut.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('switch-account.png') });
    // Side by side: the same row.
    const [a, b] = [await switchButton.boundingBox(), await logOut.boundingBox()];
    expect(Math.abs((a?.y ?? 0) - (b?.y ?? 99))).toBeLessThan(4);
    await switchButton.click();
    await page.getByRole('menuitem', { name: /Second Me/ }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { switchCalls: unknown[] }).switchCalls))
      .toEqual([{ url: address, slot: 1 }]);
  } finally {
    await browser?.close();
    await nexus?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
