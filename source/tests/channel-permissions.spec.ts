import { test, expect, _electron as electron, request } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, confirmInApp, openRailServer } from './firstScreens';

test('an admin assigns a role that can view a private channel but cannot send', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-permissions-'));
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
    await page.getByPlaceholder('Your username').fill('permissionowner');
    await page.getByPlaceholder('How others see you').fill('Permission Owner');
    await page.getByPlaceholder('At least 10 characters').fill('permission-owner-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Permission Server');
    await page.getByRole('button', { name: 'Create server' }).click();
    const baseURL = new URL(page.url()).origin;
    const serverId = await page.evaluate(async () => {
      const response = await fetch('/api/bootstrap');
      const data = (await response.json()) as { servers: { id: string }[] };
      return data.servers[0].id;
    });

    await page.getByRole('button', { name: 'Manage roles' }).click();
    const roles = page.getByRole('dialog', { name: 'Roles · Permission Server' });
    await roles.getByPlaceholder('Moderators').fill('Readers');
    await roles.getByRole('button', { name: 'Create role' }).click();
    await expect(roles.getByRole('tab', { name: 'Readers' })).toBeVisible();
    await roles.getByRole('button', { name: 'Close' }).click();

    await page.getByRole('button', { name: 'Add channel' }).first().click();
    const createChannel = page.getByRole('dialog', { name: 'Create channel' });
    await createChannel.getByPlaceholder('announcements').fill('staff');
    await createChannel.getByLabel('Private channel').check();
    await createChannel.getByRole('button', { name: 'Create channel' }).click();
    await expect(createChannel).toHaveCount(0);
    await expect(page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'staff' })).toBeVisible();
    await page.locator('.secondary-sidebar .nav-row-wrap').filter({ hasText: 'staff' }).hover();
    const manageStaff = page.getByRole('button', { name: 'Manage staff' });
    const menuHitArea = await manageStaff.boundingBox();
    expect(menuHitArea?.width).toBeGreaterThanOrEqual(28);
    expect(menuHitArea?.height).toBeGreaterThanOrEqual(28);
    await manageStaff.click();
    await page.getByRole('menuitem', { name: 'Permissions' }).click();
    const permissions = page.getByRole('dialog', { name: 'Permissions · staff' });
    await expect(permissions.getByLabel('VIEW CHANNEL')).toHaveValue('deny');
    const roleId = await page.evaluate(async (id) => {
      const response = await fetch(`/api/servers/${id}/roles`);
      const roles = (await response.json()) as { id: string; name: string }[];
      return roles.find((role) => role.name === 'Readers')!.id;
    }, serverId);
    await permissions.getByLabel('APPLY TO').selectOption(`role:${roleId}`);
    await permissions.getByLabel('VIEW CHANNEL').selectOption('allow');
    await expect(permissions.getByLabel('VIEW CHANNEL')).toHaveValue('allow');
    await permissions.getByLabel('SEND MESSAGES').selectOption('deny');
    await expect(permissions.getByLabel('SEND MESSAGES')).toHaveValue('deny');
    await permissions.getByRole('button', { name: 'Close' }).click();

    const member = await request.newContext({ baseURL });
    try {
      const registered = await member.post('/api/auth/register', {
        data: {
          username: 'permissionmember',
          displayName: 'Permission Member',
          password: 'permission-member-password',
        },
      });
      expect(registered.ok()).toBeTruthy();
      const memberId = ((await registered.json()) as { user: { id: string } }).user.id;
      const invite = await page.evaluate(async (id) => {
        const response = await fetch(`/api/servers/${id}/invites`, { method: 'POST' });
        return ((await response.json()) as { code: string }).code;
      }, serverId);
      expect((await member.post(`/api/invites/${invite}/join`, { data: {} })).ok()).toBeTruthy();
      const hidden = (await (await member.get('/api/bootstrap')).json()) as {
        servers: { channels: { name: string }[] }[];
      };
      expect(hidden.servers[0].channels.some((channel) => channel.name === 'staff')).toBe(false);

      await expect
        .poll(() =>
          page.evaluate(async (id) => {
            const response = await fetch(`/api/servers/${id}/members`);
            const members = (await response.json()) as { user: { displayName: string } }[];
            return members.map((member) => member.user.displayName);
          }, serverId),
        )
        .toContain('Permission Member');

      await page.locator('.details-sidebar .member-row').filter({ hasText: 'Permission Member' }).hover();
      await page.getByRole('button', { name: 'Options for Permission Member', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Ban', exact: true }).click();
      const banDialog = page.getByRole('dialog', { name: 'Ban Permission Member' });
      await banDialog.getByLabel('REASON (OPTIONAL)').fill('UI moderation check');
      await banDialog.getByRole('button', { name: 'Confirm ban' }).click();
      await expect(banDialog).toBeHidden();
      expect((await member.post(`/api/invites/${invite}/join`, { data: {} })).status()).toBe(403);
      await page.getByRole('button', { name: 'Server options for Permission Server' }).click();
      const settings = page.getByRole('dialog', { name: 'Server settings · Permission Server' });
      await expect(settings.getByRole('region', { name: 'Banned members' })).toContainText(
        'UI moderation check',
      );
      await settings.getByRole('button', { name: 'Unban Permission Member' }).click();
      await confirmInApp(page, 'Unban Permission Member?', 'Unban');
      await expect(settings.getByRole('region', { name: 'Banned members' })).toContainText(
        'No banned members.',
      );
      await settings.getByRole('button', { name: 'Close' }).click();
      expect((await member.post(`/api/invites/${invite}/join`, { data: {} })).ok()).toBeTruthy();
      await page.getByRole('button', { name: 'Manage roles' }).click();
      await expect(roles.getByText('Permission Member')).toBeVisible();
      const memberChoice = roles
        .locator('.role-members .person-choice')
        .filter({ hasText: 'Permission Member' });
      await memberChoice.locator('input[type="checkbox"]').click();
      await expect
        .poll(() =>
          page.evaluate(
            async ({ serverId, roleId, memberId }) => {
              const response = await fetch(`/api/servers/${serverId}/roles`);
              const roles = (await response.json()) as { id: string; memberIds: string[] }[];
              return roles.find((role) => role.id === roleId)?.memberIds.includes(memberId);
            },
            { serverId, roleId, memberId },
          ),
        )
        .toBe(true);
      await expect(memberChoice.locator('input[type="checkbox"]')).toBeChecked();
      await roles.getByRole('button', { name: 'Close' }).click();
      await expect
        .poll(async () => {
          const data = (await (await member.get('/api/bootstrap')).json()) as {
            servers: { channels: { name: string; canView: boolean; canSend: boolean }[] }[];
          };
          const staff = data.servers[0].channels.find((channel) => channel.name === 'staff');
          return staff && { name: staff.name, canView: staff.canView, canSend: staff.canSend };
        })
        .toEqual({
          name: 'staff',
          canView: true,
          canSend: false,
        });

      await page.getByRole('button', { name: 'Settings' }).click();
      await page
        .getByRole('dialog', { name: 'Settings', exact: true })
        .getByRole('button', { name: 'Log out' })
        .click();
      await page.getByPlaceholder('Your username').fill('permissionmember');
      await page.getByPlaceholder('At least 10 characters').fill('permission-member-password');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await openRailServer(page, 'Permission Server');
      await page.getByRole('button', { name: 'staff', exact: true }).click();
      await expect(
        page.getByText('You can read this channel, but you do not have permission to send messages.'),
      ).toBeVisible();
      await expect(page.getByPlaceholder(/^Message #/)).toHaveCount(0);
    } finally {
      await member.dispose();
    }
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
