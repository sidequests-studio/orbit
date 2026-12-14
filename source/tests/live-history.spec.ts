import { test, expect, chromium, request } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { BIRTH_DATE, passFirstScreens } from './firstScreens';

test('a reader with 71 loaded pages receives old edits and new messages through bounded deltas', async ({
  browserName,
}, testInfo) => {
  // 0.80: 6 minutes, for GitHub's Intel Macs (about three times slower; ~1 minute elsewhere).
  test.setTimeout(360_000);
  expect(browserName).toBe('chromium');
  const folder = mkdtempSync(join(tmpdir(), 'nexus-deep-live-'));
  const host = await createNexusServer({ dataDir: folder, port: 0, staticDir: join(process.cwd(), 'dist') });
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  const context = await browser.newContext();
  const peer = await request.newContext();
  const page = await context.newPage();
  const limited: string[] = [];
  const live: string[] = [];
  const history: string[] = [];
  try {
    const address = await host.start();
    const registration = await context.request.post(address + '/api/auth/register', {
      data: {
        username: 'deepreader',
        displayName: 'Deep Reader',
        password: 'deep-reader-password',
        birthDate: BIRTH_DATE,
      },
    });
    expect(registration.ok()).toBe(true);
    const user = (await registration.json()).user;
    const peerRegistration = await peer.post(address + '/api/auth/register', {
      data: { username: 'deeppartner', displayName: 'Deep Partner', password: 'deep-partner-password' },
    });
    const partner = (await peerRegistration.json()).user;
    const created = await context.request.post(address + '/api/conversations', {
      data: { userIds: [partner.id] },
    });
    const scope = (await created.json()).id;
    const path = '/api/messages/conversation/' + scope;
    const insert = host.database.sqlite.prepare(
      "INSERT INTO messages(id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'conversation',?,?,?,?)",
    );
    const start = Date.now() - 10000;
    host.database.orm.transaction(() => {
      for (let n = 0; n < 4000; n++)
        insert.run(randomUUID(), scope, user.id, 'Deep row ' + String(n).padStart(4, '0'), start + n);
    });
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith('/api/') && response.status() === 429) limited.push(response.url());
      if (url.pathname === path + '/live') live.push(response.url());
      if (url.pathname === path && response.request().method() === 'GET') history.push(response.url());
    });
    await page.goto(address);
    await passFirstScreens(page);
    // Without servers Orbit opens on the chats, with the direct messages listed (no button to get there).
    await page.locator('.dm-row').filter({ hasText: 'Deep Partner' }).click();
    await expect(page.getByText('Deep row 3999', { exact: true })).toBeVisible();
    const list = page.locator('.message-list');
    const cachedCount = () =>
      page.evaluate(
        async ({ userId, scope }) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open('nexus-cache-v1');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          try {
            return await new Promise<number>((resolve, reject) => {
              const req = db
                .transaction('messageRecords')
                .objectStore('messageRecords')
                .index('by-scope')
                .count(userId + ':conversation:' + scope);
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });
          } finally {
            db.close();
          }
        },
        { userId: user.id, scope },
      );
    for (let n = 0; n < 70; n++) {
      const loaded = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === path && new URL(response.url()).searchParams.has('before'),
      );
      await list.evaluate((element) => {
        element.scrollTop = 0;
      });
      expect((await loaded).ok()).toBe(true);
      // Under load (several browsers at once) caching a page can take more than the default 5 s; on GitHub's Intel
      // Macs, with ~50 pages on screen (every row is drawn), more than 15 s.
      await expect.poll(cachedCount, { timeout: 30_000 }).toBeGreaterThanOrEqual((n + 2) * 50);
    }
    const anchor = await list.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const row = [...element.querySelectorAll<HTMLElement>('[data-message-id]')].find(
        (row) =>
          row.getBoundingClientRect().bottom > bounds.top + 20 &&
          row.getBoundingClientRect().top < bounds.bottom - 20,
      )!;
      return { id: row.dataset.messageId!, top: row.getBoundingClientRect().top };
    });
    const beforeHistory = history.length;
    const beforeLive = live.length;
    const edited = await context.request.patch(address + '/api/messages/' + anchor.id, {
      data: { body: 'Edited deep reading anchor' },
    });
    expect(edited.ok()).toBe(true);
    expect(
      (await context.request.post(address + '/api/messages/' + anchor.id + '/pin', { data: {} })).ok(),
    ).toBe(true);
    expect(
      (
        await peer.post(address + '/api/messages/' + anchor.id + '/reactions', { data: { emoji: '🔥' } })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await peer.post(address + path, {
          data: { body: 'New message while reading deep history', clientNonce: randomUUID() },
        })
      ).ok(),
    ).toBe(true);
    await expect(
      page
        .locator('[data-message-id="' + anchor.id + '"]')
        .getByText('Edited deep reading anchor', { exact: true }),
    ).toBeVisible({ timeout: 15000 });
    await expect(
      page.locator('[data-message-id="' + anchor.id + '"]').getByRole('button', { name: /🔥/ }),
    ).toBeVisible();
    const afterTop = await page
      .locator('[data-message-id="' + anchor.id + '"]')
      .evaluate((row) => row.getBoundingClientRect().top);
    expect(Math.abs(afterTop - anchor.top)).toBeLessThan(60);
    expect(history.length - beforeHistory).toBe(0);
    expect(live.length - beforeLive).toBeLessThan(10);
    // The new message reaches the offline copy just after it shows; under load that can take a moment.
    await expect.poll(cachedCount, { timeout: 10_000 }).toBeGreaterThanOrEqual(3551);
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(page.getByText('New message while reading deep history', { exact: true })).toBeVisible();
    expect(limited).toEqual([]);
    writeFileSync(
      testInfo.outputPath('deep-live-history.json'),
      JSON.stringify(
        {
          loadedHistoryPages: 71,
          cachedMessages: await cachedCount(),
          historyRefetches: history.length - beforeHistory,
          liveRequests: live.length - beforeLive,
          readingPositionShift: afterTop - anchor.top,
          limited,
        },
        null,
        2,
      ),
    );
  } finally {
    await peer.dispose();
    await browser.close();
    await host.stop();
    removeTestTempDirectory(folder);
  }
});
