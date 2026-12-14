import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens } from './firstScreens';

test('custom branding appears in the chooser, sign-in screen, title, and cached reload', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-branding-ui-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: '',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: dataDir,
      NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
      NEXUS_BRAND_NAME: 'Gather & Friends',
      NEXUS_BRAND_MARK: 'GG',
      NEXUS_BRAND_TAGLINE: 'Your people, your conversations.',
      NEXUS_BRAND_ACCENT: '#FFE633',
    },
  });
  try {
    const chooser = await app.firstWindow();
    await handleFirstScreens(chooser);
    await expect(chooser.getByRole('heading', { name: 'Connect to Gather & Friends' })).toBeVisible();
    await expect(chooser.getByRole('heading', { name: 'Another Gather & Friends server' })).toBeVisible();
    await chooser.getByRole('button', { name: 'Use this computer' }).click();
    await expect.poll(() => app.windows().filter((page) => page.url().startsWith('http')).length).toBe(1);
    const page = app.windows().find((window) => window.url().startsWith('http'))!;
    await expect(page.getByRole('heading', { name: 'Welcome to Gather & Friends' })).toBeVisible();
    await expect(page.getByText('Your people, your conversations.')).toBeVisible();
    // 0.50 dropped the initials badge from the sign-in screen; the brand's colour (black text on yellow) is its accent.
    const colours = await page.locator('.auth-screen').evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.getPropertyValue('--accent'), style.getPropertyValue('--accent-on')].map((value) =>
        value.trim().toLowerCase(),
      );
    });
    expect(colours).toEqual(['#ffe633', '#000000']);
    await expect(page).toHaveTitle('Gather & Friends');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Welcome to Gather & Friends' })).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nexus-branding:v1')!).name)).toBe(
      'Gather & Friends',
    );
    const config = await page.request.get(new URL('/api/branding', page.url()).href);
    expect(config.ok()).toBe(true);
    expect((await config.json()).name).toBe('Gather & Friends');
  } finally {
    await app.close();
    removeTestTempDirectory(dataDir);
  }
});
