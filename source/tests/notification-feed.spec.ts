import { test, expect, request, _electron as electron } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { handleFirstScreens } from './firstScreens';

test('notification rail shows a live inbox and opens message context', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-notification-view-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_SPAM_COOLDOWN: 'off',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: dataDir,
      NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  const peer = await request.newContext();
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('feedowner');
    await page.getByPlaceholder('How others see you').fill('Feed Owner');
    await page.getByPlaceholder('At least 10 characters').fill('feed-owner-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.getByRole('heading', { name: 'No notifications yet' })).toBeVisible();
    await page.getByRole('button', { name: 'Notifications' }).click();

    const origin = new URL(page.url()).origin;
    const registered = await peer.post(`${origin}/api/auth/register`, {
      data: {
        username: 'feedpeer',
        displayName: 'Feed Peer',
        password: 'feed-peer-password-123',
      },
    });
    expect(registered.ok()).toBeTruthy();
    const peerId = ((await registered.json()) as { user: { id: string } }).user.id;
    // Friends first: on the PC app's own server you message friends and people you share a server with.
    expect(
      (await peer.post(`${origin}/api/friends/requests`, { data: { username: 'feedowner' } })).ok(),
    ).toBeTruthy();
    expect(
      await page.evaluate(
        async (id) => (await fetch(`/api/friends/${id}/accept`, { method: 'POST' })).ok,
        peerId,
      ),
    ).toBe(true);
    const conversationId = await page.evaluate(async (userId) => {
      const response = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: [userId] }),
      });
      if (!response.ok) throw new Error(`Could not create conversation: ${response.status}`);
      return ((await response.json()) as { id: string }).id;
    }, peerId);
    // 0.40: the inbox lists messages meant for you (a mention, @everyone, a reply to you), so the peer mentions the owner.
    const ownerId = await page.evaluate(
      async () => (await (await fetch('/api/bootstrap')).json()).me.id as string,
    );
    const mention = (body: string) => ({
      body: `@feedowner ${body}`,
      mentionRefs: [{ kind: 'user', id: ownerId, start: 0, end: '@feedowner'.length }],
    });
    const sendFromPeer = async (body: string) => {
      const response = await peer.post(`${origin}/api/messages/conversation/${conversationId}`, {
        data: { ...mention(body), clientNonce: randomUUID() },
      });
      expect(response.ok()).toBeTruthy();
      return ((await response.json()) as { id: string }).id;
    };
    await sendFromPeer('First feed message');
    await expect(
      page.getByRole('button', { name: 'Notifications' }).locator('.rail-notification-count'),
    ).toHaveText('1 unread message');
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.locator('.notification-card').filter({ hasText: 'First feed message' })).toBeVisible();
    await page.getByRole('button', { name: 'Unread', exact: true }).click();
    await expect(page.locator('.notification-card').filter({ hasText: 'First feed message' })).toBeVisible();

    const secondId = await sendFromPeer('Second feed message');
    await expect(
      page.getByRole('button', { name: 'Notifications' }).locator('.rail-notification-count'),
    ).toHaveText('2 unread messages');
    await expect(page.locator('.notification-card').filter({ hasText: 'Second feed message' })).toBeVisible();
    await page.locator('.notification-card').filter({ hasText: 'Second feed message' }).click();
    await expect(page.getByRole('region', { name: 'Opened notification' })).toContainText(
      'Second feed message',
    );
    await expect(page.getByRole('textbox', { name: 'Message conversation' })).toBeVisible();
    await expect(page.getByText('Second feed message').last()).toBeVisible();

    const edited = await peer.patch(`${origin}/api/messages/${secondId}`, {
      data: mention('Edited feed message'),
    });
    expect(edited.ok()).toBeTruthy();
    await expect(page.getByRole('region', { name: 'Opened notification' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.locator('.notification-card').filter({ hasText: 'Edited feed message' })).toBeVisible();
    await page.locator('.notification-card').filter({ hasText: 'Edited feed message' }).click();
    await expect(page.getByRole('region', { name: 'Opened notification' })).toContainText(
      'Edited feed message',
    );

    const deleted = await peer.delete(`${origin}/api/messages/${secondId}`);
    expect(deleted.ok()).toBeTruthy();
    await expect(page.getByRole('region', { name: 'Opened notification' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.locator('.notification-card').filter({ hasText: 'Edited feed message' })).toHaveCount(
      0,
    );
  } finally {
    await peer.dispose();
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('notification jumps to older conversation messages and thread replies', async ({
  browserName: _browserName,
}, testInfo) => {
  let viewportMetrics: unknown;
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-notification-jump-'));
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_SPAM_COOLDOWN: 'off',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: dataDir,
      NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  const peer = await request.newContext();
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('jumpowner');
    await page.getByPlaceholder('How others see you').fill('Jump Owner');
    await page.getByPlaceholder('At least 10 characters').fill('jump-owner-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.locator('[aria-label="Connected to host"]')).toBeAttached();
    const origin = new URL(page.url()).origin;
    const registered = await peer.post(`${origin}/api/auth/register`, {
      data: {
        username: 'jumppeer',
        displayName: 'Jump Peer',
        password: 'jump-peer-password-123',
      },
    });
    expect(registered.ok()).toBeTruthy();
    const peerId = ((await registered.json()) as { user: { id: string } }).user.id;
    // Friends first: on the PC app's own server you message friends and people you share a server with.
    expect(
      (await peer.post(`${origin}/api/friends/requests`, { data: { username: 'jumpowner' } })).ok(),
    ).toBeTruthy();
    expect(
      await page.evaluate(
        async (id) => (await fetch(`/api/friends/${id}/accept`, { method: 'POST' })).ok,
        peerId,
      ),
    ).toBe(true);
    const conversationId = await page.evaluate(async (userId) => {
      const response = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: [userId] }),
      });
      if (!response.ok) throw new Error(`Could not create conversation: ${response.status}`);
      return ((await response.json()) as { id: string }).id;
    }, peerId);
    await expect(page.locator('.dm-row').filter({ hasText: 'Jump Peer' })).toBeVisible();
    // 0.40: the inbox lists messages meant for you, so the peer mentions the owner.
    const ownerId = await page.evaluate(
      async () => (await (await fetch('/api/bootstrap')).json()).me.id as string,
    );
    const sendFromPeer = async (body: string, rootId?: string) => {
      const endpoint = rootId
        ? `${origin}/api/threads/${rootId}`
        : `${origin}/api/messages/conversation/${conversationId}`;
      const response = await peer.post(endpoint, {
        data: {
          body: `@jumpowner ${body}`,
          mentionRefs: [{ kind: 'user', id: ownerId, start: 0, end: '@jumpowner'.length }],
          clientNonce: randomUUID(),
        },
      });
      expect(response.ok()).toBeTruthy();
      return ((await response.json()) as { id: string }).id;
    };

    await page.context().setOffline(true);
    await expect(page.getByRole('status', { name: 'Host offline' })).toBeVisible();
    const olderMessageId = await sendFromPeer('Exact older conversation target');
    let newestMessageId = '';
    for (let index = 0; index < 65; index++)
      newestMessageId = await sendFromPeer(`Later conversation ${index}`);
    await page.context().setOffline(false);
    await expect(page.locator('[aria-label="Connected to host"]')).toBeAttached();
    const firstFeed = await page.evaluate(async () => {
      const response = await fetch('/api/notifications');
      const result = (await response.json()) as { items?: unknown[]; hasMore?: boolean };
      return { status: response.status, count: result.items?.length, hasMore: result.hasMore };
    });
    expect(firstFeed).toEqual({ status: 200, count: 30, hasMore: true });
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
    await expect(page.locator('.notification-card')).toHaveCount(30);
    const findOlderNotification = async (preview: string) => {
      const card = page.locator('.notification-card').filter({ hasText: preview });
      for (let pageIndex = 0; pageIndex < 3; pageIndex++) {
        await expect(page.getByText('Updating loaded results…', { exact: true })).toHaveCount(0);
        if (await card.count()) return card;
        const currentCount = await page.locator('.notification-card').count();
        await page.getByRole('button', { name: 'Load older messages', exact: true }).click();
        await expect.poll(() => page.locator('.notification-card').count()).toBeGreaterThan(currentCount);
      }
      await expect(card).toBeVisible();
      return card;
    };
    const olderCard = await findOlderNotification('Exact older conversation target');
    await expect(olderCard).toBeVisible();
    let centeredRequests = 0;
    page.on('request', (request) => {
      if (request.url().includes(`/api/messages/conversation/${conversationId}?around=${olderMessageId}`))
        centeredRequests++;
    });
    await olderCard.click();
    const olderRow = page.locator(`.message-list [data-message-id="${olderMessageId}"]`);
    await expect(olderRow).toHaveAttribute('aria-current', 'location');
    await expect(olderRow).toBeInViewport();
    expect(centeredRequests).toBeGreaterThan(0);
    const loadNewer = page.getByRole('button', { name: 'Load newer messages' });
    await expect(loadNewer).toBeVisible();
    await loadNewer.click();
    await expect(loadNewer).toHaveCount(0);
    await page.locator('.message-list').hover();
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, 2_500);
        const row = page.locator(`.message-list [data-message-id="${newestMessageId}"]`);
        if (!(await row.count())) return false;
        const bounds = await row.boundingBox();
        const list = await page.locator('.message-list').boundingBox();
        viewportMetrics = {
          bounds,
          list,
          scroller: await page.locator('.message-list').evaluate((element) => ({
            top: element.scrollTop,
            height: element.scrollHeight,
            client: element.clientHeight,
            width: element.clientWidth,
            scrollWidth: element.scrollWidth,
          })),
        };
        return (
          !!bounds && !!list && bounds.y >= list.y - 2 && bounds.y + bounds.height <= list.y + list.height
        );
      })
      .toBe(true);
    await expect(page.locator(`.message-list [data-message-id="${newestMessageId}"]`)).toBeInViewport();

    await page.context().setOffline(true);
    await expect(page.getByRole('status', { name: 'Host offline' })).toBeVisible();
    const rootId = await sendFromPeer('Thread notification root');
    const olderReplyId = await sendFromPeer('Exact older thread target', rootId);
    let newestReplyId = '';
    for (let index = 0; index < 65; index++)
      newestReplyId = await sendFromPeer(`Later reply ${index}`, rootId);
    await page.context().setOffline(false);
    await expect(page.locator('[aria-label="Connected to host"]')).toBeAttached();
    await page.getByRole('button', { name: 'Notifications' }).click();
    const replyCard = await findOlderNotification('Exact older thread target');
    await expect(replyCard).toBeVisible();
    await replyCard.click();
    const thread = page.getByRole('complementary', { name: 'Thread', exact: true });
    const replyRow = thread.locator(`[data-message-id="${olderReplyId}"]`);
    await expect(replyRow).toHaveAttribute('aria-current', 'location');
    await expect(replyRow).toBeInViewport();
    const loadNewerReplies = thread.getByRole('button', { name: 'Load newer replies' });
    await expect(loadNewerReplies).toBeVisible();
    await loadNewerReplies.click();
    await expect(loadNewerReplies).toHaveCount(0);
    await thread.locator('.thread-scroll').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(thread.locator(`[data-message-id="${newestReplyId}"]`)).toBeInViewport();
  } finally {
    if (viewportMetrics) {
      writeFileSync(
        testInfo.outputPath('latest-message-viewport.json'),
        JSON.stringify(viewportMetrics, null, 2),
      );
      await testInfo.attach('latest-message-viewport', {
        body: JSON.stringify(viewportMetrics, null, 2),
        contentType: 'application/json',
      });
    }
    await peer.dispose();
    await app.close();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
