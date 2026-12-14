import { expect, test, _electron as electron } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';

test('invite-only host shows the code field and accepts a one-use invitation', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-invite-ui-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: dataDir,
      NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
      NEXUS_REGISTRATION_MODE: 'invite',
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await expect(page.getByLabel('INVITATION CODE')).toBeVisible();
    await page.getByPlaceholder('Your username').fill('invitedfriend');
    await page.getByPlaceholder('How others see you').fill('Invited Friend');
    await page.getByPlaceholder('At least 10 characters').fill('test-password-123');
    await page.getByLabel('INVITATION CODE').fill('invalid');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Invalid or expired invitation code')).toBeVisible();

    const output = execFileSync(
      process.execPath,
      [resolve('scripts/create-registration-invite.mjs'), dataDir, '--hours', '1'],
      { encoding: 'utf8' },
    );
    const code = output.match(/Invitation code: ([A-Za-z0-9_-]{43})/)?.[1];
    expect(code).toBeTruthy();
    await page.getByLabel('INVITATION CODE').fill(code!);
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Direct messages', { exact: true }).first()).toBeVisible();
  } finally {
    await app.close();
    removeTestTempDirectory(dataDir);
  }
});
