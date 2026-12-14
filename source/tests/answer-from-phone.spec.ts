// 0.74.1 (feedback: "when someone called and i click answer it only opens the app it doesn't answer the call"):
// Answer on the Android app's ringing call opens Orbit at ?open=conversation:<id> and (0.81.1) tells it to answer over
// the app's bridge — Orbit wasn't connected when the call went out, and answers it once it is.
import { test, expect, chromium, type Browser } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';

test('Answer on the phone opens Orbit and answers the call that rang while it was closed', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-answer-'));
  const server = await createNexusServer({ dataDir, staticDir: join(process.cwd(), 'dist'), port: 0 });
  const address = await server.start();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({
      channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
      headless: true,
      // The fake microphone beeps: never out loud.
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
    });
    const a = await browser.newContext({ baseURL: address, permissions: ['microphone'] });
    const b = await browser.newContext({ baseURL: address, permissions: ['microphone'] });
    await a.request.post('/api/auth/register', {
      data: {
        username: 'alice',
        displayName: 'Alice',
        password: 'test-password-123',
        birthDate: { day: 2, month: 2, year: 1991 },
      },
    });
    const bob = (await (
      await b.request.post('/api/auth/register', {
        data: {
          username: 'bob',
          displayName: 'Bob',
          password: 'test-password-123',
          birthDate: { day: 2, month: 2, year: 1991 },
        },
      })
    ).json()) as { user: { id: string } };
    const conversationId = (
      (await (await a.request.post('/api/conversations', { data: { userIds: [bob.user.id] } })).json()) as {
        id: string;
      }
    ).id;

    // Bob has used Orbit on this phone before (it has its keys), and closed it.
    const before = await b.newPage();
    await before.goto('/');
    await before.getByRole('button', { name: 'Skip all' }).click();
    await before.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await before.getByRole('button', { name: 'Done' }).click();
    await before.close();

    // Bob's Orbit is closed: Alice's call rings only his phone.
    const caller = await a.newPage();
    await caller.goto('/');
    await caller.getByRole('button', { name: 'Skip all' }).click();
    await caller.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await caller.getByRole('button', { name: 'Done' }).click();
    await expect(caller.getByRole('button', { name: 'Start voice call' })).toBeVisible();
    await caller.getByRole('button', { name: 'Start voice call' }).click();
    await expect(caller.locator('.voice-status')).toContainText('Connected to call', { timeout: 15_000 });

    // 0.81.1 (security): the app opens the chat, then hands Answer to the page over its bridge once the page says it's
    // ready — an address can't answer a call any more (any link could carry it). This stand-in for the app's bridge
    // does what MainActivity.java does.
    const page = await b.newPage();
    await page.addInitScript((scope) => {
      let pending: string | null = scope;
      const bridge = {
        onmessage: null as ((event: { data: string }) => void) | null,
        postMessage(text: string) {
          if ((JSON.parse(text) as { type?: string }).type !== 'ready' || !pending) return;
          const message = JSON.stringify({ type: 'open', scope: pending, answer: true });
          pending = null;
          setTimeout(() => bridge.onmessage?.({ data: message }));
        },
      };
      (window as unknown as { OrbitAndroid: typeof bridge }).OrbitAndroid = bridge;
    }, `conversation:${conversationId}`);
    await page.goto(`/?open=conversation:${conversationId}`);
    await expect(page.getByText('2 participant(s)')).toBeVisible({ timeout: 20_000 });
    await expect(caller.getByText('2 participant(s)')).toBeVisible({ timeout: 15_000 });
    expect(new URL(page.url()).search).toBe('');
    // Answered, not missed: nothing in Bob's missed calls.
    const history = (await (await b.request.get('/api/call-history')).json()) as { items: unknown[] };
    expect(history.items).toHaveLength(0);
  } finally {
    await browser?.close();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
