// 0.76 (Day 2 item 10): the owner sets a word and link filter in Server settings; a member's message with a blocked
// word or link isn't sent — the reason shows and the text stays in the box. Needs the built UI (`vite build`).
import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';

const register = async (context: BrowserContext, username: string) =>
  (
    (await (
      await context.request.post('/api/auth/register', {
        data: {
          username,
          displayName: username,
          password: 'test-password-123',
          birthDate: { day: 2, month: 2, year: 1991 },
        },
      })
    ).json()) as { user: { id: string } }
  ).user.id;

async function openChannel(context: BrowserContext, channelId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`/?open=channel:${channelId}`);
  // A new account opened straight into a channel: the recovery key, the app tour and (usually) the server's
  // welcome, in whichever order they come up.
  const recovery = page.getByRole('checkbox', { name: /saved my recovery key/ });
  const welcome = page.getByRole('button', { name: 'Let’s go' });
  const tour = page.getByRole('button', { name: 'Skip all' });
  for (let closed = 0; ; closed++) {
    const shown = await recovery
      .or(welcome)
      .or(tour)
      .first()
      .waitFor({ timeout: closed ? 3000 : 20_000 })
      .then(
        () => true,
        () => false,
      );
    if (!shown) break;
    if (await recovery.isVisible()) {
      await recovery.check();
      await page.getByRole('button', { name: 'Done' }).click();
    } else if (await welcome.isVisible()) await welcome.click();
    else if (await tour.isVisible()) await tour.click();
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.composer-box textarea')).toBeVisible();
  return page;
}

test("a member's message with a blocked word or link stays in the box, with the reason", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-word-filter-'));
  const server = await createNexusServer({ dataDir, staticDir: join(process.cwd(), 'dist'), port: 0 });
  const address = await server.start();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--mute-audio'],
    });
    const ownerContext = await browser.newContext({ baseURL: address });
    const memberContext = await browser.newContext({ baseURL: address });
    await register(ownerContext, 'owner');
    await register(memberContext, 'member');
    const club = (await (
      await ownerContext.request.post('/api/servers', { data: { name: 'Club' } })
    ).json()) as {
      id: string;
      channelId: string;
    };
    const { code } = (await (
      await ownerContext.request.post(`/api/servers/${club.id}/invites`, { data: {} })
    ).json()) as {
      code: string;
    };
    expect((await memberContext.request.post(`/api/invites/${code}/join`, { data: {} })).status()).toBe(200);

    // The owner sets the filter in Server settings.
    const owner = await openChannel(ownerContext, club.channelId);
    await owner.getByRole('button', { name: 'Server options for Club' }).click();
    const settings = owner.getByRole('dialog', { name: 'Server settings · Club' });
    const filter = settings.getByRole('region', { name: 'Word and link filter' });
    await filter.getByLabel('BLOCKED WORDS').fill('spam*');
    await filter.getByRole('checkbox', { name: /Block links/ }).check();
    await filter.getByLabel('ALLOW LINKS TO THESE SITES').fill('youtube.com');
    await filter.getByRole('button', { name: 'Save filter' }).click();
    await expect(owner.locator('.toast')).toHaveText('Filter saved');

    const member = await openChannel(memberContext, club.channelId);
    const box = member.locator('.composer-box textarea');
    await box.fill('you SPAMMER');
    await box.press('Enter');
    await expect(member.locator('.toast')).toHaveText(
      "This server's filter blocks “SPAMMER”. Change it to send.",
    );
    await expect(box).toHaveValue('you SPAMMER');

    await box.fill('look https://evil.example/page');
    await box.press('Enter');
    await expect(member.locator('.toast')).toHaveText('This server only allows links to youtube.com.');
    await expect(box).toHaveValue('look https://evil.example/page');

    // Allowed sites, and anything for owners, go through.
    await box.fill('watch https://www.youtube.com/watch?v=1');
    await box.press('Enter');
    await expect(box).toHaveValue('');
    const ownerBox = owner.locator('.composer-box textarea');
    await settings.getByRole('button', { name: 'Close' }).click();
    await ownerBox.fill('no spam please');
    await ownerBox.press('Enter');
    await expect(ownerBox).toHaveValue('');
  } finally {
    await browser?.close();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
