// 0.68.5: encryption part 5 in the real desktop app (Electron, its own server on this PC). Needs the built app
// (`pnpm build`). Checks what's kept on the device: the device key locked by Windows, the account keys and cached
// messages sealed, and a link preview made by this PC instead of the server.
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Everything in one IndexedDB store of the page, as text. */
const storeText = (page: Page, database: string, store: string) =>
  page.evaluate(
    ([name, storeName]) =>
      new Promise<string>((done, fail) => {
        const opening = indexedDB.open(name);
        opening.onerror = () => fail(opening.error);
        opening.onsuccess = () => {
          const db = opening.result;
          if (!db.objectStoreNames.contains(storeName)) return done('');
          const all = db.transaction(storeName).objectStore(storeName).getAll();
          all.onsuccess = () => done(JSON.stringify(all.result));
          all.onerror = () => fail(all.error);
        };
      }),
    [database, store] as const,
  );

// The first launch after a build can be slow (one run took over 45 seconds; the rest about 9).
test.setTimeout(120_000);

test('0.68.5: the desktop app keeps its keys and offline messages sealed, locked by Windows', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-device-'));
  const app = await electron.launch({
    args: ['.', '--mute-audio'],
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
    // An idle PC (nobody at it) would show the "You're away" screen over the app after ten minutes; this test
    // isn't about that, so Windows' idle time reads as zero here.
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.getSystemIdleTime = () => 0;
    });
    const page = await app.firstWindow();
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    // An account, made the way the sign-up screen does (with a birthday), and the welcome tour marked as seen.
    const userId = await page.evaluate(async () => {
      const response = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'devicetester',
          displayName: 'Device Tester',
          password: 'test-password-123',
          birthDate: { day: 2, month: 2, year: 1991 },
        }),
      });
      const id = ((await response.json()) as { user: { id: string } }).user.id;
      localStorage.setItem(`orbit:app-welcome:${id}`, '1');
      return id;
    });
    await page.reload();
    await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await page.getByRole('button', { name: 'Done' }).click();

    // The device key is locked by Windows (only its locked form is stored) and comes back only for this address.
    const deviceKey = await storeText(page, 'orbit-device', 'keys');
    expect(deviceKey).toContain('"kind":"os"');
    const blob = (JSON.parse(deviceKey) as { blob: string }[])[0].blob;
    const vault = await page.evaluate(async (locked) => {
      const desktop = (
        window as unknown as { nexusDesktop: Record<string, (value: string) => Promise<unknown>> }
      ).nexusDesktop;
      return {
        same: typeof (await desktop.unprotectSecret(locked)) === 'string',
        changed: await desktop.unprotectSecret(locked.slice(0, -8) + 'AAAAAAA='),
        foreign: await desktop.unprotectSecret(btoa('not locked by this Windows account')),
      };
    }, blob);
    expect(vault).toEqual({ same: true, changed: null, foreign: null });
    // The account's private keys are stored sealed.
    const accounts = await storeText(page, 'orbit-e2ee', 'accounts');
    expect(accounts).toContain('sealedLocal');
    expect(accounts).not.toMatch(/"(dh|sign|dhPublic|signPublic)":/);

    // A message with a link in an (encrypted) server channel: the preview is made by this PC and sealed in.
    const serverId = await page.evaluate(async () => {
      const made = await fetch('/api/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Device test server' }),
      });
      return ((await made.json()) as { id: string }).id;
    });
    await page.evaluate(([id, server]) => localStorage.setItem(`orbit:server-welcome:${id}:${server}`, '1'), [
      userId,
      serverId,
    ] as const);
    await page.reload();
    await page.getByRole('button', { name: 'Show servers' }).click();
    await page.getByTitle('Device test server', { exact: true }).click();
    const words = 'the spare key is under the third flowerpot https://example.com/';
    await page.getByPlaceholder(/^Message #/).fill(words);
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(
      page.locator('.message-main').getByText('the third flowerpot', { exact: false }),
    ).toBeVisible();
    // This PC fetched the preview (example.com answers with a title); it shows without asking the server.
    await expect(page.locator('.link-preview')).toContainText('Example Domain', { timeout: 20_000 });
    // The offline copy of that message is sealed on this device.
    await expect.poll(() => storeText(page, 'nexus-cache-v1', 'messageRecords')).toContain('sealedLocal');
    expect(await storeText(page, 'nexus-cache-v1', 'messageRecords')).not.toContain('flowerpot');
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
