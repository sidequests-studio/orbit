// 0.80: the built app itself (not `electron .`) starts, runs its own server and shows the sign-in screen. Made for
// the Mac build on GitHub's Mac runner (.github/workflows/apple.yml), which has no Mac to try it on otherwise, and
// (1.1) the Linux AppImage and .deb on GitHub's Ubuntu (.github/workflows/linux.yml):
// ORBIT_PACKAGED_APP=<path to the app's executable>, e.g. release/mac-arm64/Orbit.app/Contents/MacOS/Orbit.
import { execFileSync } from 'node:child_process';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';

const executablePath = process.env.ORBIT_PACKAGED_APP;
test.skip(!executablePath, 'Needs a built app: ORBIT_PACKAGED_APP=<its executable>');

test('0.80: the packaged app starts its own server and shows the sign-in screen', async () => {
  test.setTimeout(120_000); // a first start on a fresh machine is slow (the system checks the new app)
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-packaged-'));
  const app = await electron.launch({
    executablePath,
    args: ['--mute-audio'],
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
    await expect.poll(() => app.windows().filter((page) => page.url().startsWith('http')).length).toBe(1);
    const page = app.windows().find((window) => window.url().startsWith('http'))!;
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('sign-in.png') });
    if (process.platform === 'linux') {
      // 1.1: on Linux too, "This computer" runs its own voice server: the pinned LiveKit shipped beside the app.
      const voiceServer = () => {
        try {
          return (
            execFileSync('pgrep', ['-f', `livekit-server --config ${dataDir}`])
              .toString()
              .trim() !== ''
          );
        } catch {
          return false;
        }
      };
      await expect.poll(voiceServer).toBe(true);
    }
    if (process.platform === 'darwin') {
      // Without an Edit menu a Mac has no Cmd+C / Cmd+V in the app's text boxes.
      const roles = await app.evaluate(({ Menu }) =>
        (Menu.getApplicationMenu()?.items ?? []).map((item) => item.role ?? ''),
      );
      expect(roles.map((role) => role.toLowerCase())).toEqual(
        expect.arrayContaining(['appmenu', 'editmenu']),
      );
    }
  } finally {
    await app.close();
    removeTestTempDirectory(dataDir);
  }
});
