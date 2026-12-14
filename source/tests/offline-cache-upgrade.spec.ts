import { test, expect, chromium } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import type { Message } from '../shared/types';
import { handleFirstScreens, openRailServer } from './firstScreens';

test('version-two message caches upgrade without losing older visited records or another account', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nexus-cache-upgrade-'));
  const host = await createNexusServer({ dataDir: folder, port: 0, staticDir: join(process.cwd(), 'dist') });
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  try {
    const address = await host.start();
    const context = await browser.newContext();
    const page = await context.newPage();
    await handleFirstScreens(page);
    const reg = await context.request.post(address + '/api/auth/register', {
      data: { username: 'cacheupgrade', displayName: 'Cache Upgrade', password: 'cache-upgrade-password' },
    });
    const user = (await reg.json()).user;
    const created = await context.request.post(address + '/api/servers', {
      data: { name: 'Cache Upgrade Server' },
    });
    const channel = (await created.json()).channelId;
    const path = '/api/messages/channel/' + channel;
    const insert = host.database.sqlite.prepare(
      "INSERT INTO messages(id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'channel',?,?,?,?)",
    );
    host.database.orm.transaction(() => {
      for (let n = 0; n < 100; n++)
        insert.run(
          randomUUID(),
          channel,
          user.id,
          'Legacy visited ' + String(n).padStart(3, '0'),
          Date.now() - 100000 + n,
        );
    });
    const latest = (await (await context.request.get(address + path)).json()).messages as Message[];
    const older = (await (await context.request.get(address + path + '?before=' + latest[0].id)).json())
      .messages as Message[];
    const cacheKey = user.id + ':channel:' + channel;
    await page.route('**/cache-fixture', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Cache fixture</title>' }),
    );
    await page.goto(address + '/cache-fixture');
    await page.evaluate(
      async ({ cacheKey, messages }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('nexus-cache-v1', 2);
          req.onupgradeneeded = () => {
            req.result.createObjectStore('messages');
            req.result.createObjectStore('bootstrap');
            req.result
              .createObjectStore('queue', { keyPath: 'clientNonce' })
              .createIndex('by-scope', 'scopeId');
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const tx = db.transaction(['messages', 'queue'], 'readwrite');
        tx.objectStore('messages').put(messages, cacheKey);
        tx.objectStore('messages').put([messages[0]], 'other-user:channel:other-scope');
        tx.objectStore('queue').put({
          clientNonce: 'untouched-other-account',
          userId: 'other-user',
          scopeType: 'channel',
          scopeId: 'other-scope',
          body: 'unsent other account',
          attachmentIds: [],
          createdLocal: 1,
          state: 'queued',
        });
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      },
      { cacheKey, messages: [...older, ...latest] },
    );
    await page.goto(address);
    await openRailServer(page, 'Cache Upgrade Server');
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(page.getByText('Legacy visited 099', { exact: true })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async (key) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open('nexus-cache-v1');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          try {
            const tx = db.transaction(['messages', 'messageRecords', 'queue'], 'readonly');
            const get = <T>(req: IDBRequest<T>) =>
              new Promise<T>((resolve, reject) => {
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
              });
            const [legacy, count, otherLegacy, other, queued] = await Promise.all([
              get(tx.objectStore('messages').get(key)),
              get(tx.objectStore('messageRecords').index('by-scope').count(key)),
              get(tx.objectStore('messages').get('other-user:channel:other-scope')),
              get(tx.objectStore('messageRecords').index('by-scope').count('other-user:channel:other-scope')),
              get(tx.objectStore('queue').get('untouched-other-account')),
            ]);
            return {
              version: db.version,
              legacy: !!legacy,
              count,
              otherLegacy: !!otherLegacy,
              other,
              queued: queued && { body: queued.body, sealed: !!queued.sealedText, userId: queued.userId },
            };
          } finally {
            db.close();
          }
        }, cacheKey),
      )
      // 0.68.5: every account's offline copy is kept but sealed with this device's key — the other account's cached
      // message and the words of its unsent one are no longer readable on disk.
      .toEqual({
        version: 3,
        legacy: false,
        count: 100,
        otherLegacy: false,
        other: 1,
        queued: { body: '', sealed: true, userId: 'other-user' },
      });
    await page.route('**/api/**', (route) => route.abort('internetdisconnected'));
    await page.reload();
    await expect(page.getByText('Legacy visited 099', { exact: true })).toBeVisible();
    await page.locator('.message-list').evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(page.getByText('Legacy visited 000', { exact: true })).toBeVisible();
  } finally {
    await browser.close();
    await host.stop();
    removeTestTempDirectory(folder);
  }
});
