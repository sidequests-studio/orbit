import { test, expect, _electron as electron } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens, openServerDialog } from './firstScreens';

const executable = join(process.cwd(), 'release', 'win-unpacked', 'Orbit.exe');
test.skip(!existsSync(executable), 'Run pnpm package:win before testing the packaged app');

test('packaged Windows executable opens its bundled server and UI', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-packaged-'));
  const app = await electron.launch({
    executablePath: executable,
    args: [],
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
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('packaged_owner');
    await page.getByPlaceholder('How others see you').fill('Packaged Owner');
    await page.getByPlaceholder('At least 10 characters').fill('packaged-testing-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Packaged Community');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page.getByPlaceholder(/^Message #/).fill('Sent from the packaged workspace');
    await page.getByPlaceholder(/^Message #/).press('Enter');
    await expect(page.getByText('Sent from the packaged workspace', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText('Sent from the packaged workspace', { exact: true })).toBeVisible();
  } finally {
    await app.close();
    if (resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`))
      rmSync(dataDir, { recursive: true, force: true });
  }
});
