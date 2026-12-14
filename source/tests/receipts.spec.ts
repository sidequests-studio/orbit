import { test, expect, chromium } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { BIRTH_DATE, passFirstScreens } from './firstScreens';

test('direct messages move from sent to delivered to read only after recipient fetch and view', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-receipts-'));
  const server = await createNexusServer({ dataDir, staticDir: join(process.cwd(), 'dist'), port: 0 });
  const address = await server.start();
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  try {
    const sender = await browser.newContext({ baseURL: address });
    const recipient = await browser.newContext({ baseURL: address });
    await sender.request.post('/api/auth/register', {
      data: {
        username: 'receiptsender',
        displayName: 'Receipt Sender',
        password: 'sender-password-123',
        birthDate: BIRTH_DATE,
      },
    });
    const registered = await recipient.request.post('/api/auth/register', {
      data: {
        username: 'receiptviewer',
        displayName: 'Receipt Viewer',
        password: 'viewer-password-123',
        birthDate: BIRTH_DATE,
      },
    });
    const recipientId = ((await registered.json()) as { user: { id: string } }).user.id;
    expect(
      (await sender.request.post('/api/conversations', { data: { userIds: [recipientId] } })).ok(),
    ).toBeTruthy();

    const senderPage = await sender.newPage();
    await senderPage.goto('/');
    await passFirstScreens(senderPage);
    await senderPage.getByPlaceholder('Message conversation').fill('Receipt lifecycle');
    await senderPage.getByRole('button', { name: 'Send message' }).click();
    const message = senderPage.locator('.message-main .message-row').filter({ hasText: 'Receipt lifecycle' });
    // Feedback 3: the receipt is a coloured dot; its state is in data-state.
    await expect(message.locator('.receipt-dot')).toHaveAttribute('data-state', 'sent');

    await recipient.addInitScript(() => {
      const state = window as typeof window & { nexusTestHidden?: boolean };
      state.nexusTestHidden = true;
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => state.nexusTestHidden,
      });
    });
    const recipientPage = await recipient.newPage();
    await recipientPage.goto('/');
    await passFirstScreens(recipientPage);
    await expect(recipientPage.getByText('Receipt lifecycle')).toBeVisible();
    await expect(message.locator('.receipt-dot')).toHaveAttribute('data-state', 'delivered');

    await recipientPage.evaluate(() => {
      (window as typeof window & { nexusTestHidden?: boolean }).nexusTestHidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(message.locator('.receipt-dot')).toHaveAttribute('data-state', 'read');
    await sender.close();
    await recipient.close();
  } finally {
    await browser.close();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
