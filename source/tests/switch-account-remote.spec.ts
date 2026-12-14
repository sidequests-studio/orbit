// 1.0.3 (bug: "the desktop version switch account doesn't work it closes the app"): switching to another account on an
// online server closed the app's only window before opening the next one, and Orbit quits when its last window closes.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';
import { handleFirstScreens } from './firstScreens';
import { removeTestTempDirectory } from './safeCleanup';

/** Each account on a server keeps its own storage (electron/connection.cjs remotePartition). */
const partitionOf = (origin: string, slot: number) => {
  const base = `persist:nexus-remote-${createHash('sha256').update(origin).digest('hex').slice(0, 24)}`;
  return slot ? `${base}-a${slot}` : base;
};

async function register(page: Page, username: string) {
  await handleFirstScreens(page);
  await page.getByRole('button', { name: 'New here? Create an account' }).click();
  await page.getByPlaceholder('Your username').fill(username);
  await page.getByPlaceholder('How others see you').fill(username);
  await page.getByPlaceholder('At least 10 characters').fill('switch-remote-password');
  await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
  await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
  await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('[aria-label="Connected to host"]')).toBeAttached();
  // The app remembers the account on this PC once it's signed in.
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await window.nexusDesktop!.accounts!.list()).accounts.map((a) => a.username),
      ),
    )
    .toContain(username);
}

const signedInAs = (page: Page) =>
  page.evaluate(async () => (await (await fetch('/api/bootstrap')).json()).me.username as string);

/** Switches the way the menus do; the window asking is closed on the way, so this doesn't wait for an answer. */
async function switchFrom(
  app: ElectronApplication,
  page: Page,
  value: { add?: true; url?: string; slot?: number },
) {
  const next = app.waitForEvent('window');
  await page.evaluate((choice) => void window.nexusDesktop!.accounts!.switchTo(choice), value);
  return next;
}

test('switching accounts on an online server keeps Orbit open and opens the other account', async () => {
  test.setTimeout(90_000);
  const directory = mkdtempSync(join(tmpdir(), 'nexus-switch-remote-'));
  const cert = readFileSync(resolve('tests/fixtures/trusted-ui-test.crt'));
  const key = readFileSync(resolve('tests/fixtures/trusted-ui-test.key'));
  const host = await createNexusServer({ dataDir: join(directory, 'host'), tls: { key, cert }, port: 0 });
  const origin = new URL(await host.start()).origin;
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: '',
      NEXUS_PROFILE_DIR: join(directory, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    // The test certificate is trusted for this server only, in the storage of both accounts.
    const fingerprint =
      'sha256/' + createHash('sha256').update(new X509Certificate(cert).raw).digest('base64');
    await app.evaluate(
      ({ session }, fixture) => {
        for (const partition of fixture.partitions)
          session
            .fromPartition(partition)
            .setCertificateVerifyProc((request, callback) =>
              callback(
                request.hostname === '127.0.0.1' && request.certificate.fingerprint === fixture.fingerprint
                  ? 0
                  : -3,
              ),
            );
      },
      { partitions: [partitionOf(origin, 0), partitionOf(origin, 1)], fingerprint },
    );
    const chooser = await app.firstWindow();
    await handleFirstScreens(chooser);
    const opened = app.waitForEvent('window');
    await chooser.getByLabel('Server address').fill(origin);
    await chooser.getByRole('button', { name: 'Connect to server' }).click();
    const first = await opened;
    await register(first, 'switchone');

    // "Add another account here": the app stays open and a new window signs in the second account.
    const second = await switchFrom(app, first, { add: true });
    await register(second, 'switchtwo');
    expect(await signedInAs(second)).toBe('switchtwo');

    // Back to the first account, still signed in.
    const again = await switchFrom(app, second, { url: origin, slot: 0 });
    await expect(again.locator('[aria-label="Connected to host"]')).toBeAttached();
    expect(await signedInAs(again)).toBe('switchone');
  } finally {
    await app.close().catch(() => undefined);
    await host.stop();
    removeTestTempDirectory(directory);
  }
});
