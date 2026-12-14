// 0.80.4: scrolling a long chat with the wheel. Rows slide under the resting pointer; they ignore it while the wheel
// turns (each used to make its hover toolbar and restyle — most of the scroll's work), and once the wheel stops the
// row under the pointer gets its toolbar when the pointer moves. Code blocks are still coloured. Needs the built UI (`vite build`).
import { test, expect, chromium, type Browser } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';

const COUNT = 400;
const body = (i: number) =>
  i % 5 === 0 ? `Code ${i}:\n\`\`\`js\nconst value = ${i};\n\`\`\`` : `Message ${i} with *emphasis*`;

test('0.80.4: rows ignore the pointer while the wheel scrolls a long chat, then answer it again', async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-long-scroll-'));
  const host = await createNexusServer({ dataDir, port: 0, staticDir: resolve('dist') });
  let browser: Browser | undefined;
  try {
    const address = await host.start();
    const registered = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        username: 'scroller',
        displayName: 'Scroller',
        password: 'scroll-testing-password',
        birthDate: { day: 2, month: 2, year: 1991 },
      },
    });
    const owner = registered.json().user.id as string;
    const cookie = registered.headers['set-cookie']!.toString().split(';')[0];
    const created = await host.app.inject({
      method: 'POST',
      url: '/api/servers',
      headers: { cookie },
      payload: { name: 'Scroll Server' },
    });
    const serverId = created.json().id as string;
    const insert = host.database.sqlite.prepare(
      "INSERT INTO messages (id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'channel',?,?,?,?)",
    );
    const start = Date.now() - COUNT * 60_000;
    for (let i = 0; i < COUNT; i++)
      insert.run(
        `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`,
        created.json().channelId as string,
        owner,
        body(i),
        start + i * 60_000,
      );

    browser = await chromium.launch({
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--mute-audio'],
    });
    const context = await browser.newContext({ baseURL: address, viewport: { width: 1280, height: 800 } });
    await context.request.post('/api/auth/login', {
      data: { username: 'scroller', password: 'scroll-testing-password' },
    });
    await context.addInitScript(
      ([id, server]) => {
        localStorage.setItem(`orbit:app-welcome:${id}`, '1');
        localStorage.setItem(`orbit:server-welcome:${id}:${server}`, '1');
      },
      [owner, serverId] as const,
    );
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await page.getByRole('button', { name: 'Done' }).click();
    const showServers = page.getByRole('button', { name: 'Show servers' });
    if (await showServers.isVisible()) await showServers.click();
    await page.locator('.server-rail').getByText('Scroll Server').first().click();
    await page.locator('.secondary-sidebar').getByText('general', { exact: true }).click();
    const list = page.locator('.message-main');
    await expect(list.getByText(`Message ${COUNT - 1} with`)).toBeVisible();
    // Code is still coloured (one highlighter kept for every message).
    await expect(list.locator('code.hljs .hljs-keyword').first()).toHaveText('const');

    const scroller = list.locator('[data-virtuoso-scroller="true"]').first();
    const box = (await scroller.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // Turning the wheel: the rows ignore the pointer, so none makes its toolbar on the way.
    for (let notch = 0; notch < 15; notch++) {
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(40);
      await expect(scroller).toHaveAttribute('data-wheeling', '');
    }
    expect(await list.locator('.message-actions').count()).toBe(0);
    // Still: the row under the pointer answers it again.
    await expect(scroller).not.toHaveAttribute('data-wheeling');
    await page.mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 2 + 5);
    await expect.poll(() => list.locator('.message-actions').count()).toBeGreaterThan(0);
  } finally {
    await browser?.close();
    await host.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
