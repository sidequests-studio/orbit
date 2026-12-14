import { test, expect, _electron as electron, request } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { handleFirstScreens, openServerDialog, openRailServer, openThread, showChats } from './firstScreens';

test('text drafts survive conversation and thread switches and reload without mixing with edits', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-drafts-'));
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
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('draftowner');
    await page.getByPlaceholder('How others see you').fill('Draft Owner');
    await page.getByPlaceholder('At least 10 characters').fill('draft-owner-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Draft Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    const composer = page.locator('.message-main').getByPlaceholder(/^Message #/);
    await composer.fill('Original message');
    await composer.press('Enter');
    const original = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Original message' });
    await expect(original).toBeVisible();
    await composer.fill('General draft stays put');

    await page.getByRole('button', { name: 'Add channel', exact: true }).click();
    await page.getByPlaceholder('announcements').fill('planning');
    await page
      .getByRole('dialog', { name: 'Create channel' })
      .getByRole('button', { name: 'Create channel' })
      .click();
    await expect(page.getByRole('dialog', { name: 'Create channel' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'planning', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'planning', exact: true }).click();
    await expect(composer).toHaveValue('');
    await composer.fill('Planning draft is separate');
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(composer).toHaveValue('General draft stays put');

    await original.hover();
    await original.getByRole('button', { name: 'More message actions' }).click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    await expect(composer).toHaveValue('Original message');
    await composer.fill('Edit that will be cancelled');
    await composer.press('Escape');
    await expect(composer).toHaveValue('General draft stays put');
    await original.hover();
    await original.getByRole('button', { name: 'More message actions' }).click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    await composer.fill('Edited message');
    await composer.press('Enter');
    const edited = page
      .locator('.message-main .message-row:not(.pending-row)')
      .filter({ hasText: 'Edited message' });
    await expect(edited).toBeVisible();
    await expect(composer).toHaveValue('General draft stays put');

    await openThread(edited);
    const thread = page.getByRole('complementary', { name: 'Thread', exact: true });
    const threadComposer = thread.getByPlaceholder('Reply in thread');
    await threadComposer.fill('Thread draft stays in thread');
    await thread.getByRole('button', { name: 'Close thread' }).click();
    await openThread(edited);
    await expect(threadComposer).toHaveValue('Thread draft stays in thread');
    await expect(composer).toHaveValue('General draft stays put');
    await thread.getByRole('button', { name: 'Close thread' }).click();

    await page.reload();
    await expect(composer).toHaveValue('General draft stays put');
    await openThread(edited);
    await expect(threadComposer).toHaveValue('Thread draft stays in thread');
    await thread.getByRole('button', { name: 'Close thread' }).click();
    await page.getByRole('button', { name: 'planning', exact: true }).click();
    await expect(composer).toHaveValue('Planning draft is separate');
    await composer.press('Enter');
    await expect(
      page.locator('.message-main .message-row:not(.pending-row)').filter({
        hasText: 'Planning draft is separate',
      }),
    ).toBeVisible();
    await expect(composer).toHaveValue('');
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(composer).toHaveValue('General draft stays put');
    await page.getByRole('button', { name: 'planning', exact: true }).click();
    await expect(composer).toHaveValue('');

    const peerContext = await request.newContext({ baseURL: new URL(page.url()).origin });
    const peerIds: string[] = [];
    try {
      for (const [username, displayName] of [
        ['draftpeerone', 'Draft Peer One'],
        ['draftpeertwo', 'Draft Peer Two'],
      ]) {
        const registration = await peerContext.post('/api/auth/register', {
          data: { username, displayName, password: 'draft-peer-password' },
        });
        expect(registration.ok()).toBeTruthy();
        peerIds.push(((await registration.json()) as { user: { id: string } }).user.id);
        // Friends first: on the PC app's own server you message friends and people you share a server with.
        expect(
          (await peerContext.post('/api/friends/requests', { data: { username: 'draftowner' } })).ok(),
        ).toBeTruthy();
      }
    } finally {
      await peerContext.dispose();
    }
    await page.evaluate(
      async ([first, second]) => {
        for (const id of [first, second]) {
          const accepted = await fetch(`/api/friends/${id}/accept`, { method: 'POST' });
          if (!accepted.ok) throw new Error(`Could not accept the friend request: ${accepted.status}`);
        }
        for (const [userIds, name] of [
          [[first], undefined],
          [[first, second], 'Draft Group'],
        ] as const) {
          const response = await fetch('/api/conversations', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userIds, name }),
          });
          if (!response.ok) throw new Error('Could not create draft test conversation');
        }
      },
      peerIds as [string, string],
    );
    await page.reload();
    await showChats(page);
    const directMessage = page
      .locator('.secondary-sidebar .nav-row-wrap')
      .filter({ hasText: 'Draft Peer One' })
      .locator('button.nav-row');
    const groupMessage = page
      .locator('.secondary-sidebar .nav-row-wrap')
      .filter({ hasText: 'Draft Group' })
      .locator('button.nav-row');
    const dmComposer = page.getByPlaceholder('Message conversation');
    await directMessage.click();
    await dmComposer.fill('Private DM draft');
    await groupMessage.click();
    await expect(dmComposer).toHaveValue('');
    await dmComposer.fill('Group DM draft');
    await directMessage.click();
    await expect(dmComposer).toHaveValue('Private DM draft');
    await page.reload();
    await expect(dmComposer).toHaveValue('Private DM draft');
    await groupMessage.click();
    await expect(dmComposer).toHaveValue('Group DM draft');
    await openRailServer(page, 'Draft Server');
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(composer).toHaveValue('General draft stays put');

    await page.getByRole('button', { name: 'Settings' }).click();
    await page
      .getByRole('dialog', { name: 'Settings', exact: true })
      .getByRole('button', { name: 'Log out' })
      .click();
    await page.getByPlaceholder('Your username').fill('draftowner');
    await page.getByPlaceholder('At least 10 characters').fill('draft-owner-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await openRailServer(page, 'Draft Server');
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(composer).toHaveValue('');
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a text draft survives closing and reopening the Windows app', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-draft-restart-'));
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (!address || typeof address === 'string') {
        probe.close();
        reject(new Error('Could not reserve a local port'));
        return;
      }
      probe.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
  const launch = () =>
    electron.launch({
      args: ['.'],
      env: {
        ...process.env,
        NEXUS_DESKTOP_CONNECTION: 'local',
        NEXUS_PORT: String(port),
        NEXUS_DATA_DIR: dataDir,
        NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
        NEXUS_LOG_LEVEL: 'error',
      },
    });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('draftrestart');
    await page.getByPlaceholder('How others see you').fill('Draft Restart');
    await page.getByPlaceholder('At least 10 characters').fill('draft-restart-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Restart Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page.getByPlaceholder(/^Message #/).fill('Still here after restart');

    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await handleFirstScreens(reopened);
    await expect(reopened.getByPlaceholder(/^Message #/)).toHaveValue('Still here after restart');
  } finally {
    await app.close().catch(() => {});
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('draft save warning returns after storage recovers and fails again', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-draft-storage-'));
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
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('draftstorage');
    await page.getByPlaceholder('How others see you').fill('Draft Storage');
    await page.getByPlaceholder('At least 10 characters').fill('draft-storage-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Storage Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    await page.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      let draftWrites = 0;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('nexus-draft:v1:') && ++draftWrites !== 2)
          throw new DOMException('Storage unavailable', 'QuotaExceededError');
        return setItem.call(this, key, value);
      };
    });
    const composer = page.getByPlaceholder(/^Message #/);
    const warning = page.locator('.toast');
    await composer.fill('First unsaved attempt');
    await expect(warning).toHaveText(
      'This device could not save your draft. Copy it before leaving this conversation.',
    );
    await composer.fill('Recovered draft');
    await expect(warning).toBeHidden();
    await composer.fill('Another unsaved attempt');
    await expect(warning).toHaveText(
      'This device could not save your draft. Copy it before leaving this conversation.',
    );
    await page.reload();
    await expect(composer).toHaveValue('Recovered draft');
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
