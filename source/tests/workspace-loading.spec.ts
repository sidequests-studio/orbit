import { test, expect, chromium } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { passFirstScreens } from './firstScreens';

test('sign-in avoids loading the workspace and a failed workspace download can recover without losing the account', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-workspace-loading-'));
  const host = await createNexusServer({ dataDir, staticDir: join(process.cwd(), 'dist'), port: 0 });
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  try {
    const address = await host.start();
    await page.goto(address);
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    expect(requested.some((path) => path.includes('Workspace-'))).toBe(false);
    expect(requested.some((path) => path.includes('livekit-client'))).toBe(false);
    await page.route('**/assets/Workspace-*.js', (route) => route.abort());
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('loading_tester');
    await page.getByPlaceholder('How others see you').fill('Loading Tester');
    await page.getByPlaceholder('At least 10 characters').fill('loading-testing-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Could not open your workspace' })).toBeVisible();
    await page.unroute('**/assets/Workspace-*.js');
    await page.getByRole('button', { name: 'Retry opening workspace' }).click();
    await passFirstScreens(page);
    await expect(page.locator('.user-panel')).toContainText('Loading Tester');
    // A new account opens on its chats; making a server is on its getting-started list.
    await page.getByRole('button', { name: 'Make or join' }).click();
    await page.getByPlaceholder('My community').fill('Recovered Workspace');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page
      .getByRole('dialog', { name: 'Welcome to Recovered Workspace' })
      .getByRole('button', { name: 'Let’s go' })
      .click();
    // The new server may open in the chats view; the rail's switch goes to it.
    const showServers = page.getByRole('button', { name: 'Show servers' });
    await expect(page.getByPlaceholder(/^Message #/).or(showServers)).toBeVisible();
    if (await showServers.isVisible()) await showServers.click();
    await page.getByPlaceholder(/^Message #/).fill('Sent after workspace recovery');
    await page.getByPlaceholder(/^Message #/).press('Enter');
    await expect(
      page
        .locator('.message-main .message-row[data-message-id]')
        .filter({ hasText: 'Sent after workspace recovery' }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Skip to conversation' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('main', { name: 'Conversation' })).toBeFocused();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.locator('.app-shell').first()).toHaveClass(/reduce-motion/);
    const discovery = page.getByRole('button', { name: 'Discover local servers' });
    await discovery.hover();
    await expect(discovery).toHaveCSS('transform', 'none');
    await expect(page.locator('.toast')).toHaveCount(0);
    const samples = await discovery.evaluate(async (button) => {
      (button as HTMLButtonElement).click();
      const result: { opacity: string; transform: string }[] = [];
      for (let index = 0; index < 3; index++) {
        await new Promise(requestAnimationFrame);
        const toast = document.querySelector('.toast');
        if (toast) {
          const style = getComputedStyle(toast);
          result.push({ opacity: style.opacity, transform: style.transform });
        }
      }
      return result;
    });
    expect(samples.length).toBeGreaterThan(0);
    expect(samples).toEqual(samples.map(() => ({ opacity: '1', transform: 'none' })));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(page.locator('.app-shell').first()).not.toHaveClass(/reduce-motion/);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    // Reduce motion is a quick switch on Settings' home screen; changes save by themselves and Close waits for it.
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('checkbox', { name: 'Reduce motion', exact: true }).check();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(settings).toBeHidden();
    await page.reload();
    await expect(page.locator('.app-shell').first()).toHaveClass(/reduce-motion/);
  } finally {
    await browser.close();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
