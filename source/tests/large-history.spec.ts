import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createNexusServer } from '../server/index';
import { createMessageRepository } from '../server/persistence/messageRepository';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, openRailServer, openThread } from './firstScreens';

type HistoryPage = {
  messages: { id: string; body: string }[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
};
type SearchPage = { items: { id: string; body: string }[]; hasMore: boolean };
const numbered = (index: number) => String(index).padStart(5, '0');
const rootId = (index: number) => `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
const replyId = (index: number) => `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`;

test('large stored histories retain every ID and open exact search results in the desktop and thread', async () => {
  test.setTimeout(300_000); // two on-device searches through 21,000 messages
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-large-history-'));
  const host = await createNexusServer({ dataDir });
  let hostStopped = false;
  let app: ElectronApplication | undefined;
  const timings: { name: string; ms: number; status: number }[] = [];
  const report: Record<string, unknown> = { rootMessages: 20_000, threadReplies: 1_000, timings };
  try {
    const register = async (username: string, displayName: string) => {
      const response = await host.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          username,
          displayName,
          password: 'archive-testing-password',
        },
      });
      expect(response.statusCode).toBe(200);
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const owner = await register('archive_reader', 'Archive Reader');
    const peer = await register('archive_author', 'Archive Author');
    const outsider = await register('archive_outsider', 'Archive Outsider');
    const created = await host.app.inject({
      method: 'POST',
      url: '/api/servers',
      headers: { cookie: owner.cookie },
      payload: { name: 'Archive Server' },
    });
    expect(created.statusCode).toBe(200);
    const channelId = created.json().channelId as string;
    const path = `/api/messages/channel/${channelId}`;
    const insert = host.database.sqlite.prepare(
      "INSERT INTO messages (id,scope_type,scope_id,author_id,body,thread_root_id,created_at) VALUES (?,'channel',?,?,?,?,?)",
    );
    const start = Date.now() - 60 * 86400000;
    const seedStarted = performance.now();
    host.database.orm.transaction(
      () => {
        for (let index = 0; index < 20_000; index++)
          insert.run(
            rootId(index),
            channelId,
            peer.id,
            `History row ${numbered(index)}${index % 1000 === 0 ? `\n\nArchive checkpoint ${numbered(index)}` : ''}${index % 27 === 0 ? '\n\n**Longer note:** variable-height content checks the virtual timeline as old pages are added.\n\n> Keep this reading position.' : ''}`,
            null,
            start + Math.floor(index / 4) * 600_000,
          );
        for (let index = 0; index < 1_000; index++)
          insert.run(
            replyId(index),
            channelId,
            peer.id,
            `Archive reply ${numbered(index)}`,
            rootId(10_000),
            start + 2500 * 600_000 + index * 60_000,
          );
      },
      { behavior: 'immediate' },
    );
    report.seedMs = performance.now() - seedStarted;
    const measure = async <T>(name: string, url: string, cookie = owner.cookie, expectedStatus = 200) => {
      const started = performance.now();
      const response = await host.app.inject({ method: 'GET', url, headers: { cookie } });
      timings.push({ name, ms: performance.now() - started, status: response.statusCode });
      expect(response.statusCode, name).toBe(expectedStatus);
      return response.json<T>();
    };
    const latest = await measure<HistoryPage>('latest roots', path);
    expect(latest.messages.map((message) => message.id)).toEqual(
      Array.from({ length: 50 }, (_, index) => rootId(19_950 + index)),
    );
    const middle = await measure<HistoryPage>('around root', `${path}?around=${rootId(10_000)}`);
    expect(middle.messages.map((message) => message.id)).toEqual(
      Array.from({ length: 50 }, (_, index) => rootId(9975 + index)),
    );
    expect(middle).toMatchObject({ hasMoreBefore: true, hasMoreAfter: true });
    const boundary = await measure<HistoryPage>('oldest boundary', `${path}?around=${rootId(0)}`);
    expect(boundary.messages.map((message) => message.id)).toEqual(
      Array.from({ length: 50 }, (_, index) => rootId(index)),
    );
    expect(boundary.hasMoreBefore).toBe(false);
    const indexed = await measure<SearchPage>(
      'indexed checkpoint search',
      `${path}/search?q=checkpoint&pageSize=20`,
    );
    expect(indexed.items.map((message) => message.id)).toEqual(
      Array.from({ length: 20 }, (_, index) => rootId((19 - index) * 1000)),
    );
    const exact = await measure<SearchPage>(
      'phrase scan',
      `${path}/search?q=History%20row%2000123&pageSize=20`,
    );
    expect(exact.items.map((message) => message.id)).toEqual([rootId(123)]);
    const replies = await measure<HistoryPage>(
      'around thread reply',
      `/api/threads/${rootId(10_000)}?around=${replyId(500)}`,
    );
    expect(replies.messages.map((message) => message.id)).toEqual(
      Array.from({ length: 50 }, (_, index) => replyId(475 + index)),
    );
    const inbox = await measure<{ items: unknown[]; unreadCount: number }>(
      'notification summary',
      '/api/notifications?summary=1',
    );
    expect(inbox).toMatchObject({ items: [], unreadCount: 21_000 });
    await measure('outsider history', path, outsider.cookie, 403);
    await measure('outsider thread', `/api/threads/${rootId(10_000)}`, outsider.cookie, 403);

    // Walk storage pages directly, so this completeness check does not bypass
    // or exhaust the separate HTTP account rate limit.
    const messages = createMessageRepository(host.database);
    const walkStarted = performance.now();
    const all: string[] = [];
    let before: string | undefined;
    let pageCount = 0;
    for (;;) {
      const page = messages.history({ type: 'channel', id: channelId }, { before });
      all.unshift(...page.ids);
      pageCount++;
      if (!page.hasMoreBefore) break;
      expect(page.ids.length).toBeGreaterThan(0);
      before = page.ids[0];
    }
    expect(pageCount).toBe(400);
    expect(all).toEqual(Array.from({ length: 20_000 }, (_, index) => rootId(index)));
    report.storageWalk = {
      pages: pageCount,
      uniqueIds: new Set(all).size,
      ms: performance.now() - walkStarted,
    };
    await host.stop();
    hostStopped = true;

    app = await electron.launch({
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
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByPlaceholder('Your username').fill('archive_reader');
    await page.getByPlaceholder('At least 10 characters').fill('archive-testing-password');
    const desktopStarted = performance.now();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await openRailServer(page, 'Archive Server');
    await page.getByRole('button', { name: 'general', exact: true }).click();
    const latestRow = page.locator(`[data-message-id="${rootId(19_999)}"]`);
    await expect(latestRow).toBeInViewport({ timeout: 20_000 });
    report.desktopOpenMs = performance.now() - desktopStarted;
    const rendered = await page.locator('.message-main .message-row').count();
    expect(rendered).toBeLessThan(150);
    report.initialRenderedRows = rendered;

    const search = page.getByRole('dialog', { name: 'Find your way' });
    const searchInput = search.getByRole('textbox', { name: 'Search this conversation' });
    const searchAndOpen = async (term: string, button: string) => {
      await page.keyboard.press('ControlOrMeta+f');
      await searchInput.fill(term);
      const hit = search.locator('button[data-search-result]');
      // Searched on this device (an encrypted channel, 0.68.4), a thousand messages a round: older ones need "Load more".
      const more = search.getByRole('button', { name: 'Load more messages' });
      // A click while a round is still loading does nothing, so: click when it's ready, until the hit shows.
      await expect(async () => {
        if (!(await hit.count()) && (await more.isVisible())) await more.click({ timeout: 1_000 });
        await expect(hit).toHaveCount(1, { timeout: 2_000 });
      }).toPass({ timeout: 120_000 });
      await searchInput.press('ArrowDown');
      await expect(hit).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(search.locator('.search-message-detail')).toContainText(term);
      await search.getByRole('button', { name: button, exact: true }).click();
      await expect(search).toHaveCount(0);
    };
    await searchAndOpen('Archive checkpoint 10000', 'Open in conversation');
    const target = page.locator(`.message-main [data-message-id="${rootId(10_000)}"]`);
    await expect(target).toHaveAttribute('aria-current', 'location');
    await expect(target).toBeInViewport();
    await expect(page.getByRole('region', { name: 'Opened search result' })).toContainText(
      'Opened from search',
    );
    expect(await page.locator('.message-main .message-row').count()).toBeLessThan(150);
    await searchAndOpen('Archive reply 00500', 'Open in thread');
    const thread = page.getByRole('complementary', { name: 'Thread', exact: true });
    const reply = thread.locator(`[data-message-id="${replyId(500)}"]`);
    await expect(reply).toHaveAttribute('aria-current', 'location');
    await expect(reply).toBeInViewport();
    report.threadRenderedRows = await thread.locator('.message-row').count();
    expect(report.threadRenderedRows).toBeLessThan(150);
    const cacheState = () =>
      page.evaluate(
        async ({ userId, channelId, parentId, replyId }) => {
          const db = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
            const request = indexedDB.open('nexus-cache-v1');
            request.onsuccess = () => resolveDatabase(request.result);
            request.onerror = () => reject(request.error);
          });
          try {
            // 0.68.5: each record is sealed with this device's key; its key is [scope, message id].
            const read = (key: string) =>
              new Promise<{ id: string }[]>((resolveRead, reject) => {
                const request = db
                  .transaction('messageRecords')
                  .objectStore('messageRecords')
                  .index('by-scope')
                  .getAllKeys(key);
                request.onsuccess = () =>
                  resolveRead(
                    (request.result ?? []).map((primary) => ({ id: (primary as [string, string])[1] })),
                  );
                request.onerror = () => reject(request.error);
              });
            const roots = await read(`${userId}:channel:${channelId}`);
            const replies = await read(`${userId}:thread:${parentId}`);
            return {
              roots: roots.length,
              replies: replies.length,
              hasRoot: roots.some((item) => item.id === parentId),
              hasReply: replies.some((item) => item.id === replyId),
            };
          } finally {
            db.close();
          }
        },
        { userId: owner.id, channelId, parentId: rootId(10_000), replyId: replyId(500) },
      );
    await expect
      .poll(async () => {
        report.persistedWindows = await cacheState();
        return (
          (report.persistedWindows as { hasRoot: boolean; hasReply: boolean }).hasRoot &&
          (report.persistedWindows as { hasReply: boolean }).hasReply
        );
      })
      .toBe(true);
    await thread.getByRole('button', { name: 'Close thread', exact: true }).click();
    await page.route('**/api/**', (route) => route.abort());
    await page.reload();
    await expect(page.getByPlaceholder(/^Message #/)).toBeVisible();
    const timeline = page.locator('.message-main .message-list');
    await expect(timeline).toBeVisible();
    await expect(latestRow).toBeInViewport();
    const scrollSamples: unknown[] = [];
    report.offlineScroll = scrollSamples;
    await expect
      .poll(
        async () => {
          await timeline.hover();
          await page.mouse.wheel(0, -400);
          scrollSamples.push(
            await timeline.evaluate((element) => ({
              top: element.scrollTop,
              height: element.scrollHeight,
              rows: [...element.querySelectorAll<HTMLElement>('[data-message-id]')].map(
                (row) => row.dataset.messageId,
              ),
            })),
          );
          if (!(await target.count())) return false;
          const bounds = await target.boundingBox();
          const list = await timeline.boundingBox();
          return !!bounds && !!list && bounds.y < list.y + list.height && bounds.y + bounds.height > list.y;
        },
        { timeout: 15_000, intervals: [100] },
      )
      .toBe(true);
    await openThread(target);
    await expect(thread.getByText('Host unavailable. Showing saved replies only.')).toBeVisible();
    await expect(reply).toHaveCount(1);
    await reply.scrollIntoViewIfNeeded();
    await expect(reply).toBeInViewport();
    report.offlineVisitedWindowsReadable = true;
  } finally {
    const artifact = test.info().outputPath('large-history.json');
    writeFileSync(artifact, JSON.stringify(report, null, 2));
    await test.info().attach('large-history', { path: artifact, contentType: 'application/json' });
    await app?.close();
    if (!hostStopped) await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
