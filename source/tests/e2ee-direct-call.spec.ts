// 0.68.3: a peer-to-peer call (no call server) in an encrypted chat. Every connection setup the host relays carries a
// proof made with the call's key, so the host can't put itself in the middle; both sides show the same code.
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';

/** 0.68: a new account's first app makes its encryption keys and shows the recovery key once. */
async function saveRecoveryKey(page: Page) {
  await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
  await page.getByRole('button', { name: 'Done' }).click();
}

/** A decoded picture from `name`, not just a track (frames that fail the call's encryption never show one). */
async function seesVideoFrom(page: Page, name: string) {
  return page.evaluate(
    (remoteName) =>
      [...document.querySelectorAll<HTMLElement>('.video-tile')].some(
        (tile) => tile.innerText.trim() === remoteName && !!tile.querySelector('video')?.videoWidth,
      ),
    name,
  );
}

test('an encrypted direct call connects peer to peer, shows decoded video and the same code on both sides', async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-direct-call-'));
  const nexus = await createNexusServer({ dataDir, port: 0, staticDir: resolve('dist') });
  let browser: Browser | undefined;
  const contexts: BrowserContext[] = [];
  try {
    const address = await nexus.start();
    browser = await chromium.launch({
      // NEXUS_TEST_BROWSER=msedge on a PC without Chrome. The fake microphone beeps: never out loud.
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
    });
    const ids: string[] = [];
    for (const username of ['p2pcaller', 'p2pfriend']) {
      const context = await browser.newContext({ baseURL: address, permissions: ['camera', 'microphone'] });
      contexts.push(context);
      const response = await context.request.post('/api/auth/register', {
        data: {
          username,
          displayName: username,
          password: 'test-password-123',
          birthDate: { day: 2, month: 2, year: 1991 },
        },
      });
      expect(response.status()).toBe(200);
      const id = ((await response.json()) as { user: { id: string } }).user.id;
      ids.push(id);
      // The welcome tour (accounts made this week) would cover the call buttons.
      await context.addInitScript((userId) => localStorage.setItem(`orbit:app-welcome:${userId}`, '1'), id);
    }
    expect(
      (await contexts[0].request.post('/api/conversations', { data: { userIds: [ids[1]] } })).status(),
    ).toBe(200);
    const pages = await Promise.all(
      contexts.map(async (context) => {
        const page = await context.newPage();
        await page.goto(address);
        return page;
      }),
    );
    for (const page of pages) await saveRecoveryKey(page);

    await pages[0].getByRole('button', { name: 'Start video call' }).click();
    const ringing = pages[1].getByRole('alert').filter({ hasText: 'p2pcaller is calling' });
    await ringing.getByRole('button', { name: 'Join' }).click();
    for (const [index, page] of pages.entries()) {
      await expect(page.locator('.call-summary')).toContainText('2 participant(s)', { timeout: 20_000 });
      await expect
        .poll(() => seesVideoFrom(page, index === 0 ? 'p2pfriend' : 'p2pcaller'), { timeout: 20_000 })
        .toBe(true);
    }
    await expect(pages[0].locator('.call-e2ee')).toContainText(/\d{4} \d{4}/);
    await expect(pages[1].locator('.call-e2ee')).toHaveText(await pages[0].locator('.call-e2ee').innerText());
    // No connection setup was refused on the way.
    for (const page of pages)
      await expect(page.getByText('couldn’t be verified as encrypted')).toHaveCount(0);
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    await browser?.close();
    await nexus.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
