import { test, expect, _electron as electron, request } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, openRailServer } from './firstScreens';

test('right sidebar finds older thread files and pages through message activity', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-details-'));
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
    await page.getByPlaceholder('Your username').fill('detailsowner');
    await page.getByPlaceholder('How others see you').fill('Details Owner');
    await page.getByPlaceholder('At least 10 characters').fill('details-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Details Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    // Shared files open from the chat's More menu; the Activity tab lists pings, calls and polls (0.53).
    const membersTab = page.getByRole('tab', { name: 'Members' });
    const activityTab = page.getByRole('tab', { name: 'Activity' });
    const files = page.getByRole('region', { name: 'Shared files' });
    const openFiles = async () => {
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Shared files' }).click();
    };
    await openFiles();
    await expect(files.getByText('Files and pictures shared here will show up here.')).toBeVisible();
    await files.getByRole('button', { name: 'Close shared files' }).click();
    await activityTab.click();
    await expect(page.getByText('Pings, calls and polls in this chat show up here.')).toBeVisible();

    const origin = new URL(page.url()).origin;
    const transport = await request.newContext({
      baseURL: origin,
      storageState: await page.context().storageState(),
    });
    try {
      await page.goto('about:blank');
      const bootstrapResponse = await transport.get('/api/bootstrap');
      expect(bootstrapResponse.ok()).toBeTruthy();
      const bootstrap = (await bootstrapResponse.json()) as {
        servers: { channels: { id: string; name: string }[] }[];
      };
      const channelId = bootstrap.servers[0].channels.find((channel) => channel.name === 'general')?.id;
      expect(channelId).toBeTruthy();

      async function send(path: string, body: string, attachmentIds: string[] = []) {
        const response = await transport.post(path, {
          data: { body, attachmentIds, clientNonce: crypto.randomUUID() },
        });
        expect(response.ok(), `Could not seed message: ${response.status()}`).toBeTruthy();
        return (await response.json()) as { id: string };
      }

      const root = await send(`/api/messages/channel/${channelId}`, 'Archive root');
      const uploadResponse = await transport.post('/api/uploads', {
        multipart: {
          file: { name: 'archive.txt', mimeType: 'text/plain', buffer: Buffer.from('historical file') },
        },
      });
      expect(uploadResponse.ok(), `Could not seed attachment: ${uploadResponse.status()}`).toBeTruthy();
      const upload = (await uploadResponse.json()) as { id: string };
      // Pings, so they count as activity.
      await send(`/api/threads/${root.id}`, '@everyone Archive marker in an old thread reply', [upload.id]);
      for (let index = 0; index < 55; index++) {
        await send(`/api/messages/channel/${channelId}`, `@everyone Recent activity ${index}`);
      }
    } finally {
      await transport.dispose();
    }

    await page.goto(origin);
    await openRailServer(page, 'Details Server');
    await openFiles();
    const archivedFile = files.getByRole('link', { name: 'archive.txt' });
    await expect(archivedFile).toBeVisible();
    await expect(archivedFile).toHaveAttribute('download', 'archive.txt');
    await files.getByRole('button', { name: 'Close shared files' }).click();

    await membersTab.click();
    await page.keyboard.press('ArrowRight');
    await expect(activityTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.activity-card')).toHaveCount(30);
    await expect(page.getByText('Archive marker in an old thread reply')).toHaveCount(0);
    await page.getByRole('button', { name: 'Load older activity' }).click();
    const archivedActivity = page
      .locator('.activity-card')
      .filter({ hasText: 'Archive marker in an old thread reply' });
    await expect(archivedActivity).toBeVisible();
    await archivedActivity.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(archivedActivity.locator('.activity-detail')).toContainText(
      'Archive marker in an old thread reply',
    );
    await expect(archivedActivity.locator('.activity-detail')).toBeVisible();
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
