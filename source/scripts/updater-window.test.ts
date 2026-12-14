// 0.71.2: Orbit's update window swaps in an app patch (the new app.asar) once Orbit has closed, and keeps it only if
// the patched Orbit starts; when it can't swap (the file stays locked), the file changed after Orbit checked it, or the
// patched Orbit closes before it starts, the old app stays (or comes back) and the version is noted so the next update
// uses the installer. Runs the real window for a few seconds, so only with ORBIT_TEST_UPDATER_WINDOW=1 (Windows).
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';

const run = promisify(execFile);
const enabled = process.platform === 'win32' && process.env.ORBIT_TEST_UPDATER_WINDOW === '1';
const NEW_APP = 'new app';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Runs the window. `orbit`: how the reopened "Orbit" behaves — it starts (says so), or closes at once. */
async function updateWindow(directory: string, orbit: 'starts' | 'closes', patchSha256 = sha256(NEW_APP)) {
  const settings = join(directory, 'run.json');
  const startedFile = join(directory, 'started.txt');
  writeFileSync(
    settings,
    JSON.stringify({
      installer: join(directory, 'never-run.exe'),
      patch: join(directory, 'app-next.asar'),
      patchSha256,
      target: join(directory, 'resources', 'app.asar'),
      failedFile: join(directory, 'patch-failed.txt'),
      startedFile,
      version: '1.3.0',
      // Instead of Orbit: a hidden PowerShell that writes what a started Orbit writes, or a Windows program that
      // opens nothing and ends.
      app:
        orbit === 'starts'
          ? 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
          : 'C:\\Windows\\System32\\rundll32.exe',
      appArgs:
        orbit === 'starts'
          ? `-NoProfile -WindowStyle Hidden -Command "Start-Sleep 1; Set-Content -LiteralPath '${startedFile}' -Value 1.3.0; Start-Sleep 3"`
          : '',
      waitPid: 0,
      logo: '',
      log: join(directory, 'log.txt'),
      testSeconds: 0,
      profile: '',
    }),
  );
  await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      resolve('electron/updater-window.ps1'),
      '-Settings',
      settings,
    ],
    { timeout: 90_000, windowsHide: true },
  );
}
function prepare(next = NEW_APP) {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-updater-window-'));
  writeFileSync(join(directory, 'app-next.asar'), next);
  mkdirSync(join(directory, 'resources'));
  writeFileSync(join(directory, 'resources', 'app.asar'), 'old app');
  return directory;
}
const app = (directory: string) => readFileSync(join(directory, 'resources', 'app.asar'), 'utf8');
const failedVersion = (directory: string) =>
  existsSync(join(directory, 'patch-failed.txt'))
    ? readFileSync(join(directory, 'patch-failed.txt'), 'utf8')
        .replace(/^\uFEFF/, '')
        .trim()
    : null;

test.skipIf(!enabled)(
  '0.71.2: the update window swaps in the app patch and keeps it once Orbit starts',
  { timeout: 120_000 },
  async () => {
    const directory = prepare();
    try {
      await updateWindow(directory, 'starts');
      expect(app(directory)).toBe(NEW_APP);
      expect(readFileSync(join(directory, 'resources', 'app.asar.previous'), 'utf8')).toBe('old app');
      expect(existsSync(join(directory, 'resources', 'app.asar.new'))).toBe(false);
      expect(existsSync(join(directory, 'app-next.asar'))).toBe(false);
      expect(failedVersion(directory)).toBeNull();
      expect(readFileSync(join(directory, 'log.txt'), 'utf8')).toMatch(/the patched Orbit started/);
    } finally {
      removeTestTempDirectory(directory);
    }
  },
);

test.skipIf(!enabled)(
  '0.71.2: a patched Orbit that closes before it starts gets the old app back',
  { timeout: 120_000 },
  async () => {
    const directory = prepare();
    try {
      await updateWindow(directory, 'closes');
      expect(app(directory)).toBe('old app');
      expect(failedVersion(directory)).toBe('1.3.0');
    } finally {
      removeTestTempDirectory(directory);
    }
  },
);

test.skipIf(!enabled)(
  '0.71.2: a patch file that changed after Orbit checked it is not used',
  { timeout: 120_000 },
  async () => {
    const directory = prepare('something else');
    try {
      await updateWindow(directory, 'starts');
      expect(app(directory)).toBe('old app');
      expect(failedVersion(directory)).toBe('1.3.0');
    } finally {
      removeTestTempDirectory(directory);
    }
  },
);

test.skipIf(!enabled)(
  "0.71.2: when the app can't be replaced, it stays as it was and the installer is next",
  { timeout: 120_000 },
  async () => {
    const directory = prepare();
    const target = join(directory, 'resources', 'app.asar');
    // Another process holds the old app open with no sharing, for longer than the window keeps trying.
    const holder = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$f = [IO.File]::Open('${target}', 'Open', 'Read', 'None'); 'locked'; Start-Sleep 25; $f.Close()`,
      ],
      { windowsHide: true },
    );
    try {
      await new Promise<void>((ready) => holder.stdout.once('data', () => ready()));
      await updateWindow(directory, 'starts');
      holder.kill();
      await new Promise((closed) => holder.once('exit', closed));
      expect(app(directory)).toBe('old app');
      expect(failedVersion(directory)).toBe('1.3.0');
      expect(existsSync(join(directory, 'resources', 'app.asar.new'))).toBe(false);
    } finally {
      holder.kill();
      removeTestTempDirectory(directory);
    }
  },
);
