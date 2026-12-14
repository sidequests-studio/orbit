import { test, expect, chromium } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { contrastRatio } from '../client/appearance';

test('main screens, dialogs, themes, and narrow layout pass automated accessibility checks', async ({
  browserName: _browserName,
}, testInfo) => {
  // 0.80: 6 minutes, for GitHub's Intel Macs (about three times slower; ~1 minute elsewhere).
  test.setTimeout(360_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-accessibility-'));
  const host = await createNexusServer({ dataDir, port: 0, staticDir: join(process.cwd(), 'dist') });
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  // A step that can't happen fails in 30 s with its reason, not at the end of the whole run.
  page.setDefaultTimeout(30_000);
  const reports: {
    screen: string;
    violations: unknown[];
    incomplete: unknown[];
    focusChecks: number;
    focusHidden: string[];
    gradientChecks: number;
    minimumGradientContrast: number | null;
  }[] = [];
  // Keyboard focus must show: a 2px or wider outline, or a box shadow, on the element or the box just around it.
  const focusHidden = () =>
    page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || element === document.body) return null;
      for (
        let node: HTMLElement | null = element, depth = 0;
        node && depth < 3;
        node = node.parentElement, depth++
      ) {
        const style = getComputedStyle(node);
        if (
          (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2) ||
          style.boxShadow !== 'none'
        )
          return null;
      }
      return element.outerHTML.slice(0, 160);
    });
  /** Tabs through the main screen from the top, checking that every stop shows its focus. */
  const walkFocus = async (screen: string, presses = 50) => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const hidden: string[] = [];
    for (let n = 0; n < presses; n++) {
      await page.keyboard.press('Tab');
      const missing = await focusHidden();
      if (missing) hidden.push(missing);
    }
    expect(hidden, `${screen}: keyboard focus without a visible ring`).toEqual([]);
  };
  /** The largest text still fits: no sideways scrolling, and the message box and Settings stay on screen. */
  const expectFits = async (screen: string) => {
    await page.screenshot({ path: join(process.cwd(), 'work', `text-size-${screen}.png`) });
    const viewport = page.viewportSize()!;
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `${screen}: sideways scrolling`,
    ).toBe(true);
    for (const control of [
      page.getByPlaceholder(/^Message #/),
      page.getByRole('button', { name: 'Settings', exact: true }),
    ]) {
      const box = (await control.boundingBox())!;
      expect(box, `${screen}: ${control}`).not.toBeNull();
      expect(box.x + box.width, `${screen}: ${control}`).toBeLessThanOrEqual(viewport.width + 1);
      expect(box.y + box.height, `${screen}: ${control}`).toBeLessThanOrEqual(viewport.height + 1);
    }
  };
  const scan = async (screen: string) => {
    await expect(page.locator('.toast')).toHaveCount(0);
    let focusChecks = 0;
    const hiddenFocus = new Set<string>();
    const dialog = page.locator('[role="dialog"][aria-modal="true"]').last();
    if (await dialog.isVisible().catch(() => false)) {
      const candidates = await dialog
        .locator(
          'button:not(:disabled), input:not(:disabled):not([type="hidden"]), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]',
        )
        .count();
      for (const key of ['Tab', 'Shift+Tab'])
        for (let n = 0; n < Math.min(80, candidates * 2 + 4); n++) {
          await page.keyboard.press(key);
          expect(
            await dialog.evaluate((element) => element.contains(document.activeElement)),
            `${screen}: ${key} escaped the active dialog`,
          ).toBe(true);
          const missing = await focusHidden();
          if (missing) hiddenFocus.add(missing);
          focusChecks++;
        }
    }
    const gradients = await page.locator('.avatar, .settings-banner').evaluateAll((elements) =>
      elements
        .filter((element) => element.textContent?.trim() && element.checkVisibility())
        .map((element) => {
          // Chromium keeps colour-mixed stops as oklab(); a canvas pixel turns each one into sRGB, laid over the
          // element's own background colour (see-through stops show it).
          const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
          const srgb = (color: string) => {
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillStyle = getComputedStyle(element).backgroundColor;
            canvas.fillRect(0, 0, 1, 1);
            canvas.fillStyle = color;
            canvas.fillRect(0, 0, 1, 1);
            return `rgb(${[...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(', ')})`;
          };
          const background = getComputedStyle(element).backgroundImage;
          return {
            color: getComputedStyle(element).color,
            background: (background.match(/(?:rgba?|oklab|oklch|lab|lch|color)\([^)]*\)/g) ?? [])
              .map(srgb)
              .join(' '),
          };
        }),
    );
    let gradientChecks = 0;
    let minimumGradientContrast: number | null = null;
    const channels = (value: string) =>
      value
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map(Number);
    const hex = (values: number[]) =>
      '#' + values.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('');
    for (const gradient of gradients) {
      const stops = (gradient.background.match(/rgb\([^)]+\)/g) ?? []).map(channels);
      expect(stops.length, `${screen}: expected a rendered sRGB gradient`).toBeGreaterThanOrEqual(2);
      const foreground = hex(channels(gradient.color));
      for (let stop = 1; stop < stops.length; stop++)
        for (let n = 0; n <= 32; n++) {
          const color = hex(
            stops[stop].map(
              (value, index) => stops[stop - 1][index] + ((value - stops[stop - 1][index]) * n) / 32,
            ),
          );
          const ratio = contrastRatio(foreground, color);
          expect(ratio, `${screen}: initials/banner gradient contrast`).toBeGreaterThanOrEqual(4.5);
          minimumGradientContrast = Math.min(minimumGradientContrast ?? ratio, ratio);
          gradientChecks++;
        }
    }
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    const summarize = (items: typeof results.violations) =>
      items.map((item) => ({
        id: item.id,
        impact: item.impact,
        help: item.help,
        nodes: item.nodes.map((node) => ({
          target: node.target,
          summary: node.failureSummary,
          html: node.html,
        })),
      }));
    reports.push({
      screen,
      focusChecks,
      focusHidden: [...hiddenFocus],
      gradientChecks,
      minimumGradientContrast,
      violations: summarize(results.violations),
      incomplete: summarize(results.incomplete),
    });
  };
  try {
    const address = await host.start();
    await page.goto(address);
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    await scan('sign-in');
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await scan('registration');
    await page.getByPlaceholder('Your username').fill('accessible_owner');
    await page.getByPlaceholder('How others see you').fill('Accessible Owner');
    await page.getByPlaceholder('At least 10 characters').fill('accessible-testing-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('dialog', { name: /Welcome to Orbit/ })).toBeVisible();
    await scan('welcome-tour');
    await page.getByRole('button', { name: 'Skip all' }).click();
    await expect(page.getByRole('dialog', { name: 'Save your recovery key' })).toBeVisible();
    await scan('recovery-key');
    await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'Make or join' }).click();
    await scan('create-server');
    await page.getByPlaceholder('My community').fill('Accessible Community');
    await page.getByRole('button', { name: 'Create server' }).click();
    await expect(page.getByRole('dialog', { name: 'Welcome to Accessible Community' })).toBeVisible();
    await scan('server-welcome');
    await page.getByRole('button', { name: 'Let’s go' }).click();
    // The new server may open in the chats view; the rail's switch goes to it.
    const showServers = page.getByRole('button', { name: 'Show servers' });
    await expect(page.getByPlaceholder(/^Message #/).or(showServers)).toBeVisible();
    if (await showServers.isVisible()) await showServers.click();
    const composer = page.getByPlaceholder(/^Message #/);
    await composer.fill(
      'Accessible message with **bold**, ++underline++, ||spoiler|| and a [link](https://example.com).',
    );
    await composer.press('Enter');
    const message = page
      .locator('.message-main .message-row[data-message-id]')
      .filter({ hasText: 'Accessible message' });
    await expect(message).toBeVisible();
    await composer.fill('```js\nconst answer = 42;\nconsole.log(answer);\n```');
    await composer.press('Enter');
    await expect(page.locator('pre code')).toBeVisible();
    await scan('channel-midnight');
    await walkFocus('channel-midnight');
    await page.getByRole('button', { name: 'Emoji', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Insert elephant emoji' })).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Search emoji' }).fill('elephant');
    await expect(page.getByRole('button', { name: 'Insert elephant emoji' })).toBeVisible();
    await scan('emoji-picker');
    await page.getByRole('searchbox', { name: 'Search emoji' }).press('Escape');
    await message.hover();
    await message.getByRole('button', { name: 'React', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Choose a reaction' })).toBeVisible();
    await scan('reaction-picker');
    await page
      .getByRole('dialog', { name: 'Choose a reaction' })
      .getByRole('button', { name: 'Close', exact: true })
      .click();
    // Settings opens on its home screen of topics; each topic is its own page, and changes save by themselves.
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const settingsHome = async () => {
      if (!(await settings.isVisible()))
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const back = settings.getByRole('button', { name: 'Settings', exact: true });
      if (await back.isVisible()) await back.click();
      await expect(settings.getByRole('navigation', { name: 'Settings topics' })).toBeVisible();
    };
    /** Look & feel with every setting shown (not the Simple page of ready-made styles). */
    const lookAndFeel = async () => {
      await settingsHome();
      await settings.getByRole('button', { name: /^Look & feel/ }).click();
      const everything = settings.getByRole('button', { name: 'Everything', exact: true });
      if ((await everything.getAttribute('aria-pressed')) !== 'true') await everything.click();
    };
    const closeSettings = async () => {
      await settings.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(settings).toBeHidden();
    };
    const chooseTheme = async (theme: string) => {
      await lookAndFeel();
      await settings.getByRole('combobox', { name: /^THEME/ }).selectOption(theme);
      await closeSettings();
      await expect(page.locator('.app-shell').first()).toHaveClass(new RegExp(`theme-${theme}`));
    };
    await settingsHome();
    await scan('settings-home-midnight');
    await settings.getByRole('button', { name: /^Voice & video/ }).click();
    await expect(settings.getByLabel('Camera', { exact: true })).toBeVisible();
    await scan('settings-midnight');
    await lookAndFeel();
    await scan('settings-look-midnight');
    await closeSettings();
    await chooseTheme('light');
    await scan('channel-light');
    await walkFocus('channel-light');
    await settingsHome();
    await scan('settings-light');
    await lookAndFeel();
    await scan('settings-look-light');
    await closeSettings();
    await chooseTheme('aurora');
    await scan('channel-aurora');
    await page.getByRole('button', { name: 'Manage GENERAL category' }).click();
    await page.getByRole('menuitem', { name: 'Category permissions' }).click();
    await expect(
      page.getByRole('dialog', { name: 'Category permissions · GENERAL' }).getByLabel('JOIN VOICE'),
    ).toBeVisible();
    await scan('category-permissions');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Server options for Accessible Community' }).click();
    await expect(page.getByRole('region', { name: 'Banned members' })).toContainText('No banned members.');
    await scan('server-settings');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await composer.press('ControlOrMeta+k');
    await expect(
      page
        .getByRole('dialog', { name: 'Find your way' })
        .getByRole('textbox', { name: 'Jump to a chat, channel, server or person' }),
    ).toBeVisible();
    await scan('quick-navigation');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    // Exercise the unread badge rather than testing only the owner's own messages.
    const peerContext = await browser.newContext({ baseURL: address });
    try {
      const peer = await peerContext.request.post('/api/auth/register', {
        data: {
          username: 'accessible_peer',
          displayName: 'Accessible Peer',
          password: 'accessible-peer-password',
        },
      });
      expect(peer.ok()).toBe(true);
      const bootstrap = await (await context.request.get(address + '/api/bootstrap')).json();
      const serverId = bootstrap.servers[0].id;
      const newChannel = await context.request.post(`${address}/api/servers/${serverId}/channels`, {
        data: { name: 'unread-check', type: 'text' },
      });
      expect(newChannel.ok()).toBe(true);
      const channelId = (await newChannel.json()).id;
      const invite = await context.request.post(`${address}/api/servers/${serverId}/invites`, { data: {} });
      expect(invite.ok()).toBe(true);
      const code = (await invite.json()).code;
      expect((await peerContext.request.post(`/api/invites/${code}/join`, { data: {} })).ok()).toBe(true);
      expect(
        (
          await peerContext.request.post(`/api/messages/channel/${channelId}`, {
            // The bell counts what's for you (mentions, replies, direct messages), so the peer mentions the owner.
            data: {
              body: '@accessible_owner unread contrast check',
              mentionRefs: [{ kind: 'user', id: bootstrap.me.id, start: 0, end: '@accessible_owner'.length }],
              clientNonce: crypto.randomUUID(),
            },
          })
        ).ok(),
      ).toBe(true);
      const badge = page.locator('.rail-notification-count');
      await expect(badge).toHaveText('1 unread message');
      await expect(
        page.getByRole('button', { name: 'Notifications', exact: true }),
      ).toHaveAccessibleDescription('1 unread message');
      const colors = await badge.evaluate((element) => ({
        foreground: getComputedStyle(element).color,
        background: getComputedStyle(element).backgroundColor,
      }));
      const asHex = (value: string) =>
        '#' +
        value
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map((channel) => Number(channel).toString(16).padStart(2, '0'))
          .join('');
      expect(contrastRatio(asHex(colors.foreground), asHex(colors.background))).toBeGreaterThanOrEqual(4.5);
      await scan('unread-notification');
    } finally {
      await peerContext.close();
    }
    for (const theme of ['light', 'midnight']) {
      await chooseTheme(theme);
      await scan(`offline-members-${theme}`);
    }
    await page.setViewportSize({ width: 800, height: 600 });
    await scan('channel-narrow');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await scan('settings-narrow');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Notifications', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your inbox' })).toBeVisible();
    await scan('notifications-narrow');
    await page.getByRole('button', { name: 'Calls', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'No missed calls' })).toBeVisible();
    await scan('calls-narrow');
    // 0.78: the largest interface text with high contrast — narrow, then wide (screenshots: work/text-size-*.png).
    const headingSize = () =>
      page
        .getByRole('heading', { name: 'No missed calls' })
        .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    const normalHeading = await headingSize();
    await lookAndFeel();
    await settings.getByLabel('Interface text size').selectOption('130');
    await settings.getByRole('checkbox', { name: /High contrast/ }).check();
    await expect(page.locator('.app-shell').first()).toHaveAttribute('data-interface-size', '130');
    await expect(page.locator('.app-shell').first()).toHaveClass(/high-contrast/);
    await scan('settings-narrow-largest');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    expect(await headingSize()).toBeCloseTo(normalHeading * 1.3, 0);
    await scan('calls-narrow-largest');
    await page.getByTitle('Accessible Community', { exact: true }).click();
    await expect(composer).toBeVisible();
    await expectFits('channel-narrow-largest');
    await scan('channel-narrow-largest');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expectFits('channel-largest');
    await scan('channel-largest');
    await walkFocus('channel-largest');
  } finally {
    const directory = join(process.cwd(), 'work');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'accessibility-report.json'), JSON.stringify(reports, null, 2));
    await testInfo.attach('accessibility-report', {
      body: Buffer.from(JSON.stringify(reports, null, 2)),
      contentType: 'application/json',
    });
    await browser.close();
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
  const failures = reports.flatMap((report) =>
    report.violations.map((violation) => ({ screen: report.screen, violation })),
  );
  expect(failures, 'Detailed nodes are in the attached accessibility report.').toHaveLength(0);
  expect(reports.flatMap((report) => report.focusHidden.map((html) => `${report.screen}: ${html}`))).toEqual(
    [],
  );
  expect(reports.reduce((total, report) => total + report.focusChecks, 0)).toBeGreaterThan(0);
});
