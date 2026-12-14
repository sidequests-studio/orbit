import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, openSettingsTopic, waitForSettingsSaved } from './firstScreens';

test('call device settings persist and closing Settings stops its local camera preview', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-media-settings-'));
  const app = await electron.launch({
    args: ['.', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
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
    await page.getByPlaceholder('Your username').fill('mediapreferences');
    await page.getByPlaceholder('How others see you').fill('Media Preferences');
    await page.getByPlaceholder('At least 10 characters').fill('media-settings-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'Voice & video');
    await settings.getByRole('button', { name: 'Test camera', exact: true }).click();
    const preview = settings.getByLabel('Local camera preview');
    await expect(preview).toBeVisible();
    await expect
      .poll(() => preview.evaluate((element: HTMLVideoElement) => element.videoWidth))
      .toBeGreaterThan(0);
    const firstTrack = await preview.evaluateHandle(
      (element: HTMLVideoElement) => (element.srcObject as MediaStream).getVideoTracks()[0],
    );
    const cameraId = await firstTrack.evaluate((track) => track.getSettings().deviceId);
    expect(cameraId).toBeTruthy();
    await settings.getByRole('button', { name: 'Stop camera test' }).click();
    await expect.poll(() => firstTrack.evaluate((track) => track.readyState)).toBe('ended');
    await settings.getByRole('button', { name: 'Refresh devices' }).click();
    await settings.getByLabel('Camera', { exact: true }).selectOption(cameraId!);
    await settings.getByLabel('Camera quality').selectOption('1080p');
    await settings.getByLabel('Call output volume').press('Home');
    await settings.getByLabel('Call output volume').press('ArrowRight');
    await settings.getByLabel('Screen-sharing quality').selectOption('low');
    await settings.getByLabel('Request system audio when sharing').uncheck();
    await waitForSettingsSaved(page);
    await settings.getByRole('button', { name: 'Test camera', exact: true }).click();
    await expect(preview).toBeVisible();
    const secondTrack = await preview.evaluateHandle(
      (element: HTMLVideoElement) => (element.srcObject as MediaStream).getVideoTracks()[0],
    );
    expect(await secondTrack.evaluate((track) => track.getSettings().deviceId)).toBe(cameraId);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => secondTrack.evaluate((track) => track.readyState)).toBe('ended');

    await page.reload();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await openSettingsTopic(page, 'Voice & video');
    await expect(settings.getByLabel('Camera', { exact: true })).toHaveValue(cameraId!);
    await expect(settings.getByLabel('Camera quality')).toHaveValue('1080p');
    await expect(settings.getByLabel('Call output volume')).toHaveValue('1');
    await expect(settings.getByLabel('Screen-sharing quality')).toHaveValue('low');
    await expect(settings.getByLabel('Request system audio when sharing')).not.toBeChecked();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 600));
    await settings.getByLabel('Microphone', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve('../../work/media-settings-800.png') });
    await settings.getByRole('button', { name: 'Reset call settings' }).click();
    await waitForSettingsSaved(page);
    await expect(settings.getByLabel('Camera', { exact: true })).toHaveValue('');
    await expect(settings.getByLabel('Call output volume')).toHaveValue('100');
    await expect(settings.getByLabel('Screen-sharing quality')).toHaveValue('balanced');
  } finally {
    await app.close();
    removeTestTempDirectory(dataDir);
  }
});
