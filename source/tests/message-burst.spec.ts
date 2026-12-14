import { test, expect, chromium, request } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { passFirstScreens } from './firstScreens';

test('an open conversation keeps up with a burst without exhausting the receiving account', async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-message-burst-'));
  const host = await createNexusServer({ dataDir, port: 0, staticDir: join(process.cwd(), 'dist') });
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  const peer = await request.newContext();
  const limited: string[] = [];
  const reads: string[] = [];
  try {
    const address = await host.start();
    await page.goto(address);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('burst_receiver');
    await page.getByPlaceholder('How others see you').fill('Burst Receiver');
    await page.getByPlaceholder('At least 10 characters').fill('burst-receiver-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await passFirstScreens(page);
    const registration = await peer.post(`${address}/api/auth/register`, {
      data: { username: 'burst_sender', displayName: 'Burst Sender', password: 'burst-sender-password' },
    });
    expect(registration.ok()).toBe(true);
    const sender = (await registration.json()).user as { id: string };
    const conversation = await page.evaluate(async (userId) => {
      const response = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: [userId] }),
      });
      if (!response.ok) throw new Error(`Conversation failed: ${response.status}`);
      return (await response.json()) as { id: string };
    }, sender.id);
    // Without servers Orbit opens on the chats, with the direct messages listed (no button to get there).
    await page.locator('.dm-row').filter({ hasText: 'Burst Sender' }).click();
    await expect(page.getByPlaceholder('Message conversation')).toBeVisible();
    // Connection health only shows when something is wrong; the connected status is there, hidden.
    await expect(
      page.getByRole('status', { name: 'Connected to host', exact: true, includeHidden: true }),
    ).toBeAttached();
    page.on('response', (response) => {
      if (!new URL(response.url()).pathname.startsWith('/api/')) return;
      if (response.status() === 429) limited.push(response.url());
      if (response.request().method() === 'GET') reads.push(new URL(response.url()).pathname);
    });
    for (let index = 0; index < 100; index++) {
      const response = await peer.post(`${address}/api/messages/conversation/${conversation.id}`, {
        data: { body: `Burst message ${String(index).padStart(3, '0')}`, clientNonce: randomUUID() },
      });
      expect(response.ok(), `Sender message ${index}: ${response.status()}`).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    console.log(`Receiver GET requests during 100 messages: ${reads.length}`);
    console.log(
      Object.fromEntries(
        [...new Set(reads)].map((path) => [path, reads.filter((item) => item === path).length]),
      ),
    );
    expect(limited.length, 'Receiver requests must not hit the account limit.').toBe(0);
    await expect(page.getByText('Burst message 099', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => page.locator('.message-main .message-row.grouped').count()).toBeGreaterThan(0);
    for (let index = 100; index < 200; index++) {
      const response = await peer.post(`${address}/api/messages/conversation/${conversation.id}`, {
        data: { body: `Burst message ${String(index).padStart(3, '0')}`, clientNonce: randomUUID() },
      });
      expect(response.ok(), `Sustained message ${index}: ${response.status()}`).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    await expect(page.getByText('Burst message 199', { exact: true })).toBeVisible({ timeout: 15_000 });
    expect(limited.length, 'Sustained receiving must not exhaust the account.').toBe(0);
    console.log(`Receiver GET requests after the sustained stream: ${reads.length}`);
    const history = await peer.get(`${address}/api/messages/conversation/${conversation.id}`);
    expect(history.ok()).toBe(true);
    const latest = (await history.json()).messages as { id: string; body: string }[];
    const all = [...latest];
    while (all.length < 200) {
      const older = await peer.get(
        `${address}/api/messages/conversation/${conversation.id}?before=${all[0].id}`,
      );
      expect(older.ok()).toBe(true);
      all.unshift(...(await older.json()).messages);
    }
    expect(new Set(all.map((message) => message.id)).size).toBe(200);
    expect(all.map((message) => message.body)).toEqual(
      Array.from({ length: 200 }, (_, index) => `Burst message ${String(index).padStart(3, '0')}`),
    );
  } finally {
    await peer.dispose();
    await browser.close();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
