import { test, expect, _electron as electron, request } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleFirstScreens, openServerDialog, confirmInApp } from './firstScreens';

test('admins can inspect and revoke invite codes before they are used', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-invites-'));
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
    await page.getByPlaceholder('Your username').fill('inviteowner');
    await page.getByPlaceholder('How others see you').fill('Invite Owner');
    await page.getByPlaceholder('At least 10 characters').fill('invite-owner-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Invite Server');
    await page.getByRole('button', { name: 'Create server' }).click();

    await page.getByRole('button', { name: 'Manage invite codes' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invites · Invite Server' });
    await expect(dialog.getByText('No invite codes yet.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Generate invite code' }).click();
    const code = (await dialog.locator('.invite-details code').textContent())!;
    expect(code).toMatch(/^[A-F0-9]{32}$/);
    await expect(dialog.getByText('Active')).toBeVisible();
    await expect(dialog.getByText('20 uses left', { exact: false })).toBeVisible();
    await dialog.getByRole('button', { name: `Copy ${code}` }).click();
    await expect(page.getByText(`Invite ${code} copied`)).toBeVisible();

    await dialog.getByRole('button', { name: `Revoke ${code}` }).click();
    await confirmInApp(page, `Revoke invite ${code}?`, 'Revoke');
    await expect(dialog.locator('.invite-details code')).toHaveCount(0);
    await expect(page.getByText(`Invite ${code} revoked`)).toBeVisible();

    const member = await request.newContext({ baseURL: new URL(page.url()).origin });
    try {
      await member.post('/api/auth/register', {
        data: { username: 'invitemember', displayName: 'Invite Member', password: 'invite-member-password' },
      });
      const joinResponse = await member.post(`/api/invites/${code}/join`, { data: {} });
      expect(joinResponse.status()).toBe(404);
    } finally {
      await member.dispose();
    }
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
