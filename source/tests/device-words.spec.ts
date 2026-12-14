// 0.80.2: Orbit names the device it runs on: Settings' "This PC" is "This Mac" on a Mac and "This iPhone" on an
// iPhone, with what's kept on it. Needs the built UI (`vite build`).
import { test, expect, chromium, type Browser, type BrowserContext } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';
import { handleFirstScreens, openSettingsTopic } from './firstScreens';

const iPhone = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

/** The page reports `platform` as navigator.platform (Chromium can't be a real Mac or iPhone here). */
const pretendPlatform = (context: BrowserContext, platform: string) =>
  context.addInitScript((value) => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => value });
  }, platform);

async function register(context: BrowserContext, username: string) {
  const registered = await context.request.post('/api/auth/register', {
    data: {
      username,
      displayName: username,
      password: 'test-password-123',
      birthDate: { day: 2, month: 2, year: 1991 },
    },
  });
  expect(registered.status()).toBe(200);
  const userId = ((await registered.json()) as { user: { id: string } }).user.id;
  await context.addInitScript((id) => localStorage.setItem(`orbit:app-welcome:${id}`, '1'), userId);
}

test('0.80.2: Settings says This Mac on a Mac and This iPhone on an iPhone', async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-device-words-'));
  let nexus: Awaited<ReturnType<typeof createNexusServer>> | undefined;
  let browser: Browser | undefined;
  try {
    nexus = await createNexusServer({ dataDir, port: 0, staticDir: resolve('dist') });
    const address = await nexus.start();
    browser = await chromium.launch({
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      args: ['--mute-audio'],
    });

    const mac = await browser.newContext({ baseURL: address });
    await pretendPlatform(mac, 'MacIntel');
    await register(mac, 'macowner');
    const onMac = await mac.newPage();
    await handleFirstScreens(onMac);
    await onMac.goto('/');
    await onMac.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await openSettingsTopic(onMac, 'This Mac');
    const macSettings = onMac.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(macSettings.getByRole('heading', { name: 'Storage on this Mac' })).toBeVisible();
    await expect(macSettings).not.toContainText('this PC');

    const phone = await browser.newContext({ baseURL: address, ...iPhone });
    await pretendPlatform(phone, 'iPhone');
    await register(phone, 'phoneowner');
    const onPhone = await phone.newPage();
    await handleFirstScreens(onPhone);
    await onPhone.goto('/');
    await onPhone.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await openSettingsTopic(onPhone, 'This iPhone');
    const phoneSettings = onPhone.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(phoneSettings.getByRole('heading', { name: 'Storage on this iPhone' })).toBeVisible();
    await expect(phoneSettings).not.toContainText('this PC');
  } finally {
    await browser?.close();
    await nexus?.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
