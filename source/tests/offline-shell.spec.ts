import { test, expect, chromium } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { handleFirstScreens } from './firstScreens';

test('a previously opened browser client reopens its shell offline', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-offline-shell-'));
  const server = await createNexusServer({ dataDir, staticDir: join(process.cwd(), 'dist'), port: 0 });
  const address = await server.start();
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  try {
    const context = await browser.newContext({ baseURL: address });
    const registered = await context.request.post('/api/auth/register', {
      data: { username: 'offlineuser', displayName: 'Offline User', password: 'test-password-123' },
    });
    expect(registered.ok()).toBe(true);
    const page = await context.newPage();
    await handleFirstScreens(page);
    await page.goto('/');
    await expect(page.getByText('Direct messages', { exact: true }).first()).toBeVisible();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await expect
      .poll(() => page.evaluate(async () => !!(await caches.match('/emoji-catalog.json'))))
      .toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByText('Direct messages', { exact: true }).first()).toBeVisible();
    const offlineEmojiCount = await page.evaluate(
      async () => (await (await fetch('/emoji-catalog.json')).json()).entries.length,
    );
    expect(offlineEmojiCount).toBeGreaterThan(3900);
    await context.close();
  } finally {
    await browser.close();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('cached media works offline and is removed when online access is revoked', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-media-cache-'));
  const server = await createNexusServer({ dataDir, staticDir: join(process.cwd(), 'dist'), port: 0 });
  const address = await server.start();
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  try {
    const context = await browser.newContext({ baseURL: address });
    expect(
      (
        await context.request.post('/api/auth/register', {
          data: { username: 'mediauser', displayName: 'Media User', password: 'test-password-123' },
        })
      ).ok(),
    ).toBe(true);
    const created = (await (
      await context.request.post('/api/servers', { data: { name: 'Private server' } })
    ).json()) as { channelId: string };
    const uploaded = (await (
      await context.request.post('/api/uploads', {
        multipart: {
          file: { name: 'private.txt', mimeType: 'text/plain', buffer: Buffer.from('Private media') },
        },
      })
    ).json()) as { id: string };
    const sent = (await (
      await context.request.post(`/api/messages/channel/${created.channelId}`, {
        data: { body: 'Attached file', attachmentIds: [uploaded.id], clientNonce: crypto.randomUUID() },
      })
    ).json()) as { id: string };
    const page = await context.newPage();
    await handleFirstScreens(page);
    await page.goto('/');
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.reload();
    await expect(page.getByText('Direct messages', { exact: true }).first()).toBeVisible();
    // Past the browser's own cache: since 0.55 a file is kept there for a year (files never change), so only a fresh
    // request shows what the server and the offline copy do.
    const status = () =>
      page.evaluate(
        async (id) => (await fetch(`/api/attachments/${id}`, { cache: 'no-store' })).status,
        uploaded.id,
      );
    expect(await status()).toBe(200);
    await context.setOffline(true);
    expect(await status()).toBe(200);
    await context.setOffline(false);
    expect((await context.request.delete(`/api/messages/${sent.id}`)).ok()).toBe(true);
    expect(await status()).toBe(404);
    await context.setOffline(true);
    expect(await status()).toBe(503);
    await context.close();
  } finally {
    await browser.close();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
