// 0.72 (Day 2 item 8, step 4): phone notifications, end to end through a real push service. Edge (a real profile —
// Chrome and Edge have no push in the private kind of window Playwright normally makes) turns on notifications, gets a
// subscription from Microsoft's push service, and closes Orbit; a message for it goes from the server through that
// service, and Orbit's helper shows it. Contacts Microsoft's push service, so only with ORBIT_TEST_REAL_PUSH=1.
// Needs the built interface. (Android phones use Google's service: the same standards, not reachable from here.)
import { test, expect, chromium, request } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNexusServer } from '../server/index';

test.skip(process.env.ORBIT_TEST_REAL_PUSH !== '1', 'Contacts a real push service: ORBIT_TEST_REAL_PUSH=1');

test('a message reaches a closed Orbit through the real push service', async () => {
  test.setTimeout(150_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-push-real-'));
  const profile = mkdtempSync(join(tmpdir(), 'orbit-push-profile-'));
  const server = await createNexusServer({ dataDir, staticDir: resolve('dist'), port: 0 });
  const address = await server.start();
  const anna = await request.newContext({ baseURL: address });
  const ben = await chromium.launchPersistentContext(profile, {
    channel: 'msedge',
    headless: true,
    baseURL: address,
    permissions: ['notifications'],
    args: ['--mute-audio'],
  });
  try {
    const register = async (requests: typeof anna, username: string) =>
      (
        (await (
          await requests.post('/api/auth/register', {
            data: {
              username,
              displayName: username,
              password: 'test-password-123',
              birthDate: { day: 2, month: 2, year: 1991 },
            },
          })
        ).json()) as { user: { id: string } }
      ).user.id;
    await register(anna, 'pushanna');
    const benId = await register(ben.request, 'pushben');
    await ben.addInitScript((userId) => {
      if (location.protocol.startsWith('http')) localStorage.setItem(`orbit:app-welcome:${userId}`, '1');
    }, benId);
    const conversationId = (
      (await (await anna.post('/api/conversations', { data: { userIds: [benId] } })).json()) as { id: string }
    ).id;

    // Ben opens Orbit once (notifications are on by default, and allowed): this device subscribes.
    const page = ben.pages()[0] ?? (await ben.newPage());
    await page.goto('/');
    await expect(page.getByLabel('Connected to host')).toBeAttached({ timeout: 20_000 });
    await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await page.getByRole('button', { name: 'Done' }).click();
    const endpoint = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      for (let tries = 0; tries < 40; tries++) {
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) return subscription.endpoint;
        await new Promise((done) => setTimeout(done, 500));
      }
      return '';
    });
    expect(endpoint).toMatch(/^https:\/\/[\w-]+\.notify\.windows\.com\//);

    // Orbit closed: Anna's message comes as a notification anyway.
    const worker = ben.serviceWorkers()[0];
    await page.goto('about:blank');
    await page.waitForTimeout(1500);
    expect(
      (
        await anna.post(`/api/messages/conversation/${conversationId}`, {
          data: { body: 'hello', clientNonce: crypto.randomUUID() },
        })
      ).status(),
    ).toBe(200);
    await expect
      .poll(
        () =>
          worker.evaluate(async () =>
            (await (self as unknown as ServiceWorkerGlobalScope).registration.getNotifications()).map(
              (shown) => ({
                title: shown.title,
                body: shown.body,
                tag: shown.tag,
              }),
            ),
          ),
        { timeout: 45_000, intervals: [1000] },
      )
      .toEqual([
        { title: 'pushanna', body: 'Sent you a message', tag: `orbit-chat-conversation-${conversationId}` },
      ]);
  } finally {
    await ben.close();
    await anna.dispose();
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  }
});
