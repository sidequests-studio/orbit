// Day 2 item 5: the end-to-end check GitHub runs on every push — sign up, open a chat, send a message.
// Runs against the built interface (`pnpm build` first). ORBIT_E2E_CHANNEL picks the browser ('chrome' on GitHub,
// 'msedge' on a PC without Chrome).
import { test, expect, chromium, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';

/** A new account gets Orbit's welcome once (0.62.1); it covers the window until closed. */
async function closeWelcome(page: Page, name: string) {
  const welcome = page.getByRole('dialog', { name: `Welcome to Orbit, ${name}!` });
  await expect(welcome).toBeVisible({ timeout: 15_000 }); // the first load of the workspace
  await page.keyboard.press('Escape');
  await expect(welcome).toBeHidden();
  // 0.68: a new account's first app makes its encryption keys and shows the recovery key once.
  await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
  await page.getByRole('button', { name: 'Done' }).click();
}

test('a new person signs up, opens a chat and sends a message', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-smoke-'));
  const server = await createNexusServer({ dataDir, staticDir: join(process.cwd(), 'dist'), port: 0 });
  const address = await server.start();
  const browser = await chromium.launch({
    channel: process.env.ORBIT_E2E_CHANNEL ?? 'chrome',
    headless: true,
  });
  try {
    const friend = await browser.newContext({ baseURL: address });
    const registered = await friend.request.post('/api/auth/register', {
      // With a birthday, as the sign-up screen sends it (without one Orbit asks for it on top of the welcome).
      data: {
        username: 'smokefriend',
        displayName: 'Smoke Friend',
        password: 'smoke-friend-password',
        birthDate: { day: 2, month: 2, year: 1991 },
      },
    });
    expect(registered.ok()).toBe(true);
    const friendId = ((await registered.json()) as { user: { id: string } }).user.id;

    const context = await browser.newContext({ baseURL: address });
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('smoketester');
    await page.getByPlaceholder('How others see you').fill('Smoke Tester');
    await page.getByLabel('Day').selectOption('1');
    await page.getByLabel('Month').selectOption('1');
    await page.getByLabel('Year').selectOption('1990');
    await page.getByPlaceholder('At least 10 characters').fill('smoke-tester-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await closeWelcome(page, 'Smoke Tester');

    expect((await context.request.post('/api/conversations', { data: { userIds: [friendId] } })).ok()).toBe(
      true,
    );
    await page
      .getByRole('button', { name: /Smoke Friend/ })
      .first()
      .click();
    await page.getByPlaceholder(/^Message /).fill('Hello from the smoke test');
    await page.getByRole('button', { name: 'Send message' }).click();
    const sent = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Hello from the smoke test' });
    await expect(sent).toBeVisible();

    const friendPage = await friend.newPage();
    await friendPage.goto('/');
    await closeWelcome(friendPage, 'Smoke Friend');
    await friendPage
      .getByRole('button', { name: /Smoke Tester/ })
      .first()
      .click();
    await expect(friendPage.getByText('Hello from the smoke test')).toBeVisible();
  } finally {
    await browser.close();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
