// Gets a test past the screens a brand-new account sees first (written for tests older than those screens).
import { expect, type Locator, type Page } from '@playwright/test';

/** Sign-up asks for a birthday; an account made through the API without one is asked for it on top. */
export const BIRTH_DATE = { day: 2, month: 2, year: 1991 };

/** The welcome tour (0.62.1; Escape skips it), then the recovery key a new account's first app shows (0.68). */
export async function passFirstScreens(page: Page): Promise<void> {
  const welcome = page.getByRole('dialog', { name: /^Welcome to Orbit, / });
  await expect(welcome).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(welcome).toBeHidden();
  await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('dialog', { name: 'Save your recovery key' })).toBeHidden();
}

/**
 * 0.80: answers the first screens whenever they come up and cover what a test does next — for the many tests written
 * before them, without each one knowing when they appear (the welcome tour waits for the workspace, the recovery key
 * for its keys).
 */
export async function handleFirstScreens(page: Page): Promise<void> {
  await page.addLocatorHandler(page.getByRole('dialog', { name: /^Welcome to Orbit, / }), async (dialog) => {
    const skip = dialog.getByRole('button', { name: 'Skip all' });
    if (await skip.isVisible()) await skip.click();
    else await page.keyboard.press('Escape');
  });
  // An account made without a birthday (through the API, or an older app) is asked for it first (0.59).
  await page.addLocatorHandler(
    page.getByRole('dialog', { name: 'When is your birthday?' }),
    async (dialog) => {
      await dialog.getByRole('combobox', { name: 'Day' }).selectOption(String(BIRTH_DATE.day));
      await dialog.getByRole('combobox', { name: 'Month' }).selectOption(String(BIRTH_DATE.month));
      await dialog.getByRole('combobox', { name: 'Year' }).selectOption(String(BIRTH_DATE.year));
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    },
  );
  // Signing in where your keys aren't (a new device, after a password reset) asks for the recovery key.
  await page.addLocatorHandler(
    page.getByRole('dialog', { name: 'Unlock encryption' }).getByRole('button', { name: 'Not now' }),
    async (button) => {
      await button.click();
    },
  );
  // A server greets you once, the first time you open it (its owner's preview has "Close preview" instead).
  await page.addLocatorHandler(
    page.getByRole('dialog', { name: /^Welcome to (?!Orbit, )/ }).getByRole('button', { name: 'Let’s go' }),
    async (button) => {
      await button.click();
    },
  );
  await page.addLocatorHandler(
    page.getByRole('dialog', { name: 'Save your recovery key' }),
    async (dialog) => {
      await dialog.getByRole('checkbox', { name: /saved my recovery key/ }).check();
      await dialog.getByRole('button', { name: 'Done' }).click();
    },
  );
}

/**
 * Opens "Your next space" (create or join a server). A new account opens on its chats: with no servers yet,
 * "Show servers" opens the dialog straight away; once there are servers, the rail has "Create or join server".
 */
export async function openServerDialog(page: Page): Promise<void> {
  const create = page.getByRole('button', { name: 'Create or join server' });
  const toggle = page.getByRole('button', { name: 'Show servers' });
  await expect(create.or(toggle).first()).toBeVisible({ timeout: 30_000 });
  if (await create.isVisible()) await create.click();
  else await toggle.click();
  await expect(page.getByRole('dialog', { name: 'Your next space' })).toBeVisible();
}

/** Back to Settings' first page (its topics, and Log out at the bottom). */
export async function openSettingsHome(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const topics = dialog.getByRole('navigation', { name: 'Settings topics' });
  await expect(dialog).toBeVisible();
  if (!(await topics.isVisible())) await dialog.locator('.settings-back').click();
  // The topics fill in a moment after Settings opens; Help is always there.
  await expect(topics.getByRole('button', { name: /^Help/ })).toBeVisible();
}

/** Settings opens on its topics, with every section hidden until its topic is open: this opens one. */
export async function openSettingsTopic(page: Page, topic: string): Promise<void> {
  await openSettingsHome(page);
  const topics = page
    .getByRole('dialog', { name: 'Settings', exact: true })
    .getByRole('navigation', { name: 'Settings topics' });
  await topics.getByRole('button', { name: new RegExp(`^${topic.replace('&', '\\&')}`) }).click();
}

/** Settings save by themselves (0.66.2), 1.2 s after the last change: this waits until they have. */
export async function waitForSettingsSaved(page: Page): Promise<void> {
  await expect(
    page.getByRole('dialog', { name: 'Settings', exact: true }).locator('.settings-autosave [role="status"]'),
  ).toHaveText('Saved', { timeout: 15_000 });
}

/** Orbit asks in its own dialog (not the browser's confirm): this presses its button. */
export async function confirmInApp(page: Page, title: string, button: string): Promise<void> {
  await page.getByRole('dialog', { name: title }).getByRole('button', { name: button, exact: true }).click();
}

/** Closes Settings, which first saves what's left (it stays open to show why if that fails). */
export async function closeSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeHidden({ timeout: 15_000 });
}

/** Opens a server from the rail. A session opens on its chats (0.80): the rail is behind "Show servers". */
export async function openRailServer(page: Page, name: string): Promise<void> {
  const server = page.getByTitle(name, { exact: true });
  const toggle = page.getByRole('button', { name: 'Show servers' });
  await expect(server.or(toggle).first()).toBeVisible({ timeout: 30_000 });
  if (!(await server.isVisible())) await toggle.click();
  await server.click();
}

/** Opens a message's thread from its hover toolbar (with no replies yet, the link under it is see-through). */
export async function openThread(message: Locator): Promise<void> {
  // 0.80.4: rows ignore the pointer while the wheel turns and a moment after; hover once they answer it again.
  await expect(message.page().locator('[data-wheeling]')).toHaveCount(0);
  await message.hover();
  await message.getByRole('button', { name: 'Open thread', exact: true }).click();
}

/** Opens the chats list: "Show chats" on the rail (0.80; it used to be a Direct messages button). */
export async function showChats(page: Page): Promise<void> {
  const chats = page.getByRole('button', { name: 'Show chats' });
  const servers = page.getByRole('button', { name: 'Show servers' });
  await expect(chats.or(servers).first()).toBeVisible({ timeout: 30_000 });
  if (await chats.isVisible()) await chats.click();
}
