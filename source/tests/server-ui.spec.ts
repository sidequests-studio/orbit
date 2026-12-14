import { test, expect, _electron as electron, request } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  handleFirstScreens,
  openServerDialog,
  openSettingsTopic,
  closeSettings,
  openRailServer,
} from './firstScreens';

test('server options rename persist, own presence is visible, and members see assigned roles', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-server-ui-'));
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
    await page.getByPlaceholder('Your username').fill('serverowner');
    await page.getByPlaceholder('How others see you').fill('Server Owner');
    await page.getByPlaceholder('At least 10 characters').fill('server-owner-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Study Circle');
    await page.getByRole('button', { name: 'Create server' }).click();

    await page.getByRole('button', { name: 'Server options for Study Circle' }).click();
    const options = page.getByRole('dialog', { name: 'Server settings · Study Circle' });
    await options.getByLabel('SERVER NAME').fill('Orbit Crew');
    await options.getByRole('button', { name: 'Save server name' }).click();
    await expect(options).toHaveCount(0);
    await expect(page.locator('.secondary-sidebar .sidebar-title strong')).toHaveText('Orbit Crew');
    await expect(page.locator('.rail-servers .rail-icon[title="Orbit Crew"]')).toBeVisible();
    await page.reload();
    await expect(page.locator('.secondary-sidebar .sidebar-title strong')).toHaveText('Orbit Crew');

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const userSettings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'Account');
    await userSettings.locator('.settings-grid select').selectOption('dnd');
    await closeSettings(page);
    await expect(page.getByRole('status', { name: 'Presence: Do not disturb' })).toContainText('DND');
    await expect(page.locator('[aria-label="Connected to host"]')).toBeAttached();

    const baseURL = new URL(page.url()).origin;
    const serverId = await page.evaluate(async () => {
      const response = await fetch('/api/bootstrap');
      const bootstrap = (await response.json()) as { servers: { id: string }[] };
      return bootstrap.servers[0].id;
    });
    const member = await request.newContext({ baseURL });
    try {
      const registered = await member.post('/api/auth/register', {
        data: {
          username: 'studyfriend',
          displayName: 'Study Friend',
          password: 'study-friend-password',
        },
      });
      expect(registered.ok()).toBeTruthy();
      const invite = await page.evaluate(async (id) => {
        const response = await fetch(`/api/servers/${id}/invites`, { method: 'POST' });
        if (!response.ok) throw new Error('Could not create server invite');
        return ((await response.json()) as { code: string }).code;
      }, serverId);
      expect((await member.post(`/api/invites/${invite}/join`, { data: {} })).ok()).toBeTruthy();

      await page.getByRole('button', { name: 'Manage roles' }).click();
      const roles = page.getByRole('dialog', { name: 'Roles · Orbit Crew' });
      await roles.getByPlaceholder('Moderators').fill('Mentors');
      await roles.getByRole('button', { name: 'Create role' }).click();
      await expect(roles.getByRole('tab', { name: 'Mentors' })).toBeVisible();
      const friendChoice = roles.locator('.role-members .person-choice').filter({ hasText: 'Study Friend' });
      await expect(friendChoice).toBeVisible();
      await friendChoice.locator('input[type="checkbox"]').click();
      await expect(friendChoice.locator('input[type="checkbox"]')).toBeChecked();
      await roles.getByRole('button', { name: 'Close' }).click();

      const friendRow = page.locator('.details-sidebar .member-row').filter({ hasText: 'Study Friend' });
      await expect(friendRow).toBeVisible();
      await expect(friendRow.locator('.custom-role-label')).toHaveText('Mentors');
      await expect(friendRow.locator('.member-role-list')).toContainText('member');

      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page
        .getByRole('dialog', { name: 'Settings', exact: true })
        .getByRole('button', { name: 'Log out' })
        .click();
      await page.getByPlaceholder('Your username').fill('studyfriend');
      await page.getByPlaceholder('At least 10 characters').fill('study-friend-password');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await openRailServer(page, 'Orbit Crew');
      await expect(page.getByRole('button', { name: 'Server options for Orbit Crew' })).toHaveCount(0);
      await expect(
        page
          .locator('.details-sidebar .member-row')
          .filter({ hasText: 'Study Friend' })
          .locator('.custom-role-label'),
      ).toHaveText('Mentors');
      const denied = await page.evaluate(async (id) => {
        const response = await fetch(`/api/servers/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Unauthorized rename' }),
        });
        return response.status;
      }, serverId);
      expect(denied).toBe(403);
    } finally {
      await member.dispose();
    }
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
