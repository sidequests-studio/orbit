import { test, expect, chromium, request } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { BIRTH_DATE, passFirstScreens } from './firstScreens';

for (const mode of ['notifications', 'files', 'activity'] as const)
  test(`${mode}: 45 loaded pages update without losing older results or the reading position`, async ({
    browserName,
  }, testInfo) => {
    test.setTimeout(180000);
    expect(browserName).toBe('chromium');
    const folder = mkdtempSync(join(tmpdir(), 'nexus-paged-feed-'));
    const host = await createNexusServer({
      dataDir: folder,
      port: 0,
      staticDir: join(process.cwd(), 'dist'),
    });
    const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
    // The rows that load slide in: measured mid-slide, the reading position looked moved (GitHub's Mac, 0.80).
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const peer = await request.newContext();
    const page = await context.newPage();
    const limited: string[] = [];
    const reads: string[] = [];
    const fileMessages = new Map<string, string>();
    try {
      const address = await host.start();
      const ownerReg = await context.request.post(address + '/api/auth/register', {
        data: {
          username: 'feedreader',
          displayName: 'Feed Reader',
          password: 'feed-reader-password',
          birthDate: BIRTH_DATE,
        },
      });
      expect(ownerReg.ok()).toBe(true);
      const owner = (await ownerReg.json()).user;
      const peerReg = await peer.post(address + '/api/auth/register', {
        data: { username: 'feedwriter', displayName: 'Feed Writer', password: 'feed-writer-password' },
      });
      const partner = (await peerReg.json()).user;
      const created = await context.request.post(address + '/api/conversations', {
        data: { userIds: [partner.id] },
      });
      const scope = (await created.json()).id;
      const insert = host.database.sqlite.prepare(
        "INSERT INTO messages(id,scope_type,scope_id,author_id,body,created_at,reply_to) VALUES (?,'conversation',?,?,?,?,?)",
      );
      const mention = host.database.sqlite.prepare(
        "INSERT INTO message_mentions(message_id,start_offset,end_offset,kind,user_id) VALUES (?,?,?,'user',?)",
      );
      const attach = host.database.sqlite.prepare(
        'INSERT INTO attachments(id,owner_id,message_id,file_name,mime,size,relative_path,created_at) VALUES (?,?,?,?,?,?,?,?)',
      );
      const start = Date.now() - 10000;
      // The inbox lists only what's for you (replies to you, mentions) and Activity only pings (0.53), so every row
      // answers the reader's first message and pings them. Shared files lists every file either way.
      const ping = (body: string) => ({
        kind: 'user',
        id: owner.id,
        start: body.indexOf('@feedreader'),
        end: body.indexOf('@feedreader') + '@feedreader'.length,
      });
      const first = randomUUID();
      host.database.orm.transaction(() => {
        insert.run(first, scope, owner.id, 'Feed start', start - 1, null);
        for (let n = 0; n < 1500; n++) {
          const id = randomUUID();
          const body = 'Feed row ' + String(n).padStart(4, '0') + ' @feedreader';
          insert.run(id, scope, partner.id, body, start + n, first);
          mention.run(id, ping(body).start, ping(body).end, owner.id);
          const file = randomUUID();
          attach.run(file, partner.id, id, 'fixture-' + n + '.txt', 'text/plain', 1, file, start + n);
          fileMessages.set(file, id);
        }
      });
      await page.goto(address);
      await passFirstScreens(page);
      // Without servers Orbit opens on the chats, with the direct messages listed (no button to get there).
      await page.locator('.dm-row').filter({ hasText: 'Feed Writer' }).click();
      await expect(page.getByPlaceholder('Message conversation')).toBeVisible();
      if (mode === 'notifications')
        await page.getByRole('button', { name: 'Notifications', exact: true }).click();
      else if (mode === 'activity') await page.getByRole('tab', { name: 'Activity', exact: true }).click();
      else {
        // Shared files moved from a details tab to a panel under the chat's More menu.
        await page.getByRole('button', { name: 'More', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Shared files' }).click();
      }
      const pane =
        mode === 'notifications'
          ? page.locator('.notifications-list')
          : mode === 'activity'
            ? page.getByRole('tabpanel', { name: 'Activity', exact: true })
            : page.getByRole('region', { name: 'Shared files' }).locator('.header-panel-scroll');
      const rows = pane.locator('[data-feed-item]');
      await expect(rows).toHaveCount(30);
      const feedPath =
        mode === 'notifications' ? '/api/notifications' : '/api/messages/conversation/' + scope + '/' + mode;
      page.on('response', (response) => {
        const url = new URL(response.url());
        if (url.pathname.startsWith('/api/') && response.status() === 429) limited.push(response.url());
        if (url.pathname === feedPath) reads.push(response.url());
      });
      for (let n = 0; n < 44; n++) {
        await pane
          .getByRole('button', {
            name: 'Load older ' + (mode === 'notifications' ? 'messages' : mode),
            exact: true,
          })
          .click();
        await expect(rows).toHaveCount((n + 2) * 30);
      }
      const loadedIds = await rows.evaluateAll((elements) =>
        elements.map((element) => (element as HTMLElement).dataset.feedItem!),
      );
      await pane.evaluate((element) => {
        element.scrollTop = element.scrollHeight - element.clientHeight * 1.5;
      });
      const anchor = await pane.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const row = [...element.querySelectorAll<HTMLElement>('[data-feed-item]')].find(
          (row) =>
            row.getBoundingClientRect().bottom > bounds.top + 8 &&
            row.getBoundingClientRect().top < bounds.bottom,
        )!;
        return {
          id: row.dataset.feedItem!,
          top: row.getBoundingClientRect().top,
          paneTop: bounds.top,
          scrollTop: element.scrollTop,
        };
      });
      const messageId = mode === 'files' ? fileMessages.get(anchor.id)! : anchor.id;
      const before = reads.length;
      // Activity lists only pings, so there the edit keeps its ping (on a line of its own).
      const edit = mode === 'activity' ? 'Edited loaded feed row\n\n@feedreader' : 'Edited loaded feed row';
      expect(
        (
          await peer.patch(address + '/api/messages/' + messageId, {
            data: { body: edit, mentionRefs: mode === 'activity' ? [ping(edit)] : [] },
          })
        ).ok(),
      ).toBe(true);
      const upload = await peer.post(address + '/api/uploads', {
        multipart: {
          file: { name: 'new-feed-file.txt', mimeType: 'text/plain', buffer: Buffer.from('new real file') },
        },
      });
      expect(upload.ok()).toBe(true);
      const uploaded = await upload.json();
      const sent = await peer.post(address + '/api/messages/conversation/' + scope, {
        data: {
          body: 'New bounded feed result @feedreader',
          clientNonce: randomUUID(),
          attachmentIds: [uploaded.id],
          replyTo: first,
          mentionRefs: [ping('New bounded feed result @feedreader')],
        },
      });
      expect(sent.ok()).toBe(true);
      const item = await sent.json();
      const target = mode === 'files' ? uploaded.id : item.id;
      await expect(pane.locator('[data-feed-item="' + target + '"]').first()).toBeAttached({
        timeout: 60000,
      });
      const finalIds = await rows.evaluateAll((elements) =>
        elements.map((element) => (element as HTMLElement).dataset.feedItem!),
      );
      expect(new Set(finalIds).size).toBe(finalIds.length);
      expect(loadedIds.every((id) => finalIds.includes(id))).toBe(true);
      const after = await pane.evaluate((element, id) => {
        const row = element.querySelector<HTMLElement>('[data-feed-item="' + id + '"]')!;
        return {
          top: row.getBoundingClientRect().top,
          paneTop: element.getBoundingClientRect().top,
          scrollTop: element.scrollTop,
        };
      }, anchor.id);
      // Saved before the check, so a failure shows what moved (the list, or the rows in it).
      writeFileSync(
        testInfo.outputPath('reading-position.json'),
        JSON.stringify({ mode, before: anchor, after }, null, 2),
      );
      const top = after.top;
      expect(Math.abs(top - anchor.top)).toBeLessThan(2);
      if (mode !== 'files')
        await expect(
          pane
            .locator('[data-feed-item="' + anchor.id + '"]')
            .getByText('Edited loaded feed row', { exact: true })
            .first(),
        ).toBeAttached();
      expect(limited).toEqual([]);
      expect(reads.length - before).toBeLessThan(100);
      writeFileSync(
        testInfo.outputPath('paged-feed-refresh.json'),
        JSON.stringify(
          {
            mode,
            loadedPages: 45,
            oldItems: loadedIds.length,
            newItems: finalIds.length,
            refreshRequests: reads.length - before,
            readingPositionShift: top - anchor.top,
            limited,
          },
          null,
          2,
        ),
      );
    } finally {
      await peer.dispose();
      await browser.close();
      await host.stop();
      removeTestTempDirectory(folder);
    }
  });
