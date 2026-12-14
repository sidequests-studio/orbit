import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens, openServerDialog, openRailServer } from './firstScreens';

test('loading older messages keeps the reader at the same message', async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-history-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_SPAM_COOLDOWN: 'off',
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
    await page.getByPlaceholder('Your username').fill('historyreader');
    await page.getByPlaceholder('How others see you').fill('History Reader');
    await page.getByPlaceholder('At least 10 characters').fill('history-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('History Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const origin = new URL(page.url()).origin;
    await page.goto('about:blank');
    const bootstrapResponse = await page.context().request.get(`${origin}/api/bootstrap`);
    expect(bootstrapResponse.ok()).toBeTruthy();
    const bootstrap = (await bootstrapResponse.json()) as {
      servers: { channels: { id: string; name: string }[] }[];
    };
    const channelId = bootstrap.servers[0]?.channels.find((channel) => channel.name === 'general')?.id;
    expect(channelId).toBeTruthy();
    for (let index = 0; index < 120; index++) {
      const response = await page.context().request.post(`${origin}/api/messages/channel/${channelId}`, {
        data: {
          body: `History marker ${String(index).padStart(3, '0')}`,
          clientNonce: crypto.randomUUID(),
        },
      });
      expect(response.ok(), `Could not seed message ${index}: ${response.status()}`).toBeTruthy();
    }

    let releaseOlder: (() => void) | undefined;
    let reportOlder: (() => void) | undefined;
    const olderRequested = new Promise<void>((resolve) => {
      reportOlder = resolve;
    });
    await page.route(
      (url) => url.pathname.startsWith('/api/messages/channel/') && url.searchParams.has('before'),
      async (route) => {
        await new Promise<void>((resolve) => {
          releaseOlder = resolve;
          reportOlder?.();
        });
        await route.continue();
      },
    );
    await page.goto(origin);
    await openRailServer(page, 'History Server');
    await page
      .getByRole('button', { name: /general/ })
      .first()
      .click();
    const list = page.locator('.message-list');
    await expect(list).toBeVisible();
    await expect(page.getByText('History marker 119')).toBeVisible();
    await list.evaluate((element) => {
      element.scrollTop = 0;
    });
    await olderRequested;

    const before = await list.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const rows = [...element.querySelectorAll<HTMLElement>('.message-row:not(.pending-row)')];
      const first = rows.find((row) => {
        const box = row.getBoundingClientRect();
        return box.bottom > bounds.top + 10 && box.top < bounds.bottom;
      });
      if (!first) throw new Error('No visible message before history load');
      const marker = first.textContent?.match(/History marker \d{3}/)?.[0];
      if (!marker) throw new Error('Visible message has no history marker');
      return { marker, top: first.getBoundingClientRect().top };
    });
    const olderResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/api/messages/channel/') &&
        new URL(response.url()).searchParams.has('before'),
    );
    releaseOlder?.();
    expect((await olderResponse).ok()).toBeTruthy();
    await expect
      .poll(async () =>
        list.evaluate((element, text) => {
          const rows = [...element.querySelectorAll<HTMLElement>('.message-row:not(.pending-row)')];
          const same = rows.find((row) => row.textContent?.includes(text));
          return same?.getBoundingClientRect().top ?? null;
        }, before.marker),
      )
      .not.toBeNull();
    const after = await list.evaluate((element, text) => {
      const rows = [...element.querySelectorAll<HTMLElement>('.message-row:not(.pending-row)')];
      return rows.find((row) => row.textContent?.includes(text))?.getBoundingClientRect().top ?? null;
    }, before.marker);
    expect(Math.abs((after ?? 0) - before.top)).toBeLessThan(60);
  } finally {
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
