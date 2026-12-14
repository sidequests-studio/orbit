import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog } from './firstScreens';

async function startAccount(username: string) {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-switch-account-'));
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
  const page = await app.firstWindow();
  await handleFirstScreens(page);
  await page.getByRole('button', { name: 'New here? Create an account' }).click();
  await page.getByPlaceholder('Your username').fill(username);
  await page.getByPlaceholder('How others see you').fill('Switch Account Tester');
  await page.getByPlaceholder('At least 10 characters').fill('switch-account-password');
  await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
  await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
  await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
  await page.getByRole('button', { name: 'Create account' }).click();
  await openServerDialog(page);
  await page.getByPlaceholder('My community').fill('Switch Server');
  await page.getByRole('button', { name: 'Create server' }).click();
  const composer = page.getByPlaceholder(/^Message #/);
  await composer.fill('A cached private message');
  await composer.press('Enter');
  await expect(
    page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'A cached private message' }),
  ).toBeVisible();
  await composer.fill('An unsent private draft');
  const userId = await page.evaluate(async () => {
    const response = await fetch('/api/bootstrap');
    return ((await response.json()) as { me: { id: string } }).me.id;
  });
  await page.evaluate(async (id) => {
    localStorage.setItem(
      `nexus-ice-servers:${id}`,
      '[{"urls":"turn:relay.example.org","credential":"private"}]',
    );
    const cache = await caches.open(`nexus-media-${id}`);
    await cache.put('/api/attachments/private-test', new Response('private file bytes'));
    await caches.open('nexus-shell-v1');
  }, userId);
  await expect.poll(() => localDataCounts(page).then((counts) => counts.messages)).toBeGreaterThan(0);
  return { app, page, dataDir, userId };
}

async function localDataCounts(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('nexus-cache-v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const transaction = db.transaction(['messages', 'messageRecords', 'queue', 'bootstrap'], 'readonly');
      const count = (name: 'messages' | 'messageRecords' | 'queue' | 'bootstrap') =>
        new Promise<number>((resolve, reject) => {
          const request = transaction.objectStore(name).count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const [legacy, messages, queue, bootstrap] = await Promise.all([
        count('messages'),
        count('messageRecords'),
        count('queue'),
        count('bootstrap'),
      ]);
      return { messages: legacy + messages, queue, bootstrap };
    } finally {
      db.close();
    }
  });
}

async function switchAccount(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click();
  await page
    .getByRole('dialog', { name: 'Settings', exact: true })
    .getByRole('button', { name: 'Log out' })
    .click();
}

async function closeApp(app: ElectronApplication, dataDir: string) {
  await app.close().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
}

test('offline logout failure locks the old account, clears local data, and retries revocation', async () => {
  const { app, page, dataDir, userId } = await startAccount('switchoffline');
  try {
    await page.route('**/api/auth/logout', (route) => route.abort('internetdisconnected'));
    await switchAccount(page);
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await expect(page.getByText(/host could not be reached to revoke the previous session/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    await expect.poll(() => localDataCounts(page)).toEqual({ messages: 0, queue: 0, bootstrap: 0 });
    expect(
      await page.evaluate(
        (id) => ({
          drafts: Object.keys(localStorage).filter((key) => key.startsWith('nexus-draft:v1:')),
          ice: localStorage.getItem(`nexus-ice-servers:${id}`),
        }),
        userId,
      ),
    ).toEqual({ drafts: [], ice: null });
    expect(await page.evaluate(() => caches.keys())).not.toContain(`nexus-media-${userId}`);
    expect(await page.evaluate(() => caches.keys())).toContain('nexus-shell-v1');

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    const oldCookieStillWorks = await page.evaluate(async () => (await fetch('/api/bootstrap')).status);
    expect(oldCookieStillWorks).toBe(200);

    await page.unroute('**/api/auth/logout');
    await page.getByRole('button', { name: 'Retry sign-out and clear this device' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    expect(await page.evaluate(async () => (await fetch('/api/bootstrap')).status)).toBe(401);
    await page.getByPlaceholder('Your username').fill('switchoffline');
    await page.getByPlaceholder('At least 10 characters').fill('switch-account-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible();
  } finally {
    await closeApp(app, dataDir);
  }
});

test('failed draft deletion is reported and blocks switching until retry clears it', async () => {
  const { app, page, dataDir } = await startAccount('switchstorage');
  try {
    await page.evaluate(() => {
      const original = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function (key: string) {
        if (key.startsWith('nexus-draft:v1:')) {
          Storage.prototype.removeItem = original;
          throw new Error('Simulated storage failure');
        }
        return original.call(this, key);
      };
    });
    await switchAccount(page);
    await expect(page.getByText(/some saved data on this device could not be cleared/i)).toBeVisible();
    await expect(page.getByText(/could not clear saved drafts/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    expect(
      await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('nexus-draft:v1:'))),
    ).not.toEqual([]);

    await page.getByRole('button', { name: 'Retry sign-out and clear this device' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    expect(
      await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('nexus-draft:v1:'))),
    ).toEqual([]);
  } finally {
    await closeApp(app, dataDir);
  }
});

test('a message response arriving after account switch cannot refill the local queue', async () => {
  const { app, page, dataDir } = await startAccount('switchrace');
  let releaseMessage: () => void = () => {};
  const heldMessage = new Promise<void>((resolve) => {
    releaseMessage = resolve;
  });
  let messageIntercepted: () => void = () => {};
  const intercepted = new Promise<void>((resolve) => {
    messageIntercepted = resolve;
  });
  let messageProcessed: () => void = () => {};
  const processed = new Promise<void>((resolve) => {
    messageProcessed = resolve;
  });
  try {
    await page.route('**/api/messages/channel/**', async (route) => {
      messageIntercepted();
      await heldMessage;
      try {
        const response = await route.fetch();
        await route.fulfill({ response });
      } finally {
        messageProcessed();
      }
    });
    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill('A late delivery');
    await composer.press('Enter');
    await intercepted;
    await switchAccount(page);
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    await expect.poll(() => localDataCounts(page)).toEqual({ messages: 0, queue: 0, bootstrap: 0 });
    releaseMessage();
    await processed;
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await expect.poll(() => localDataCounts(page)).toEqual({ messages: 0, queue: 0, bootstrap: 0 });
  } finally {
    releaseMessage();
    await closeApp(app, dataDir);
  }
});
