import { test, expect, chromium } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { BIRTH_DATE, passFirstScreens } from './firstScreens';

test('missed calls appear live and open a hidden conversation', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-history-ui-'));
  const server = await createNexusServer({
    dataDir,
    staticDir: join(process.cwd(), 'dist'),
    port: 0,
    callInviteTtlMs: 500,
  });
  const address = await server.start();
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  let callerSocket: Socket | undefined;
  try {
    const caller = await browser.newContext({ baseURL: address });
    const recipient = await browser.newContext({ baseURL: address });
    const callerRegistration = await caller.request.post('/api/auth/register', {
      data: {
        username: 'callhistorycaller',
        displayName: 'Call History Caller',
        password: 'caller-password-123',
      },
    });
    expect(callerRegistration.ok()).toBe(true);
    const callerCookie = callerRegistration.headers()['set-cookie']?.split(';')[0];
    expect(callerCookie).toBeTruthy();
    const recipientRegistration = await recipient.request.post('/api/auth/register', {
      data: {
        username: 'callhistoryrecipient',
        displayName: 'Call History Recipient',
        password: 'recipient-password-123',
        birthDate: BIRTH_DATE,
      },
    });
    expect(recipientRegistration.ok()).toBe(true);
    const recipientId = ((await recipientRegistration.json()) as { user: { id: string } }).user.id;
    const conversationResponse = await caller.request.post('/api/conversations', {
      data: { userIds: [recipientId] },
    });
    expect(conversationResponse.ok()).toBe(true);
    const conversationId = ((await conversationResponse.json()) as { id: string }).id;
    const hideResponse = await recipient.request.patch(`/api/conversations/${conversationId}`, {
      data: { hidden: true },
    });
    expect(hideResponse.ok()).toBe(true);

    const page = await recipient.newPage();
    await page.goto('/');
    await passFirstScreens(page);
    // Connection health only shows when something is wrong; the connected label is there, hidden.
    await expect(page.getByLabel('Connected to host')).toBeAttached();
    await page.getByRole('button', { name: 'Notifications' }).click();
    await page.getByRole('button', { name: 'Calls', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'No missed calls' })).toBeVisible();

    callerSocket = connect(address, {
      extraHeaders: { cookie: callerCookie! },
      transports: ['websocket'],
    });
    await new Promise<void>((resolveConnected, reject) => {
      callerSocket!.once('connect', resolveConnected);
      callerSocket!.once('connect_error', reject);
    });
    expect(
      await callerSocket.emitWithAck('call:join', { type: 'conversation', id: conversationId }),
    ).toMatchObject({ peers: expect.any(Array) });
    const invitation = (await callerSocket.emitWithAck('call:invite', {
      conversationId,
      video: false,
    })) as { ok?: boolean; recipients?: number; invitationId?: string; error?: string };
    expect(invitation).toMatchObject({ ok: true, recipients: 1 });
    expect(invitation.invitationId).toBeTruthy();

    const card = page.getByRole('button', {
      name: 'Open conversation for missed voice call from Call History Caller in Call History Caller',
    });
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card).toContainText('Missed voice call');
    const historyResponse = await recipient.request.get('/api/call-history');
    expect(historyResponse.ok()).toBe(true);
    expect((await historyResponse.json()) as { items: { invitationId: string }[] }).toMatchObject({
      items: [{ invitationId: invitation.invitationId }],
    });

    await card.click();
    await expect(page.getByRole('heading', { name: 'No missed calls' })).toHaveCount(0);
    await expect(page.locator('.conversation-header')).toContainText('Call History Caller');
    await expect(page.getByRole('textbox', { name: 'Message conversation' })).toBeVisible();
    const conversationState = await recipient.request.get('/api/bootstrap');
    expect(conversationState.ok()).toBe(true);
    const state = (await conversationState.json()) as {
      conversations: { id: string; hidden: boolean }[];
    };
    expect(state.conversations.find((item) => item.id === conversationId)?.hidden).toBe(false);

    await caller.close();
    await recipient.close();
  } finally {
    callerSocket?.disconnect();
    await browser.close();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('a call made while the recipient is offline is clearly labeled when they return', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-offline-call-history-ui-'));
  const server = await createNexusServer({
    dataDir,
    staticDir: join(process.cwd(), 'dist'),
    port: 0,
  });
  const address = await server.start();
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  let callerSocket: Socket | undefined;
  try {
    const caller = await browser.newContext({ baseURL: address });
    const recipient = await browser.newContext({ baseURL: address });
    const callerRegistration = await caller.request.post('/api/auth/register', {
      data: {
        username: 'offlinehistorycaller',
        displayName: 'Offline History Caller',
        password: 'caller-password-123',
      },
    });
    expect(callerRegistration.ok()).toBe(true);
    const callerCookie = callerRegistration.headers()['set-cookie']?.split(';')[0];
    expect(callerCookie).toBeTruthy();
    const recipientRegistration = await recipient.request.post('/api/auth/register', {
      data: {
        username: 'offlinehistoryrecipient',
        displayName: 'Offline History Recipient',
        password: 'recipient-password-123',
        birthDate: BIRTH_DATE,
      },
    });
    expect(recipientRegistration.ok()).toBe(true);
    const recipientId = ((await recipientRegistration.json()) as { user: { id: string } }).user.id;
    const conversationResponse = await caller.request.post('/api/conversations', {
      data: { userIds: [recipientId] },
    });
    expect(conversationResponse.ok()).toBe(true);
    const conversationId = ((await conversationResponse.json()) as { id: string }).id;
    callerSocket = connect(address, {
      extraHeaders: { cookie: callerCookie! },
      transports: ['websocket'],
    });
    await new Promise<void>((resolveConnected, reject) => {
      callerSocket!.once('connect', resolveConnected);
      callerSocket!.once('connect_error', reject);
    });
    expect(
      await callerSocket.emitWithAck('call:join', { type: 'conversation', id: conversationId }),
    ).toMatchObject({ peers: expect.any(Array) });
    expect(await callerSocket.emitWithAck('call:invite', { conversationId, video: true })).toMatchObject({
      ok: true,
      recipients: 0,
      offlineRecipients: 1,
    });

    const page = await recipient.newPage();
    await page.goto('/');
    await passFirstScreens(page);
    // Connection health only shows when something is wrong; the connected label is there, hidden.
    await expect(page.getByLabel('Connected to host')).toBeAttached();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Offline History Caller is calling' }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await page.getByRole('button', { name: 'Calls', exact: true }).click();
    const card = page.getByRole('button', {
      name: 'Open conversation for video call made while you were offline from Offline History Caller in Offline History Caller',
    });
    await expect(card).toBeVisible();
    await expect(card).toContainText('Video call while you were offline');
    await page.reload();
    await page.getByRole('button', { name: 'Notifications' }).click();
    await page.getByRole('button', { name: 'Calls', exact: true }).click();
    await expect(card).toBeVisible();
    await card.click();
    await expect(page.locator('.conversation-header')).toContainText('Offline History Caller');
    await expect(page.getByRole('textbox', { name: 'Message conversation' })).toBeVisible();
  } finally {
    callerSocket?.disconnect();
    await browser.close();
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
