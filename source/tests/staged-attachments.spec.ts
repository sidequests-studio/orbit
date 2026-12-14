import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, openRailServer } from './firstScreens';

async function startAccount(username: string) {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-staged-attachments-'));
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
  await page.getByPlaceholder('How others see you').fill('Staged Attachment Tester');
  await page.getByPlaceholder('At least 10 characters').fill('staged-attachment-password');
  await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
  await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
  await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
  await page.getByRole('button', { name: 'Create account' }).click();
  await openServerDialog(page);
  await page.getByPlaceholder('My community').fill('Attachment Server');
  await page.getByRole('button', { name: 'Create server' }).click();
  return { app, page, dataDir };
}

test('staged file bytes survive channel switches and reload, then clear on send or discard', async () => {
  const { app, page, dataDir } = await startAccount('stagedowner');
  try {
    await page.getByRole('button', { name: 'Add channel', exact: true }).click();
    await page.getByPlaceholder('announcements').fill('planning');
    await page
      .getByRole('dialog', { name: 'Create channel' })
      .getByRole('button', { name: 'Create channel' })
      .click();

    const staged = page.locator('.message-main .staged-files');
    const input = page.locator('.message-main input[type="file"]');
    await page.route('**/api/uploads', (route) => route.abort());
    await input.setInputFiles({
      name: 'offline-draft.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Persisted offline file bytes\n'),
    });
    await expect(staged).toContainText('offline-draft.txt');
    await expect(staged).toContainText('Waiting to upload');
    await page.getByRole('button', { name: 'planning', exact: true }).click();
    await expect(staged).toHaveCount(0);
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(staged).toContainText('offline-draft.txt');

    await page.unroute('**/api/uploads');
    await page.reload();
    await expect(staged).toContainText('offline-draft.txt');
    await expect(staged).toContainText('Waiting to upload');
    await page.getByPlaceholder(/^Message #/).fill('Restored attachment');
    await page.getByRole('button', { name: 'Send message' }).click();
    const sent = page.locator('.message-main .message-row:not(.pending-row)').filter({
      hasText: 'Restored attachment',
    });
    const attachment = sent.getByRole('link', { name: /offline-draft\.txt/ });
    await expect(attachment).toBeVisible();
    // Files in an encrypted channel are opened on this device into blob: addresses the page itself may not fetch
    // (Orbit allows fetching only from its server): the text preview shows what arrived.
    await expect(sent.getByLabel('Contents of offline-draft.txt')).toContainText(
      'Persisted offline file bytes',
    );
    await expect(staged).toHaveCount(0);
    await page.reload();
    await expect(staged).toHaveCount(0);

    await input.setInputFiles({
      name: 'discard-me.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Never send this file'),
    });
    await expect(staged).toContainText('discard-me.txt');
    await page.getByRole('button', { name: 'planning', exact: true }).click();
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(staged).toContainText('discard-me.txt');
    await staged.getByRole('button', { name: 'Remove discard-me.txt' }).click();
    await expect(staged).toHaveCount(0);
    await page.reload();
    await expect(staged).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('failed local attachment storage is visible and account switch removes saved files', async () => {
  const { app, page, dataDir } = await startAccount('stagedstorage');
  try {
    await page.evaluate(() => {
      const original = Cache.prototype.put;
      Cache.prototype.put = async function (request, response) {
        const url = typeof request === 'string' ? request : request.url;
        if (url.includes('/__nexus_staged_attachments_v1/'))
          throw new DOMException('Storage unavailable', 'QuotaExceededError');
        return original.call(this, request, response);
      };
    });
    const staged = page.locator('.message-main .staged-files');
    const input = page.locator('.message-main input[type="file"]');
    await input.setInputFiles({
      name: 'not-stored.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Must not appear as staged'),
    });
    // 0.53 (#40): when this device can't store it, the file stays staged in memory while Orbit runs...
    await expect(staged).toContainText('not-stored.txt');

    // ...and isn't kept after a reload.
    await page.reload();
    await expect(staged).toHaveCount(0);
    await input.setInputFiles({
      name: 'cleared-on-switch.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Private attachment data'),
    });
    await expect(staged).toContainText('cleared-on-switch.txt');
    await page.getByRole('button', { name: 'Settings' }).click();
    await page
      .getByRole('dialog', { name: 'Settings', exact: true })
      .getByRole('button', { name: 'Log out' })
      .click();
    await page.getByPlaceholder('Your username').fill('stagedstorage');
    await page.getByPlaceholder('At least 10 characters').fill('staged-attachment-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await openRailServer(page, 'Attachment Server');
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(staged).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('an unreadable staged file can be deliberately discarded to restore sending', async () => {
  const { app, page, dataDir } = await startAccount('stagedcorrupt');
  try {
    const staged = page.locator('.message-main .staged-files');
    await page.route('**/api/uploads', (route) => route.abort());
    await page.locator('.message-main input[type="file"]').setInputFiles({
      name: 'corrupt-me.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Cannot restore this staged copy'),
    });
    await expect(staged).toContainText('Waiting to upload');
    await page.evaluate(async () => {
      const cache = await caches.open('nexus-staged-attachments-v1');
      const request = (await cache.keys()).find((key) => key.url.includes('/__nexus_staged_attachments_v1/'));
      if (!request) throw new Error('Staged file not found');
      await cache.put(request, new Response('corrupted', { headers: { 'x-nexus-attachment': '%' } }));
    });
    await page.reload();
    const alert = page.locator('.message-main .composer-staged-notice[role="alert"]');
    await expect(alert).toContainText('Could not restore staged attachments');
    await page.getByPlaceholder(/^Message #/).fill('After recovery');
    await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
    await alert.getByRole('button', { name: 'Discard staged files' }).click();
    await expect(alert).toHaveCount(0);
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({ hasText: 'After recovery' }),
    ).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
